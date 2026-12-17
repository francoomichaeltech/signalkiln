import type { IssueRecord } from "@signalkiln/replay";
import { z } from "zod";
import type { RetrievalMode } from "./retrieval.ts";

/**
 * A seeded random generator (mulberry32). The seed makes the negative sample
 * reproducible across runs. Pure.
 */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SelectedItems {
  /** Positives after inverted reciprocal directions are dropped. */
  readonly positives: ReadonlyArray<IssueRecord>;
  /** Positives whose original is in the corpus and was created before them. */
  readonly eligible: ReadonlyArray<IssueRecord>;
  /** Positives whose original number exists in the corpus, whatever its date. */
  readonly originalsInCorpus: number;
  /** Reciprocal directions dropped because the other side is the original. */
  readonly reciprocalPairsDropped: number;
  /** As many non-duplicate issues as eligible positives, drawn with the seed. */
  readonly negatives: ReadonlyArray<IssueRecord>;
}

/**
 * Picks the evaluation items. A positive is eligible only if its original is
 * in the corpus and was created before it: retrieval searches strictly
 * earlier issues, so any other original can never be found. When both
 * directions of a pair are recorded, the direction whose original was created
 * earlier is kept and the inverted direction is dropped (ties break by issue
 * number so exactly one direction survives); the returned positives are the
 * ones left after those drops. Pure.
 */
export function selectEvalItems(records: ReadonlyArray<IssueRecord>, seed: number): SelectedItems {
  const byNumber = new Map(records.map((record) => [record.number, record] as const));
  const allPositives = records.filter((record) => record.duplicateOf !== null);
  const positives: IssueRecord[] = [];
  const eligible: IssueRecord[] = [];
  let originalsInCorpus = 0;
  let reciprocalPairsDropped = 0;
  for (const positive of allPositives) {
    const originalNumber = positive.duplicateOf;
    const original = originalNumber !== null ? byNumber.get(originalNumber) : undefined;
    if (original === undefined) {
      positives.push(positive);
      continue;
    }
    originalsInCorpus += 1;
    const reciprocal = original.duplicateOf === positive.number;
    if (reciprocal) {
      const originalCreatedFirst =
        original.createdAt < positive.createdAt ||
        (original.createdAt === positive.createdAt && original.number < positive.number);
      if (!originalCreatedFirst) {
        reciprocalPairsDropped += 1;
        continue;
      }
      positives.push(positive);
      eligible.push(positive);
      continue;
    }
    positives.push(positive);
    if (original.createdAt < positive.createdAt) {
      eligible.push(positive);
    }
    // Otherwise the original was created at or after the positive, so
    // retrieval can never return it: ineligible, but not a reciprocal drop.
  }
  const pool = records.filter((record) => !record.isDuplicate && record.duplicateOf === null);
  const random = createSeededRandom(seed);
  const shuffled = [...pool];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    const current = shuffled[index];
    const swap = shuffled[swapIndex];
    // The loop bounds guarantee both exist, but noUncheckedIndexedAccess types
    // them as possibly undefined.
    if (current !== undefined && swap !== undefined) {
      shuffled[index] = swap;
      shuffled[swapIndex] = current;
    }
  }
  return {
    positives,
    eligible,
    originalsInCorpus,
    reciprocalPairsDropped,
    negatives: shuffled.slice(0, eligible.length),
  };
}

export interface DuplicateGraphEdge {
  readonly number: number;
  readonly duplicateOf: number;
}

/**
 * Cluster membership keyed by "repo#number" so issue numbers from different
 * repositories never collide when metrics are pooled.
 */
export type ClusterMap = ReadonlyMap<string, ReadonlyArray<number>>;

function clusterKey(repo: string, number: number): string {
  return `${repo}#${number}`;
}

/**
 * Builds duplicate clusters as connected components of the ground-truth
 * duplicateOf graph. Each issue that appears in an edge maps to the sorted
 * list of all members of its component (the same array instance per component,
 * so cluster identity is reference equality). Issues absent from every edge
 * are singletons and have no entry. Pure.
 */
export function buildDuplicateClusters(
  repo: string,
  edges: ReadonlyArray<DuplicateGraphEdge>,
): ClusterMap {
  const parent = new Map<number, number>();
  const find = (node: number): number => {
    let root = node;
    let next = parent.get(root);
    while (next !== undefined && next !== root) {
      root = next;
      next = parent.get(root);
    }
    let cursor = node;
    while (cursor !== root) {
      const step = parent.get(cursor);
      if (step === undefined) {
        break;
      }
      parent.set(cursor, root);
      cursor = step;
    }
    return root;
  };
  for (const edge of edges) {
    if (!parent.has(edge.number)) {
      parent.set(edge.number, edge.number);
    }
    if (!parent.has(edge.duplicateOf)) {
      parent.set(edge.duplicateOf, edge.duplicateOf);
    }
    const rootA = find(edge.number);
    const rootB = find(edge.duplicateOf);
    if (rootA !== rootB) {
      parent.set(rootB, rootA);
    }
  }
  const membersByRoot = new Map<number, number[]>();
  for (const node of parent.keys()) {
    const root = find(node);
    const members = membersByRoot.get(root) ?? [];
    members.push(node);
    membersByRoot.set(root, members);
  }
  const clusters = new Map<string, ReadonlyArray<number>>();
  for (const members of membersByRoot.values()) {
    const sorted = [...members].sort((a, b) => a - b);
    for (const member of sorted) {
      clusters.set(clusterKey(repo, member), sorted);
    }
  }
  return clusters;
}

export function mergeClusters(clusterMaps: ReadonlyArray<ClusterMap>): ClusterMap {
  const merged = new Map<string, ReadonlyArray<number>>();
  for (const map of clusterMaps) {
    for (const [key, members] of map) {
      merged.set(key, members);
    }
  }
  return merged;
}

/**
 * True when the two issues are in the same duplicate cluster. An issue that is
 * in no cluster is a singleton and matches only itself. Pure.
 */
export function isSameCluster(clusters: ClusterMap, repo: string, a: number, b: number): boolean {
  if (a === b) {
    return true;
  }
  const clusterA = clusters.get(clusterKey(repo, a));
  const clusterB = clusters.get(clusterKey(repo, b));
  return clusterA !== undefined && clusterA === clusterB;
}

export type ModelErrorKind = "truncated" | "invalid_output" | "unavailable";

/**
 * Every code an evaluated item can carry. The first nine are the core
 * verification codes; the rest are eval-level outcomes.
 */
export const evalReasonCodes = [
  "verified",
  "no-proposal",
  "candidate-not-in-list",
  "quote-missing",
  "quote-too-short",
  "quote-new-not-in-issue",
  "quote-candidate-not-in-issue",
  "quotes-do-not-match",
  "template-quote",
  "no-model",
  "no-candidates",
  "model-error",
] as const;
export type EvalReasonCode = (typeof evalReasonCodes)[number];

export type ItemRole = "positive" | "negative";

export interface ItemOutcome {
  readonly repo: string;
  readonly number: number;
  readonly isPositive: boolean;
  readonly groundTruth: number | null;
  readonly originalInCorpus: boolean;
  readonly originalInTopK: boolean;
  /** 1-based rank of the original in the retrieval, null if absent. */
  readonly originalRank: number | null;
  readonly retrieved: ReadonlyArray<number>;
  readonly flagged: boolean;
  /** The verified duplicate target; set only when flagged. */
  readonly flaggedDuplicateOf: number | null;
  /** The model's raw proposal, recorded even when verification rejected it. */
  readonly proposalDuplicateOf: number | null;
  readonly status: string;
  /** Stable code for the outcome, suitable for the results file. */
  readonly reasonCode: EvalReasonCode;
  /** Prose reason for the console; never written to the results file. */
  readonly reason: string;
  /** Console-review only; never written to the metadata file. */
  readonly quoteNew: string | null;
  /** Console-review only; never written to the metadata file. */
  readonly quoteCandidate: string | null;
  readonly model: string | null;
  readonly finishReason: string | null;
  readonly completionTokens: number | null;
  readonly maxTokens: number | null;
  readonly costUsd: number | null;
  /** The model call failed with this kind; counted separately from noProposal. */
  readonly modelError: ModelErrorKind | null;
  /** The model ran but proposed no duplicate. */
  readonly noProposal: boolean;
}

export interface RepoCounts {
  /** Positives after inverted reciprocal directions are dropped. */
  readonly positives: number;
  readonly reciprocalPairsDropped: number;
  readonly originalsInCorpus: number;
  readonly eligible: number;
}

export function sumCounts(counts: ReadonlyArray<RepoCounts>): RepoCounts {
  return {
    positives: counts.reduce((sum, count) => sum + count.positives, 0),
    reciprocalPairsDropped: counts.reduce((sum, count) => sum + count.reciprocalPairsDropped, 0),
    originalsInCorpus: counts.reduce((sum, count) => sum + count.originalsInCorpus, 0),
    eligible: counts.reduce((sum, count) => sum + count.eligible, 0),
  };
}

export interface ModelErrorCounts {
  readonly truncated: number;
  readonly invalidOutput: number;
  readonly unavailable: number;
  readonly modelsByError: {
    readonly truncated: ReadonlyArray<string>;
    readonly invalidOutput: ReadonlyArray<string>;
    readonly unavailable: ReadonlyArray<string>;
  };
}

export interface TruncatedCall {
  readonly number: number;
  readonly completionTokens: number | null;
  readonly maxTokens: number | null;
}

export interface RepoMetrics {
  readonly positives: number;
  readonly negatives: number;
  readonly reciprocalPairsDropped: number;
  readonly originalsInCorpus: number;
  readonly eligible: number;
  /** Original in the top-k, over eligible positives only. */
  readonly recallAtK: number;
  /** Recall at 5, 10 and 20 over eligible positives. */
  readonly recallAt5: number;
  readonly recallAt10: number;
  readonly recallAt20: number;
  readonly flagged: number;
  /** Strict: flagged original equals ground truth. */
  readonly correct: number;
  /** Strict precision: correct / flagged; null when nothing was flagged. */
  readonly precision: number | null;
  /** Cluster: flagged candidate is in the same ground-truth cluster as the item. */
  readonly clusterCorrect: number;
  /** Cluster precision: clusterCorrect / flagged; null when nothing was flagged. */
  readonly clusterPrecision: number | null;
  readonly falsePositives: number;
  /** Issue numbers of flagged negatives, sorted, so each can be reviewed. */
  readonly falsePositiveNumbers: ReadonlyArray<number>;
  readonly modelErrors: ModelErrorCounts;
  /** Truncated calls with their token counts, for checking the limit was hit. */
  readonly truncatedCalls: ReadonlyArray<TruncatedCall>;
  readonly noProposal: number;
  readonly models: ReadonlyArray<string>;
  /** Sum of the costs the provider reported; null when no call reported one. */
  readonly costUsd: number | null;
  /** Model calls whose response included a cost. */
  readonly costReportedCalls: number;
  /** Model calls attempted, including failed ones. */
  readonly totalCalls: number;
}

function isStrictCorrect(outcome: ItemOutcome): boolean {
  return (
    outcome.flagged && outcome.isPositive && outcome.flaggedDuplicateOf === outcome.groundTruth
  );
}

function isClusterCorrect(outcome: ItemOutcome, clusters: ClusterMap): boolean {
  if (!outcome.flagged || !outcome.isPositive || outcome.flaggedDuplicateOf === null) {
    // Negatives stay false positives under both scorings: a flag on a
    // negative is never correct, whatever cluster it lands in.
    return false;
  }
  return isSameCluster(clusters, outcome.repo, outcome.number, outcome.flaggedDuplicateOf);
}

function isString(value: string | null): value is string {
  return value !== null;
}

function uniqueModels(outcomes: ReadonlyArray<ItemOutcome>): ReadonlyArray<string> {
  return [...new Set(outcomes.map((outcome) => outcome.model).filter(isString))].sort();
}

/**
 * Sums the costs the provider reported across outcomes, with how many calls
 * were made and how many reported a cost. Null when no call reported a cost,
 * so output can say "cost not reported" instead of a misleading zero; a sum
 * over only some calls is never presented as the full total without its
 * counts. Prices are never estimated. A call is an outcome that reached the
 * model: everything except the no-model and no-candidates outcomes. Pure.
 */
export function summarizeCosts(
  outcomes: ReadonlyArray<{
    readonly costUsd: number | null;
    readonly reasonCode: string;
  }>,
): {
  readonly costUsd: number | null;
  readonly costReportedCalls: number;
  readonly totalCalls: number;
} {
  const reported = outcomes.filter(
    (outcome): outcome is { readonly costUsd: number; readonly reasonCode: string } =>
      outcome.costUsd !== null,
  );
  const totalCalls = outcomes.filter(
    (outcome) => outcome.reasonCode !== "no-model" && outcome.reasonCode !== "no-candidates",
  ).length;
  if (reported.length === 0) {
    return { costUsd: null, costReportedCalls: 0, totalCalls };
  }
  return {
    costUsd: reported.reduce((sum, outcome) => sum + outcome.costUsd, 0),
    costReportedCalls: reported.length,
    totalCalls,
  };
}

/**
 * Renders the total cost for the console: the plain sum when every call
 * reported one, the sum with "N of M calls reported a cost" when only some
 * did, and "cost not reported" (with the counts when any call was made) when
 * none did. A partial sum is never presented as the full total. Pure.
 */
export function formatTotalCost(summary: {
  readonly costUsd: number | null;
  readonly costReportedCalls: number;
  readonly totalCalls: number;
}): string {
  if (summary.costUsd === null) {
    return summary.totalCalls === 0
      ? "cost not reported"
      : `cost not reported (0 of ${summary.totalCalls} calls reported a cost)`;
  }
  if (summary.costReportedCalls < summary.totalCalls) {
    return `${summary.costUsd} (${summary.costReportedCalls} of ${summary.totalCalls} calls reported a cost)`;
  }
  return `${summary.costUsd}`;
}

function recallAt(
  positives: ReadonlyArray<ItemOutcome>,
  eligible: number,
  maxRank: number,
): number {
  if (eligible === 0) {
    return 0;
  }
  const within = positives.filter(
    (outcome) => outcome.originalRank !== null && outcome.originalRank <= maxRank,
  ).length;
  return within / eligible;
}

export interface SummarizeOptions {
  readonly counts: RepoCounts;
  readonly clusters: ClusterMap;
}

/**
 * Aggregates item outcomes into metrics. Recall@k counts an eligible positive
 * as retrieved only when its original ranks within the top k. Two precisions
 * are reported: strict (the flagged original is the ground truth) and cluster
 * (the flagged candidate sits in the same ground-truth cluster as the item).
 * Pure.
 */
export function summarizeOutcomes(
  outcomes: ReadonlyArray<ItemOutcome>,
  options: SummarizeOptions,
): RepoMetrics {
  const positives = outcomes.filter((outcome) => outcome.isPositive);
  const negatives = outcomes.filter((outcome) => !outcome.isPositive);
  const flagged = outcomes.filter((outcome) => outcome.flagged);
  const correct = outcomes.filter(isStrictCorrect);
  const clusterCorrect = outcomes.filter((outcome) => isClusterCorrect(outcome, options.clusters));
  const eligible = positives.length;
  const modelErrors: ModelErrorCounts = {
    truncated: outcomes.filter((outcome) => outcome.modelError === "truncated").length,
    invalidOutput: outcomes.filter((outcome) => outcome.modelError === "invalid_output").length,
    unavailable: outcomes.filter((outcome) => outcome.modelError === "unavailable").length,
    modelsByError: {
      truncated: uniqueModels(outcomes.filter((outcome) => outcome.modelError === "truncated")),
      invalidOutput: uniqueModels(
        outcomes.filter((outcome) => outcome.modelError === "invalid_output"),
      ),
      unavailable: uniqueModels(outcomes.filter((outcome) => outcome.modelError === "unavailable")),
    },
  };
  return {
    positives: options.counts.positives,
    negatives: negatives.length,
    reciprocalPairsDropped: options.counts.reciprocalPairsDropped,
    originalsInCorpus: options.counts.originalsInCorpus,
    eligible: options.counts.eligible,
    recallAtK:
      eligible === 0 ? 0 : positives.filter((outcome) => outcome.originalInTopK).length / eligible,
    recallAt5: recallAt(positives, eligible, 5),
    recallAt10: recallAt(positives, eligible, 10),
    recallAt20: recallAt(positives, eligible, 20),
    flagged: flagged.length,
    correct: correct.length,
    precision: flagged.length === 0 ? null : correct.length / flagged.length,
    clusterCorrect: clusterCorrect.length,
    clusterPrecision: flagged.length === 0 ? null : clusterCorrect.length / flagged.length,
    falsePositives: negatives.filter((outcome) => outcome.flagged).length,
    falsePositiveNumbers: negatives
      .filter((outcome) => outcome.flagged)
      .map((outcome) => outcome.number)
      .sort((a, b) => a - b),
    modelErrors,
    truncatedCalls: outcomes
      .filter((outcome) => outcome.modelError === "truncated")
      .map((outcome) => ({
        number: outcome.number,
        completionTokens: outcome.completionTokens,
        maxTokens: outcome.maxTokens,
      }))
      .sort((a, b) => a.number - b.number),
    noProposal: outcomes.filter((outcome) => outcome.noProposal).length,
    models: uniqueModels(outcomes),
    ...summarizeCosts(outcomes),
  };
}

export interface WrongOriginalCase {
  readonly number: number;
  readonly flaggedDuplicateOf: number;
  readonly groundTruth: number | null;
  /** Whether the flagged candidate is in the same cluster as the item. */
  readonly sameCluster: boolean;
}

export interface FalsePositiveDetail {
  readonly number: number;
  readonly flaggedDuplicateOf: number | null;
  /** Sorted members of the flagged candidate's cluster, or null when it has none. */
  readonly cluster: ReadonlyArray<number> | null;
}

/**
 * Positives that were flagged with a candidate other than their ground-truth
 * original, with whether that candidate is in the same cluster. Pure.
 */
export function listWrongOriginals(
  outcomes: ReadonlyArray<ItemOutcome>,
  clusters: ClusterMap,
  repo: string,
): WrongOriginalCase[] {
  const cases: WrongOriginalCase[] = [];
  for (const outcome of outcomes) {
    if (!outcome.flagged || !outcome.isPositive || outcome.flaggedDuplicateOf === null) {
      continue;
    }
    if (outcome.flaggedDuplicateOf === outcome.groundTruth) {
      continue;
    }
    cases.push({
      number: outcome.number,
      flaggedDuplicateOf: outcome.flaggedDuplicateOf,
      groundTruth: outcome.groundTruth,
      sameCluster: isSameCluster(clusters, repo, outcome.number, outcome.flaggedDuplicateOf),
    });
  }
  return cases;
}

/**
 * Flagged negatives with the candidate they were flagged as, and that
 * candidate's cluster when it has one. Pure.
 */
export function listFalsePositives(
  outcomes: ReadonlyArray<ItemOutcome>,
  clusters: ClusterMap,
  repo: string,
): FalsePositiveDetail[] {
  const details: FalsePositiveDetail[] = [];
  for (const outcome of outcomes) {
    if (outcome.isPositive || !outcome.flagged) {
      continue;
    }
    details.push({
      number: outcome.number,
      flaggedDuplicateOf: outcome.flaggedDuplicateOf,
      cluster:
        outcome.flaggedDuplicateOf === null
          ? null
          : (clusters.get(clusterKey(repo, outcome.flaggedDuplicateOf)) ?? null),
    });
  }
  return details;
}

export interface RepoEvaluation {
  readonly repo: string;
  readonly counts: RepoCounts;
  readonly duplicateGraph: ReadonlyArray<DuplicateGraphEdge>;
  readonly metrics: RepoMetrics;
  readonly outcomes: ReadonlyArray<ItemOutcome>;
}

export type DupesMode = "model" | "no-model";

export interface DupesMetadataIssue {
  readonly number: number;
  readonly role: ItemRole;
  readonly groundTruth: number | null;
  readonly originalInCorpus: boolean;
  readonly originalInTopK: boolean;
  readonly originalRank: number | null;
  readonly retrieved: ReadonlyArray<number>;
  readonly flagged: boolean;
  readonly proposalDuplicateOf: number | null;
  readonly correct: boolean;
  readonly status: string;
  readonly reasonCode: EvalReasonCode;
  readonly model: string | null;
  readonly finishReason: string | null;
  readonly completionTokens: number | null;
  readonly maxTokens: number | null;
  readonly costUsd: number | null;
  readonly modelError: ModelErrorKind | null;
  readonly noProposal: boolean;
}

export interface DupesMetadataRepo {
  readonly repo: string;
  readonly counts: RepoCounts;
  readonly metrics: RepoMetrics;
  readonly duplicateGraph: ReadonlyArray<DuplicateGraphEdge>;
  readonly wrongOriginals: ReadonlyArray<WrongOriginalCase>;
  readonly falsePositiveDetails: ReadonlyArray<FalsePositiveDetail>;
  readonly issues: ReadonlyArray<DupesMetadataIssue>;
}

export interface DupesMetadata {
  readonly date: string;
  readonly mode: DupesMode;
  readonly retrieval: RetrievalMode;
  readonly pooled: RepoMetrics;
  readonly repos: ReadonlyArray<DupesMetadataRepo>;
}

function issueToMetadata(outcome: ItemOutcome): DupesMetadataIssue {
  return {
    number: outcome.number,
    role: outcome.isPositive ? "positive" : "negative",
    groundTruth: outcome.groundTruth,
    originalInCorpus: outcome.originalInCorpus,
    originalInTopK: outcome.originalInTopK,
    originalRank: outcome.originalRank,
    retrieved: outcome.retrieved,
    flagged: outcome.flagged,
    proposalDuplicateOf: outcome.proposalDuplicateOf,
    correct: isStrictCorrect(outcome),
    status: outcome.status,
    reasonCode: outcome.reasonCode,
    model: outcome.model,
    finishReason: outcome.finishReason,
    completionTokens: outcome.completionTokens,
    maxTokens: outcome.maxTokens,
    costUsd: outcome.costUsd,
    modelError: outcome.modelError,
    noProposal: outcome.noProposal,
  };
}

/**
 * Builds the metadata file content. Deliberately carries only issue numbers,
 * roles, statuses, reason codes and model-call accounting: no titles, no
 * bodies, no quotes. Constructed field by field so no record can leak
 * through, and rich enough that rescoreMetadata can recompute every metric
 * without the model. Pure.
 */
export function toMetadata(
  date: string,
  mode: DupesMode,
  retrieval: RetrievalMode,
  repos: ReadonlyArray<RepoEvaluation>,
): DupesMetadata {
  const clusters = mergeClusters(
    repos.map((repo) => buildDuplicateClusters(repo.repo, repo.duplicateGraph)),
  );
  return {
    date,
    mode,
    retrieval,
    pooled: summarizeOutcomes(
      repos.flatMap((repo) => repo.outcomes),
      { counts: sumCounts(repos.map((repo) => repo.counts)), clusters },
    ),
    repos: repos.map((repo) => {
      const repoClusters = buildDuplicateClusters(repo.repo, repo.duplicateGraph);
      return {
        repo: repo.repo,
        counts: repo.counts,
        metrics: repo.metrics,
        duplicateGraph: repo.duplicateGraph,
        wrongOriginals: listWrongOriginals(repo.outcomes, repoClusters, repo.repo),
        falsePositiveDetails: listFalsePositives(repo.outcomes, repoClusters, repo.repo),
        issues: repo.outcomes.map(issueToMetadata),
      };
    }),
  };
}

const repoCountsSchema = z.object({
  positives: z.number().int().nonnegative(),
  reciprocalPairsDropped: z.number().int().nonnegative(),
  originalsInCorpus: z.number().int().nonnegative(),
  eligible: z.number().int().nonnegative(),
});

const duplicateGraphEdgeSchema = z.object({
  number: z.number().int().positive(),
  duplicateOf: z.number().int().positive(),
});

const metadataIssueSchema = z.object({
  number: z.number().int().positive(),
  role: z.enum(["positive", "negative"]),
  groundTruth: z.number().int().positive().nullable(),
  originalInCorpus: z.boolean(),
  originalInTopK: z.boolean(),
  originalRank: z.number().int().positive().nullable(),
  retrieved: z.array(z.number().int().positive()),
  flagged: z.boolean(),
  proposalDuplicateOf: z.number().int().positive().nullable(),
  correct: z.boolean(),
  status: z.string(),
  reasonCode: z.enum(evalReasonCodes),
  model: z.string().nullable(),
  finishReason: z.string().nullable(),
  completionTokens: z.number().nonnegative().nullable(),
  maxTokens: z.number().int().positive().nullable(),
  costUsd: z.number().nullable(),
  modelError: z.enum(["truncated", "invalid_output", "unavailable"]).nullable(),
  noProposal: z.boolean(),
});

const metadataRepoSchema = z.object({
  repo: z.string(),
  counts: repoCountsSchema,
  // Recomputed on rescore, so the saved value is ignored.
  metrics: z.unknown(),
  duplicateGraph: z.array(duplicateGraphEdgeSchema),
  wrongOriginals: z.unknown(),
  falsePositiveDetails: z.unknown(),
  issues: z.array(metadataIssueSchema),
});

/**
 * Schema for a saved results file, validated as untrusted input before
 * rescoring. The saved metrics and derived lists are ignored on read because
 * rescore recomputes them.
 */
export const dupesMetadataSchema = z.object({
  date: z.string(),
  mode: z.enum(["model", "no-model"]),
  retrieval: z.enum(["rrf", "bm25"]),
  pooled: z.unknown(),
  repos: z.array(metadataRepoSchema),
});
export type SavedDupesMetadata = z.output<typeof dupesMetadataSchema>;
type SavedMetadataIssue = z.output<typeof metadataIssueSchema>;

function outcomeFromMetadata(repo: string, issue: SavedMetadataIssue): ItemOutcome {
  return {
    repo,
    number: issue.number,
    isPositive: issue.role === "positive",
    groundTruth: issue.groundTruth,
    originalInCorpus: issue.originalInCorpus,
    originalInTopK: issue.originalInTopK,
    originalRank: issue.originalRank,
    retrieved: issue.retrieved,
    flagged: issue.flagged,
    flaggedDuplicateOf: issue.flagged ? issue.proposalDuplicateOf : null,
    proposalDuplicateOf: issue.proposalDuplicateOf,
    status: issue.status,
    reasonCode: issue.reasonCode,
    reason: issue.reasonCode,
    quoteNew: null,
    quoteCandidate: null,
    model: issue.model,
    finishReason: issue.finishReason,
    completionTokens: issue.completionTokens,
    maxTokens: issue.maxTokens,
    costUsd: issue.costUsd,
    modelError: issue.modelError,
    noProposal: issue.noProposal,
  };
}

/**
 * Recomputes all metrics from a saved results file without any model calls.
 * Pure: the file content is already validated by dupesMetadataSchema.
 */
export function rescoreMetadata(metadata: SavedDupesMetadata): {
  readonly evaluations: ReadonlyArray<RepoEvaluation>;
  readonly pooled: RepoMetrics;
} {
  const evaluations: RepoEvaluation[] = metadata.repos.map((saved) => {
    const clusters = buildDuplicateClusters(saved.repo, saved.duplicateGraph);
    const outcomes = saved.issues.map((issue) => outcomeFromMetadata(saved.repo, issue));
    return {
      repo: saved.repo,
      counts: saved.counts,
      duplicateGraph: saved.duplicateGraph,
      metrics: summarizeOutcomes(outcomes, { counts: saved.counts, clusters }),
      outcomes,
    };
  });
  const pooled = summarizeOutcomes(
    evaluations.flatMap((evaluation) => evaluation.outcomes),
    {
      counts: sumCounts(evaluations.map((evaluation) => evaluation.counts)),
      clusters: mergeClusters(
        evaluations.map((evaluation) =>
          buildDuplicateClusters(evaluation.repo, evaluation.duplicateGraph),
        ),
      ),
    },
  );
  return { evaluations, pooled };
}

/**
 * Builds the results file name from the run date, whether the model ran, and
 * the repository (or "all" when every repository in the export was evaluated).
 * Repository names are sanitized because OWNER/NAME contains a slash. Pure.
 */
export function resultsFileName(date: string, mode: DupesMode, repo: string | null): string {
  const repoPart = repo === null ? "all" : repo.replace(/[^a-zA-Z0-9._-]/g, "-");
  return `dupes-${date}-${mode}-${repoPart}.json`;
}

/**
 * Refuses to overwrite an existing results file unless --force was given.
 * Pure.
 */
export function checkResultsPath(path: string, fileExists: boolean, force: boolean): void {
  if (fileExists && !force) {
    throw new Error(
      `${path} already exists. Pass --force to overwrite it, or run a different date, mode or repository.`,
    );
  }
}
