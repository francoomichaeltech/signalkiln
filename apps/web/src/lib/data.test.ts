import { describe, expect, it } from "vitest";
import { EVAL_FILE, parseEvalData, parseSnapshot, SNAPSHOT_FILE, snapshot } from "./data.ts";

const MINIMAL_EVAL = {
  generatedAt: "2026-12-18T12:00:00Z",
  duplicates: {
    runs: [
      {
        file: "dupes.json",
        date: "2026-12-16",
        mode: "model",
        retrieval: "rrf",
        repos: ["psf/black"],
        precision: 0.5,
        clusterPrecision: 0.7,
        recallAt5: 0.5,
        recallAt10: 0.58,
        recallAt20: 0.66,
        counts: {
          positives: 1,
          negatives: 1,
          eligible: 1,
          flagged: 1,
          correct: 1,
          clusterCorrect: 1,
          falsePositives: 0,
          truncatedCalls: 0,
        },
        costUsd: 1,
        misses: {
          wrongOriginals: [],
          falsePositiveNumbers: [],
          unverifiedPositives: [],
        },
      },
    ],
  },
  alreadyFixed: { runs: [] },
};

describe("parseSnapshot", () => {
  it("accepts the committed snapshot", () => {
    expect(snapshot.records.length).toBeGreaterThan(0);
    expect(snapshot.repository).toContain("/");
  });

  it("fails with the file name and the offending field", () => {
    const broken = {
      generatedAt: "2026-12-18T12:00:00Z",
      repository: "owner/name",
      records: [
        {
          version: 1,
          repository: "owner/name",
          number: 7,
          kind: "issue",
          title: null,
          url: null,
          updatedAt: "2026-12-18T12:00:00Z",
          checks: [
            {
              id: "claims",
              status: "maybe",
              evidence: [],
              servedModel: null,
              costUsd: null,
            },
          ],
          summary: "",
          labels: [],
          truncated: false,
        },
      ],
      rejected: [],
    };
    expect(() => parseSnapshot(broken, SNAPSHOT_FILE)).toThrow(
      new RegExp(`${SNAPSHOT_FILE}.*records\\[0\\]\\.checks\\[0\\]\\.status`),
    );
  });

  it("fails on a missing field", () => {
    const broken = { generatedAt: "2026-12-18T12:00:00Z", repository: "owner/name", rejected: [] };
    expect(() => parseSnapshot(broken, SNAPSHOT_FILE)).toThrow(/snapshot\.json.*records/);
  });
});

describe("parseEvalData", () => {
  it("accepts a well-formed eval file", () => {
    const parsed = parseEvalData(MINIMAL_EVAL, EVAL_FILE);
    expect(parsed.duplicates.runs).toHaveLength(1);
    expect(parsed.duplicates.runs[0]?.repos).toEqual(["psf/black"]);
  });

  it("fails with the file name and the offending field", () => {
    const broken = { generatedAt: "now", duplicates: { runs: [] }, alreadyFixed: { runs: [{}] } };
    expect(() => parseEvalData(broken, EVAL_FILE)).toThrow(
      new RegExp(`${EVAL_FILE}.*alreadyFixed\\.runs\\[0\\]\\.file`),
    );
  });
});
