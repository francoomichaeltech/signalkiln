import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { Claim, ClaimsOutput } from "@signalkiln/core/claims";
import {
  CLAIMS_SYSTEM_PROMPT,
  type ClaimCheckResult,
  claimsJsonSchema,
  claimsOutputSchema,
  filterGroundedClaims,
  normalizePath,
  normalizeSymbol,
} from "@signalkiln/core/claims";
import { quoteMatchDiagnostics } from "@signalkiln/core/dupes";
import {
  FIXED_SYSTEM_PROMPT,
  type FixProposal,
  fixProposalJsonSchema,
  fixProposalSchema,
  verifyFixProposal,
} from "@signalkiln/core/fixed";
import { asUntrustedData, createFireworksClient, type FireworksClient } from "@signalkiln/llm";
import { type FoundFixCandidate, findFixCandidates } from "./fixSearch.ts";
import { createRepoSearch, type RepoSearch } from "./repoSearch.ts";

const USAGE =
  "Usage: pnpm --filter @signalkiln/action claims-smoke -- --repo <dir> --report-file <file> " +
  "[--check claims|fixed] [--reported-at YYYY-MM-DDTHH:MM:SSZ] [--reported-tag <tag>] " +
  "[--mask-issue-refs yes|no]";

const ISO_UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const FIX_MAX_TOKENS = 1000;

type SmokeCheck = "claims" | "fixed";

export interface SmokeOptions {
  readonly repo: string;
  readonly reportFile: string;
  readonly check: SmokeCheck;
  /** Instant the report was filed; only the fixed check uses it. */
  readonly reportedAt: string;
  /** Tag to search from; overrides the version claim when given. */
  readonly reportedTag: string | null;
  /** Mask #123 references and issue URLs in commit text before the model. */
  readonly maskIssueRefs: boolean;
}

export function parseSmokeArgs(argv: ReadonlyArray<string>): SmokeOptions {
  const values = new Map<string, string>();
  const knownOptions = new Set([
    "repo",
    "report-file",
    "check",
    "reported-at",
    "reported-tag",
    "mask-issue-refs",
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined || argument === "--") {
      continue;
    }
    if (!argument.startsWith("--")) {
      throw new Error(`Unexpected argument "${argument}". ${USAGE}`);
    }
    const name = argument.slice(2);
    if (!knownOptions.has(name)) {
      throw new Error(`Unknown option --${name}. ${USAGE}`);
    }
    const value = argv[index + 1];
    index += 1;
    if (value === undefined || value === "") {
      throw new Error(`Option ${argument} needs a value. ${USAGE}`);
    }
    values.set(name, value);
  }
  const repo = values.get("repo");
  const reportFile = values.get("report-file");
  if (repo === undefined || reportFile === undefined) {
    throw new Error(`Both --repo and --report-file are required. ${USAGE}`);
  }
  const checkValue = values.get("check") ?? "claims";
  if (checkValue !== "claims" && checkValue !== "fixed") {
    throw new Error(`--check must be "claims" or "fixed". ${USAGE}`);
  }
  const reportedAt = values.get("reported-at") ?? new Date().toISOString();
  if (!ISO_UTC_TIMESTAMP_PATTERN.test(reportedAt)) {
    throw new Error(`--reported-at must be an ISO 8601 UTC timestamp. ${USAGE}`);
  }
  const maskValue = values.get("mask-issue-refs") ?? "no";
  if (maskValue !== "yes" && maskValue !== "no") {
    throw new Error(`--mask-issue-refs must be "yes" or "no". ${USAGE}`);
  }
  return {
    repo,
    reportFile,
    check: checkValue,
    reportedAt,
    reportedTag: values.get("reported-tag") ?? null,
    maskIssueRefs: maskValue === "yes",
  };
}

function describeEvidence(result: ClaimCheckResult): string {
  switch (result.kind) {
    case "found":
      return result.locations
        .map((location) => {
          const position =
            location.line === null ? location.path : `${location.path}:${location.line}`;
          return location.role === undefined ? position : `${position} (${location.role})`;
        })
        .join(", ");
    case "not_found":
      return `searched for ${result.ref}, nothing found`;
    case "unsupported":
      return "no check for this claim yet";
    case "error":
      return `check failed: ${result.message}`;
  }
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  verified: "Verified",
  failed: "Failed",
  unverified: "Unverified",
};

function buildFixPrompt(report: string, candidates: ReadonlyArray<FoundFixCandidate>): string {
  const parts = [
    "Bug report:",
    asUntrustedData("bug report", report),
    "Fix candidates (choose at most one commit SHA, or null):",
  ];
  for (const candidate of candidates) {
    parts.push(`Commit ${candidate.sha} (${candidate.date.slice(0, 10)}): ${candidate.subject}`);
    // Commit messages are text from repository history, so they get the same
    // untrusted-data boundary as the report.
    parts.push(asUntrustedData("commit message", candidate.message));
    parts.push(`Changed files: ${candidate.filesChanged.join(", ")}`);
    parts.push(
      candidate.releaseTag === null
        ? "Not released before the report instant."
        : `Released in: ${candidate.releaseTag}`,
    );
  }
  return parts.join("\n");
}

export interface ReportedTagResolution {
  readonly tag: string;
  /** Which source the tag came from, printed for the user. */
  readonly source: string;
}

/**
 * Resolves the reported tag: the --reported-tag value when given (it must
 * resolve to an existing tag), otherwise the report's first version claim.
 * Throws with a clear message when neither resolves. Pure apart from the
 * injected repository search.
 */
export async function resolveReportedTag(
  search: RepoSearch,
  reportedTag: string | null,
  kept: ReadonlyArray<Claim>,
): Promise<ReportedTagResolution> {
  if (reportedTag !== null) {
    const resolved = await search.resolveVersion(reportedTag);
    if (resolved === null) {
      throw new Error(`The reported tag ${reportedTag} does not exist in the repository.`);
    }
    return { tag: resolved.tag, source: `from --reported-tag ${reportedTag}` };
  }
  const versionClaim = kept.find((claim) => claim.kind === "version");
  if (versionClaim === undefined) {
    throw new Error(
      "No version claim in the report; the fixed check needs the reported version. " +
        "Pass --reported-tag to name the tag directly.",
    );
  }
  const resolved = await search.resolveVersion(versionClaim.value);
  if (resolved === null) {
    throw new Error(
      `The version claim ${versionClaim.value} did not resolve to a tag in this repository. ` +
        "Pass --reported-tag to name the tag directly.",
    );
  }
  return { tag: resolved.tag, source: `from version claim ${versionClaim.value}` };
}

/**
 * True when the fixed check runs from --reported-tag and claim extraction is
 * skipped entirely: the tag is given, so the report's version claim is not
 * needed to pick the search window. Pure.
 */
export function shouldSkipClaimExtraction(options: SmokeOptions): boolean {
  return options.check === "fixed" && options.reportedTag !== null;
}

/**
 * The lines the fixed check prints for every model decision: the proposal
 * itself and the quote-match diagnostics, so a wording mismatch can be seen
 * instead of only the status word. Diagnostics are unavailable when a quote
 * is missing. Pure.
 */
export function fixDecisionLines(proposal: FixProposal): string[] {
  const lines = [
    `proposal commit: ${proposal.commit ?? "null"}`,
    `proposal quoteReport: ${proposal.quoteReport ?? "null"}`,
    `proposal quoteCommit: ${proposal.quoteCommit ?? "null"}`,
    `proposal reason: ${proposal.reason}`,
  ];
  if (proposal.quoteReport === null || proposal.quoteCommit === null) {
    lines.push("match diagnostics: unavailable, a quote is missing");
    return lines;
  }
  const diagnostics = quoteMatchDiagnostics(proposal.quoteReport, proposal.quoteCommit);
  lines.push(
    `match diagnostics: longest common token run ${diagnostics.longestCommonRun}, ` +
      `Jaccard ${diagnostics.jaccard.toFixed(2)}, shared tokens: ` +
      (diagnostics.sharedTokens.length === 0 ? "none" : diagnostics.sharedTokens.join(", ")),
  );
  return lines;
}

/**
 * The already-fixed check: resolve the reported version (from the report's
 * version claim, or from --reported-tag when given), find candidate fix
 * commits between that tag and the report instant, ask the model which commit
 * fixed the bug, and verify the proposal. Prints the candidates and the
 * result. Returns the process exit code. Paths and symbols may both be empty
 * (for example when claim extraction was skipped): the search then relies on
 * the small-window rule or the message ranker alone.
 */
async function fixedCheck(
  options: SmokeOptions,
  report: string,
  kept: ReadonlyArray<Claim>,
  client: FireworksClient,
  claimsModel: { readonly model: string; readonly costUsd: number | null } | null,
): Promise<number> {
  const search = createRepoSearch({ repoDir: options.repo });
  let resolvedTag: string;
  let tagSource: string;
  try {
    const resolution = await resolveReportedTag(search, options.reportedTag, kept);
    resolvedTag = resolution.tag;
    tagSource = resolution.source;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const paths = kept
    .filter((claim) => claim.kind === "file")
    .map((claim) => normalizePath(claim.value).path)
    .filter((path) => path !== "");
  const symbols = kept
    .filter((claim) => claim.kind === "symbol")
    .map((claim) => normalizeSymbol(claim.value).qualified)
    .filter((symbol) => symbol !== "");

  let candidates: FoundFixCandidate[];
  try {
    candidates = await findFixCandidates({
      repoDir: options.repo,
      reportedTag: resolvedTag,
      reportedAt: options.reportedAt,
      reportText: report,
      paths,
      symbols,
      maskIssueRefs: options.maskIssueRefs,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  console.log(`reported tag: ${resolvedTag} (${tagSource})`);
  console.log(
    `searching ${paths.length} paths and ${symbols.length} symbols, ` +
      `commits before ${options.reportedAt}`,
  );
  if (candidates.length === 0) {
    console.log("fix candidates: none between the reported tag and the report instant.");
    if (claimsModel !== null) {
      console.log(`model: ${claimsModel.model}`);
      console.log(`costUsd: ${claimsModel.costUsd}`);
    }
    return 0;
  }
  console.log(`fix candidates (${candidates.length}):`);
  for (const candidate of candidates) {
    console.log(
      `  ${candidate.sha.slice(0, 10)} ${candidate.date.slice(0, 10)} ${candidate.subject}`,
    );
    console.log(`    files: ${candidate.filesChanged.join(", ")}`);
    console.log(
      candidate.releaseTag === null
        ? "    release: none before the report instant"
        : `    release: ${candidate.releaseTag}`,
    );
  }

  const fixExtraction = await client.completeJson({
    system: FIXED_SYSTEM_PROMPT,
    user: buildFixPrompt(report, candidates),
    schemaName: "fix-proposal",
    jsonSchema: fixProposalJsonSchema,
    zodSchema: fixProposalSchema,
    maxTokens: FIX_MAX_TOKENS,
  });
  if (!fixExtraction.ok) {
    console.error(`Fix decision failed (${fixExtraction.kind}): ${fixExtraction.message}`);
    return 1;
  }
  for (const line of fixDecisionLines(fixExtraction.data)) {
    console.log(line);
  }
  const verification = verifyFixProposal({
    proposal: fixExtraction.data,
    reportText: report,
    candidates,
  });
  const label = STATUS_LABELS[verification.status] ?? verification.status;
  if (verification.status === "verified") {
    console.log(`${label} | ${verification.label} | ${verification.reason}`);
  } else {
    console.log(`${label} | ${verification.reason}`);
  }
  console.log(`model: ${fixExtraction.model}`);
  console.log(`costUsd: ${fixExtraction.usage.costUsd}`);
  return 0;
}

/**
 * Manual smoke test for the claim pipelines. With --check claims (the default)
 * it extracts claims with the Fireworks client and verifies them against git
 * objects, printing one line per claim. With --check fixed it resolves the
 * reported version, finds fix candidates, asks the model and verifies the
 * already-fixed proposal. Not run in CI. Requires FIREWORKS_API_KEY; the key
 * is never printed.
 */
async function main(argv: ReadonlyArray<string>): Promise<number> {
  let options: SmokeOptions;
  try {
    options = parseSmokeArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const apiKey = process.env.FIREWORKS_API_KEY;
  if (apiKey === undefined || apiKey === "") {
    console.error(
      "FIREWORKS_API_KEY is not set. Export it, for example: export FIREWORKS_API_KEY=fw_your_key, " +
        "then run the command again.",
    );
    return 1;
  }
  let report: string;
  try {
    report = await readFile(options.reportFile, "utf8");
  } catch (error) {
    console.error(
      `Could not read the report file ${options.reportFile}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return 1;
  }

  const client = createFireworksClient({ apiKey });
  let kept: ReadonlyArray<Claim> = [];
  let extractionSummary: { readonly model: string; readonly costUsd: number | null } | null = null;
  if (shouldSkipClaimExtraction(options)) {
    console.log("claims: skipped (reported tag given)");
  } else {
    const extraction = await client.completeJson({
      system: CLAIMS_SYSTEM_PROMPT,
      user: asUntrustedData("bug report", report),
      schemaName: "claims",
      jsonSchema: claimsJsonSchema,
      zodSchema: claimsOutputSchema,
      maxTokens: 2000,
    });
    if (!extraction.ok) {
      if (extraction.kind === "truncated") {
        console.error(
          `Claim extraction failed (truncated): ${extraction.message} ` +
            `Completion tokens: ${extraction.usage?.completionTokens ?? "unknown"}.`,
        );
      } else {
        console.error(`Claim extraction failed (${extraction.kind}): ${extraction.message}`);
      }
      return 1;
    }
    const extracted: ClaimsOutput = extraction.data;
    const filtered = filterGroundedClaims(report, extracted.claims);
    if (filtered.dropped.length > 0) {
      console.log(`Dropped ${filtered.dropped.length} ungrounded or duplicate claims.`);
    }
    kept = filtered.kept;
    extractionSummary = { model: extraction.model, costUsd: extraction.usage.costUsd };
  }

  if (options.check === "fixed") {
    return fixedCheck(options, report, kept, client, extractionSummary);
  }

  if (extractionSummary === null) {
    console.error("Claim extraction did not run; this is a SignalKiln bug.");
    return 1;
  }
  const search = createRepoSearch({ repoDir: options.repo });
  const verification = await search.verifyClaims(kept);
  console.log(`ref: ${verification.ref} (${verification.refReason})`);
  for (const entry of verification.claims) {
    const label = STATUS_LABELS[entry.status] ?? entry.status;
    console.log(
      `${label} | ${entry.claim.kind} | ${entry.claim.value} | ref ${entry.ref} | ${describeEvidence(
        entry.result,
      )}`,
    );
  }
  console.log(`model: ${extractionSummary.model}`);
  console.log(`costUsd: ${extractionSummary.costUsd}`);
  return 0;
}

// Only execute when run directly, not when imported by a test.
const invokedScript = process.argv[1];
if (invokedScript !== undefined && import.meta.url === pathToFileURL(invokedScript).href) {
  process.exitCode = await main(process.argv.slice(2));
}
