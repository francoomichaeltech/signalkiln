import { describe, expect, it, vi } from "vitest";
import type { RawIssue } from "./rawIssue.ts";
import { issueRecordSchema } from "./record.ts";
import { recordsToLines, runExport } from "./runExport.ts";

function buildRawIssue(overrides: Partial<RawIssue>): RawIssue {
  return {
    number: 1,
    title: "title",
    body: "body",
    createdAt: "2024-01-01T00:00:00Z",
    closedAt: "2024-01-02T00:00:00Z",
    stateReason: "COMPLETED",
    labels: { nodes: [] },
    timelineItems: { nodes: [] },
    closedByPullRequestsReferences: { nodes: [] },
    ...overrides,
  };
}

const OPTIONS = {
  repo: "vitejs/vite",
  since: "2024-01-01",
  until: "2024-01-31",
  out: "issues.jsonl",
};

describe("recordsToLines", () => {
  it("sorts records by issue number and puts one JSON object per line", () => {
    const lines = recordsToLines([
      { ...baseRecord, number: 30 },
      { ...baseRecord, number: 10 },
      { ...baseRecord, number: 20 },
    ]);
    const parsed = lines
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => issueRecordSchema.parse(JSON.parse(line)));
    expect(parsed.map((record) => record.number)).toEqual([10, 20, 30]);
  });

  it("renders an empty record set as an empty string", () => {
    expect(recordsToLines([])).toBe("");
  });
});

const baseRecord = {
  repo: "vitejs/vite",
  title: "title",
  body: "body",
  createdAt: "2024-01-01T00:00:00Z",
  closedAt: "2024-01-02T00:00:00Z",
  stateReason: "completed" as const,
  labels: [] as string[],
  isDuplicate: false,
  duplicateOf: null,
  closingPrs: [],
};

describe("runExport", () => {
  it("writes fetched issues to the output file sorted by issue number", async () => {
    const fetchClosedIssues = vi
      .fn<(repo: string, since: string, until: string) => Promise<RawIssue[]>>()
      .mockResolvedValue([
        buildRawIssue({ number: 20 }),
        buildRawIssue({ number: 10, stateReason: "DUPLICATE" }),
      ]);
    const writeFile = vi
      .fn<(path: string, contents: string) => Promise<void>>()
      .mockResolvedValue();
    const log = vi.fn();

    await runExport(OPTIONS, { fetchClosedIssues, writeFile, log });

    expect(fetchClosedIssues).toHaveBeenCalledWith("vitejs/vite", "2024-01-01", "2024-01-31");
    const written = writeFile.mock.calls[0]?.[1] ?? "";
    expect(written.endsWith("\n")).toBe(true);
    const records = written
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => issueRecordSchema.parse(JSON.parse(line)));
    expect(records.map((record) => record.number)).toEqual([10, 20]);
    expect(records[1]?.isDuplicate).toBe(false);
    expect(records[0]?.isDuplicate).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/Exported 2 closed issues/));
  });

  it("writes an empty file when the repository has no closed issues in the window", async () => {
    const fetchClosedIssues = vi
      .fn<(repo: string, since: string, until: string) => Promise<RawIssue[]>>()
      .mockResolvedValue([]);
    const writeFile = vi
      .fn<(path: string, contents: string) => Promise<void>>()
      .mockResolvedValue();
    const log = vi.fn();

    await runExport(OPTIONS, { fetchClosedIssues, writeFile, log });

    expect(writeFile).toHaveBeenCalledWith("issues.jsonl", "");
  });
});
