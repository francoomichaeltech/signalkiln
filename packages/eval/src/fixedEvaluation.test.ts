import type { IssueRecord } from "@signalkiln/replay";
import { describe, expect, it } from "vitest";
import { formatTotalCost } from "./evaluation.ts";
import {
  type FixIssueFacts,
  type FixItemOutcome,
  fixedMetadataSchema,
  fixedProposalCacheFileName,
  fixedResultsFileName,
  fixInstants,
  issuesWithMergedPr,
  median,
  rescoreFixedMetadata,
  selectFixCases,
  summarizeFixOutcomes,
  toFixedMetadata,
} from "./fixedEvaluation.ts";

function record(overrides: Partial<IssueRecord>): IssueRecord {
  return {
    repo: "owner/name",
    number: 1,
    title: "title",
    body: null,
    createdAt: "2024-01-01T00:00:00Z",
    closedAt: "2024-02-01T00:00:00Z",
    stateReason: "completed",
    labels: [],
    isDuplicate: false,
    duplicateOf: null,
    duplicateOfSource: null,
    duplicatedBy: [],
    closingPrs: [],
    ...overrides,
  };
}

function pr(
  overrides: Partial<{ number: number; mergedAt: string | null; mergeCommit: string | null }>,
) {
  return { number: 1, mergedAt: null, mergeCommit: null, ...overrides };
}

describe("issuesWithMergedPr", () => {
  it("takes the earliest merged closing PR by mergedAt, ties by number", () => {
    const selection = issuesWithMergedPr([
      record({
        number: 10,
        closingPrs: [
          pr({ number: 5, mergedAt: "2024-06-02T00:00:00Z", mergeCommit: "b".repeat(40) }),
          pr({ number: 3, mergedAt: "2024-06-01T00:00:00Z", mergeCommit: "a".repeat(40) }),
          pr({ number: 4, mergedAt: null, mergeCommit: null }),
        ],
      }),
    ]);
    expect(selection).toEqual([
      { number: 10, mergeCommit: "a".repeat(40), mergedAt: "2024-06-01T00:00:00Z" },
    ]);
  });

  it("ignores merged references without a merge commit and unmerged PRs", () => {
    expect(
      issuesWithMergedPr([
        record({
          number: 11,
          closingPrs: [pr({ number: 7, mergedAt: "2024-06-01T00:00:00Z", mergeCommit: null })],
        }),
        record({
          number: 12,
          closingPrs: [pr({ number: 8, mergedAt: null, mergeCommit: "c".repeat(40) })],
        }),
        record({ number: 13, closingPrs: [] }),
      ]),
    ).toEqual([]);
  });
});

describe("fixInstants", () => {
  it("reports one day after and one day before the merge, as ISO UTC", () => {
    const instants = fixInstants("2024-06-01T12:00:00Z");
    expect(instants.positiveReportedAt).toBe("2024-06-02T12:00:00.000Z");
    expect(instants.negativeReportedAt).toBe("2024-05-31T12:00:00.000Z");
  });
});

const MERGED_AT = "2024-06-01T12:00:00Z";
const NEGATIVE_EPOCH = Date.parse("2024-05-31T12:00:00Z");

function fact(number: number, overrides: Partial<FixIssueFacts> = {}): FixIssueFacts {
  return {
    number,
    mergeCommit: `${number}`.padStart(40, "a"),
    mergedAt: MERGED_AT,
    reportedTag: "v1.0.0",
    tagCreatedAt: Date.parse("2024-05-01T12:00:00Z"),
    expectedLabel: "likely-fixed:v1.1.0",
    ...overrides,
  };
}

describe("selectFixCases", () => {
  it("drops issues without a reachable tag and whose tag is not older than mergedAt - 24h", () => {
    const selection = selectFixCases(
      [
        fact(1),
        fact(2, { reportedTag: null, tagCreatedAt: null, expectedLabel: null }),
        // Created 18h before the merge, so after mergedAt - 24h: too new.
        fact(3, { tagCreatedAt: Date.parse("2024-05-31T18:00:00Z") }),
        // Created exactly at mergedAt - 24h: still not older, so skipped.
        fact(4, { tagCreatedAt: NEGATIVE_EPOCH }),
      ],
      10,
      42,
    );
    expect(selection.skippedNoTag).toEqual([2]);
    expect(selection.skippedTagTooNew).toEqual([3, 4]);
    expect(selection.eligibleIssues).toBe(1);
    expect(selection.selectedIssues).toBe(1);
    expect(selection.cases.map((fixCase) => [fixCase.number, fixCase.role])).toEqual([
      [1, "positive"],
      [1, "negative"],
    ]);
  });

  it("gives the positive the expected label and the negative none", () => {
    const selection = selectFixCases([fact(7)], 10, 42);
    const positive = selection.cases.find((fixCase) => fixCase.role === "positive");
    const negative = selection.cases.find((fixCase) => fixCase.role === "negative");
    expect(positive?.reportedAt).toBe("2024-06-02T12:00:00.000Z");
    expect(positive?.expectedLabel).toBe("likely-fixed:v1.1.0");
    expect(negative?.reportedAt).toBe("2024-05-31T12:00:00.000Z");
    expect(negative?.expectedLabel).toBeNull();
    expect(positive?.mergeCommit).toBe(negative?.mergeCommit);
  });

  it("samples deterministically with the seed and caps at the sample size", () => {
    const facts = [1, 2, 3, 4, 5, 6].map((number) => fact(number));
    const first = selectFixCases(facts, 3, 42);
    const repeat = selectFixCases(facts, 3, 42);
    const other = selectFixCases(facts, 3, 7);
    expect(first.selectedIssues).toBe(3);
    expect(first.cases).toHaveLength(6);
    expect(first.cases).toEqual(repeat.cases);
    // Different seeds sample differently over enough items.
    expect(other.cases).not.toEqual(first.cases);
  });
});

describe("median", () => {
  it("takes the middle value for an odd count and the mean of the middle two otherwise", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

function outcome(overrides: Partial<FixItemOutcome>): FixItemOutcome {
  return {
    number: 1,
    role: "positive",
    reportedAt: "2024-06-02T12:00:00.000Z",
    reportedTag: "v1.0.0",
    mergeCommit: "a".repeat(40),
    expectedLabel: "fixed-unreleased",
    candidateCount: 3,
    candidateHit: true,
    windowSize: 5,
    flagged: false,
    proposalCommit: null,
    flaggedCommit: null,
    flaggedLabel: null,
    correct: false,
    labelCorrect: null,
    status: "Unverified",
    reasonCode: "no-model",
    reason: "",
    quoteReport: null,
    quoteCommit: null,
    model: null,
    finishReason: null,
    completionTokens: null,
    maxTokens: null,
    costUsd: null,
    modelError: null,
    noCommit: false,
    ...overrides,
  };
}

describe("summarizeFixOutcomes", () => {
  it("computes hit rate, windows, precision, recall, labels and false flags", () => {
    const metrics = summarizeFixOutcomes([
      // Positive, flagged with the merge commit and the expected label.
      outcome({
        number: 1,
        candidateHit: true,
        flagged: true,
        flaggedCommit: "a".repeat(40),
        flaggedLabel: "fixed-unreleased",
        correct: true,
        labelCorrect: true,
        windowSize: 1,
        reasonCode: "verified",
        costUsd: 0.01,
      }),
      // Positive, candidate hit but nothing flagged: a recall miss.
      outcome({ number: 2, windowSize: 2 }),
      // Positive, flagged with the wrong commit: an incorrect flag.
      outcome({
        number: 3,
        candidateHit: false,
        flagged: true,
        proposalCommit: "b".repeat(40),
        flaggedCommit: "b".repeat(40),
        flaggedLabel: "fixed-unreleased",
        windowSize: 3,
        reasonCode: "verified",
      }),
      // Positive, flagged with the merge commit but the wrong label.
      outcome({
        number: 4,
        flagged: true,
        flaggedCommit: "a".repeat(40),
        flaggedLabel: "likely-fixed:v9.9.9",
        correct: true,
        labelCorrect: false,
        windowSize: 10,
        reasonCode: "verified",
      }),
      // Negative, correctly unflagged.
      outcome({ number: 5, role: "negative", expectedLabel: null, correct: true, windowSize: 20 }),
      // Negative, flagged: a false flag, from a call that failed truncated.
      outcome({
        number: 6,
        role: "negative",
        expectedLabel: null,
        flagged: true,
        proposalCommit: "c".repeat(40),
        flaggedCommit: "c".repeat(40),
        flaggedLabel: "fixed-unreleased",
        windowSize: 30,
        reasonCode: "model-error",
        modelError: "truncated",
        completionTokens: 1000,
        maxTokens: 1000,
        model: "m1",
      }),
    ]);
    expect(metrics.positives).toBe(4);
    expect(metrics.negatives).toBe(2);
    expect(metrics.candidateHits).toBe(3);
    expect(metrics.candidateHitRate).toBe(0.75);
    expect(metrics.windowMin).toBe(1);
    expect(metrics.windowMedian).toBe(6.5);
    expect(metrics.windowMax).toBe(30);
    expect(metrics.flagged).toBe(4);
    expect(metrics.correctFlags).toBe(2);
    expect(metrics.precision).toBe(0.5);
    expect(metrics.recall).toBe(0.5);
    expect(metrics.labelChecked).toBe(2);
    expect(metrics.labelCorrect).toBe(1);
    expect(metrics.falseFlags).toBe(1);
    expect(metrics.falseFlagNumbers).toEqual([6]);
    expect(metrics.modelErrors.truncated).toBe(1);
    expect(metrics.truncatedCalls).toEqual([
      { number: 6, completionTokens: 1000, maxTokens: 1000 },
    ]);
    expect(metrics.models).toEqual(["m1"]);
    // Four outcomes reached the model; only the first response carried a cost,
    // so the sum is partial and is reported with its counts.
    expect(metrics.costUsd).toBe(0.01);
    expect(metrics.costReportedCalls).toBe(1);
    expect(metrics.totalCalls).toBe(4);
  });

  it("reports null precision when nothing was flagged and zero-safe windows", () => {
    const metrics = summarizeFixOutcomes([]);
    expect(metrics.precision).toBeNull();
    expect(metrics.windowMin).toBe(0);
    expect(metrics.windowMedian).toBe(0);
    expect(metrics.windowMax).toBe(0);
    expect(metrics.recall).toBe(0);
    expect(metrics.costUsd).toBeNull();
    expect(metrics.costReportedCalls).toBe(0);
    expect(metrics.totalCalls).toBe(0);
  });

  it("keeps the cost null when no call reported one, and never counts no-model runs", () => {
    const metrics = summarizeFixOutcomes([
      outcome({ number: 1, reasonCode: "model-error", modelError: "unavailable" }),
      outcome({ number: 1, role: "negative", expectedLabel: null, correct: true }),
    ]);
    expect(metrics.costUsd).toBeNull();
    expect(metrics.costReportedCalls).toBe(0);
    // Only the failed call counts; the no-model negative does not.
    expect(metrics.totalCalls).toBe(1);
    expect(formatTotalCost(metrics)).toBe("cost not reported (0 of 1 calls reported a cost)");
  });

  it("reports the full sum plainly when every call reported a cost", () => {
    const metrics = summarizeFixOutcomes([
      outcome({ number: 1, reasonCode: "verified", costUsd: 0.01 }),
      outcome({
        number: 1,
        role: "negative",
        expectedLabel: null,
        correct: true,
        reasonCode: "no-commit",
        costUsd: 0.02,
      }),
    ]);
    expect(metrics.costUsd).toBe(0.03);
    expect(metrics.costReportedCalls).toBe(2);
    expect(metrics.totalCalls).toBe(2);
    expect(formatTotalCost(metrics)).toBe("0.03");
  });
});

describe("toFixedMetadata and rescoreFixedMetadata", () => {
  it("names the proposal cache beside the date", () => {
    expect(fixedProposalCacheFileName("2026-12-17")).toBe("fixed-2026-12-17-proposals.json");
  });
  const outcomes = [
    outcome({
      number: 1,
      flagged: true,
      flaggedCommit: "a".repeat(40),
      flaggedLabel: "fixed-unreleased",
      correct: true,
      labelCorrect: true,
      reason: "Both quotes appear in the cited texts.",
      quoteReport: "parse_date raises ValueError",
      quoteCommit: "raises ValueError: invalid format",
    }),
    outcome({ number: 1, role: "negative", expectedLabel: null, correct: true }),
  ];

  it("carries numbers, SHAs, labels, statuses and costs, never report text", () => {
    const metadata = toFixedMetadata("2026-12-17", "no-model", "owner/name", 25, 42, outcomes);
    expect(metadata.issues).toHaveLength(2);
    expect(metadata.issues[0]).not.toHaveProperty("title");
    expect(metadata.issues[0]).not.toHaveProperty("body");
    expect(metadata.issues[0]).not.toHaveProperty("reason");
    expect(metadata.issues[0]).not.toHaveProperty("quoteReport");
    expect(metadata.issues[0]).not.toHaveProperty("quoteCommit");
    expect(metadata.issues[0]?.flaggedCommit).toBe("a".repeat(40));
    expect(metadata.issues[0]?.expectedLabel).toBe("fixed-unreleased");
    expect(metadata.issues[1]?.role).toBe("negative");
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("parse_date");
    expect(serialized).not.toContain("Both quotes");
  });

  it("rescore recomputes the same metrics without git or model calls", () => {
    const metadata = toFixedMetadata("2026-12-17", "no-model", "owner/name", 25, 42, outcomes);
    // A real rescore reads the file back, so go through the saved-file schema.
    const saved = fixedMetadataSchema.parse(JSON.parse(JSON.stringify(metadata)));
    const rescored = rescoreFixedMetadata(saved);
    expect(rescored.metrics).toEqual(metadata.metrics);
  });

  it("writes the cost call counts into the results JSON", () => {
    const metadata = toFixedMetadata("2026-12-17", "model", "owner/name", 25, 42, [
      outcome({ number: 1, reasonCode: "verified", costUsd: 0.02 }),
      outcome({
        number: 1,
        role: "negative",
        expectedLabel: null,
        correct: true,
        reasonCode: "no-commit",
      }),
    ]);
    // One of two calls reported a cost: the sum is partial and the JSON says so
    // with the counts, never as a full total.
    expect(metadata.metrics.costUsd).toBe(0.02);
    expect(metadata.metrics.costReportedCalls).toBe(1);
    expect(metadata.metrics.totalCalls).toBe(2);
    expect(JSON.stringify(metadata)).toContain('"costReportedCalls":1');
    expect(JSON.stringify(metadata)).toContain('"totalCalls":2');
  });
});

describe("fixedResultsFileName", () => {
  it("includes the date and the mode so the two runs never overwrite each other", () => {
    expect(fixedResultsFileName("2026-12-17", "no-model")).toBe("fixed-2026-12-17-no-model.json");
    expect(fixedResultsFileName("2026-12-17", "model")).toBe("fixed-2026-12-17-model.json");
  });
});
