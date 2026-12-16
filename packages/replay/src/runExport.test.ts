import { describe, expect, it, vi } from "vitest";
import type { RawComment } from "./rawComment.ts";
import type { DuplicateEvent, RawIssue } from "./rawIssue.ts";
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

function markedEvent(canonical: number, duplicate: number): DuplicateEvent {
  return {
    __typename: "MarkedAsDuplicateEvent",
    createdAt: "2024-01-02T00:00:00Z",
    canonical: { __typename: "Issue", number: canonical },
    duplicate: { __typename: "Issue", number: duplicate },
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
  duplicateOfSource: null,
  duplicatedBy: [],
  closingPrs: [],
};

type WriteFileMock = ReturnType<typeof vi.fn<(path: string, contents: string) => Promise<void>>>;

function writtenRecords(writeFile: WriteFileMock): IssueRecordParsed[] {
  const written = writeFile.mock.calls[0]?.[1] ?? "";
  return written
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => issueRecordSchema.parse(JSON.parse(line)));
}

type IssueRecordParsed = ReturnType<typeof issueRecordSchema.parse>;

describe("runExport", () => {
  it("writes fetched issues to the output file sorted by issue number", async () => {
    const fetchClosedIssues = vi
      .fn<(repo: string, since: string, until: string) => Promise<RawIssue[]>>()
      .mockResolvedValue([
        buildRawIssue({ number: 20 }),
        buildRawIssue({ number: 10, stateReason: "DUPLICATE" }),
      ]);
    const fetchIssueComments = vi
      .fn<(repo: string, issueNumber: number) => Promise<RawComment[]>>()
      .mockResolvedValue([]);
    const writeFile = vi
      .fn<(path: string, contents: string) => Promise<void>>()
      .mockResolvedValue();
    const log = vi.fn();

    await runExport(OPTIONS, { fetchClosedIssues, fetchIssueComments, writeFile, log });

    expect(fetchClosedIssues).toHaveBeenCalledWith("vitejs/vite", "2024-01-01", "2024-01-31");
    // The duplicate issue has no timeline events and no maintainer comment, so
    // its duplicate target stays null.
    expect(fetchIssueComments).toHaveBeenCalledWith("vitejs/vite", 10);
    const records = writtenRecords(writeFile);
    expect(records.map((record) => record.number)).toEqual([10, 20]);
    expect(records[0]?.isDuplicate).toBe(true);
    expect(records[0]?.duplicateOf).toBeNull();
    expect(records[0]?.duplicateOfSource).toBeNull();
    expect(records[1]?.isDuplicate).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/Exported 2 closed issues/));
  });

  it("inverts duplicatedBy into duplicateOf without fetching comments", async () => {
    const fetchClosedIssues = vi
      .fn<(repo: string, since: string, until: string) => Promise<RawIssue[]>>()
      .mockResolvedValue([
        buildRawIssue({ number: 458, timelineItems: { nodes: [markedEvent(458, 3998)] } }),
        buildRawIssue({ number: 3998, stateReason: "DUPLICATE" }),
      ]);
    const fetchIssueComments = vi
      .fn<(repo: string, issueNumber: number) => Promise<RawComment[]>>()
      .mockResolvedValue([]);
    const writeFile = vi
      .fn<(path: string, contents: string) => Promise<void>>()
      .mockResolvedValue();
    const log = vi.fn();

    await runExport(OPTIONS, { fetchClosedIssues, fetchIssueComments, writeFile, log });

    const records = writtenRecords(writeFile);
    expect(records[0]?.number).toBe(458);
    expect(records[0]?.duplicatedBy).toEqual([3998]);
    expect(records[1]?.number).toBe(3998);
    expect(records[1]?.duplicateOf).toBe(458);
    expect(records[1]?.duplicateOfSource).toBe("canonical-timeline");
    // The inversion resolved the target, so comments are never fetched.
    expect(fetchIssueComments).not.toHaveBeenCalled();
  });

  it("resolves duplicate targets from maintainer comments", async () => {
    const fetchClosedIssues = vi
      .fn<(repo: string, since: string, until: string) => Promise<RawIssue[]>>()
      .mockResolvedValue([buildRawIssue({ number: 10, stateReason: "DUPLICATE" })]);
    const fetchIssueComments = vi
      .fn<(repo: string, issueNumber: number) => Promise<RawComment[]>>()
      .mockResolvedValue([{ body: "Duplicate of #3998.", authorAssociation: "OWNER" }]);
    const writeFile = vi
      .fn<(path: string, contents: string) => Promise<void>>()
      .mockResolvedValue();
    const log = vi.fn();

    await runExport(OPTIONS, { fetchClosedIssues, fetchIssueComments, writeFile, log });

    expect(fetchIssueComments).toHaveBeenCalledWith("vitejs/vite", 10);
    const records = writtenRecords(writeFile);
    expect(records[0]?.duplicateOf).toBe(3998);
    expect(records[0]?.duplicateOfSource).toBe("maintainer-comment");
  });

  it("writes an empty file when the repository has no closed issues in the window", async () => {
    const fetchClosedIssues = vi
      .fn<(repo: string, since: string, until: string) => Promise<RawIssue[]>>()
      .mockResolvedValue([]);
    const fetchIssueComments = vi
      .fn<(repo: string, issueNumber: number) => Promise<RawComment[]>>()
      .mockResolvedValue([]);
    const writeFile = vi
      .fn<(path: string, contents: string) => Promise<void>>()
      .mockResolvedValue();
    const log = vi.fn();

    await runExport(OPTIONS, { fetchClosedIssues, fetchIssueComments, writeFile, log });

    expect(writeFile).toHaveBeenCalledWith("issues.jsonl", "");
    expect(fetchIssueComments).not.toHaveBeenCalled();
  });
});
