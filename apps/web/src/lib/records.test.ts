import type { CardRecordCheck, EvidenceCardRecord } from "@signalkiln/core/cardRecord";
import { describe, expect, it } from "vitest";
import {
  alreadyFixedProof,
  checkSpend,
  costByModel,
  costText,
  demoKpis,
  filterRecords,
  forkSourceOf,
  integrityCountsOf,
  isConstructedDemo,
  modelText,
  queueOrder,
  queueRank,
  recordSpend,
  recordTitle,
  statusWord,
} from "./records.ts";

function check(overrides: Partial<CardRecordCheck>): CardRecordCheck {
  return {
    id: "claims",
    status: "unverified",
    evidence: [],
    servedModel: null,
    costUsd: null,
    ...overrides,
  };
}

function record(overrides: Partial<EvidenceCardRecord> & { number: number }): EvidenceCardRecord {
  return {
    version: 1,
    repository: "owner/name",
    kind: "issue",
    title: `Issue ${overrides.number}`,
    url: null,
    updatedAt: "2026-12-18T12:00:00Z",
    checks: [],
    summary: "",
    labels: [],
    truncated: false,
    ...overrides,
  };
}

const ISSUE_4 = record({
  number: 4,
  labels: ["likely-fixed:26.12.0"],
  checks: [
    check({ id: "claims", status: "unverified", servedModel: "glm-5p3", costUsd: 0.01 }),
    check({ id: "already-fixed", status: "verified", servedModel: "glm-5p3", costUsd: 0.02 }),
    check({ id: "duplicate", status: "unverified", servedModel: "glm-5p3", costUsd: 0.005 }),
  ],
});

const ISSUE_3 = record({
  number: 3,
  labels: ["needs-evidence"],
  checks: [
    check({ id: "claims", status: "unverified", servedModel: "glm-5p3", costUsd: 0.001 }),
    check({ id: "reproduction", status: "verified", servedModel: "glm-5p3", costUsd: 0.03 }),
  ],
});

const ISSUE_9 = record({
  number: 9,
  checks: [check({ id: "claims", status: "unverified", servedModel: "glm-5p3", costUsd: 0.002 })],
});

const PR_5 = record({
  number: 5,
  kind: "pull_request",
  title: "Warn before formatting the filesystem root",
  checks: [check({ id: "integrity", status: "verified", servedModel: null, costUsd: null })],
});

const PR_6 = record({
  number: 6,
  kind: "pull_request",
  title: "Demo: real fix plus a deliberately skipped existing test",
  checks: [check({ id: "integrity", status: "failed", servedModel: null, costUsd: null })],
});

const ALL = [ISSUE_9, ISSUE_3, ISSUE_4, PR_6, PR_5];

describe("queue ordering", () => {
  it("puts failed checks and verified fixes or duplicates first, then verified reproductions, then the rest, by number", () => {
    expect(queueOrder(ALL).map((item) => item.number)).toEqual([4, 6, 3, 5, 9]);
  });

  it("ranks every record explicitly", () => {
    expect(queueRank(ISSUE_4)).toBe(0);
    expect(queueRank(PR_6)).toBe(0);
    expect(queueRank(ISSUE_3)).toBe(1);
    expect(queueRank(PR_5)).toBe(2);
    expect(queueRank(ISSUE_9)).toBe(2);
  });

  it("applies the kind and text filters on top of the queue order", () => {
    expect(filterRecords(ALL, "pull_request", "").map((item) => item.number)).toEqual([6, 5]);
    expect(filterRecords(ALL, "all", "likely").map((item) => item.number)).toEqual([4]);
    expect(filterRecords(ALL, "all", "5").map((item) => item.number)).toEqual([5]);
    expect(filterRecords(ALL, "issue", "nothing matches")).toEqual([]);
  });
});

describe("cost totals", () => {
  it("equals the sum of the check costs per record and per model", () => {
    expect(recordSpend(ISSUE_4)).toBeCloseTo(0.035, 12);
    const kpis = demoKpis(ALL);
    const sumOfChecks = ALL.flatMap((item) => item.checks).reduce(
      (total, entry) => total + checkSpend(entry),
      0,
    );
    expect(kpis.modelSpend).toBeCloseTo(sumOfChecks, 12);

    const rows = costByModel(ALL);
    const rowsTotal = rows.reduce((total, row) => total + (row.cost ?? 0), 0);
    expect(rowsTotal).toBeCloseTo(sumOfChecks, 12);
    expect(rows[0]?.model).toBe("glm-5p3");
    expect(rows[0]?.cost).toBeCloseTo(sumOfChecks, 12);
    expect(rows[1]?.model).toBe("no model");
    expect(rows[1]?.cost).toBe(0);
  });

  it("marks a model whose checks reported no cost as cost not reported", () => {
    const unreported = record({
      number: 11,
      checks: [check({ servedModel: "glm-5p3", costUsd: null })],
    });
    expect(costByModel([unreported])).toEqual([{ model: "glm-5p3", cost: null }]);
  });
});

describe("display helpers", () => {
  it("renders the status word, model and cost text", () => {
    expect(statusWord("verified")).toBe("Verified");
    expect(statusWord("failed")).toBe("Failed");
    expect(statusWord("unverified")).toBe("Unverified");
    expect(modelText(null)).toBe("no model");
    expect(modelText("glm-5p3")).toBe("glm-5p3");
    expect(costText(null, null)).toBe("$0");
    expect(costText("glm-5p3", null)).toBe("cost not reported");
    expect(costText("glm-5p3", 0.0068)).toBe("$0.0068");
  });

  it("falls back to a numbered title when the record has none", () => {
    expect(recordTitle(record({ number: 5, kind: "pull_request", title: null }))).toBe(
      "Pull request 5",
    );
  });

  it("marks Demo pull requests as constructed demos and finds a fork source", () => {
    expect(isConstructedDemo(PR_6)).toBe(true);
    expect(isConstructedDemo(PR_5)).toBe(false);
    expect(forkSourceOf(PR_6)).toBeNull();
    const forked = record({
      number: 8,
      kind: "pull_request",
      title: "Demo from a fork: real fix plus a skipped test",
      checks: [
        check({
          id: "integrity",
          status: "failed",
          evidence: [
            { text: "Pull request from fork signalkiln-contrib.", quote: null, link: null },
          ],
        }),
      ],
    });
    expect(isConstructedDemo(forked)).toBe(true);
    expect(forkSourceOf(forked)).toBe("signalkiln-contrib");
  });

  it("builds the home proof lines from a record", () => {
    const fixedRecord = record({
      number: 4,
      checks: [
        check({
          id: "already-fixed",
          status: "verified",
          evidence: [
            {
              text: "likely fixed, first released in 26.12.0",
              quote: null,
              link: { kind: "commit", sha: "7d21b9b08db23a4a19792bc8bf35f38956ce8cae" },
            },
          ],
        }),
      ],
    });
    expect(alreadyFixedProof(fixedRecord)).toBe("issue 4 · 7d21b9b · 26.12.0");
    expect(alreadyFixedProof(ISSUE_9)).toBeNull();
  });

  it("parses the integrity before-and-after counts from the evidence line", () => {
    const pr = record({
      number: 5,
      kind: "pull_request",
      checks: [
        check({
          id: "integrity",
          status: "verified",
          evidence: [
            {
              text: "3 of 4 selected tests fail before, 4 of 4 pass after",
              quote: null,
              link: null,
            },
          ],
        }),
      ],
    });
    expect(integrityCountsOf(pr)).toEqual({ baseFailed: 3, selected: 4, headPassed: 4 });
    expect(integrityCountsOf(PR_6)).toBeNull();
  });
});
