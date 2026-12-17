import * as core from "@actions/core";
import * as github from "@actions/github";
import type { CheckStatus } from "@signalkiln/core";
import {
  buildEvidenceCard,
  type ClaimsCheckInput,
  type DuplicateCheckInput,
  type FixedCheckInput,
} from "@signalkiln/core/card";
import { renderCardMarkdown } from "@signalkiln/core/cardMarkdown";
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
import {
  FIXED_SYSTEM_PROMPT,
  fixProposalJsonSchema,
  fixProposalSchema,
  sharedFixContentWords,
  verifyFixProposal,
} from "@signalkiln/core/fixed";
import type { ReportTagResolution } from "@signalkiln/core/reportTags";
import { resolveFallbackReportedTag } from "@signalkiln/core/reportTags";
import {
  asUntrustedData,
  createLlmClient,
  type LlmClient,
  resolveLlmConfig,
} from "@signalkiln/llm";
import {
  buildFixPrompt,
  type FoundFixCandidate,
  findFixCandidates,
  maskIssueRefs,
} from "./fixSearch.ts";
import { type GitHubIssueClient, syncLabels, upsertCard } from "./github/card.ts";
import { createRepoSearch, type RepoSearch } from "./repoSearch.ts";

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
const FIX_MAX_TOKENS = 1000;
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

function isBot(issue: TrustedIssueRecord | undefined): boolean {
  if (issue?.user?.type === "Bot") {
    return true;
  }
  return issue?.user?.login?.endsWith("[bot]") === true;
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
  const extraction = await client.completeJson({
    system: FIXED_SYSTEM_PROMPT,
    user: buildFixPrompt(maskIssueRefs(report), candidates),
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
      reportedTag: resolvedTag,
      reportedTagSource,
      reportedTagAssumed,
      searchedCommits,
      sentCandidates,
    };
  }
  const verification = verifyFixProposal({
    proposal: extraction.data,
    reportText: maskIssueRefs(report),
    candidates,
  });
  if (verification.status !== "verified") {
    const proposedCandidate =
      extraction.data.commit === null
        ? null
        : candidates.find((candidate) => candidate.sha === extraction.data.commit);
    const sharedWords =
      extraction.data.quoteReport !== null && extraction.data.quoteCommit !== null
        ? sharedFixContentWords(extraction.data.quoteReport, extraction.data.quoteCommit)
        : undefined;
    return {
      ran: true,
      reason: verification.reason,
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: extraction.model,
      costUsd: extraction.usage.costUsd,
      reportedTag: resolvedTag,
      reportedTagSource,
      reportedTagAssumed,
      searchedCommits,
      sentCandidates,
      proposalCommit: extraction.data.commit,
      proposalSubject: proposedCandidate?.subject ?? null,
      proposalSharedWords: sharedWords,
    };
  }
  return {
    ran: true,
    reason: fallbackEvidence,
    verified: true,
    commit: extraction.data.commit,
    releaseTag:
      candidates.find((candidate) => candidate.sha === extraction.data.commit)?.releaseTag ?? null,
    servedModel: extraction.model,
    costUsd: extraction.usage.costUsd,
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
    };
  }
  if (input.bot) {
    return { status: "unverified", summary: "Issue opened by a bot; no card was posted." };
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

  const card = buildEvidenceCard({
    item: { number: input.issueNumber, kind: "issue" },
    claims: claims.input,
    fixed,
    duplicate,
  });
  const repoUrl = input.repoUrl ?? `https://github.com/${owner}/${repo}`;
  const ref = fixed.reportedTag ?? claims.input.ref ?? input.defaultBranch ?? "HEAD";
  const markdown = renderCardMarkdown(card, { repoUrl, ref });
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
  return { status, summary: card.summary };
}

export async function main(): Promise<void> {
  try {
    const apiKey = core.getInput("api-key", { required: true });
    const baseUrl = core.getInput("base-url");
    const model = core.getInput("model");
    const responseFormat = core.getInput("response-format");
    const botLogin = core.getInput("bot-login");
    const githubToken = core.getInput("github-token") || process.env.GITHUB_TOKEN || "";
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
    await run({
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
  } catch (error) {
    core.setFailed(messageOf(error));
  }
}

if (typeof require !== "undefined" && require.main === module) {
  void main();
}
