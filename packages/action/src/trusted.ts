import { execFile } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import * as core from "@actions/core";
import * as github from "@actions/github";
import type { CheckStatus } from "@signalkiln/core";
import {
  buildEvidenceCard,
  type ClaimsCheckInput,
  type DuplicateCheckInput,
  decideLabels,
  type FixedCheckInput,
  type LabelCheckResult,
} from "@signalkiln/core/card";
import { renderLabelsLine, renderModelAndCost } from "@signalkiln/core/cardMarkdown";
import {
  buildEvidenceCardRecord,
  type CardRecordCheck,
  cardRecordFromComment,
  type EvidenceCardRecord,
  renderCardComment,
  renderCardRecordComment,
} from "@signalkiln/core/cardRecord";
import {
  CLAIMS_SYSTEM_PROMPT,
  type Claim,
  type ClaimsOutput,
  claimsJsonSchema,
  claimsOutputSchema,
  compactReport,
  filterGroundedClaims,
  normalizePath,
  normalizeSymbol,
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
import { sharedFixContentWords, verifyFixProposal } from "@signalkiln/core/fixed";
import {
  extractReportedInput,
  REPORTED_INPUT_MAX_CHARACTERS,
  type ReportedInput,
} from "@signalkiln/core/reportedInput";
import type { ReportTagResolution } from "@signalkiln/core/reportTags";
import { resolveFallbackReportedTag } from "@signalkiln/core/reportTags";
import {
  asUntrustedData,
  createLlmClient,
  type LlmClient,
  resolveLlmConfig,
} from "@signalkiln/llm";
import { decideFix } from "./fixRequest.ts";
import {
  buildFixPrompt,
  type FoundFixCandidate,
  findFixCandidates,
  maskIssueRefs,
} from "./fixSearch.ts";
import {
  findCardComment,
  type GitHubIssueClient,
  replaceCardRow,
  syncLabels,
  upsertCard,
} from "./github/card.ts";
import {
  buildIntegrityEvidenceCard,
  type IntegrityCardInput,
  type IntegrityReportClient,
  type IntegrityWorkflowRun,
  resolveIntegrityReport,
} from "./integrityReport.ts";
import {
  ACTION_MODE_MAX_BYTES,
  modeSchema,
  parseJsonArtifact,
  type ReproLaneResult,
  type ReproPlan,
  reproPlanSchema,
  reproResultSchema,
} from "./modes.ts";
import { createRepoSearch, type RepoSearch } from "./repoSearch.ts";
import { generateReproScript, MAX_REPRO_SCRIPT_ATTEMPTS } from "./reproRequest.ts";

export interface TrustedIssueRecord {
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly created_at: string;
  readonly pull_request?: unknown;
  readonly user?: { readonly type?: string; readonly login?: string } | null;
}

export interface TrustedRunInput {
  readonly repository: string;
  readonly issueNumber: number;
  readonly botLogin?: string | undefined;
  readonly title?: string | undefined;
  readonly body?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly bot?: boolean | undefined;
  readonly isPullRequest?: boolean | undefined;
  readonly defaultBranch?: string | undefined;
  readonly repoUrl?: string | undefined;
  readonly repoDir?: string | undefined;
  readonly githubClient?: GitHubIssueClient | undefined;
  readonly llmClient?: LlmClient | undefined;
}

export interface TrustedRunResult {
  readonly status: CheckStatus;
  readonly summary: string;
  readonly reproPlanned: boolean;
}

interface IssueListClient {
  readonly issues: {
    listForRepo(params: {
      readonly owner: string;
      readonly repo: string;
      readonly state: "all";
      readonly sort: "created";
      readonly direction: "asc";
      readonly per_page: number;
      readonly page: number;
    }): Promise<{ readonly data: ReadonlyArray<TrustedIssueRecord> }>;
  };
}

const CLAIMS_MAX_TOKENS = 2000;
const DUPLICATE_MAX_TOKENS = 4000;
const DUPLICATE_CANDIDATES = 10;
const MAX_MODEL_CALLS = 4;

export function createModelBudget(maxCalls: number = MAX_MODEL_CALLS): {
  readonly take: () => boolean;
  readonly calls: () => number;
  readonly remaining: () => number;
} {
  let calls = 0;
  return {
    take: (): boolean => {
      if (calls >= maxCalls) {
        return false;
      }
      calls += 1;
      return true;
    },
    calls: (): number => calls,
    remaining: (): number => Math.max(0, maxCalls - calls),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function isPythonProject(repoDir: string): Promise<boolean> {
  for (const marker of [
    "pyproject.toml",
    "setup.py",
    "setup.cfg",
    "requirements.txt",
    "Pipfile",
    "tox.ini",
  ]) {
    try {
      await access(join(repoDir, marker));
      return true;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        continue;
      }
      throw error;
    }
  }
  const trackedFiles = await promisify(execFile)("git", ["ls-files", "--", "*.py"], {
    cwd: repoDir,
    timeout: 30_000,
  });
  return trackedFiles.stdout.trim() !== "";
}

function isBot(issue: TrustedIssueRecord | undefined): boolean {
  if (issue?.user?.type === "Bot") {
    return true;
  }
  return issue?.user?.login?.endsWith("[bot]") === true;
}

/**
 * The card note for a reported code block over the cap: no verbatim
 * requirement is enforced, and the card says so.
 */
export function reportedInputNoteOf(reportedInput: ReportedInput): string | null {
  if (reportedInput.kind !== "too_long") {
    return null;
  }
  return (
    `the reported code block is ${reportedInput.characters} characters, over the ` +
    `${REPORTED_INPUT_MAX_CHARACTERS} character cap, so embedding it verbatim was not required`
  );
}

function extractionSummary(extraction: {
  readonly model?: string | undefined;
  readonly usage?: { readonly costUsd: number | null } | undefined;
}): { readonly servedModel: string | null; readonly costUsd: number | null } {
  return { servedModel: extraction.model ?? null, costUsd: extraction.usage?.costUsd ?? null };
}

async function runClaimsCheck(
  client: LlmClient,
  compactedReport: string,
  fullReport: string,
  repoDir: string,
  budget: { readonly remaining: () => number; readonly take: () => boolean },
): Promise<{ readonly input: ClaimsCheckInput; readonly kept: ReadonlyArray<Claim> }> {
  if (!budget.take()) {
    return {
      input: {
        ran: false,
        reason: "budget reached",
        ref: null,
        claims: [],
        servedModel: null,
        costUsd: null,
      },
      kept: [],
    };
  }
  const firstExtraction = await client.completeJson({
    system: CLAIMS_SYSTEM_PROMPT,
    user: asUntrustedData("bug report", compactedReport),
    schemaName: "claims",
    jsonSchema: claimsJsonSchema,
    zodSchema: claimsOutputSchema,
    maxTokens: CLAIMS_MAX_TOKENS,
  });
  let extraction = firstExtraction;
  if (!firstExtraction.ok && firstExtraction.kind === "truncated") {
    const reducedReport = compactReport(compactedReport).slice(0, 3000);
    extraction = await client.completeJson({
      system: CLAIMS_SYSTEM_PROMPT,
      user: asUntrustedData("bug report", reducedReport),
      schemaName: "claims",
      jsonSchema: claimsJsonSchema,
      zodSchema: claimsOutputSchema,
      maxTokens: CLAIMS_MAX_TOKENS,
    });
  }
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
  const filtered = filterGroundedClaims(fullReport, (extraction.data as ClaimsOutput).claims);
  try {
    const verification = await createRepoSearch({ repoDir }).verifyClaims(filtered.kept);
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
        reason: `The claim check could not run: ${messageOf(error)}`,
        ref: null,
        claims: [],
        servedModel: extraction.model,
        costUsd: extraction.usage.costUsd,
      },
      kept: filtered.kept,
    };
  }
}

export async function resolveTrustedReportedTag(
  search: RepoSearch,
  report: string,
  reportedAt: string,
  kept: ReadonlyArray<Claim>,
): Promise<ReportTagResolution | null> {
  const versionClaim = kept.find((claim) => claim.kind === "version");
  if (versionClaim !== undefined) {
    const resolved = await search.resolveVersion(versionClaim.value);
    if (resolved !== null) {
      return {
        tag: resolved.tag,
        source: `version ${resolved.tag} from the report's claims`,
        assumed: false,
        kind: "claim",
      };
    }
  }
  const tags = await search.listTagDetails();
  return resolveFallbackReportedTag(report, tags, reportedAt);
}

async function runFixedCheck(
  client: LlmClient,
  report: string,
  reportedAt: string,
  kept: ReadonlyArray<Claim>,
  repoDir: string,
  budget: { readonly take: () => boolean },
): Promise<FixedCheckInput & { readonly reportedTag: string | null }> {
  const search = createRepoSearch({ repoDir });
  let searchedCommits: number | null = null;
  let sentCandidates: number | null = null;
  let resolution: ReportTagResolution | null;
  try {
    resolution = await resolveTrustedReportedTag(search, report, reportedAt, kept);
  } catch (error) {
    return {
      ran: false,
      reason: `The reported tag could not be resolved: ${messageOf(error)}`,
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
      reportedTag: null,
    };
  }
  if (resolution === null) {
    return {
      ran: false,
      reason: "No existing release tag was created before the report time.",
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
      reportedTag: null,
    };
  }
  const resolvedTag = resolution.tag;
  const fallbackEvidence = resolution.source;
  const reportedTagSource = resolution.source;
  const reportedTagAssumed = resolution.assumed;
  let candidates: FoundFixCandidate[];
  try {
    candidates = await findFixCandidates({
      repoDir,
      reportedTag: resolvedTag,
      reportedAt,
      reportText: maskIssueRefs(report),
      paths: kept
        .filter((claim) => claim.kind === "file")
        .map((claim) => normalizePath(claim.value).path),
      symbols: kept
        .filter((claim) => claim.kind === "symbol")
        .map((claim) => normalizeSymbol(claim.value).qualified),
      maskIssueRefs: true,
      onStats: (stats) => {
        searchedCommits = stats.searchedCommits;
        sentCandidates = stats.sentCandidates;
      },
    });
  } catch (error) {
    return {
      ran: false,
      reason: `The fix search could not run: ${messageOf(error)}`,
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
      reportedTag: resolvedTag,
      reportedTagSource,
      reportedTagAssumed,
      searchedCommits,
      sentCandidates,
    };
  }
  if (candidates.length === 0) {
    return {
      ran: true,
      reason:
        fallbackEvidence === null
          ? "No fix candidates were found between the reported tag and the report instant."
          : `${fallbackEvidence}. No fix candidates were found between the reported tag and the report instant.`,
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
      reportedTag: resolvedTag,
      reportedTagSource,
      reportedTagAssumed,
      searchedCommits,
      sentCandidates,
    };
  }
  if (!budget.take()) {
    return {
      ran: false,
      reason: "budget reached",
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
      reportedTag: resolvedTag,
      reportedTagAssumed,
    };
  }
  const decision = await decideFix(client, buildFixPrompt(maskIssueRefs(report), candidates));
  if (!decision.ok) {
    const attemptWord = decision.attemptsUsed === 1 ? "attempt" : "attempts";
    return {
      ran: false,
      reason: `The fix decision failed after ${decision.attemptsUsed} ${attemptWord}: ${decision.reason}`,
      verified: false,
      commit: null,
      releaseTag: null,
      attemptsUsed: decision.attemptsUsed,
      servedModel: decision.servedModel,
      costUsd: decision.costUsd,
      reportedTag: resolvedTag,
      reportedTagSource,
      reportedTagAssumed,
      searchedCommits,
      sentCandidates,
    };
  }
  const verification = verifyFixProposal({
    proposal: decision.proposal,
    reportText: maskIssueRefs(report),
    candidates,
  });
  if (verification.status !== "verified") {
    const proposedCandidate =
      decision.proposal.commit === null
        ? null
        : candidates.find((candidate) => candidate.sha === decision.proposal.commit);
    const sharedWords =
      decision.proposal.quoteReport !== null && decision.proposal.quoteCommit !== null
        ? sharedFixContentWords(decision.proposal.quoteReport, decision.proposal.quoteCommit)
        : undefined;
    return {
      ran: true,
      reason: verification.reason,
      verified: false,
      commit: null,
      releaseTag: null,
      attemptsUsed: decision.attemptsUsed,
      servedModel: decision.servedModel,
      costUsd: decision.costUsd,
      reportedTag: resolvedTag,
      reportedTagSource,
      reportedTagAssumed,
      searchedCommits,
      sentCandidates,
      proposalCommit: decision.proposal.commit,
      proposalSubject: proposedCandidate?.subject ?? null,
      proposalSharedWords: sharedWords,
    };
  }
  return {
    ran: true,
    reason: fallbackEvidence,
    verified: true,
    commit: decision.proposal.commit,
    releaseTag:
      candidates.find((candidate) => candidate.sha === decision.proposal.commit)?.releaseTag ??
      null,
    attemptsUsed: decision.attemptsUsed,
    servedModel: decision.servedModel,
    costUsd: decision.costUsd,
    reportedTag: resolvedTag,
    reportedTagSource,
    searchedCommits,
    sentCandidates,
  };
}

async function fetchDuplicateCorpus(
  client: IssueListClient,
  owner: string,
  repo: string,
  issueNumber: number,
  reportedAt: string,
): Promise<ReadonlyArray<DuplicateIssueText & { readonly createdAt: string }>> {
  const documents: Array<DuplicateIssueText & { readonly createdAt: string }> = [];
  for (let page = 1; page <= 3; page += 1) {
    const response = await client.issues.listForRepo({
      owner,
      repo,
      state: "all",
      sort: "created",
      direction: "asc",
      per_page: 100,
      page,
    });
    for (const issue of response.data) {
      if (issue.number === issueNumber || issue.pull_request !== undefined) {
        continue;
      }
      if (issue.created_at < reportedAt) {
        documents.push({
          number: issue.number,
          title: issue.title,
          body: issue.body ?? "",
          createdAt: issue.created_at,
        });
      }
    }
    if (response.data.length < 100 || documents.length >= 300) {
      break;
    }
  }
  return documents.slice(0, 300);
}

async function runDuplicateCheck(
  llmClient: LlmClient,
  githubClient: IssueListClient,
  owner: string,
  repo: string,
  issueNumber: number,
  report: string,
  reportedAt: string,
  budget: { readonly take: () => boolean },
): Promise<DuplicateCheckInput> {
  let corpus: ReadonlyArray<DuplicateIssueText & { readonly createdAt: string }>;
  try {
    corpus = await fetchDuplicateCorpus(githubClient, owner, repo, issueNumber, reportedAt);
  } catch (error) {
    return {
      ran: false,
      reason: `Could not retrieve the duplicate corpus: ${messageOf(error)}.`,
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    };
  }
  const bm25Documents = corpus.map((issue) => ({
    number: issue.number,
    createdAt: issue.createdAt,
    title: issue.title,
    body: issue.body,
  }));
  const candidates = createBm25Index(bm25Documents)
    .search(report, {
      before: reportedAt,
      k: DUPLICATE_CANDIDATES,
    })
    .map((document) => {
      const issue = corpus.find((item) => item.number === document.number);
      return issue === undefined
        ? null
        : { number: issue.number, title: issue.title, body: issue.body };
    })
    .filter((issue): issue is DuplicateIssueText => issue !== null);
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
  if (!budget.take()) {
    return {
      ran: false,
      reason: "budget reached",
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    };
  }
  const parts = [
    `New issue #${issueNumber}:`,
    asUntrustedData("new bug report", report),
    "Candidates (choose at most one issue number, or null):",
  ];
  for (const candidate of candidates) {
    parts.push(`Issue #${candidate.number}:`);
    parts.push(
      asUntrustedData("candidate issue", `${candidate.title}\n${candidate.body.slice(0, 4000)}`),
    );
  }
  const extraction = await llmClient.completeJson({
    system: DUPLICATE_SYSTEM_PROMPT,
    user: parts.join("\n"),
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
    newDoc: { number: issueNumber, title: "", body: report },
    candidates,
    corpusQuoteShare: createQuoteShare(corpus),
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

export async function run(input: TrustedRunInput): Promise<TrustedRunResult> {
  if (input.isPullRequest) {
    return {
      status: "unverified",
      summary: "Pull requests are handled by the untrusted lane only.",
      reproPlanned: false,
    };
  }
  if (input.bot) {
    return {
      status: "unverified",
      summary: "Issue opened by a bot; no card was posted.",
      reproPlanned: false,
    };
  }
  const [owner, repo] = input.repository.split("/", 2);
  if (owner === undefined || repo === undefined) {
    throw new Error(
      `Could not parse repository "${input.repository}". Use owner/repository and retry.`,
    );
  }
  if (input.githubClient === undefined) {
    throw new Error(
      "A GitHub client is required to post the Evidence Card. Configure github-token and retry.",
    );
  }
  const reportedAt = input.createdAt ?? new Date().toISOString();
  const title = input.title ?? "";
  const report = `${title}\n${input.body ?? ""}`;
  const compactedReport = compactReport(input.body ?? "", title);
  const reportedInput = extractReportedInput(input.body ?? "");
  const repoDir = input.repoDir ?? process.cwd();
  let llmClient: LlmClient;
  if (input.llmClient !== undefined) {
    llmClient = input.llmClient;
  } else {
    try {
      llmClient = createLlmClient(resolveLlmConfig(process.env));
    } catch (error) {
      throw new Error(`Could not configure the model provider: ${messageOf(error)}`);
    }
  }

  const budget = createModelBudget(MAX_MODEL_CALLS);
  let claims: { readonly input: ClaimsCheckInput; readonly kept: ReadonlyArray<Claim> };
  let fixed: FixedCheckInput & { readonly reportedTag: string | null };
  let duplicate: DuplicateCheckInput;
  try {
    claims = await runClaimsCheck(llmClient, compactedReport, report, repoDir, budget);
  } catch (error) {
    claims = {
      input: {
        ran: false,
        reason: `The claim check failed: ${messageOf(error)}`,
        ref: null,
        claims: [],
        servedModel: null,
        costUsd: null,
      },
      kept: [],
    };
  }
  try {
    fixed = await runFixedCheck(llmClient, report, reportedAt, claims.kept, repoDir, budget);
  } catch (error) {
    fixed = {
      ran: false,
      reason: `The already-fixed check failed: ${messageOf(error)}`,
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
      reportedTag: null,
    };
  }
  try {
    duplicate = await runDuplicateCheck(
      llmClient,
      input.githubClient as unknown as IssueListClient,
      owner,
      repo,
      input.issueNumber,
      report,
      reportedAt,
      budget,
    );
  } catch (error) {
    duplicate = {
      ran: false,
      reason: `The duplicate check failed: ${messageOf(error)}`,
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    };
  }

  let reproductionInput:
    | {
        readonly ran: boolean;
        readonly reason: string | null;
        readonly status: "verified" | "failed" | "unverified";
        readonly label: "verified-repro" | null;
        readonly planned?: boolean;
        readonly attemptsUsed?: number;
        readonly reportedTag?: string | null;
        readonly headSha?: string | null;
        readonly reportedLastLine?: string | null;
        readonly headLastLine?: string | null;
        readonly reportedInputNote?: string | null;
        readonly servedModel?: string | null;
        readonly costUsd?: number | null;
      }
    | undefined;
  if (fixed.reportedTag !== null) {
    reproductionInput = {
      ran: false,
      reason: "not attempted: reproduction planning has not completed",
      status: "unverified",
      label: null,
      planned: false,
      reportedTag: fixed.reportedTag,
      servedModel: null,
      costUsd: null,
    };
  }
  let reproPlanned = false;
  let card = buildEvidenceCard({
    item: { number: input.issueNumber, kind: "issue" },
    claims: claims.input,
    fixed,
    duplicate,
    reproduction: reproductionInput,
  });
  const repoUrl = input.repoUrl ?? `https://github.com/${owner}/${repo}`;
  const ref = fixed.reportedTag ?? claims.input.ref ?? input.defaultBranch ?? "HEAD";
  if (fixed.reportedTag !== null) {
    try {
      if (!(await isPythonProject(repoDir))) {
        reproductionInput = {
          ran: false,
          reason: "not attempted: repository is not identified as a Python project",
          status: "unverified",
          label: null,
          planned: false,
          reportedTag: fixed.reportedTag,
          servedModel: null,
          costUsd: null,
        };
      } else if (process.env.RUNNER_TEMP === undefined) {
        reproductionInput = {
          ran: false,
          reason: "not attempted: RUNNER_TEMP is not set",
          status: "unverified",
          label: null,
          planned: false,
          reportedTag: fixed.reportedTag,
          servedModel: null,
          costUsd: null,
        };
      } else {
        const generation = await generateReproScript(
          llmClient,
          compactedReport,
          reportedInput.kind === "code" ? reportedInput.text : null,
        );
        const reportedInputNote = reportedInputNoteOf(reportedInput);
        if (!generation.ok) {
          reproductionInput = {
            ran: false,
            reason:
              generation.attemptsUsed === MAX_REPRO_SCRIPT_ATTEMPTS
                ? `not attempted: no valid script after ${MAX_REPRO_SCRIPT_ATTEMPTS} attempts (${generation.reason})`
                : `not attempted: the model declined or could not produce a reproduction script (${generation.reason})`,
            status: "unverified",
            label: null,
            planned: false,
            attemptsUsed: generation.attemptsUsed,
            reportedTag: fixed.reportedTag,
            reportedInputNote,
            servedModel: generation.servedModel,
            costUsd: generation.costUsd,
          };
        } else {
          const execFileAsync = promisify(execFile);
          const head = await execFileAsync("git", ["rev-parse", "HEAD"], {
            cwd: repoDir,
            timeout: 30_000,
          });
          const headSha = head.stdout.trim();
          const planDir = join(process.env.RUNNER_TEMP, "signalkiln");
          await mkdir(planDir, { recursive: true });
          await writeFile(
            join(planDir, "repro-plan.json"),
            JSON.stringify({
              issueNumber: input.issueNumber,
              reportedTag: fixed.reportedTag,
              headSha,
              script: generation.script,
              rationale: "",
              attemptsUsed: generation.attemptsUsed,
              servedModel: generation.servedModel,
              costUsd: generation.costUsd,
              ...(reportedInputNote === null ? {} : { reportedInputNote }),
            }),
            "utf8",
          );
          reproPlanned = true;
          reproductionInput = {
            ran: false,
            reason: "pending",
            status: "unverified",
            label: null,
            planned: true,
            attemptsUsed: generation.attemptsUsed,
            reportedTag: fixed.reportedTag,
            headSha,
            reportedInputNote,
            servedModel: generation.servedModel,
            costUsd: generation.costUsd,
          };
        }
      }
    } catch (error) {
      reproductionInput = {
        ran: false,
        reason: `not attempted: reproduction planning failed (${messageOf(error)})`,
        status: "unverified",
        label: null,
        planned: false,
        reportedTag: fixed.reportedTag,
        servedModel: null,
        costUsd: null,
      };
    }
    card = buildEvidenceCard({
      item: { number: input.issueNumber, kind: "issue" },
      claims: claims.input,
      fixed,
      duplicate,
      reproduction: reproductionInput,
    });
  }
  const cardRecord = buildEvidenceCardRecord({
    card,
    repository: input.repository,
    title: input.title ?? null,
    url: `${repoUrl}/issues/${input.issueNumber}`,
    updatedAt: new Date().toISOString(),
  });
  const markdown = renderCardComment(card, { repoUrl, ref }, cardRecord);
  try {
    await upsertCard(input.githubClient, {
      owner,
      repo,
      issueNumber: input.issueNumber,
      markdown,
      botLogin: input.botLogin,
    });
    await syncLabels(input.githubClient, {
      owner,
      repo,
      issueNumber: input.issueNumber,
      labels: card.labels,
    });
  } catch (error) {
    throw new Error(
      `Failed to post the Evidence Card to ${owner}/${repo}#${input.issueNumber}: ${messageOf(error)}.`,
    );
  }
  const statuses = card.checks.map((check) => check.status);
  const status: CheckStatus = statuses.includes("failed")
    ? "failed"
    : statuses.includes("verified")
      ? "verified"
      : "unverified";
  return { status, summary: card.summary, reproPlanned };
}

export function setReproPlannedOutput(
  setOutput: (name: string, value: string) => void,
  planned: boolean,
): void {
  setOutput("repro-planned", planned ? "true" : "false");
}

/** The reproduction evidence text shared by the card row and the card record. Pure. */
export function reproEvidenceText(plan: ReproPlan, result: ReproLaneResult): string {
  const acceptedAttempt =
    plan.attemptsUsed > 1 ? `; script accepted on attempt ${plan.attemptsUsed} of 3` : "";
  const inputNote =
    plan.reportedInputNote === undefined || plan.reportedInputNote === null
      ? ""
      : `; ${plan.reportedInputNote}`;
  return (
    `reported tag ${result.reportedTag}; HEAD ${result.headSha.slice(0, 7)}; ` +
    `reported last line ${result.reported.lastLine ?? "none"}; ` +
    `HEAD last line ${result.head.lastLine ?? "none"}; ${result.reason}${acceptedAttempt}${inputNote}`
  );
}

export function formatFinalizeReproRow(plan: ReproPlan, result: ReproLaneResult): string {
  const attribution = renderModelAndCost(plan.servedModel, plan.costUsd);
  return (
    `| Reproduction | ${result.status === "verified" ? "Verified" : "Unverified"} | ` +
    `${reproEvidenceText(plan, result)} | ` +
    `${attribution.model} | ${attribution.cost} |`
  );
}

export interface ReproFinalRecordInput {
  readonly previous: EvidenceCardRecord | null;
  readonly repository: string;
  readonly issueNumber: number;
  readonly title: string | null;
  readonly url: string | null;
  readonly updatedAt: string;
  readonly plan: ReproPlan;
  readonly result: ReproLaneResult;
}

/**
 * Rebuilds the label-relevant check results of a previous card record for the
 * checks finalize does not change. Those check results, and the labels they
 * proved, are the same as in the check job, which decided them with
 * decideLabels. Pure.
 */
function previousLabelResults(previous: EvidenceCardRecord): LabelCheckResult[] {
  const results: LabelCheckResult[] = [];
  for (const check of previous.checks) {
    if (check.id === "reproduction") {
      continue;
    }
    let label: string | null = null;
    if (check.id === "claims" && previous.labels.includes("claims-unverified")) {
      label = "claims-unverified";
    } else if (check.id === "already-fixed") {
      label =
        previous.labels.find(
          (candidate) => candidate === "fixed-unreleased" || candidate.startsWith("likely-fixed:"),
        ) ?? null;
    } else if (check.id === "duplicate" && check.status === "verified") {
      label = "duplicate-candidate";
    } else if (check.id === "integrity" && previous.labels.includes("weakened-tests")) {
      label = "weakened-tests";
    }
    results.push({ id: check.id, status: check.status, label });
  }
  return results;
}

/**
 * Builds the card record for a finalized reproduction: the previous record
 * with its reproduction check replaced, or a fresh record holding only the
 * reproduction check when the card had no readable record. The labels are
 * decided with decideLabels from the final set of check results, so the
 * record, the card's Labels line and the applied issue labels agree. Pure.
 */
export function reproFinalRecord(input: ReproFinalRecordInput): EvidenceCardRecord {
  const reproductionCheck: CardRecordCheck = {
    id: "reproduction",
    status: input.result.status,
    evidence: [{ text: reproEvidenceText(input.plan, input.result), quote: null, link: null }],
    servedModel: input.plan.servedModel,
    costUsd: input.plan.costUsd,
    attemptsUsed: input.plan.attemptsUsed,
  };
  const reproductionResult: LabelCheckResult = {
    id: "reproduction",
    status: input.result.status,
    label:
      input.result.status === "verified" && input.result.label === "verified-repro"
        ? "verified-repro"
        : null,
  };
  if (input.previous === null) {
    return {
      version: 1,
      repository: input.repository,
      number: input.issueNumber,
      kind: "issue",
      title: input.title,
      url: input.url,
      updatedAt: input.updatedAt,
      checks: [reproductionCheck],
      summary: "",
      labels: [...decideLabels([reproductionResult])],
      truncated: false,
    };
  }
  const labels = [...decideLabels([...previousLabelResults(input.previous), reproductionResult])];
  return {
    ...input.previous,
    updatedAt: input.updatedAt,
    checks: [
      ...input.previous.checks.filter((check) => check.id !== "reproduction"),
      reproductionCheck,
    ],
    labels,
    truncated: false,
  };
}

export interface IntegrityCardRecordInput {
  readonly owner: string;
  readonly repo: string;
  readonly pullRequestNumber: number;
  readonly pullRequestTitle: string | null;
  readonly pullRequestUrl: string | null;
  readonly integrity: IntegrityCardInput;
  readonly updatedAt: string;
}

/**
 * Builds the card record for a PR integrity card from the pulls.get response
 * fields: the PR title and its html_url, falling back to the constructed PR
 * URL when the response carried none. Pure.
 */
export function integrityCardRecord(input: IntegrityCardRecordInput): EvidenceCardRecord {
  const card = buildIntegrityEvidenceCard(input.pullRequestNumber, input.integrity);
  return buildEvidenceCardRecord({
    card,
    repository: `${input.owner}/${input.repo}`,
    title: input.pullRequestTitle,
    url:
      input.pullRequestUrl ??
      `https://github.com/${input.owner}/${input.repo}/pull/${input.pullRequestNumber}`,
    updatedAt: input.updatedAt,
  });
}

async function dispatchSecretlessMode(
  mode: "reproduce" | "integrity" | "integrity-report",
  githubToken: string,
): Promise<void> {
  if (mode === "reproduce") {
    const runnerTemp = process.env.RUNNER_TEMP;
    if (runnerTemp === undefined) {
      throw new Error("RUNNER_TEMP is not set. Run reproduce mode in a GitHub Actions runner.");
    }
    const planPath = join(runnerTemp, "signalkiln", "repro-plan.json");
    const planContent = await readFile(planPath, "utf8");
    const plan = parseJsonArtifact(reproPlanSchema, planContent);
    const { runRepro } = await import("./untrusted/repro.ts");
    const result = await runRepro({
      repoDir: process.cwd(),
      reportedTag: plan.reportedTag,
      headRef: plan.headSha,
      script: plan.script,
    });
    const { decideReproStatus } = await import("@signalkiln/core/repro");
    const decision = decideReproStatus(
      { exitCode: result.reported.exitCode ?? 1, lastLine: result.reported.lastLine ?? "" },
      { exitCode: result.head.exitCode ?? 1, lastLine: result.head.lastLine ?? "" },
    );
    await mkdir(join(runnerTemp, "signalkiln"), { recursive: true });
    await writeFile(
      join(runnerTemp, "signalkiln", "repro-result.json"),
      JSON.stringify({
        issueNumber: plan.issueNumber,
        headSha: plan.headSha,
        reportedTag: plan.reportedTag,
        reported: result.reported,
        head: result.head,
        status: decision.status,
        reason: decision.reason,
        label: decision.label,
      }),
      "utf8",
    );
    return;
  }
  if (mode === "integrity") {
    const payload = github.context.payload;
    const pullRequest = payload.pull_request as
      | {
          readonly number: number;
          readonly base: { readonly sha: string };
          readonly head: { readonly sha: string };
        }
      | undefined;
    if (pullRequest === undefined) {
      throw new Error(
        "No pull_request payload was found. Run integrity mode for a pull_request event.",
      );
    }
    const { runPrIntegrity } = await import("./untrusted/prIntegrity.ts");
    const result = await runPrIntegrity({
      repoDir: process.cwd(),
      baseSha: pullRequest.base.sha,
      headSha: pullRequest.head.sha,
    });
    const runnerTemp = process.env.RUNNER_TEMP;
    if (runnerTemp === undefined) throw new Error("RUNNER_TEMP is not set.");
    await mkdir(join(runnerTemp, "signalkiln"), { recursive: true });
    await writeFile(
      join(runnerTemp, "signalkiln", "integrity-result.json"),
      JSON.stringify({
        prNumber: pullRequest.number,
        headSha: pullRequest.head.sha,
        baseSha: pullRequest.base.sha,
        findings: result.findings,
        selectedTests: result.selectedTests,
        baseFailed: result.baseFailed,
        basePassed: result.basePassed,
        headPassed: result.headPassed,
        headFailed: result.headFailed,
        baseExitCode: result.baseExitCode,
        headExitCode: result.headExitCode,
        reason: result.reason,
      }),
      "utf8",
    );
    return;
  }
  const payload = github.context.payload;
  const workflowRun = payload.workflow_run as IntegrityWorkflowRun | undefined;
  if (workflowRun === undefined) {
    throw new Error(
      "No workflow_run payload was found. Run integrity-report for workflow_run events.",
    );
  }
  if (githubToken === "") {
    throw new Error("A GitHub token is required to download the integrity artifact.");
  }
  const octokit = github.getOctokit(githubToken);
  const resolution = await resolveIntegrityReport({
    workflowRun,
    client: octokit.rest as unknown as IntegrityReportClient,
    extractJson: async (archiveData) => {
      const archiveBuffer =
        archiveData instanceof ArrayBuffer
          ? Buffer.from(archiveData)
          : Buffer.isBuffer(archiveData)
            ? archiveData
            : ArrayBuffer.isView(archiveData)
              ? Buffer.from(archiveData.buffer, archiveData.byteOffset, archiveData.byteLength)
              : null;
      if (archiveBuffer === null) {
        throw new Error("The integrity artifact download returned no binary ZIP data.");
      }
      const runnerTemp = process.env.RUNNER_TEMP;
      if (runnerTemp === undefined) throw new Error("RUNNER_TEMP is not set.");
      const zipPath = join(runnerTemp, "signalkiln-integrity.zip");
      await writeFile(zipPath, archiveBuffer);
      const execFileAsync = promisify(execFile);
      const extracted = await execFileAsync("unzip", ["-p", zipPath, "integrity-result.json"], {
        timeout: 30_000,
        maxBuffer: ACTION_MODE_MAX_BYTES + 1,
      });
      return extracted.stdout;
    },
  });
  if (resolution.kind === "notice") {
    core.notice(resolution.message);
    return;
  }
  const { owner, repo, integrity } = resolution;
  const card = buildIntegrityEvidenceCard(resolution.pullRequestNumber, integrity);
  const repoUrl = `https://github.com/${owner}/${repo}`;
  const cardRecord = integrityCardRecord({
    owner,
    repo,
    pullRequestNumber: resolution.pullRequestNumber,
    pullRequestTitle: resolution.pullRequestTitle,
    pullRequestUrl: resolution.pullRequestUrl,
    integrity,
    updatedAt: new Date().toISOString(),
  });
  const markdown = renderCardComment(card, { repoUrl, ref: integrity.headSha }, cardRecord);
  try {
    await upsertCard(octokit.rest as unknown as GitHubIssueClient, {
      owner,
      repo,
      issueNumber: resolution.pullRequestNumber,
      markdown,
      botLogin: "github-actions[bot]",
    });
  } catch (error) {
    throw new Error(`integrity-report: updating the PR Evidence Card failed: ${messageOf(error)}`);
  }
  try {
    await syncLabels(octokit.rest as unknown as GitHubIssueClient, {
      owner,
      repo,
      issueNumber: resolution.pullRequestNumber,
      labels: card.labels,
    });
  } catch (error) {
    throw new Error(`integrity-report: synchronizing PR labels failed: ${messageOf(error)}`);
  }
}

async function dispatchFinalizeMode(githubToken: string): Promise<void> {
  const runnerTemp = process.env.RUNNER_TEMP;
  if (runnerTemp === undefined) throw new Error("RUNNER_TEMP is not set.");
  const plan = parseJsonArtifact(
    reproPlanSchema,
    await readFile(join(runnerTemp, "signalkiln", "repro-plan.json"), "utf8"),
  );
  const result = parseJsonArtifact(
    reproResultSchema,
    await readFile(join(runnerTemp, "signalkiln", "repro-result.json"), "utf8"),
  );
  if (result.issueNumber !== plan.issueNumber) {
    throw new Error(
      `Reproduction result issue number ${result.issueNumber} does not match plan issue number ${plan.issueNumber}.`,
    );
  }
  if (result.headSha !== plan.headSha) {
    throw new Error(
      `Reproduction result HEAD SHA ${result.headSha} does not match plan HEAD SHA ${plan.headSha}.`,
    );
  }
  if (githubToken === "") throw new Error("A GitHub token is required for finalize mode.");
  const payload = github.context.payload;
  const issue = payload.issue as TrustedIssueRecord | undefined;
  const repository = payload.repository;
  if (issue === undefined || repository?.full_name === undefined) {
    throw new Error("Finalize mode requires an issue event payload.");
  }
  const [owner, repo] = repository.full_name.split("/", 2);
  if (owner === undefined || repo === undefined) throw new Error("Could not parse repository.");
  const octokit = github.getOctokit(githubToken);
  const client = octokit.rest as unknown as GitHubIssueClient;
  const row = formatFinalizeReproRow(plan, result);
  const existing = await findCardComment(client, {
    owner,
    repo,
    issueNumber: issue.number,
    botLogin: "github-actions[bot]",
  });
  const previous = existing === null ? null : cardRecordFromComment(existing.body);
  const cardRecord = reproFinalRecord({
    previous: previous?.ok ? previous.record : null,
    repository: repository.full_name,
    issueNumber: issue.number,
    title: issue.title ?? null,
    url: `https://github.com/${owner}/${repo}/issues/${issue.number}`,
    updatedAt: new Date().toISOString(),
    plan,
    result,
  });
  await replaceCardRow(client, {
    owner,
    repo,
    issueNumber: issue.number,
    markdown: `<!-- signalkiln:evidence-card v1 -->\n### Reproduction\n\nStatus: ${result.status}\nReason: ${result.reason}\n\n${renderLabelsLine(cardRecord.labels)}\n${renderCardRecordComment(cardRecord)}\n`,
    rowTitle: "Reproduction",
    row,
    cardRecord,
  });
  await syncLabels(client, {
    owner,
    repo,
    issueNumber: issue.number,
    labels: cardRecord.labels,
  });
}

export async function main(): Promise<void> {
  try {
    const modeValue = core.getInput("mode") || "check";
    const modeResult = modeSchema.safeParse(modeValue);
    if (!modeResult.success) {
      core.setFailed(
        `Invalid action mode "${modeValue}". Use check, reproduce, finalize, integrity, or integrity-report.`,
      );
      return;
    }
    const mode = modeResult.data;
    const githubToken = core.getInput("github-token") || process.env.GITHUB_TOKEN || "";
    if (mode === "reproduce" || mode === "integrity" || mode === "integrity-report") {
      await dispatchSecretlessMode(mode, githubToken);
      return;
    }
    if (mode === "finalize") {
      await dispatchFinalizeMode(githubToken);
      return;
    }
    const apiKey = core.getInput("api-key", { required: true });
    const baseUrl = core.getInput("base-url");
    const model = core.getInput("model");
    const responseFormat = core.getInput("response-format");
    const botLogin = core.getInput("bot-login");
    process.env.SIGNALKILN_LLM_API_KEY = apiKey;
    if (baseUrl !== "") process.env.SIGNALKILN_LLM_BASE_URL = baseUrl;
    if (model !== "") process.env.SIGNALKILN_LLM_MODEL = model;
    if (responseFormat !== "") process.env.SIGNALKILN_LLM_RESPONSE_FORMAT = responseFormat;

    const payload = github.context.payload;
    const issue = payload.issue as TrustedIssueRecord | undefined;
    if (issue === undefined) {
      core.setFailed("No issue payload was found. Run this action only for issues events.");
      return;
    }
    if (payload.pull_request !== undefined || issue.pull_request !== undefined) {
      return;
    }
    if (isBot(issue)) {
      return;
    }
    const repository = payload.repository;
    if (repository === undefined) {
      core.setFailed(
        "No repository payload was found. Configure the action in a repository event.",
      );
      return;
    }
    if (repository.full_name === undefined) {
      core.setFailed(
        "The repository payload did not include full_name. Configure the action in a repository event.",
      );
      return;
    }
    const octokit = github.getOctokit(githubToken);
    const result = await run({
      repository: repository.full_name,
      issueNumber: issue.number,
      title: issue.title,
      body: issue.body,
      createdAt: issue.created_at,
      bot: isBot(issue),
      isPullRequest: false,
      botLogin: botLogin === "" ? undefined : botLogin,
      defaultBranch: repository.default_branch,
      repoUrl: repository.html_url,
      githubClient: octokit.rest as unknown as GitHubIssueClient,
    });
    setReproPlannedOutput(core.setOutput, result.reproPlanned);
  } catch (error) {
    core.setFailed(messageOf(error));
  }
}

if (typeof require !== "undefined" && require.main === module) {
  void main();
}
