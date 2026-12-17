import type { ClosingPr, IssueRecord } from "@signalkiln/replay";
import { z } from "zod";
import {
  createSeededRandom,
  type ModelErrorKind,
  summarizeCosts,
  type TruncatedCall,
} from "./evaluation.ts";

const DAY_MS = 86_400_000;

export type FixRole = "positive" | "negative";
export type FixMode = "model" | "no-model";

export interface MergedPrSelection {
  readonly number: number;
  readonly mergeCommit: string;
  readonly mergedAt: string;
}

/**
 * The earliest merged closing pull request of an issue, by mergedAt with ties
 * broken by PR number. Unmerged references and references without a merge
 * commit are ignored. Null when the issue has none. Pure.
 */
export function earliestMergedPr(record: IssueRecord): ClosingPr | null {
  const merged = record.closingPrs.filter(
    (pr): pr is ClosingPr & { readonly mergedAt: string; readonly mergeCommit: string } =>
      pr.mergedAt !== null && pr.mergeCommit !== null,
  );
  merged.sort((a, b) => Date.parse(a.mergedAt) - Date.parse(b.mergedAt) || a.number - b.number);
  return merged.at(0) ?? null;
}

/**
 * The issues that have a merged closing PR, with the merge commit and merge
 * time to resolve against the mirror. Pure.
 */
export function issuesWithMergedPr(records: ReadonlyArray<IssueRecord>): MergedPrSelection[] {
  const selections: MergedPrSelection[] = [];
  for (const record of records) {
    const pr = earliestMergedPr(record);
    if (pr === null || pr.mergedAt === null || pr.mergeCommit === null) {
      continue;
    }
    selections.push({
      number: record.number,
      mergeCommit: pr.mergeCommit,
      mergedAt: pr.mergedAt,
    });
  }
  return selections;
}

export interface FixInstants {
  readonly positiveReportedAt: string;
  readonly negativeReportedAt: string;
}

/**
 * The two report instants for an issue: one day after the fix merged (the
 * positive, where the fix is in the past) and one day before (the negative,
 * where it is in the future). Pure.
 */
export function fixInstants(mergedAt: string): FixInstants {
  const epoch = Date.parse(mergedAt);
  return {
    positiveReportedAt: new Date(epoch + DAY_MS).toISOString(),
    negativeReportedAt: new Date(epoch - DAY_MS).toISOString(),
  };
}

/**
 * What the mirror says about one issue. resolved only after the merge commit
 * was found in the mirror.
 */
export interface FixIssueFacts {
  readonly number: number;
  readonly mergeCommit: string;
  readonly mergedAt: string;
  /** Latest tag reachable from mergeCommit~1; null when there is none. */
  readonly reportedTag: string | null;
  /** Creation time of reportedTag, epoch ms; null when there is no tag. */
  readonly tagCreatedAt: number | null;
  /** Expected label of the positive; null when there is no reported tag. */
  readonly expectedLabel: string | null;
}

export interface FixCase {
  readonly number: number;
  readonly role: FixRole;
  readonly reportedAt: string;
  readonly reportedTag: string;
  readonly mergeCommit: string;
  /** Expected label on a positive; null on a negative. */
  readonly expectedLabel: string | null;
  readonly mergedAt: string;
}

export interface FixSelection {
  readonly cases: ReadonlyArray<FixCase>;
  readonly eligibleIssues: number;
  readonly selectedIssues: number;
  /** Issues skipped because no tag is reachable from mergeCommit~1. */
  readonly skippedNoTag: ReadonlyArray<number>;
  /** Issues skipped because the reported tag is not older than mergedAt - 24h. */
  readonly skippedTagTooNew: ReadonlyArray<number>;
}

function seededShuffle<T>(items: ReadonlyArray<T>, seed: number): T[] {
  const shuffled = [...items];
  const random = createSeededRandom(seed);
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
  return shuffled;
}

/**
 * Builds the positive and negative cases from the mirror facts. An issue is
 * eligible only when a tag is reachable from mergeCommit~1 and that tag was
 * created strictly before the negative report instant (mergedAt - 24h), so
 * the negative's search window is non-empty in time. Eligible issues are
 * shuffled with the seed and the first `sample` are kept; each yields a
 * positive and a negative case. Pure.
 */
export function selectFixCases(
  facts: ReadonlyArray<FixIssueFacts>,
  sample: number,
  seed: number,
): FixSelection {
  const eligible: FixIssueFacts[] = [];
  const skippedNoTag: number[] = [];
  const skippedTagTooNew: number[] = [];
  for (const fact of facts) {
    if (fact.reportedTag === null || fact.tagCreatedAt === null || fact.expectedLabel === null) {
      skippedNoTag.push(fact.number);
      continue;
    }
    const negativeEpoch = Date.parse(fixInstants(fact.mergedAt).negativeReportedAt);
    if (fact.tagCreatedAt >= negativeEpoch) {
      skippedTagTooNew.push(fact.number);
      continue;
    }
    eligible.push(fact);
  }
  const selected = seededShuffle(eligible, seed).slice(0, sample);
  const cases: FixCase[] = [];
  for (const fact of selected) {
    if (fact.reportedTag === null || fact.expectedLabel === null) {
      // Excluded above; the check keeps the types honest.
      continue;
    }
    const instants = fixInstants(fact.mergedAt);
    cases.push({
      number: fact.number,
      role: "positive",
      reportedAt: instants.positiveReportedAt,
      reportedTag: fact.reportedTag,
      mergeCommit: fact.mergeCommit,
      expectedLabel: fact.expectedLabel,
      mergedAt: fact.mergedAt,
    });
    cases.push({
      number: fact.number,
      role: "negative",
      reportedAt: instants.negativeReportedAt,
      reportedTag: fact.reportedTag,
      mergeCommit: fact.mergeCommit,
      expectedLabel: null,
      mergedAt: fact.mergedAt,
    });
  }
  return {
    cases,
    eligibleIssues: eligible.length,
    selectedIssues: selected.length,
    skippedNoTag: skippedNoTag.sort((a, b) => a - b),
    skippedTagTooNew: skippedTagTooNew.sort((a, b) => a - b),
  };
}

export const fixReasonCodes = [
  "verified",
  "no-commit",
  "commit-not-in-list",
  "quote-missing",
  "quote-report-not-in-report",
  "quote-commit-not-in-commit",
  "quotes-do-not-match",
  "no-model",
  "no-candidates",
  "model-error",
] as const;
export type FixReasonCode = (typeof fixReasonCodes)[number];

export interface FixItemOutcome {
  readonly number: number;
  readonly role: FixRole;
  readonly reportedAt: string;
  readonly reportedTag: string;
  readonly mergeCommit: string;
  readonly expectedLabel: string | null;
  readonly candidateCount: number;
  /** The merge commit is among the candidates; meaningful on positives. */
  readonly candidateHit: boolean;
  readonly windowSize: number;
  readonly flagged: boolean;
  /** The commit the model proposed, even when verification rejected it. */
  readonly proposalCommit: string | null;
  /** The verified commit; set only when flagged. */
  readonly flaggedCommit: string | null;
  /** The verification label; set only when flagged. */
  readonly flaggedLabel: string | null;
  /** Positive: flagged with the merge commit. Negative: not flagged. */
  readonly correct: boolean;
  /** Positive flagged with the merge commit: label equals expectedLabel. */
  readonly labelCorrect: boolean | null;
  readonly status: string;
  readonly reasonCode: FixReasonCode;
  /** Console only; never written to the results file. */
  readonly reason: string;
  /** Console only; never written to the results file. */
  readonly quoteReport: string | null;
  /** Console only; never written to the results file. */
  readonly quoteCommit: string | null;
  readonly model: string | null;
  readonly finishReason: string | null;
  readonly completionTokens: number | null;
  readonly maxTokens: number | null;
  readonly costUsd: number | null;
  readonly modelError: ModelErrorKind | null;
  /** The model ran and proposed no commit. */
  readonly noCommit: boolean;
}

export interface FixModelErrorCounts {
  readonly truncated: number;
  readonly invalidOutput: number;
  readonly unavailable: number;
  readonly modelsByError: {
    readonly truncated: ReadonlyArray<string>;
    readonly invalidOutput: ReadonlyArray<string>;
    readonly unavailable: ReadonlyArray<string>;
  };
}

export interface FixMetrics {
  readonly positives: number;
  readonly negatives: number;
  readonly candidateHits: number;
  /** Share of positives whose candidates include the merge commit. */
  readonly candidateHitRate: number;
  /** Window sizes over all cases: commits between the reported tag and reportedAt. */
  readonly windowMin: number;
  readonly windowMedian: number;
  readonly windowMax: number;
  readonly flagged: number;
  /** Positives flagged with their merge commit. */
  readonly correctFlags: number;
  /** correctFlags / flagged; null when nothing was flagged. */
  readonly precision: number | null;
  /** Positives flagged with their merge commit / positives. */
  readonly recall: number;
  /** Positives flagged with the merge commit whose label equals the expected one. */
  readonly labelCorrect: number;
  /** Positives flagged with the merge commit, the denominator of label correctness. */
  readonly labelChecked: number;
  /** Negatives that verified any fix. */
  readonly falseFlags: number;
  readonly falseFlagNumbers: ReadonlyArray<number>;
  readonly modelErrors: FixModelErrorCounts;
  readonly truncatedCalls: ReadonlyArray<TruncatedCall>;
  readonly noCommit: number;
  readonly models: ReadonlyArray<string>;
  /** Sum of the costs the provider reported; null when no call reported one. */
  readonly costUsd: number | null;
  /** Model calls whose response included a cost. */
  readonly costReportedCalls: number;
  /** Model calls attempted, including failed ones. */
  readonly totalCalls: number;
}

export function median(values: ReadonlyArray<number>): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle] ?? 0;
  }
  const low = sorted[middle - 1] ?? 0;
  const high = sorted[middle] ?? 0;
  return (low + high) / 2;
}

function isString(value: string | null): value is string {
  return value !== null;
}

function uniqueModels(outcomes: ReadonlyArray<FixItemOutcome>): ReadonlyArray<string> {
  return [...new Set(outcomes.map((outcome) => outcome.model).filter(isString))].sort();
}

/**
 * Aggregates fix outcomes into metrics. Precision counts a verified flag as
 * correct only when it is a positive flagged with its merge commit; a flag on
 * a negative is always incorrect. Recall counts those same positive hits over
 * all positives. Label correctness checks the verification label against the
 * label the ground truth expects. Pure.
 */
export function summarizeFixOutcomes(outcomes: ReadonlyArray<FixItemOutcome>): FixMetrics {
  const positives = outcomes.filter((outcome) => outcome.role === "positive");
  const negatives = outcomes.filter((outcome) => outcome.role === "negative");
  const flagged = outcomes.filter((outcome) => outcome.flagged);
  const positiveHits = positives.filter(
    (outcome) => outcome.flagged && outcome.flaggedCommit === outcome.mergeCommit,
  );
  const windows = outcomes.map((outcome) => outcome.windowSize);
  const labelChecked = positiveHits.filter((outcome) => outcome.labelCorrect !== null);
  const modelError = (kind: ModelErrorKind) =>
    outcomes.filter((outcome) => outcome.modelError === kind);
  const modelErrors: FixModelErrorCounts = {
    truncated: modelError("truncated").length,
    invalidOutput: modelError("invalid_output").length,
    unavailable: modelError("unavailable").length,
    modelsByError: {
      truncated: uniqueModels(modelError("truncated")),
      invalidOutput: uniqueModels(modelError("invalid_output")),
      unavailable: uniqueModels(modelError("unavailable")),
    },
  };
  return {
    positives: positives.length,
    negatives: negatives.length,
    candidateHits: positives.filter((outcome) => outcome.candidateHit).length,
    candidateHitRate:
      positives.length === 0
        ? 0
        : positives.filter((outcome) => outcome.candidateHit).length / positives.length,
    windowMin: windows.length === 0 ? 0 : Math.min(...windows),
    windowMedian: median(windows),
    windowMax: windows.length === 0 ? 0 : Math.max(...windows),
    flagged: flagged.length,
    correctFlags: positiveHits.length,
    precision: flagged.length === 0 ? null : positiveHits.length / flagged.length,
    recall: positives.length === 0 ? 0 : positiveHits.length / positives.length,
    labelCorrect: labelChecked.filter((outcome) => outcome.labelCorrect === true).length,
    labelChecked: labelChecked.length,
    falseFlags: negatives.filter((outcome) => outcome.flagged).length,
    falseFlagNumbers: negatives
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
    noCommit: outcomes.filter((outcome) => outcome.noCommit).length,
    models: uniqueModels(outcomes),
    ...summarizeCosts(outcomes),
  };
}

export interface FixedMetadataIssue {
  readonly number: number;
  readonly role: FixRole;
  readonly reportedAt: string;
  readonly reportedTag: string;
  readonly mergeCommit: string;
  readonly expectedLabel: string | null;
  readonly candidateCount: number;
  readonly candidateHit: boolean;
  readonly windowSize: number;
  readonly flagged: boolean;
  readonly proposalCommit: string | null;
  readonly flaggedCommit: string | null;
  readonly flaggedLabel: string | null;
  readonly correct: boolean;
  readonly labelCorrect: boolean | null;
  readonly status: string;
  readonly reasonCode: FixReasonCode;
  readonly model: string | null;
  readonly finishReason: string | null;
  readonly completionTokens: number | null;
  readonly maxTokens: number | null;
  readonly costUsd: number | null;
  readonly modelError: ModelErrorKind | null;
  readonly noCommit: boolean;
}

export interface FixedMetadata {
  readonly date: string;
  readonly mode: FixMode;
  readonly repo: string;
  readonly sample: number;
  readonly seed: number;
  readonly metrics: FixMetrics;
  readonly issues: ReadonlyArray<FixedMetadataIssue>;
}

function issueToMetadata(outcome: FixItemOutcome): FixedMetadataIssue {
  return {
    number: outcome.number,
    role: outcome.role,
    reportedAt: outcome.reportedAt,
    reportedTag: outcome.reportedTag,
    mergeCommit: outcome.mergeCommit,
    expectedLabel: outcome.expectedLabel,
    candidateCount: outcome.candidateCount,
    candidateHit: outcome.candidateHit,
    windowSize: outcome.windowSize,
    flagged: outcome.flagged,
    proposalCommit: outcome.proposalCommit,
    flaggedCommit: outcome.flaggedCommit,
    flaggedLabel: outcome.flaggedLabel,
    correct: outcome.correct,
    labelCorrect: outcome.labelCorrect,
    status: outcome.status,
    reasonCode: outcome.reasonCode,
    model: outcome.model,
    finishReason: outcome.finishReason,
    completionTokens: outcome.completionTokens,
    maxTokens: outcome.maxTokens,
    costUsd: outcome.costUsd,
    modelError: outcome.modelError,
    noCommit: outcome.noCommit,
  };
}

/**
 * Builds the results file content. Deliberately carries only issue numbers,
 * SHAs, tags, labels, statuses, reason codes and model-call accounting: no
 * titles, no bodies, no quotes. Constructed field by field so no report text
 * can leak through. Pure.
 */
export function toFixedMetadata(
  date: string,
  mode: FixMode,
  repo: string,
  sample: number,
  seed: number,
  outcomes: ReadonlyArray<FixItemOutcome>,
): FixedMetadata {
  return {
    date,
    mode,
    repo,
    sample,
    seed,
    metrics: summarizeFixOutcomes(outcomes),
    issues: outcomes.map(issueToMetadata),
  };
}

const fixedMetadataIssueSchema = z.object({
  number: z.number().int().positive(),
  role: z.enum(["positive", "negative"]),
  reportedAt: z.string(),
  reportedTag: z.string(),
  mergeCommit: z.string(),
  expectedLabel: z.string().nullable(),
  candidateCount: z.number().int().nonnegative(),
  candidateHit: z.boolean(),
  windowSize: z.number().int().nonnegative(),
  flagged: z.boolean(),
  proposalCommit: z.string().nullable(),
  flaggedCommit: z.string().nullable(),
  flaggedLabel: z.string().nullable(),
  correct: z.boolean(),
  labelCorrect: z.boolean().nullable(),
  status: z.string(),
  reasonCode: z.enum(fixReasonCodes),
  model: z.string().nullable(),
  finishReason: z.string().nullable(),
  completionTokens: z.number().nonnegative().nullable(),
  maxTokens: z.number().int().positive().nullable(),
  costUsd: z.number().nullable(),
  modelError: z.enum(["truncated", "invalid_output", "unavailable"]).nullable(),
  noCommit: z.boolean(),
});

/**
 * Schema for a saved results file, validated as untrusted input before
 * rescoring. The saved metrics are ignored on read because rescore recomputes
 * them.
 */
export const fixedMetadataSchema = z.object({
  date: z.string(),
  mode: z.enum(["model", "no-model"]),
  repo: z.string(),
  sample: z.number().int().positive(),
  seed: z.number().int(),
  metrics: z.unknown(),
  issues: z.array(fixedMetadataIssueSchema),
});
export type SavedFixedMetadata = z.output<typeof fixedMetadataSchema>;
type SavedFixedIssue = z.output<typeof fixedMetadataIssueSchema>;

function outcomeFromMetadata(issue: SavedFixedIssue): FixItemOutcome {
  return {
    ...issue,
    reason: issue.reasonCode,
    quoteReport: null,
    quoteCommit: null,
  };
}

/**
 * Recomputes all metrics from a saved results file without git or model
 * calls. Pure: the file content is already validated by fixedMetadataSchema.
 */
export function rescoreFixedMetadata(
  metadata: SavedFixedMetadata,
  proposalCache?: FixedProposalCache | null,
): {
  readonly issues: ReadonlyArray<FixItemOutcome>;
  readonly metrics: FixMetrics;
} {
  const proposals =
    proposalCache?.proposals.reduce(
      (map, proposal) => {
        map.set(proposal.number, proposal);
        return map;
      },
      new Map<
        number,
        {
          readonly sha: string | null;
          readonly quoteReport: string | null;
          readonly quoteCommit: string | null;
        }
      >(),
    ) ?? null;
  const issues = metadata.issues.map((issue) => {
    const outcome = outcomeFromMetadata(issue);
    const proposal = proposals?.get(issue.number);
    if (proposal === undefined) {
      return outcome;
    }
    return {
      ...outcome,
      proposalCommit: proposal.sha,
      quoteReport: proposal.quoteReport,
      quoteCommit: proposal.quoteCommit,
    };
  });
  return { issues, metrics: summarizeFixOutcomes(issues) };
}

/**
 * Builds the results file name from the run date and whether the model ran.
 * The mode is part of the name so a model run never overwrites the no-model
 * run from the same day. Pure.
 */
export function fixedResultsFileName(date: string, mode: FixMode): string {
  return `fixed-${date}-${mode}.json`;
}

export const fixedProposalCacheSchema = z.object({
  date: z.string(),
  proposals: z.array(
    z.object({
      number: z.number().int().positive(),
      sha: z.string().nullable(),
      quoteReport: z.string().nullable(),
      quoteCommit: z.string().nullable(),
    }),
  ),
});
export type FixedProposalCache = z.output<typeof fixedProposalCacheSchema>;

export function fixedProposalCacheFileName(date: string): string {
  return `fixed-${date}-proposals.json`;
}
