import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  buildEvidenceCard,
  type ClaimsCheckInput,
  type DuplicateCheckInput,
  type FixedCheckInput,
} from "@signalkiln/core/card";
import { renderCardMarkdown } from "@signalkiln/core/cardMarkdown";
import type { Claim } from "@signalkiln/core/claims";
import {
  CLAIMS_SYSTEM_PROMPT,
  type ClaimsOutput,
  claimsJsonSchema,
  claimsOutputSchema,
  filterGroundedClaims,
} from "@signalkiln/core/claims";
import {
  createBm25Index,
  createQuoteShare,
  DUPLICATE_SYSTEM_PROMPT,
  type DuplicateIssueText,
  duplicateProposalJsonSchema,
  duplicateProposalSchema,
  verifyDuplicateProposal,
} from "@signalkiln/core/dupes";
import {
  FIXED_SYSTEM_PROMPT,
  fixProposalJsonSchema,
  fixProposalSchema,
  verifyFixProposal,
} from "@signalkiln/core/fixed";
import {
  asUntrustedData,
  createLlmClient,
  type LlmClient,
  type LlmConfig,
  resolveLlmConfig,
} from "@signalkiln/llm";
import { type IssueRecord, issueRecordSchema } from "@signalkiln/replay";
import { resolveReportedTag } from "./claimsSmoke.ts";
import {
  buildFixPrompt,
  type FoundFixCandidate,
  findFixCandidates,
  maskIssueRefs,
} from "./fixSearch.ts";
import { createRepoSearch } from "./repoSearch.ts";

const execFileAsync = promisify(execFile);

const USAGE =
  "Usage: pnpm --filter @signalkiln/action card-smoke -- --repo <dir> --report-file <file> " +
  "--item-number <n> --item-kind issue|pr [--reported-at YYYY-MM-DDTHH:MM:SSZ] " +
  "[--reported-tag <tag>] [--corpus <jsonl of earlier issues>] [--mask-issue-refs yes|no]";

const ISO_UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CLAIMS_MAX_TOKENS = 2000;
const FIX_MAX_TOKENS = 1000;
const DUPLICATE_MAX_TOKENS = 4000;
const DUPLICATE_K = 10;
const BODY_CHARACTER_LIMIT = 4000;

interface CardSmokeOptions {
  readonly repo: string;
  readonly reportFile: string;
  /** The item number the card is about. */
  readonly itemNumber: number;
  readonly itemKind: "issue" | "pr";
  readonly reportedAt: string;
  readonly reportedTag: string | null;
  readonly corpus: string | null;
  readonly maskIssueRefs: boolean;
}

export function parseCardSmokeArgs(argv: ReadonlyArray<string>): CardSmokeOptions {
  const values = new Map<string, string>();
  const knownOptions = new Set([
    "repo",
    "report-file",
    "item-number",
    "item-kind",
    "reported-at",
    "reported-tag",
    "corpus",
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
  const itemNumberValue = values.get("item-number");
  const itemKind = values.get("item-kind");
  if (
    repo === undefined ||
    reportFile === undefined ||
    itemNumberValue === undefined ||
    itemKind === undefined
  ) {
    throw new Error(
      `The options --repo, --report-file, --item-number and --item-kind are all required. ${USAGE}`,
    );
  }
  const itemNumber = Number.parseInt(itemNumberValue, 10);
  if (!Number.isInteger(itemNumber) || itemNumber < 1) {
    throw new Error(`--item-number must be a positive integer. ${USAGE}`);
  }
  if (itemKind !== "issue" && itemKind !== "pr") {
    throw new Error(`--item-kind must be "issue" or "pr". ${USAGE}`);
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
    itemNumber,
    itemKind,
    reportedAt,
    reportedTag: values.get("reported-tag") ?? null,
    corpus: values.get("corpus") ?? null,
    maskIssueRefs: maskValue === "yes",
  };
}

function truncate(text: string): string {
  return text.slice(0, BODY_CHARACTER_LIMIT);
}

/**
 * The duplicate-check prompt, mirroring the replay eval: the report and each
 * candidate in untrusted-data blocks. Pure.
 */
function buildDuplicatePrompt(
  reportText: string,
  itemNumber: number,
  candidates: ReadonlyArray<DuplicateIssueText>,
): string {
  const parts = [
    `New issue #${itemNumber}:`,
    asUntrustedData("new bug report", reportText),
    "Candidates (choose at most one issue number, or null):",
  ];
  for (const candidate of candidates) {
    parts.push(`Issue #${candidate.number}:`);
    parts.push(
      asUntrustedData("candidate issue", `${candidate.title}\n${truncate(candidate.body)}`),
    );
  }
  return parts.join("\n");
}

async function readCorpus(corpusFile: string): Promise<IssueRecord[]> {
  let content: string;
  try {
    content = await readFile(corpusFile, "utf8");
  } catch (error) {
    throw new Error(
      `Could not read the corpus file ${corpusFile}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const records: IssueRecord[] = [];
  const lines = content.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line.trim() === "") {
      continue;
    }
    const parsed = issueRecordSchema.safeParse(JSON.parse(line));
    if (!parsed.success) {
      throw new Error(
        `Could not parse ${corpusFile} line ${index + 1}: ${parsed.error.message}. ` +
          "The file must be a SignalKiln replay export.",
      );
    }
    records.push(parsed.data);
  }
  return records;
}

/**
 * The repository's web URL from its origin remote, so evidence can link into
 * it. Empty when there is no origin or it cannot be turned into an https URL.
 * Never throws: a missing remote just means the card renders without links.
 */
async function repoUrlOf(repoDir: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], {
      cwd: repoDir,
    });
    const remote = stdout.trim();
    const sshMatch = /^git@([^:]+):(.+?)(?:\.git)?$/.exec(remote);
    if (sshMatch !== null && sshMatch[1] !== undefined && sshMatch[2] !== undefined) {
      return `https://${sshMatch[1]}/${sshMatch[2]}`;
    }
    if (remote.startsWith("https://")) {
      return remote.replace(/\.git$/, "");
    }
    return "";
  } catch {
    return "";
  }
}

interface ExtractionSummary {
  readonly servedModel: string | null;
  readonly costUsd: number | null;
}

function extractionSummary(extraction: {
  readonly model?: string | undefined;
  readonly usage?: { readonly costUsd: number | null } | undefined;
}): ExtractionSummary {
  return { servedModel: extraction.model ?? null, costUsd: extraction.usage?.costUsd ?? null };
}

async function runClaimsCheck(
  options: CardSmokeOptions,
  client: LlmClient,
  report: string,
): Promise<{ input: ClaimsCheckInput; kept: ReadonlyArray<Claim> }> {
  const search = createRepoSearch({ repoDir: options.repo });
  const extraction = await client.completeJson({
    system: CLAIMS_SYSTEM_PROMPT,
    user: asUntrustedData("bug report", report),
    schemaName: "claims",
    jsonSchema: claimsJsonSchema,
    zodSchema: claimsOutputSchema,
    maxTokens: CLAIMS_MAX_TOKENS,
  });
  if (!extraction.ok) {
    return {
      input: {
        ran: false,
        reason: `Claim extraction failed (${extraction.kind}): ${extraction.message}`,
        ref: null,
        claims: [],
        ...extractionSummary(extraction),
      },
      kept: [],
    };
  }
  const extracted: ClaimsOutput = extraction.data;
  const filtered = filterGroundedClaims(report, extracted.claims);
  try {
    const verification = await search.verifyClaims(filtered.kept);
    return {
      input: {
        ran: true,
        reason: null,
        ref: verification.ref,
        claims: verification.claims.map((entry) => ({
          kind: entry.claim.kind,
          value: entry.claim.value,
          status: entry.status,
          reason: entry.reason,
          // An unsupported result means no checker exists for this claim yet.
          checkable: entry.result.kind !== "unsupported",
          path: entry.result.kind === "found" ? (entry.result.locations.at(0)?.path ?? null) : null,
          line: entry.result.kind === "found" ? (entry.result.locations.at(0)?.line ?? null) : null,
        })),
        servedModel: extraction.model,
        costUsd: extraction.usage.costUsd,
      },
      kept: filtered.kept,
    };
  } catch (error) {
    return {
      input: {
        ran: false,
        reason: `The claim check could not run: ${
          error instanceof Error ? error.message : String(error)
        }`,
        ref: null,
        claims: [],
        servedModel: extraction.model,
        costUsd: extraction.usage.costUsd,
      },
      kept: filtered.kept,
    };
  }
}

async function runFixedCheck(
  options: CardSmokeOptions,
  client: LlmClient,
  report: string,
  kept: ReadonlyArray<Claim>,
): Promise<FixedCheckInput> {
  const search = createRepoSearch({ repoDir: options.repo });
  let reportedTag: string;
  try {
    reportedTag = (await resolveReportedTag(search, options.reportedTag, kept)).tag;
  } catch (error) {
    return {
      ran: false,
      reason: error instanceof Error ? error.message : String(error),
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
    };
  }
  const reportText = options.maskIssueRefs ? maskIssueRefs(report) : report;
  let candidates: FoundFixCandidate[];
  try {
    candidates = await findFixCandidates({
      repoDir: options.repo,
      reportedTag,
      reportedAt: options.reportedAt,
      reportText,
      paths: [],
      symbols: [],
      maskIssueRefs: options.maskIssueRefs,
    });
  } catch (error) {
    return {
      ran: false,
      reason: `The fix search could not run: ${
        error instanceof Error ? error.message : String(error)
      }`,
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
    };
  }
  if (candidates.length === 0) {
    return {
      ran: true,
      reason: "No fix candidates between the reported tag and the report instant.",
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
    };
  }
  const extraction = await client.completeJson({
    system: FIXED_SYSTEM_PROMPT,
    user: buildFixPrompt(reportText, candidates),
    schemaName: "fix-proposal",
    jsonSchema: fixProposalJsonSchema,
    zodSchema: fixProposalSchema,
    maxTokens: FIX_MAX_TOKENS,
  });
  if (!extraction.ok) {
    return {
      ran: false,
      reason: `The fix decision failed (${extraction.kind}): ${extraction.message}`,
      verified: false,
      commit: null,
      releaseTag: null,
      ...extractionSummary(extraction),
    };
  }
  const verification = verifyFixProposal({
    proposal: extraction.data,
    reportText,
    candidates,
  });
  if (verification.status !== "verified") {
    return {
      ran: true,
      reason: verification.reason,
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: extraction.model,
      costUsd: extraction.usage.costUsd,
    };
  }
  const commit = extraction.data.commit ?? "";
  const releaseTag = candidates.find((candidate) => candidate.sha === commit)?.releaseTag ?? null;
  return {
    ran: true,
    reason: null,
    verified: true,
    commit,
    releaseTag,
    servedModel: extraction.model,
    costUsd: extraction.usage.costUsd,
  };
}

async function runDuplicateCheck(
  options: CardSmokeOptions,
  client: LlmClient,
  report: string,
): Promise<DuplicateCheckInput> {
  if (options.corpus === null) {
    return {
      ran: false,
      reason: "no corpus",
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    };
  }
  let records: IssueRecord[];
  try {
    records = await readCorpus(options.corpus);
  } catch (error) {
    return {
      ran: false,
      reason: error instanceof Error ? error.message : String(error),
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    };
  }
  const documents = records.map((record) => ({
    number: record.number,
    createdAt: record.createdAt,
    title: record.title,
    body: record.body ?? "",
  }));
  const documentByNumber = new Map(documents.map((doc) => [doc.number, doc] as const));
  const reportText = options.maskIssueRefs ? maskIssueRefs(report) : report;
  const retrieved = createBm25Index(documents).search(reportText, {
    before: options.reportedAt,
    k: DUPLICATE_K,
  });
  const candidates: DuplicateIssueText[] = [];
  for (const doc of retrieved) {
    const full = documentByNumber.get(doc.number);
    if (full !== undefined) {
      candidates.push({ number: full.number, title: full.title, body: full.body });
    }
  }
  if (candidates.length === 0) {
    return {
      ran: true,
      reason: "No earlier issue matched the report.",
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    };
  }
  const extraction = await client.completeJson({
    system: DUPLICATE_SYSTEM_PROMPT,
    user: buildDuplicatePrompt(reportText, options.itemNumber, candidates),
    schemaName: "duplicate-proposal",
    jsonSchema: duplicateProposalJsonSchema,
    zodSchema: duplicateProposalSchema,
    maxTokens: DUPLICATE_MAX_TOKENS,
  });
  if (!extraction.ok) {
    return {
      ran: false,
      reason: `The duplicate decision failed (${extraction.kind}): ${extraction.message}`,
      verified: false,
      duplicateOf: null,
      ...extractionSummary(extraction),
    };
  }
  const verification = verifyDuplicateProposal({
    proposal: extraction.data,
    newDoc: { number: options.itemNumber, title: "", body: reportText },
    candidates,
    corpusQuoteShare: createQuoteShare(documents),
  });
  if (verification.status !== "verified") {
    return {
      ran: true,
      reason: verification.reason,
      verified: false,
      duplicateOf: null,
      servedModel: extraction.model,
      costUsd: extraction.usage.costUsd,
    };
  }
  return {
    ran: true,
    reason: null,
    verified: true,
    duplicateOf: extraction.data.duplicateOf,
    servedModel: extraction.model,
    costUsd: extraction.usage.costUsd,
  };
}

/**
 * Manual smoke test for the Evidence Card: runs the claim check, the
 * already-fixed check and the duplicate check on a report file against a local
 * repository, builds the card and prints its JSON and its rendered markdown.
 * Not run in CI, and it never posts to GitHub. The provider is configured
 * with the SIGNALKILN_LLM_* variables (FIREWORKS_API_KEY falls back to the
 * Fireworks default); the key is never printed.
 */
async function main(argv: ReadonlyArray<string>): Promise<number> {
  let options: CardSmokeOptions;
  try {
    options = parseCardSmokeArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  let llmConfig: LlmConfig;
  try {
    llmConfig = resolveLlmConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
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
  const client = createLlmClient(llmConfig);

  const claims = await runClaimsCheck(options, client, report);
  const fixed = await runFixedCheck(options, client, report, claims.kept);
  const duplicate = await runDuplicateCheck(options, client, report);

  const card = buildEvidenceCard({
    item: { number: options.itemNumber, kind: options.itemKind },
    claims: claims.input,
    fixed,
    duplicate,
  });
  const repoUrl = await repoUrlOf(options.repo);
  const ref = claims.input.ref ?? options.reportedTag ?? "HEAD";

  console.log("card json:");
  console.log(JSON.stringify(card, null, 2));
  console.log("card markdown:");
  console.log(renderCardMarkdown(card, { repoUrl, ref }));
  return 0;
}

// Only execute when run directly, not when imported by a test.
const invokedScript = process.argv[1];
if (invokedScript !== undefined && import.meta.url === pathToFileURL(invokedScript).href) {
  process.exitCode = await main(process.argv.slice(2));
}
