import { createQuoteShare } from "@signalkiln/core/dupes";
import type { IssueRecord } from "@signalkiln/replay";
import { describe, expect, it } from "vitest";
import {
  buildDuplicateClusters,
  checkResultsPath,
  createSeededRandom,
  dupesMetadataSchema,
  formatTotalCost,
  type ItemOutcome,
  isSameCluster,
  listFalsePositives,
  listWrongOriginals,
  mergeClusters,
  type RepoCounts,
  type RepoEvaluation,
  rescoreMetadata,
  resultsFileName,
  selectEvalItems,
  sumCounts,
  summarizeCosts,
  summarizeOutcomes,
  toMetadata,
} from "./evaluation.ts";

function buildRecord(overrides: Partial<IssueRecord>): IssueRecord {
  return {
    repo: "psf/black",
    number: 1,
    title: "a title that must never reach the metadata file",
    body: "a body that must never reach the metadata file",
    createdAt: "2024-01-01T00:00:00Z",
    closedAt: "2024-01-02T00:00:00Z",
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

function outcome(overrides: Partial<ItemOutcome>): ItemOutcome {
  return {
    repo: "psf/black",
    number: 1,
    isPositive: true,
    groundTruth: 10,
    originalInCorpus: true,
    originalInTopK: false,
    originalRank: null,
    retrieved: [],
    flagged: false,
    flaggedDuplicateOf: null,
    proposalDuplicateOf: null,
    status: "Unverified",
    reasonCode: "no-candidates",
    reason: "no candidates",
    quoteNew: null,
    quoteCandidate: null,
    model: null,
    finishReason: null,
    completionTokens: null,
    maxTokens: null,
    costUsd: null,
    modelError: null,
    noProposal: false,
    ...overrides,
  };
}

describe("cost totals", () => {
  it("keeps the cost null when no call reported one, with the call counts", () => {
    const summary = summarizeCosts([
      outcome({ reasonCode: "model-error", modelError: "unavailable" }),
      outcome({ reasonCode: "no-candidates" }),
      outcome({ reasonCode: "no-model" }),
    ]);
    // One call was attempted and failed; nothing reported a cost.
    expect(summary).toEqual({ costUsd: null, costReportedCalls: 0, totalCalls: 1 });
    expect(formatTotalCost(summary)).toBe("cost not reported (0 of 1 calls reported a cost)");
    // With no call at all, no counts are shown.
    const idle = summarizeCosts([outcome({ reasonCode: "no-model" })]);
    expect(formatTotalCost(idle)).toBe("cost not reported");
  });

  it("reports a partial sum with its counts, never as the full total", () => {
    const summary = summarizeCosts([
      outcome({ reasonCode: "verified", costUsd: 0.02 }),
      outcome({ reasonCode: "no-proposal" }),
      outcome({ reasonCode: "no-model" }),
    ]);
    expect(summary).toEqual({ costUsd: 0.02, costReportedCalls: 1, totalCalls: 2 });
    expect(formatTotalCost(summary)).toBe("0.02 (1 of 2 calls reported a cost)");
  });

  it("reports the full sum plainly when every call reported a cost", () => {
    const summary = summarizeCosts([
      outcome({ reasonCode: "verified", costUsd: 0.02 }),
      outcome({ reasonCode: "template-quote", costUsd: 0.01 }),
    ]);
    expect(summary).toEqual({ costUsd: 0.03, costReportedCalls: 2, totalCalls: 2 });
    expect(formatTotalCost(summary)).toBe("0.03");
  });

  it("carries the counts through summarizeOutcomes into the results metadata", () => {
    const metrics = summarizeOutcomes(
      [
        outcome({ reasonCode: "verified", costUsd: 0.02, flagged: true, flaggedDuplicateOf: 10 }),
        outcome({ reasonCode: "no-proposal" }),
      ],
      {
        counts: { positives: 2, reciprocalPairsDropped: 0, originalsInCorpus: 2, eligible: 2 },
        clusters: new Map(),
      },
    );
    expect(metrics.costUsd).toBe(0.02);
    expect(metrics.costReportedCalls).toBe(1);
    expect(metrics.totalCalls).toBe(2);
    const metadata = toMetadata("2026-12-17", "model", "rrf", [
      {
        repo: "psf/black",
        counts: { positives: 2, reciprocalPairsDropped: 0, originalsInCorpus: 2, eligible: 2 },
        duplicateGraph: [],
        metrics,
        outcomes: [
          outcome({ reasonCode: "verified", costUsd: 0.02 }),
          outcome({ reasonCode: "no-proposal" }),
        ],
      },
    ]);
    expect(JSON.stringify(metadata)).toContain('"costReportedCalls":1');
    expect(JSON.stringify(metadata)).toContain('"totalCalls":2');
  });
});

describe("createSeededRandom", () => {
  it("is reproducible for the same seed and varies across seeds", () => {
    const first = createSeededRandom(42);
    const second = createSeededRandom(42);
    const other = createSeededRandom(43);
    expect([first(), first(), first()]).toEqual([second(), second(), second()]);
    expect(other()).not.toBe(first());
  });
});

describe("selectEvalItems", () => {
  const records: IssueRecord[] = [
    // Original created in January.
    buildRecord({ number: 10, createdAt: "2024-01-01T00:00:00Z", title: "parse_date crashes" }),
    // Valid direction: duplicate of #10, created later.
    buildRecord({
      number: 20,
      createdAt: "2024-02-01T00:00:00Z",
      isDuplicate: true,
      duplicateOf: 10,
    }),
    // Reciprocal pair #30 <-> #31: #30 was created first, so #31 is the
    // duplicate and #30's inverted direction is dropped.
    buildRecord({
      number: 30,
      createdAt: "2024-03-01T00:00:00Z",
      isDuplicate: true,
      duplicateOf: 31,
    }),
    buildRecord({
      number: 31,
      createdAt: "2024-04-01T00:00:00Z",
      isDuplicate: true,
      duplicateOf: 30,
    }),
    // Original #99 is not part of the corpus.
    buildRecord({
      number: 40,
      createdAt: "2024-05-01T00:00:00Z",
      isDuplicate: true,
      duplicateOf: 99,
    }),
    // Original #60 was created later, not reciprocal: ineligible.
    buildRecord({
      number: 50,
      createdAt: "2024-06-01T00:00:00Z",
      isDuplicate: true,
      duplicateOf: 60,
    }),
    buildRecord({ number: 60, createdAt: "2024-07-01T00:00:00Z" }),
    // Negative pool.
    buildRecord({ number: 70 }),
    buildRecord({ number: 71 }),
    buildRecord({ number: 72 }),
    buildRecord({ number: 73 }),
  ];

  it("keeps only the direction of a reciprocal pair whose original was created earlier", () => {
    const selected = selectEvalItems(records, 42);
    expect(selected.eligible.map((record) => record.number)).toEqual([20, 31]);
    expect(selected.reciprocalPairsDropped).toBe(1);
  });

  it("reports positives after reciprocal pairs are dropped, plus corpus and eligible counts", () => {
    const selected = selectEvalItems(records, 42);
    // #30's inverted direction is dropped; #20, #31, #40 and #50 remain.
    expect(selected.positives.map((record) => record.number)).toEqual([20, 31, 40, 50]);
    expect(selected.reciprocalPairsDropped).toBe(1);
    expect(selected.originalsInCorpus).toBe(4);
    expect(selected.eligible).toHaveLength(2);
  });

  it("draws as many negatives as eligible positives, deterministically per seed", () => {
    const selected = selectEvalItems(records, 42);
    expect(selected.negatives).toHaveLength(2);
    for (const negative of selected.negatives) {
      expect(negative.isDuplicate).toBe(false);
      expect(negative.duplicateOf).toBeNull();
    }
    expect(selectEvalItems(records, 7).negatives.map((r) => r.number)).toEqual(
      selectEvalItems(records, 7).negatives.map((r) => r.number),
    );
  });
});

describe("createQuoteShare", () => {
  const documents = [
    { title: "crash when parsing", body: "raises ValueError: invalid format" },
    { title: "another crash", body: "raises ValueError: invalid format" },
    { title: "third crash", body: "raises ValueError: invalid format" },
    { title: "unrelated", body: "the logger drops lines" },
  ];

  it("reports the fraction of documents containing the quote", () => {
    const share = createQuoteShare(documents);
    expect(share("raises ValueError: invalid format")).toBe(0.75);
    expect(share("the logger drops lines")).toBe(0.25);
    expect(share("appears nowhere at all")).toBe(0);
  });

  it("treats an empty quote as ubiquitous template text", () => {
    expect(createQuoteShare(documents)("")).toBe(1);
  });
});

describe("buildDuplicateClusters", () => {
  const clusters = buildDuplicateClusters("psf/black", [
    { number: 1, duplicateOf: 2 },
    { number: 2, duplicateOf: 3 },
    { number: 4, duplicateOf: 5 },
  ]);

  it("builds connected components of the duplicateOf graph", () => {
    expect(clusters.get("psf/black#1")).toEqual([1, 2, 3]);
    expect(clusters.get("psf/black#2")).toEqual([1, 2, 3]);
    expect(clusters.get("psf/black#3")).toEqual([1, 2, 3]);
    expect(clusters.get("psf/black#4")).toEqual([4, 5]);
    expect(clusters.has("psf/black#9")).toBe(false);
  });

  it("compares cluster membership, treating absent issues as singletons", () => {
    expect(isSameCluster(clusters, "psf/black", 1, 3)).toBe(true);
    expect(isSameCluster(clusters, "psf/black", 1, 4)).toBe(false);
    expect(isSameCluster(clusters, "psf/black", 9, 9)).toBe(true);
    expect(isSameCluster(clusters, "psf/black", 9, 1)).toBe(false);
  });

  it("namespaces clusters by repository", () => {
    expect(isSameCluster(clusters, "pypa/pip", 1, 2)).toBe(false);
    const merged = mergeClusters([
      clusters,
      buildDuplicateClusters("pypa/pip", [{ number: 1, duplicateOf: 2 }]),
    ]);
    expect(isSameCluster(merged, "pypa/pip", 1, 2)).toBe(true);
    expect(isSameCluster(merged, "psf/black", 1, 3)).toBe(true);
  });
});

describe("summarizeOutcomes", () => {
  const counts: RepoCounts = {
    positives: 3,
    reciprocalPairsDropped: 1,
    originalsInCorpus: 2,
    eligible: 2,
  };
  const clusters = buildDuplicateClusters("psf/black", [{ number: 1, duplicateOf: 10 }]);

  it("computes recall over eligible positives and counts model errors separately from no-proposal", () => {
    const outcomes: ItemOutcome[] = [
      outcome({
        number: 1,
        originalInTopK: true,
        originalRank: 3,
        flagged: true,
        flaggedDuplicateOf: 10,
        proposalDuplicateOf: 10,
        reasonCode: "verified",
        model: "m-a",
        finishReason: "stop",
        completionTokens: 120,
        maxTokens: 4000,
        costUsd: 0.001,
      }),
      outcome({
        number: 2,
        groundTruth: 11,
        model: "m-a",
        modelError: "truncated",
        finishReason: "length",
        completionTokens: 4000,
        maxTokens: 4000,
        reasonCode: "model-error",
      }),
      outcome({
        number: 3,
        isPositive: false,
        groundTruth: null,
        model: "m-b",
        modelError: "invalid_output",
        reasonCode: "model-error",
      }),
      outcome({
        number: 4,
        isPositive: false,
        groundTruth: null,
        model: "m-b",
        modelError: "invalid_output",
        reasonCode: "model-error",
      }),
      outcome({
        number: 5,
        isPositive: false,
        groundTruth: null,
        model: "m-c",
        modelError: "unavailable",
        reasonCode: "model-error",
      }),
      outcome({
        number: 6,
        isPositive: false,
        groundTruth: null,
        model: "m-c",
        noProposal: true,
        reasonCode: "no-proposal",
      }),
    ];
    const metrics = summarizeOutcomes(outcomes, { counts, clusters });
    expect(metrics.positives).toBe(3);
    expect(metrics.reciprocalPairsDropped).toBe(1);
    expect(metrics.originalsInCorpus).toBe(2);
    expect(metrics.eligible).toBe(2);
    expect(metrics.negatives).toBe(4);
    // Only #1 retrieved its original: recall 1 of 2 eligible.
    expect(metrics.recallAtK).toBe(0.5);
    expect(metrics.recallAt5).toBe(0.5);
    expect(metrics.recallAt10).toBe(0.5);
    expect(metrics.recallAt20).toBe(0.5);
    expect(metrics.flagged).toBe(1);
    expect(metrics.correct).toBe(1);
    expect(metrics.precision).toBe(1);
    expect(metrics.clusterCorrect).toBe(1);
    expect(metrics.clusterPrecision).toBe(1);
    expect(metrics.falsePositives).toBe(0);
    expect(metrics.falsePositiveNumbers).toEqual([]);
    expect(metrics.modelErrors).toEqual({
      truncated: 1,
      invalidOutput: 2,
      unavailable: 1,
      modelsByError: {
        truncated: ["m-a"],
        invalidOutput: ["m-b"],
        unavailable: ["m-c"],
      },
    });
    expect(metrics.truncatedCalls).toEqual([
      { number: 2, completionTokens: 4000, maxTokens: 4000 },
    ]);
    expect(metrics.noProposal).toBe(1);
    expect(metrics.models).toEqual(["m-a", "m-b", "m-c"]);
    expect(metrics.costUsd).toBeCloseTo(0.001);
  });

  it("scores strict and cluster precision side by side, keeping negatives false positives", () => {
    // Clusters {1, 2, 10}, {3, 20} and {50, 60}.
    const scoringClusters = buildDuplicateClusters("psf/black", [
      { number: 1, duplicateOf: 10 },
      { number: 2, duplicateOf: 10 },
      { number: 3, duplicateOf: 20 },
      { number: 50, duplicateOf: 60 },
    ]);
    const outcomes: ItemOutcome[] = [
      // Exact original: correct under both scorings.
      outcome({
        number: 1,
        groundTruth: 10,
        flagged: true,
        flaggedDuplicateOf: 10,
        proposalDuplicateOf: 10,
      }),
      // Sibling duplicate in the same cluster: strict wrong, cluster correct.
      outcome({
        number: 2,
        groundTruth: 10,
        flagged: true,
        flaggedDuplicateOf: 1,
        proposalDuplicateOf: 1,
      }),
      // Different cluster: wrong under both.
      outcome({
        number: 3,
        groundTruth: 20,
        flagged: true,
        flaggedDuplicateOf: 50,
        proposalDuplicateOf: 50,
      }),
      // Negative flagged into a cluster: false positive under both.
      outcome({
        number: 7,
        isPositive: false,
        groundTruth: null,
        flagged: true,
        flaggedDuplicateOf: 1,
        proposalDuplicateOf: 1,
      }),
    ];
    const metrics = summarizeOutcomes(outcomes, {
      counts: { positives: 3, reciprocalPairsDropped: 0, originalsInCorpus: 3, eligible: 3 },
      clusters: scoringClusters,
    });
    expect(metrics.flagged).toBe(4);
    expect(metrics.correct).toBe(1);
    expect(metrics.precision).toBeCloseTo(0.25);
    expect(metrics.clusterCorrect).toBe(2);
    expect(metrics.clusterPrecision).toBeCloseTo(0.5);
    expect(metrics.falsePositives).toBe(1);
    expect(metrics.falsePositiveNumbers).toEqual([7]);
  });

  it("reports recall@5, @10 and @20 over eligible", () => {
    const outcomes: ItemOutcome[] = [
      outcome({ number: 1, originalInTopK: true, originalRank: 3 }),
      outcome({ number: 2, groundTruth: 11, originalInTopK: false, originalRank: 8 }),
      outcome({ number: 3, groundTruth: 12, originalInTopK: false, originalRank: 15 }),
      outcome({ number: 4, groundTruth: 13, originalInTopK: false, originalRank: null }),
    ];
    const metrics = summarizeOutcomes(outcomes, {
      counts: { ...counts, eligible: 4 },
      clusters: new Map(),
    });
    expect(metrics.recallAtK).toBe(0.25);
    expect(metrics.recallAt5).toBe(0.25);
    expect(metrics.recallAt10).toBe(0.5);
    expect(metrics.recallAt20).toBe(0.75);
  });

  it("reports null precision when nothing was flagged", () => {
    const metrics = summarizeOutcomes(
      [outcome({ number: 1 }), outcome({ number: 2, isPositive: false, groundTruth: null })],
      { counts, clusters: new Map() },
    );
    expect(metrics.precision).toBeNull();
    expect(metrics.clusterPrecision).toBeNull();
    expect(metrics.flagged).toBe(0);
  });

  it("lists the issue numbers of false positives on negatives, sorted", () => {
    const metrics = summarizeOutcomes(
      [
        outcome({ number: 1 }),
        outcome({ number: 90, isPositive: false, groundTruth: null, flagged: true }),
        outcome({ number: 12, isPositive: false, groundTruth: null, flagged: true }),
        outcome({ number: 30, isPositive: false, groundTruth: null }),
      ],
      { counts, clusters: new Map() },
    );
    expect(metrics.falsePositives).toBe(2);
    expect(metrics.falsePositiveNumbers).toEqual([12, 90]);
  });
});

describe("review lists", () => {
  const edges = [
    { number: 1, duplicateOf: 10 },
    { number: 2, duplicateOf: 10 },
    { number: 50, duplicateOf: 60 },
  ];
  const clusters = buildDuplicateClusters("psf/black", edges);
  const outcomes: ItemOutcome[] = [
    outcome({
      number: 1,
      groundTruth: 10,
      flagged: true,
      flaggedDuplicateOf: 10,
      proposalDuplicateOf: 10,
    }),
    outcome({
      number: 2,
      groundTruth: 10,
      flagged: true,
      flaggedDuplicateOf: 1,
      proposalDuplicateOf: 1,
    }),
    outcome({
      number: 3,
      groundTruth: 20,
      flagged: true,
      flaggedDuplicateOf: 50,
      proposalDuplicateOf: 50,
    }),
    outcome({
      number: 7,
      isPositive: false,
      groundTruth: null,
      flagged: true,
      flaggedDuplicateOf: 1,
      proposalDuplicateOf: 1,
    }),
    outcome({
      number: 8,
      isPositive: false,
      groundTruth: null,
      flagged: true,
      flaggedDuplicateOf: 99,
      proposalDuplicateOf: 99,
    }),
  ];

  it("lists wrong-original cases with item, flagged candidate, ground truth and same-cluster flag", () => {
    expect(listWrongOriginals(outcomes, clusters, "psf/black")).toEqual([
      { number: 2, flaggedDuplicateOf: 1, groundTruth: 10, sameCluster: true },
      { number: 3, flaggedDuplicateOf: 50, groundTruth: 20, sameCluster: false },
    ]);
  });

  it("lists false positives on negatives with the flagged candidate and its cluster", () => {
    expect(listFalsePositives(outcomes, clusters, "psf/black")).toEqual([
      { number: 7, flaggedDuplicateOf: 1, cluster: [1, 2, 10] },
      { number: 8, flaggedDuplicateOf: 99, cluster: null },
    ]);
  });
});

describe("sumCounts", () => {
  it("sums the per-repository counts", () => {
    const total = sumCounts([
      { positives: 3, reciprocalPairsDropped: 1, originalsInCorpus: 2, eligible: 2 },
      { positives: 5, reciprocalPairsDropped: 2, originalsInCorpus: 4, eligible: 3 },
    ]);
    expect(total).toEqual({
      positives: 8,
      reciprocalPairsDropped: 3,
      originalsInCorpus: 6,
      eligible: 5,
    });
  });
});

describe("toMetadata", () => {
  it("stores roles, reason codes and proposal metadata but no titles, bodies or quotes", () => {
    const counts: RepoCounts = {
      positives: 1,
      reciprocalPairsDropped: 0,
      originalsInCorpus: 1,
      eligible: 1,
    };
    const edges = [{ number: 100, duplicateOf: 45 }];
    const outcomes: ItemOutcome[] = [
      outcome({
        number: 100,
        groundTruth: 45,
        originalInTopK: true,
        originalRank: 2,
        retrieved: [44, 45],
        flagged: true,
        flaggedDuplicateOf: 45,
        proposalDuplicateOf: 45,
        status: "Verified",
        reasonCode: "verified",
        reason: "Both quotes appear in the cited issues.",
        quoteNew: "a quote that must never reach the metadata file",
        quoteCandidate: "another quote that must never reach the metadata file",
        model: "m-auto",
        finishReason: "stop",
        completionTokens: 123,
        maxTokens: 4000,
        costUsd: 0.001,
      }),
    ];
    const evaluation: RepoEvaluation = {
      repo: "psf/black",
      counts,
      duplicateGraph: edges,
      metrics: summarizeOutcomes(outcomes, {
        counts,
        clusters: buildDuplicateClusters("psf/black", edges),
      }),
      outcomes,
    };
    const json = JSON.stringify(toMetadata("2026-12-16", "model", "rrf", [evaluation]));
    expect(json).toContain('"number":100');
    expect(json).toContain('"role":"positive"');
    expect(json).toContain('"status":"Verified"');
    expect(json).toContain('"reasonCode":"verified"');
    expect(json).toContain('"proposalDuplicateOf":45');
    expect(json).toContain('"model":"m-auto"');
    expect(json).toContain('"finishReason":"stop"');
    expect(json).toContain('"completionTokens":123');
    expect(json).toContain('"maxTokens":4000');
    expect(json).toContain('"duplicateGraph":[{"number":100,"duplicateOf":45}]');
    expect(json).toContain('"mode":"model"');
    expect(json).toContain('"retrieval":"rrf"');
    expect(json).toContain('"clusterPrecision":1');
    // Titles, bodies and quotes must never appear.
    expect(json).not.toContain("must never reach the metadata file");
    expect(json).not.toContain("title");
    expect(json).not.toContain("quoteNew");
    expect(json).not.toContain("quoteCandidate");
    expect(json).not.toContain("body");
  });

  it("fails if any key or value in a serialized results file contains issue text", () => {
    const issueTitle = "TITLE_SENTINEL_parse_date_crashes";
    const issueBody = "BODY_SENTINEL_ValueError_invalid_format";
    const quoteNew = "QUOTE_NEW_SENTINEL_raises_ValueError_invalid_format";
    const quoteCandidate = "QUOTE_CANDIDATE_SENTINEL_raises_ValueError_invalid_format";
    const sentinels = [issueTitle, issueBody, quoteNew, quoteCandidate];

    const counts: RepoCounts = {
      positives: 1,
      reciprocalPairsDropped: 0,
      originalsInCorpus: 1,
      eligible: 1,
    };
    const edges = [{ number: 100, duplicateOf: 45 }];
    const outcomes: ItemOutcome[] = [
      outcome({
        number: 100,
        groundTruth: 45,
        flagged: true,
        flaggedDuplicateOf: 45,
        proposalDuplicateOf: 45,
        status: "Verified",
        reasonCode: "verified",
        reason: `prose mentioning ${issueTitle} and ${issueBody}`,
        quoteNew,
        quoteCandidate,
        model: "m-auto",
      }),
    ];
    const evaluation: RepoEvaluation = {
      repo: "psf/black",
      counts,
      duplicateGraph: edges,
      metrics: summarizeOutcomes(outcomes, {
        counts,
        clusters: buildDuplicateClusters("psf/black", edges),
      }),
      outcomes,
    };
    const serialized = JSON.stringify(toMetadata("2026-12-16", "model", "rrf", [evaluation]));

    const keys = new Set<string>();
    const values: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") {
        values.push(value);
        return;
      }
      if (Array.isArray(value)) {
        for (const item of value) {
          walk(item);
        }
        return;
      }
      if (typeof value === "object" && value !== null) {
        for (const [key, child] of Object.entries(value)) {
          keys.add(key);
          walk(child);
        }
      }
    };
    walk(JSON.parse(serialized));

    for (const forbiddenKey of ["title", "body", "quoteNew", "quoteCandidate"]) {
      expect(keys.has(forbiddenKey)).toBe(false);
    }
    for (const sentinel of sentinels) {
      expect(serialized).not.toContain(sentinel);
      for (const value of values) {
        expect(value).not.toContain(sentinel);
      }
    }
  });
});

describe("rescoreMetadata", () => {
  it("recomputes the same metrics from a saved results file without model calls", () => {
    const edges = [
      { number: 1, duplicateOf: 10 },
      { number: 2, duplicateOf: 10 },
      { number: 3, duplicateOf: 20 },
    ];
    const outcomes: ItemOutcome[] = [
      outcome({
        number: 1,
        groundTruth: 10,
        originalInTopK: true,
        originalRank: 1,
        retrieved: [10],
        flagged: true,
        flaggedDuplicateOf: 10,
        proposalDuplicateOf: 10,
        status: "Verified",
        reasonCode: "verified",
        reason: "matched",
        model: "m-auto",
        finishReason: "stop",
        completionTokens: 120,
        maxTokens: 4000,
        costUsd: 0.001,
      }),
      outcome({
        number: 2,
        groundTruth: 10,
        flagged: true,
        flaggedDuplicateOf: 1,
        proposalDuplicateOf: 1,
        status: "Verified",
        reasonCode: "verified",
        reason: "matched",
        model: "m-auto",
        finishReason: "stop",
        completionTokens: 110,
        maxTokens: 4000,
        costUsd: 0.001,
      }),
      outcome({
        number: 3,
        groundTruth: 20,
        status: "Unverified",
        reasonCode: "model-error",
        reason: "Model call failed (truncated): token limit reached.",
        model: "m-auto",
        modelError: "truncated",
        finishReason: "length",
        completionTokens: 4000,
        maxTokens: 4000,
      }),
      outcome({
        number: 4,
        isPositive: false,
        groundTruth: null,
        flagged: true,
        flaggedDuplicateOf: 1,
        proposalDuplicateOf: 1,
        status: "Verified",
        reasonCode: "verified",
        reason: "matched",
        model: "m-auto",
        finishReason: "stop",
        completionTokens: 90,
        maxTokens: 4000,
        costUsd: 0.0008,
      }),
    ];
    const counts: RepoCounts = {
      positives: 3,
      reciprocalPairsDropped: 0,
      originalsInCorpus: 3,
      eligible: 3,
    };
    const clusters = buildDuplicateClusters("psf/black", edges);
    const metrics = summarizeOutcomes(outcomes, { counts, clusters });
    const evaluation: RepoEvaluation = {
      repo: "psf/black",
      counts,
      duplicateGraph: edges,
      metrics,
      outcomes,
    };
    const metadata = toMetadata("2026-12-16", "model", "rrf", [evaluation]);
    const saved = dupesMetadataSchema.parse(JSON.parse(JSON.stringify(metadata)));
    const rescored = rescoreMetadata(saved);

    expect(rescored.evaluations[0]?.metrics).toEqual(metrics);
    expect(rescored.pooled).toEqual(metadata.pooled);
    // The scoring itself: strict 1 of 3 flagged, cluster 2 of 3 flagged.
    expect(metrics.correct).toBe(1);
    expect(metrics.precision).toBeCloseTo(1 / 3);
    expect(metrics.clusterCorrect).toBe(2);
    expect(metrics.clusterPrecision).toBeCloseTo(2 / 3);
    // Roles, reason codes and truncated-call accounting survive the round trip.
    const issues = metadata.repos[0]?.issues ?? [];
    expect(issues.find((issue) => issue.number === 1)?.role).toBe("positive");
    expect(issues.find((issue) => issue.number === 4)?.role).toBe("negative");
    const truncated = issues.find((issue) => issue.number === 3);
    expect(truncated?.reasonCode).toBe("model-error");
    expect(truncated?.finishReason).toBe("length");
    expect(truncated?.completionTokens).toBe(4000);
    expect(truncated?.maxTokens).toBe(4000);
  });

  it("rejects a file that is not a results file", () => {
    expect(dupesMetadataSchema.safeParse({ hello: "world" }).success).toBe(false);
  });
});

describe("resultsFileName", () => {
  it("builds the name from date, mode and repository", () => {
    expect(resultsFileName("2026-12-16", "model", "psf/black")).toBe(
      "dupes-2026-12-16-model-psf-black.json",
    );
    expect(resultsFileName("2026-12-16", "no-model", null)).toBe(
      "dupes-2026-12-16-no-model-all.json",
    );
  });

  it("sanitizes repository names for file systems", () => {
    expect(resultsFileName("2026-12-16", "model", "owner/some repo")).toBe(
      "dupes-2026-12-16-model-owner-some-repo.json",
    );
  });
});

describe("checkResultsPath", () => {
  it("refuses to overwrite an existing results file unless --force is given", () => {
    expect(() => checkResultsPath("eval/results/dupes.json", true, false)).toThrow(
      /already exists/,
    );
    expect(() => checkResultsPath("eval/results/dupes.json", true, true)).not.toThrow();
    expect(() => checkResultsPath("eval/results/dupes.json", false, false)).not.toThrow();
  });
});
