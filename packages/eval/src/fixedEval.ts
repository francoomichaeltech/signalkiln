import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFixPrompt, findFixCandidates, maskIssueRefs } from "@signalkiln/action/fixSearch";
import {
  FIXED_SYSTEM_PROMPT,
  fixProposalJsonSchema,
  fixProposalSchema,
  verifyFixProposal,
} from "@signalkiln/core/fixed";
import { createLlmClient, type LlmClient, resolveLlmConfig } from "@signalkiln/llm";
import { type IssueRecord, issueRecordSchema } from "@signalkiln/replay";
import { checkResultsPath, formatTotalCost } from "./evaluation.ts";
import {
  type FixCase,
  type FixIssueFacts,
  type FixItemOutcome,
  type FixMode,
  type FixReasonCode,
  fixedMetadataSchema,
  fixedProposalCacheFileName,
  fixedProposalCacheSchema,
  fixedResultsFileName,
  fixInstants,
  issuesWithMergedPr,
  rescoreFixedMetadata,
  selectFixCases,
  summarizeFixOutcomes,
  toFixedMetadata,
} from "./fixedEvaluation.ts";
import { createGitMirror, type GitMirror } from "./gitMirror.ts";

const USAGE =
  "Usage: pnpm --filter @signalkiln/eval fixed -- --input <jsonl export> --repo <mirror dir> " +
  "[--sample 25] [--seed 42] [--no-model] [--force]\n" +
  "       pnpm --filter @signalkiln/eval fixed -- --rescore <results file> [--force]";

// The same cap as the smoke pipeline: the proposal carries two quotes plus a
// short reason, and a truncated call counts as Unverified.
const FIX_MAX_TOKENS = 1000;
const DEFAULT_SAMPLE = 25;
const DEFAULT_SEED = 42;
// The monorepo root, resolved from this file: results live at <root>/eval/results.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const STATUS_LABELS: Readonly<Record<string, string>> = {
  verified: "Verified",
  failed: "Failed",
  unverified: "Unverified",
};

interface FixedOptions {
  readonly inputFile: string | null;
  readonly rescoreFile: string | null;
  readonly repoDir: string | null;
  readonly sample: number;
  readonly seed: number;
  readonly useModel: boolean;
  readonly force: boolean;
}

function parseFixedArgs(argv: ReadonlyArray<string>): FixedOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    // The loop bound guarantees the value exists, but noUncheckedIndexedAccess
    // types it as possibly undefined.
    const argument = argv[index];
    if (argument === undefined || argument === "--") {
      continue;
    }
    if (!argument.startsWith("--")) {
      throw new Error(`Unexpected argument "${argument}". ${USAGE}`);
    }
    const name = argument.slice(2);
    if (name === "no-model" || name === "force") {
      flags.add(name);
      continue;
    }
    const value = argv[index + 1];
    index += 1;
    if (value === undefined || value === "") {
      throw new Error(`Option --${name} needs a value. ${USAGE}`);
    }
    values.set(name, value);
  }
  const inputFile = values.get("input") ?? null;
  const rescoreFile = values.get("rescore") ?? null;
  if (inputFile === null && rescoreFile === null) {
    throw new Error(`Missing required option --input (or --rescore). ${USAGE}`);
  }
  if (inputFile !== null && rescoreFile !== null) {
    throw new Error(`Use either --input or --rescore, not both. ${USAGE}`);
  }
  const repoDir = values.get("repo") ?? null;
  if (repoDir === null && rescoreFile === null) {
    throw new Error(`--repo is required with --input. ${USAGE}`);
  }
  const sample = Number.parseInt(values.get("sample") ?? String(DEFAULT_SAMPLE), 10);
  if (!Number.isInteger(sample) || sample < 1) {
    throw new Error(`--sample must be a positive integer. ${USAGE}`);
  }
  const seed = Number.parseInt(values.get("seed") ?? String(DEFAULT_SEED), 10);
  if (!Number.isInteger(seed)) {
    throw new Error(`--seed must be an integer. ${USAGE}`);
  }
  return {
    inputFile,
    rescoreFile,
    repoDir,
    sample,
    seed,
    useModel: !flags.has("no-model"),
    force: flags.has("force"),
  };
}

/**
 * Reads a single replay export, one issue record per line, validated as
 * untrusted input. The fixed eval replays one repository at a time, so the
 * export must hold exactly one repository's records.
 */
async function readInputRecords(inputFile: string): Promise<IssueRecord[]> {
  let content: string;
  try {
    content = await readFile(inputFile, "utf8");
  } catch (error) {
    throw new Error(
      `Could not read the input file ${inputFile}: ${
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
        `Could not parse ${inputFile} line ${index + 1}: ${parsed.error.message}. ` +
          "The file must be a SignalKiln replay export.",
      );
    }
    records.push(parsed.data);
  }
  if (records.length === 0) {
    throw new Error(`No records found in ${inputFile}.`);
  }
  const repos = new Set(records.map((record) => record.repo));
  if (repos.size > 1) {
    throw new Error(
      `The export ${inputFile} holds ${repos.size} repositories; the fixed eval ` +
        "replays one repository at a time.",
    );
  }
  return records;
}

/**
 * Resolves the ground truth for every issue with a merged closing PR: the
 * merge commit must exist in the mirror, the reported tag is the latest tag
 * reachable from its parent, and the expected label of the positive is the
 * first release tag that contained the merge commit one day after the merge.
 */
async function loadFixFacts(
  mirror: GitMirror,
  records: ReadonlyArray<IssueRecord>,
): Promise<{
  readonly facts: FixIssueFacts[];
  readonly withMergedPr: number;
  readonly skippedNoCommit: ReadonlyArray<number>;
}> {
  const mergedPrs = issuesWithMergedPr(records);
  const facts: FixIssueFacts[] = [];
  const skippedNoCommit: number[] = [];
  for (const pr of mergedPrs) {
    if (!(await mirror.commitExists(pr.mergeCommit))) {
      skippedNoCommit.push(pr.number);
      continue;
    }
    const tag = await mirror.latestTagReachableFromParent(pr.mergeCommit);
    let expectedLabel: string | null = null;
    if (tag !== null) {
      const releaseTag = await mirror.firstTagContainingBefore(
        pr.mergeCommit,
        Date.parse(fixInstants(pr.mergedAt).positiveReportedAt),
      );
      expectedLabel = releaseTag === null ? "fixed-unreleased" : `likely-fixed:${releaseTag}`;
    }
    facts.push({
      number: pr.number,
      mergeCommit: pr.mergeCommit,
      mergedAt: pr.mergedAt,
      reportedTag: tag?.name ?? null,
      tagCreatedAt: tag?.createdAt ?? null,
      expectedLabel,
    });
  }
  return {
    facts,
    withMergedPr: mergedPrs.length,
    skippedNoCommit: skippedNoCommit.sort((a, b) => a - b),
  };
}

interface ModelRun {
  readonly model: string | null;
  readonly finishReason: string | null;
  readonly completionTokens: number | null;
  readonly maxTokens: number | null;
  readonly costUsd: number | null;
}

const NO_MODEL_RUN: ModelRun = {
  model: null,
  finishReason: null,
  completionTokens: null,
  maxTokens: null,
  costUsd: null,
};

/**
 * Replays one case with the smoke pipeline: findFixCandidates over the mirror
 * (no claim extraction, so no paths or symbols; issue references always
 * masked), then, when the model runs, the fix decision prompt and
 * verifyFixProposal against the same masked report text. A failed model call
 * counts as Unverified. Pure apart from git and the injected client.
 */
async function evaluateCase(
  repoDir: string,
  mirror: GitMirror,
  record: IssueRecord,
  fixCase: FixCase,
  client: LlmClient | null,
): Promise<FixItemOutcome> {
  // Issue references in the report would leak the answer to the model, so the
  // report text is masked before ranking, prompting and verification.
  const reportText = maskIssueRefs(`${record.title}\n${record.body ?? ""}`);
  const candidates = await findFixCandidates({
    repoDir,
    reportedTag: fixCase.reportedTag,
    reportedAt: fixCase.reportedAt,
    reportText,
    paths: [],
    symbols: [],
    maskIssueRefs: true,
  });
  const windowSize = await mirror.windowSize(fixCase.reportedTag, Date.parse(fixCase.reportedAt));

  let flagged = false;
  let proposalCommit: string | null = null;
  let flaggedCommit: string | null = null;
  let flaggedLabel: string | null = null;
  let status = "Unverified";
  let reasonCode: FixReasonCode = "no-model";
  let reason = "No model run (--no-model).";
  let quoteReport: string | null = null;
  let quoteCommit: string | null = null;
  let modelRun: ModelRun = NO_MODEL_RUN;
  let modelError: FixItemOutcome["modelError"] = null;
  let noCommit = false;

  if (client !== null) {
    if (candidates.length === 0) {
      reasonCode = "no-candidates";
      reason = "No candidate commits between the reported tag and the report instant.";
    } else {
      const extraction = await client.completeJson({
        system: FIXED_SYSTEM_PROMPT,
        user: buildFixPrompt(reportText, candidates),
        schemaName: "fix-proposal",
        jsonSchema: fixProposalJsonSchema,
        zodSchema: fixProposalSchema,
        maxTokens: FIX_MAX_TOKENS,
      });
      if (!extraction.ok) {
        if (extraction.kind === "auth") {
          // A rejected key fails every call; stop instead of repeating it.
          throw new Error(
            `The model call was rejected as unauthorized, so the evaluation stopped: ${extraction.message}`,
          );
        }
        modelRun = {
          model: extraction.model ?? null,
          finishReason: extraction.finishReason ?? null,
          completionTokens: extraction.usage?.completionTokens ?? null,
          maxTokens: FIX_MAX_TOKENS,
          costUsd: extraction.usage?.costUsd ?? null,
        };
        modelError = extraction.kind;
        reasonCode = "model-error";
        reason = `Model call failed (${extraction.kind}): ${extraction.message}`;
      } else {
        modelRun = {
          model: extraction.model,
          finishReason: extraction.finishReason,
          completionTokens: extraction.usage.completionTokens,
          maxTokens: FIX_MAX_TOKENS,
          costUsd: extraction.usage.costUsd,
        };
        proposalCommit = extraction.data.commit;
        quoteReport = extraction.data.quoteReport;
        quoteCommit = extraction.data.quoteCommit;
        noCommit = extraction.data.commit === null;
        const verification = verifyFixProposal({
          proposal: extraction.data,
          reportText,
          candidates,
        });
        status = STATUS_LABELS[verification.status] ?? verification.status;
        reasonCode = verification.code;
        reason = verification.reason;
        if (verification.status === "verified") {
          flagged = true;
          flaggedCommit = extraction.data.commit;
          flaggedLabel = verification.label;
        }
      }
    }
  }

  const candidateHit = candidates.some((candidate) => candidate.sha === fixCase.mergeCommit);
  const correct =
    fixCase.role === "positive" ? flagged && flaggedCommit === fixCase.mergeCommit : !flagged;
  const labelCorrect =
    fixCase.role === "positive" && flagged && flaggedCommit === fixCase.mergeCommit
      ? flaggedLabel === fixCase.expectedLabel
      : null;

  return {
    number: fixCase.number,
    role: fixCase.role,
    reportedAt: fixCase.reportedAt,
    reportedTag: fixCase.reportedTag,
    mergeCommit: fixCase.mergeCommit,
    expectedLabel: fixCase.expectedLabel,
    candidateCount: candidates.length,
    candidateHit,
    windowSize,
    flagged,
    proposalCommit,
    flaggedCommit,
    flaggedLabel,
    correct,
    labelCorrect,
    status,
    reasonCode,
    reason,
    quoteReport,
    quoteCommit,
    model: modelRun.model,
    finishReason: modelRun.finishReason,
    completionTokens: modelRun.completionTokens,
    maxTokens: modelRun.maxTokens,
    costUsd: modelRun.costUsd,
    modelError,
    noCommit,
  };
}

function printMetrics(metrics: ReturnType<typeof summarizeFixOutcomes>): void {
  console.log("metrics:");
  console.log(`  positives: ${metrics.positives}`);
  console.log(`  negatives: ${metrics.negatives}`);
  console.log(
    `  candidate hit rate on positives: ${metrics.candidateHitRate.toFixed(3)} ` +
      `(${metrics.candidateHits}/${metrics.positives})`,
  );
  console.log(
    `  window sizes (all cases): min ${metrics.windowMin}, median ${metrics.windowMedian}, ` +
      `max ${metrics.windowMax}`,
  );
  console.log(`  flagged: ${metrics.flagged}`);
  console.log(`  correct flags: ${metrics.correctFlags}`);
  console.log(
    `  precision of verified flags: ${
      metrics.precision === null ? "n/a (nothing flagged)" : metrics.precision.toFixed(3)
    }`,
  );
  console.log(`  recall on positives: ${metrics.recall.toFixed(3)}`);
  console.log(`  label correctness: ${metrics.labelCorrect}/${metrics.labelChecked}`);
  console.log(`  false flags on negatives: ${metrics.falseFlags}`);
  if (metrics.falseFlagNumbers.length > 0) {
    console.log(
      `    false flag issues: ${metrics.falseFlagNumbers.map((number) => `#${number}`).join(", ")}`,
    );
  }
  console.log(
    `  model errors: truncated ${metrics.modelErrors.truncated}, ` +
      `invalid_output ${metrics.modelErrors.invalidOutput}, ` +
      `unavailable ${metrics.modelErrors.unavailable}`,
  );
  for (const [kind, models] of [
    ["truncated", metrics.modelErrors.modelsByError.truncated],
    ["invalid_output", metrics.modelErrors.modelsByError.invalidOutput],
    ["unavailable", metrics.modelErrors.modelsByError.unavailable],
  ] as const) {
    if (models.length > 0) {
      console.log(`    ${kind} models: ${models.join(", ")}`);
    }
  }
  if (metrics.truncatedCalls.length > 0) {
    console.log("    truncated calls:");
    for (const call of metrics.truncatedCalls) {
      console.log(
        `      #${call.number}: completionTokens ${call.completionTokens ?? "unknown"} ` +
          `of maxTokens ${call.maxTokens ?? "unknown"}`,
      );
    }
  }
  console.log(`  proposed no fix commit: ${metrics.noCommit}`);
  console.log(`  models seen: ${metrics.models.length === 0 ? "none" : metrics.models.join(", ")}`);
  console.log(`  total costUsd: ${formatTotalCost(metrics)}`);
}

function printOutcomes(outcomes: ReadonlyArray<FixItemOutcome>): void {
  for (const outcome of outcomes) {
    const expected =
      outcome.role === "positive"
        ? ` expected ${outcome.mergeCommit.slice(0, 10)} ${outcome.expectedLabel ?? "none"}`
        : " expected no fix";
    console.log(
      `  #${outcome.number} ${outcome.role} reportedAt ${outcome.reportedAt} ` +
        `tag ${outcome.reportedTag}${expected} candidates ${outcome.candidateCount} ` +
        `hit ${outcome.candidateHit ? "yes" : "no"} window ${outcome.windowSize} ` +
        `${outcome.status} (${outcome.reasonCode}): ${outcome.reason}`,
    );
    if (outcome.modelError === "truncated") {
      console.log(
        `    truncated: completion tokens ${outcome.completionTokens ?? "unknown"} of maxTokens ` +
          `${outcome.maxTokens ?? "unknown"}`,
      );
    }
    if (outcome.quoteReport !== null) {
      console.log(`    quoteReport: ${outcome.quoteReport}`);
    }
    if (outcome.quoteCommit !== null) {
      console.log(`    quoteCommit: ${outcome.quoteCommit}`);
    }
  }
}

/** Positive cases whose merge commit was not among the candidates. */
function listCandidateMisses(outcomes: ReadonlyArray<FixItemOutcome>): FixItemOutcome[] {
  return outcomes.filter((outcome) => outcome.role === "positive" && !outcome.candidateHit);
}

function printMisses(outcomes: ReadonlyArray<FixItemOutcome>): void {
  const misses = listCandidateMisses(outcomes);
  if (misses.length === 0) {
    return;
  }
  console.log("  candidate misses (merge commit not among candidates):");
  for (const miss of misses) {
    console.log(
      `    #${miss.number} expected ${miss.mergeCommit} tag ${miss.reportedTag} ` +
        `window ${miss.windowSize} candidates ${miss.candidateCount}`,
    );
  }
}

/**
 * Resolves a --rescore path. pnpm runs scripts from the package directory, so
 * a path that exists relative to the current directory wins, then one
 * relative to the repository root (where eval/results lives).
 */
function resolveRescorePath(filePath: string): string {
  if (isAbsolute(filePath) || existsSync(filePath)) {
    return filePath;
  }
  const fromRepoRoot = join(REPO_ROOT, filePath);
  return existsSync(fromRepoRoot) ? fromRepoRoot : filePath;
}

async function rescoreCommand(requestedPath: string, force: boolean): Promise<number> {
  const filePath = resolveRescorePath(requestedPath);
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    console.error(
      `Could not read the results file ${filePath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return 1;
  }
  const parsed = fixedMetadataSchema.safeParse(JSON.parse(content));
  if (!parsed.success) {
    console.error(
      `The file ${filePath} is not a SignalKiln already-fixed evaluation results file: ` +
        `${parsed.error.message}`,
    );
    return 1;
  }
  const saved = parsed.data;
  let proposalCache = null;
  const cachePath = join(REPO_ROOT, "eval", "cache", fixedProposalCacheFileName(saved.date));
  try {
    const cacheContent = await readFile(cachePath, "utf8");
    const cacheParsed = fixedProposalCacheSchema.safeParse(JSON.parse(cacheContent));
    if (cacheParsed.success) {
      proposalCache = cacheParsed.data;
    }
  } catch {
    proposalCache = null;
  }
  const rescored = rescoreFixedMetadata(saved, proposalCache);
  printOutcomes(rescored.issues);
  printMetrics(rescored.metrics);
  if (force) {
    const metadata = toFixedMetadata(
      saved.date,
      saved.mode,
      saved.repo,
      saved.sample,
      saved.seed,
      rescored.issues,
    );
    await writeFile(filePath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    console.log(`rescored metadata written back to ${filePath}.`);
  } else {
    console.log("rescore complete; pass --force to write the recomputed metadata back.");
  }
  return 0;
}

/**
 * Replay evaluation of the already-fixed check: pick issues whose fix was
 * merged before the report was filed (a positive, reported one day after the
 * merge) and the same issues reported one day before the merge (negatives),
 * run the smoke pipeline's fix candidate search and, unless --no-model, the
 * fix decision and verification, and report metrics. Metadata goes to
 * <repo root>/eval/results; report text is never written. With --rescore, all
 * metrics are recomputed from a saved results file without git or model
 * calls.
 */
async function main(argv: ReadonlyArray<string>): Promise<number> {
  let options: FixedOptions;
  try {
    options = parseFixedArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (options.rescoreFile !== null) {
    return rescoreCommand(options.rescoreFile, options.force);
  }

  // Results live at <repo root>/eval/results, resolved from this file rather
  // than the process working directory. Checked up front so a collision stops
  // the run before any git or model work is spent.
  const date = new Date().toISOString().slice(0, 10);
  const mode: FixMode = options.useModel ? "model" : "no-model";
  const metadataPath = join(REPO_ROOT, "eval", "results", fixedResultsFileName(date, mode));
  try {
    checkResultsPath(metadataPath, existsSync(metadataPath), options.force);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (options.inputFile === null || options.repoDir === null) {
    console.error(`Missing required option --input and --repo. ${USAGE}`);
    return 1;
  }
  let records: IssueRecord[];
  try {
    records = await readInputRecords(options.inputFile);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const recordByNumber = new Map(records.map((record) => [record.number, record] as const));

  let facts: FixIssueFacts[];
  let withMergedPr: number;
  let skippedNoCommit: ReadonlyArray<number>;
  const mirror = createGitMirror(options.repoDir);
  try {
    const loaded = await loadFixFacts(mirror, records);
    facts = loaded.facts;
    withMergedPr = loaded.withMergedPr;
    skippedNoCommit = loaded.skippedNoCommit;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const selection = selectFixCases(facts, options.sample, options.seed);

  let client: LlmClient | null = null;
  if (options.useModel) {
    try {
      client = createLlmClient(resolveLlmConfig(process.env));
    } catch (error) {
      console.error(
        `${error instanceof Error ? error.message : String(error)} ` +
          "Or pass --no-model to evaluate the candidate search only.",
      );
      return 1;
    }
  }

  console.log(
    `repo ${records[0]?.repo ?? "unknown"} (${records.length} issues, ${withMergedPr} with a ` +
      `merged closing PR, ${skippedNoCommit.length} without their merge commit in the mirror, ` +
      `${selection.eligibleIssues} eligible, sample ${options.sample}, seed ${options.seed}, ` +
      `mode ${mode})`,
  );
  if (selection.skippedNoTag.length > 0) {
    console.log(
      `  skipped, no tag reachable from the merge commit's parent: ` +
        `${selection.skippedNoTag.map((number) => `#${number}`).join(", ")}`,
    );
  }
  if (selection.skippedTagTooNew.length > 0) {
    console.log(
      `  skipped, reported tag not older than mergedAt - 24h: ` +
        `${selection.skippedTagTooNew.map((number) => `#${number}`).join(", ")}`,
    );
  }

  const outcomes: FixItemOutcome[] = [];
  for (const fixCase of selection.cases) {
    const record = recordByNumber.get(fixCase.number);
    if (record === undefined) {
      console.error(`No record for issue #${fixCase.number}; this is a SignalKiln bug.`);
      return 1;
    }
    try {
      outcomes.push(await evaluateCase(options.repoDir, mirror, record, fixCase, client));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  printOutcomes(outcomes);
  printMisses(outcomes);
  printMetrics(summarizeFixOutcomes(outcomes));

  await mkdir(dirname(metadataPath), { recursive: true });
  await writeFile(
    metadataPath,
    `${JSON.stringify(
      toFixedMetadata(
        date,
        mode,
        records[0]?.repo ?? "unknown",
        options.sample,
        options.seed,
        outcomes,
      ),
      null,
      2,
    )}\n`,
    "utf8",
  );
  const cachePath = join(REPO_ROOT, "eval", "cache", fixedProposalCacheFileName(date));
  await mkdir(dirname(cachePath), { recursive: true });
  await writeFile(
    cachePath,
    `${JSON.stringify(
      {
        date,
        proposals: outcomes.map((outcome) => ({
          number: outcome.number,
          sha: outcome.proposalCommit,
          quoteReport: outcome.quoteReport,
          quoteCommit: outcome.quoteCommit,
        })),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  console.log(
    `metadata written to ${metadataPath} (issue numbers, SHAs, labels, statuses and costs only).`,
  );
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
