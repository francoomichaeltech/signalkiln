import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DUPLICATE_SYSTEM_PROMPT,
  type DuplicateIssueText,
  duplicateProposalJsonSchema,
  duplicateProposalSchema,
  verifyDuplicateProposal,
} from "@signalkiln/core/dupes";
import { asUntrustedData, createFireworksClient, type FireworksClient } from "@signalkiln/llm";
import { type IssueRecord, issueRecordSchema } from "@signalkiln/replay";
import {
  buildDuplicateClusters,
  checkResultsPath,
  createQuoteShare,
  type DupesMode,
  dupesMetadataSchema,
  type EvalReasonCode,
  type ItemOutcome,
  listFalsePositives,
  listWrongOriginals,
  type ModelErrorKind,
  mergeClusters,
  type RepoEvaluation,
  type RepoMetrics,
  rescoreMetadata,
  resultsFileName,
  selectEvalItems,
  summarizeOutcomes,
  toMetadata,
} from "./evaluation.ts";
import { createRetriever, type RetrievalMode, type RetrievalQuery } from "./retrieval.ts";

const USAGE =
  "Usage: pnpm --filter @signalkiln/eval dupes -- --data <dir> [--repo OWNER/NAME] [--k 10] [--retrieval rrf|bm25] [--no-model] [--seed 42] [--force]\n" +
  "       pnpm --filter @signalkiln/eval dupes -- --rescore <results file> [--force]";

const BODY_CHARACTER_LIMIT = 4000;
// The proposal carries two quotes plus a short reason; 4000 leaves room for
// verbose issues without letting a runaway model burn the completion budget.
const DUPLICATE_MAX_TOKENS = 4000;
const EXTENDED_RECALL_K = 20;
// The monorepo root, resolved from this file: results live at <root>/eval/results.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

interface DupesOptions {
  readonly dataDir: string | null;
  readonly rescoreFile: string | null;
  readonly repo: string | null;
  readonly k: number;
  readonly retrieval: RetrievalMode;
  readonly useModel: boolean;
  readonly seed: number;
  readonly force: boolean;
}

function parseDupesArgs(argv: ReadonlyArray<string>): DupesOptions {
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
  const dataDir = values.get("data") ?? null;
  const rescoreFile = values.get("rescore") ?? null;
  if (dataDir === null && rescoreFile === null) {
    throw new Error(`Missing required option --data (or --rescore). ${USAGE}`);
  }
  if (dataDir !== null && rescoreFile !== null) {
    throw new Error(`Use either --data or --rescore, not both. ${USAGE}`);
  }
  const k = Number.parseInt(values.get("k") ?? "10", 10);
  if (!Number.isInteger(k) || k < 1) {
    throw new Error(`--k must be a positive integer. ${USAGE}`);
  }
  const seed = Number.parseInt(values.get("seed") ?? "42", 10);
  if (!Number.isInteger(seed)) {
    throw new Error(`--seed must be an integer. ${USAGE}`);
  }
  const retrievalValue = values.get("retrieval") ?? "rrf";
  if (retrievalValue !== "rrf" && retrievalValue !== "bm25") {
    throw new Error(`--retrieval must be "rrf" or "bm25". ${USAGE}`);
  }
  return {
    dataDir,
    rescoreFile,
    repo: values.get("repo") ?? null,
    k,
    retrieval: retrievalValue,
    useModel: !flags.has("no-model"),
    seed,
    force: flags.has("force"),
  };
}

async function readRecords(
  dataDir: string,
  repo: string | null,
): Promise<Map<string, IssueRecord[]>> {
  const entries = await readdir(dataDir);
  const files = entries.filter((entry) => entry.endsWith(".jsonl")).sort();
  if (files.length === 0) {
    throw new Error(`No *.jsonl exports found in ${dataDir}. Run the replay export first.`);
  }
  const byRepo = new Map<string, IssueRecord[]>();
  for (const file of files) {
    const content = await readFile(join(dataDir, file), "utf8");
    const lines = content.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line === undefined || line.trim() === "") {
        continue;
      }
      const parsed = issueRecordSchema.safeParse(JSON.parse(line));
      if (!parsed.success) {
        throw new Error(
          `Could not parse ${join(dataDir, file)} line ${index + 1}: ${parsed.error.message}. ` +
            "The file must be a SignalKiln replay export.",
        );
      }
      const record = parsed.data;
      const existing = byRepo.get(record.repo) ?? [];
      existing.push(record);
      byRepo.set(record.repo, existing);
    }
  }
  if (repo !== null) {
    const records = byRepo.get(repo) ?? [];
    if (records.length === 0) {
      throw new Error(`No records for ${repo} in ${dataDir}.`);
    }
    return new Map([[repo, records]]);
  }
  if (byRepo.size === 0) {
    throw new Error(`No records found in ${dataDir}.`);
  }
  return byRepo;
}

function truncate(text: string): string {
  return text.slice(0, BODY_CHARACTER_LIMIT);
}

function buildPrompt(record: IssueRecord, candidates: ReadonlyArray<DuplicateIssueText>): string {
  const parts = [
    `New issue #${record.number}:`,
    asUntrustedData("new bug report", `${record.title}\n${truncate(record.body ?? "")}`),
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

const STATUS_LABELS: Readonly<Record<string, string>> = {
  verified: "Verified",
  failed: "Failed",
  unverified: "Unverified",
};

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

async function evaluateRepo(
  repo: string,
  records: ReadonlyArray<IssueRecord>,
  options: DupesOptions,
  client: FireworksClient | null,
): Promise<RepoEvaluation> {
  const documents = records.map((record) => ({
    number: record.number,
    createdAt: record.createdAt,
    title: record.title,
    body: record.body ?? "",
  }));
  const documentByNumber = new Map(documents.map((doc) => [doc.number, doc] as const));
  const retriever = createRetriever(options.retrieval, documents);
  const selected = selectEvalItems(records, options.seed);
  const counts = {
    positives: selected.positives.length,
    reciprocalPairsDropped: selected.reciprocalPairsDropped,
    originalsInCorpus: selected.originalsInCorpus,
    eligible: selected.eligible.length,
  };
  const duplicateGraph = selected.positives.flatMap((record) =>
    record.duplicateOf === null ? [] : [{ number: record.number, duplicateOf: record.duplicateOf }],
  );
  const clusters = buildDuplicateClusters(repo, duplicateGraph);
  const corpusQuoteShare = createQuoteShare(documents);
  // Recall@5, @10 and @20 are always reported, so retrieve deep enough to rank
  // the original for all three cutoffs.
  const retrievalK = Math.max(options.k, EXTENDED_RECALL_K);

  const outcomes: ItemOutcome[] = [];
  for (const record of [...selected.eligible, ...selected.negatives]) {
    const query: RetrievalQuery = { title: record.title, body: record.body ?? "" };
    const retrieved = retriever.retrieve(query, { before: record.createdAt, k: retrievalK });
    const candidates: DuplicateIssueText[] = [];
    for (const number of retrieved.slice(0, options.k)) {
      const doc = documentByNumber.get(number);
      if (doc !== undefined) {
        candidates.push({ number: doc.number, title: doc.title, body: doc.body });
      }
    }
    const groundTruth = record.duplicateOf;
    const originalRankIndex = groundTruth === null ? -1 : retrieved.indexOf(groundTruth);
    const originalRank = originalRankIndex === -1 ? null : originalRankIndex + 1;
    const originalInCorpus = groundTruth !== null && records.some((r) => r.number === groundTruth);
    const originalInTopK = originalRank !== null && originalRank <= options.k;

    let flagged = false;
    let flaggedDuplicateOf: number | null = null;
    let proposalDuplicateOf: number | null = null;
    let status = "Unverified";
    let reasonCode: EvalReasonCode = "no-model";
    let reason = "No model run (--no-model).";
    let quoteNew: string | null = null;
    let quoteCandidate: string | null = null;
    let modelRun: ModelRun = NO_MODEL_RUN;
    let modelError: ModelErrorKind | null = null;
    let noProposal = false;

    if (client !== null) {
      if (candidates.length === 0) {
        reasonCode = "no-candidates";
        reason = "No earlier issue matched the report.";
      } else {
        const extraction = await client.completeJson({
          system: DUPLICATE_SYSTEM_PROMPT,
          user: buildPrompt(record, candidates),
          schemaName: "duplicate-proposal",
          jsonSchema: duplicateProposalJsonSchema,
          zodSchema: duplicateProposalSchema,
          maxTokens: DUPLICATE_MAX_TOKENS,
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
            maxTokens: DUPLICATE_MAX_TOKENS,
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
            maxTokens: DUPLICATE_MAX_TOKENS,
            costUsd: extraction.usage.costUsd,
          };
          proposalDuplicateOf = extraction.data.duplicateOf;
          noProposal = extraction.data.duplicateOf === null;
          const verification = verifyDuplicateProposal({
            proposal: extraction.data,
            newDoc: { number: record.number, title: record.title, body: record.body ?? "" },
            candidates,
            corpusQuoteShare,
          });
          status = STATUS_LABELS[verification.status] ?? verification.status;
          reasonCode = verification.code;
          reason = verification.reason;
          if (verification.status === "verified") {
            flagged = true;
            flaggedDuplicateOf = extraction.data.duplicateOf;
            // Quotes are printed for review but never written to metadata.
            quoteNew = extraction.data.quoteNew;
            quoteCandidate = extraction.data.quoteCandidate;
          }
        }
      }
    }

    outcomes.push({
      repo,
      number: record.number,
      isPositive: groundTruth !== null,
      groundTruth,
      originalInCorpus,
      originalInTopK,
      originalRank,
      retrieved: [...retrieved],
      flagged,
      flaggedDuplicateOf,
      proposalDuplicateOf,
      status,
      reasonCode,
      reason,
      quoteNew,
      quoteCandidate,
      model: modelRun.model,
      finishReason: modelRun.finishReason,
      completionTokens: modelRun.completionTokens,
      maxTokens: modelRun.maxTokens,
      costUsd: modelRun.costUsd,
      modelError,
      noProposal,
    });
  }
  return {
    repo,
    counts,
    duplicateGraph,
    metrics: summarizeOutcomes(outcomes, { counts, clusters }),
    outcomes,
  };
}

function printMetrics(label: string, metrics: RepoMetrics): void {
  console.log(`${label}:`);
  console.log(`  positives: ${metrics.positives}`);
  console.log(`  negatives: ${metrics.negatives}`);
  console.log(`  reciprocal pairs dropped: ${metrics.reciprocalPairsDropped}`);
  console.log(`  originals in corpus: ${metrics.originalsInCorpus}`);
  console.log(`  eligible: ${metrics.eligible}`);
  console.log(`  recall@k: ${metrics.recallAtK.toFixed(3)}`);
  console.log(`  recall@5: ${metrics.recallAt5.toFixed(3)}`);
  console.log(`  recall@10: ${metrics.recallAt10.toFixed(3)}`);
  console.log(`  recall@20: ${metrics.recallAt20.toFixed(3)}`);
  console.log(`  flagged: ${metrics.flagged}`);
  console.log(`  correct (strict): ${metrics.correct}`);
  console.log(
    `  precision (strict): ${
      metrics.precision === null ? "n/a (nothing flagged)" : metrics.precision.toFixed(3)
    }`,
  );
  console.log(`  correct (cluster): ${metrics.clusterCorrect}`);
  console.log(
    `  precision (cluster): ${
      metrics.clusterPrecision === null
        ? "n/a (nothing flagged)"
        : metrics.clusterPrecision.toFixed(3)
    }`,
  );
  console.log(`  false positives on negatives: ${metrics.falsePositives}`);
  if (metrics.falsePositiveNumbers.length > 0) {
    console.log(
      `    false positive issues: ${metrics.falsePositiveNumbers
        .map((number) => `#${number}`)
        .join(", ")}`,
    );
  }
  console.log(
    `  model errors: truncated ${metrics.modelErrors.truncated}, ` +
      `invalid_output ${metrics.modelErrors.invalidOutput}, ` +
      `unavailable ${metrics.modelErrors.unavailable}`,
  );
  const errorModels = [
    ["truncated", metrics.modelErrors.modelsByError.truncated],
    ["invalid_output", metrics.modelErrors.modelsByError.invalidOutput],
    ["unavailable", metrics.modelErrors.modelsByError.unavailable],
  ] as const;
  for (const [kind, models] of errorModels) {
    if (models.length > 0) {
      console.log(`    ${kind} models: ${models.join(", ")}`);
    }
  }
  if (metrics.truncatedCalls.length > 0) {
    console.log("    truncated calls:");
    for (const call of metrics.truncatedCalls) {
      console.log(
        `      #${call.number}: completionTokens ${
          call.completionTokens ?? "unknown"
        } of maxTokens ${call.maxTokens ?? "unknown"}`,
      );
    }
  }
  console.log(`  proposed no duplicate: ${metrics.noProposal}`);
  console.log(`  models seen: ${metrics.models.length === 0 ? "none" : metrics.models.join(", ")}`);
  console.log(`  total costUsd: ${metrics.costUsd}`);
}

function printOutcomes(evaluation: RepoEvaluation): void {
  for (const outcome of evaluation.outcomes) {
    const kind = outcome.isPositive ? "positive" : "negative";
    const truth = outcome.groundTruth !== null ? ` ground-truth #${outcome.groundTruth}` : "";
    console.log(
      `  #${outcome.number} ${kind}${truth} retrieved [${outcome.retrieved.join(", ")}] ` +
        `${outcome.status} (${outcome.reasonCode}): ${outcome.reason}`,
    );
    if (outcome.modelError === "truncated") {
      console.log(
        `    truncated: completion tokens ${outcome.completionTokens ?? "unknown"} of maxTokens ${
          outcome.maxTokens ?? "unknown"
        }`,
      );
    }
    if (outcome.quoteNew !== null) {
      console.log(`    quoteNew: ${outcome.quoteNew}`);
    }
    if (outcome.quoteCandidate !== null) {
      console.log(`    quoteCandidate: ${outcome.quoteCandidate}`);
    }
  }
}

function printReviewLists(evaluation: RepoEvaluation): void {
  const clusters = buildDuplicateClusters(evaluation.repo, evaluation.duplicateGraph);
  const wrongOriginals = listWrongOriginals(evaluation.outcomes, clusters, evaluation.repo);
  if (wrongOriginals.length > 0) {
    console.log("  wrong-original cases:");
    for (const entry of wrongOriginals) {
      console.log(
        `    #${entry.number} flagged #${entry.flaggedDuplicateOf}, ground truth #${
          entry.groundTruth ?? "none"
        }, same cluster: ${entry.sameCluster ? "yes" : "no"}`,
      );
    }
  }
  const falsePositives = listFalsePositives(evaluation.outcomes, clusters, evaluation.repo);
  if (falsePositives.length > 0) {
    console.log("  false positives on negatives:");
    for (const entry of falsePositives) {
      const cluster = entry.cluster === null ? "" : `, cluster [${entry.cluster.join(", ")}]`;
      console.log(`    #${entry.number} flagged #${entry.flaggedDuplicateOf ?? "none"}${cluster}`);
    }
  }
}

function pooledMetrics(evaluations: ReadonlyArray<RepoEvaluation>): RepoMetrics {
  return summarizeOutcomes(
    evaluations.flatMap((evaluation) => evaluation.outcomes),
    {
      counts: {
        positives: evaluations.reduce((sum, e) => sum + e.counts.positives, 0),
        reciprocalPairsDropped: evaluations.reduce(
          (sum, e) => sum + e.counts.reciprocalPairsDropped,
          0,
        ),
        originalsInCorpus: evaluations.reduce((sum, e) => sum + e.counts.originalsInCorpus, 0),
        eligible: evaluations.reduce((sum, e) => sum + e.counts.eligible, 0),
      },
      clusters: mergeClusters(
        evaluations.map((evaluation) =>
          buildDuplicateClusters(evaluation.repo, evaluation.duplicateGraph),
        ),
      ),
    },
  );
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
  const parsed = dupesMetadataSchema.safeParse(JSON.parse(content));
  if (!parsed.success) {
    console.error(
      `The file ${filePath} is not a SignalKiln duplicate evaluation results file: ` +
        `${parsed.error.message}`,
    );
    return 1;
  }
  const saved = parsed.data;
  const rescored = rescoreMetadata(saved);
  for (const evaluation of rescored.evaluations) {
    printReviewLists(evaluation);
    printMetrics("repo metrics", evaluation.metrics);
  }
  printMetrics("pooled", rescored.pooled);
  if (force) {
    const metadata = toMetadata(saved.date, saved.mode, saved.retrieval, rescored.evaluations);
    await writeFile(filePath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    console.log(`rescored metadata written back to ${filePath}.`);
  } else {
    console.log("rescore complete; pass --force to write the recomputed metadata back.");
  }
  return 0;
}

/**
 * Replay evaluation of the duplicate check: retrieve top-k earlier issues per
 * report (RRF of three BM25 rankers by default, or the single BM25 ranker with
 * --retrieval bm25), optionally ask the model to pick a duplicate, verify the
 * proposal, and report retrieval and decision metrics. Metadata goes to
 * <repo root>/eval/results; quotes are printed only to the console. With
 * --rescore, all metrics are recomputed from a saved results file without
 * model calls.
 */
async function main(argv: ReadonlyArray<string>): Promise<number> {
  let options: DupesOptions;
  try {
    options = parseDupesArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (options.rescoreFile !== null) {
    return rescoreCommand(options.rescoreFile, options.force);
  }

  // Results live at <repo root>/eval/results, resolved from this file rather
  // than the process working directory. Checked up front so a collision stops
  // the run before any model calls are spent.
  const date = new Date().toISOString().slice(0, 10);
  const mode: DupesMode = options.useModel ? "model" : "no-model";
  const metadataPath = join(
    REPO_ROOT,
    "eval",
    "results",
    resultsFileName(date, mode, options.repo),
  );
  try {
    checkResultsPath(metadataPath, existsSync(metadataPath), options.force);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  if (options.dataDir === null) {
    console.error(`Missing required option --data. ${USAGE}`);
    return 1;
  }
  let recordsByRepo: Map<string, IssueRecord[]>;
  try {
    recordsByRepo = await readRecords(options.dataDir, options.repo);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }

  let client: FireworksClient | null = null;
  if (options.useModel) {
    const apiKey = process.env.FIREWORKS_API_KEY;
    if (apiKey === undefined || apiKey === "") {
      console.error(
        "FIREWORKS_API_KEY is not set, and --no-model was not given. Export the key or pass " +
          "--no-model to evaluate retrieval only.",
      );
      return 1;
    }
    client = createFireworksClient({ apiKey });
  }

  const evaluations: RepoEvaluation[] = [];
  for (const [repo, records] of recordsByRepo) {
    let evaluation: RepoEvaluation;
    try {
      evaluation = await evaluateRepo(repo, records, options, client);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
    console.log(`repo ${repo} (${records.length} issues, retrieval ${options.retrieval})`);
    printOutcomes(evaluation);
    printReviewLists(evaluation);
    printMetrics("repo metrics", evaluation.metrics);
    evaluations.push(evaluation);
  }
  printMetrics("pooled", pooledMetrics(evaluations));

  await mkdir(dirname(metadataPath), { recursive: true });
  await writeFile(
    metadataPath,
    `${JSON.stringify(toMetadata(date, mode, options.retrieval, evaluations), null, 2)}\n`,
    "utf8",
  );
  console.log(`metadata written to ${metadataPath} (issue numbers, statuses and reasons only).`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
