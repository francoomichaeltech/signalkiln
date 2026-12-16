import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mapIssue, normalizeStateReason } from "./mapIssue.ts";
import { type RawIssue, rawIssueSchema } from "./rawIssue.ts";
import type { IssueRecord } from "./record.ts";
import { issueRecordSchema } from "./record.ts";

function loadFixture(name: string): RawIssue {
  const url = new URL(`./fixtures/${name}`, import.meta.url);
  return rawIssueSchema.parse(JSON.parse(readFileSync(url, "utf8")));
}

interface FixtureCase {
  readonly file: string;
  readonly repo: string;
  readonly expected: Partial<IssueRecord> & Pick<IssueRecord, "number" | "isDuplicate">;
}

const cases: ReadonlyArray<FixtureCase> = [
  {
    file: "duplicate-by-label.json",
    repo: "vitejs/vite",
    expected: {
      number: 15607,
      stateReason: "completed",
      labels: ["duplicate", "bug"],
      isDuplicate: true,
      duplicateOf: null,
      closingPrs: [],
    },
  },
  {
    file: "duplicate-by-state-reason.json",
    repo: "psf/black",
    expected: {
      number: 5931,
      stateReason: "duplicate",
      labels: ["type-bug"],
      isDuplicate: true,
      duplicateOf: 5922,
      closingPrs: [],
    },
  },
  {
    file: "closed-by-merged-pr.json",
    repo: "pypa/pip",
    expected: {
      number: 12345,
      stateReason: "completed",
      labels: [],
      isDuplicate: false,
      duplicateOf: null,
      closingPrs: [
        {
          number: 12400,
          mergedAt: "2024-02-20T14:03:00Z",
          mergeCommit: "9f1c2a8b7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a",
        },
        { number: 12410, mergedAt: null, mergeCommit: null },
      ],
    },
  },
  {
    file: "not-planned.json",
    repo: "prettier/prettier",
    expected: {
      number: 16000,
      stateReason: "not_planned",
      labels: ["type:invalid"],
      isDuplicate: false,
      duplicateOf: null,
      closingPrs: [],
    },
  },
  {
    file: "duplicate-of-pull-request.json",
    repo: "vitejs/vite",
    expected: {
      number: 16423,
      stateReason: "duplicate",
      labels: [],
      isDuplicate: true,
      duplicateOf: 16700,
      closingPrs: [],
    },
  },
];

describe("mapIssue", () => {
  it.each(cases)("maps $file for $repo", (fixtureCase) => {
    const issue = loadFixture(fixtureCase.file);
    const record = mapIssue(issue, fixtureCase.repo);
    expect(record).toMatchObject(fixtureCase.expected);
    // Every mapped record must satisfy the exported schema.
    expect(() => issueRecordSchema.parse(record)).not.toThrow();
  });

  it("fills every record field from the fixture", () => {
    const record = mapIssue(loadFixture("duplicate-by-state-reason.json"), "psf/black");
    expect(record).toEqual({
      repo: "psf/black",
      number: 5931,
      title: "pip install fails behind a corporate proxy",
      body: "pip install requests fails with a connection timeout whenever the corporate proxy is enabled.",
      createdAt: "2024-01-03T11:22:00Z",
      closedAt: "2024-01-04T16:45:00Z",
      stateReason: "duplicate",
      labels: ["type-bug"],
      isDuplicate: true,
      duplicateOf: 5922,
      closingPrs: [],
    });
  });

  it("keeps the canonical union member name from the response", () => {
    const issue = loadFixture("duplicate-of-pull-request.json");
    const event = issue.timelineItems.nodes.at(0);
    expect(event?.canonical.__typename).toBe("PullRequest");
    expect(event?.canonical.number).toBe(16700);
    // The duplicate target being a pull request does not change the record:
    // duplicateOf still carries the canonical number.
    expect(mapIssue(issue, "vitejs/vite").duplicateOf).toBe(16700);
  });
});

describe("normalizeStateReason", () => {
  it("converts every GraphQL enum name to its lowercase record form", () => {
    expect(normalizeStateReason("COMPLETED")).toBe("completed");
    expect(normalizeStateReason("NOT_PLANNED")).toBe("not_planned");
    expect(normalizeStateReason("REOPENED")).toBe("reopened");
    expect(normalizeStateReason("DUPLICATE")).toBe("duplicate");
  });

  it("passes null through and maps unknown values to null", () => {
    expect(normalizeStateReason(null)).toBeNull();
    expect(normalizeStateReason("SOMETHING_NEW")).toBeNull();
  });
});
