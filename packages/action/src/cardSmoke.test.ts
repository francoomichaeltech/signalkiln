import { describe, expect, it } from "vitest";
import { parseCardSmokeArgs } from "./cardSmoke.ts";

const VALID = [
  "--repo",
  "some/dir",
  "--report-file",
  "report.txt",
  "--item-number",
  "2863",
  "--item-kind",
  "issue",
];

const ISO_UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

describe("parseCardSmokeArgs", () => {
  it("defaults to now, no tag, no corpus and no masking", () => {
    const options = parseCardSmokeArgs(VALID);
    expect(options.repo).toBe("some/dir");
    expect(options.reportFile).toBe("report.txt");
    expect(options.itemNumber).toBe(2863);
    expect(options.itemKind).toBe("issue");
    expect(options.reportedTag).toBeNull();
    expect(options.corpus).toBeNull();
    expect(options.maskIssueRefs).toBe(false);
    expect(options.reportedAt).toMatch(ISO_UTC_TIMESTAMP_PATTERN);
  });

  it("accepts every option", () => {
    const options = parseCardSmokeArgs([
      ...VALID,
      "--item-kind",
      "pr",
      "--reported-at",
      "2024-06-01T12:00:00Z",
      "--reported-tag",
      "v1.0.0",
      "--corpus",
      "issues.jsonl",
      "--mask-issue-refs",
      "yes",
    ]);
    expect(options).toEqual({
      repo: "some/dir",
      reportFile: "report.txt",
      itemNumber: 2863,
      itemKind: "pr",
      reportedAt: "2024-06-01T12:00:00Z",
      reportedTag: "v1.0.0",
      corpus: "issues.jsonl",
      maskIssueRefs: true,
    });
  });

  it("requires the repo, the report file, the item number and the item kind", () => {
    expect(() =>
      parseCardSmokeArgs(VALID.filter((value) => value !== "--repo" && value !== "some/dir")),
    ).toThrow(/--repo, --report-file, --item-number and --item-kind are all required/);
    expect(() =>
      parseCardSmokeArgs(VALID.filter((value) => value !== "--item-kind" && value !== "issue")),
    ).toThrow(/--repo, --report-file, --item-number and --item-kind are all required/);
    expect(() =>
      parseCardSmokeArgs(VALID.filter((value) => value !== "--item-number" && value !== "2863")),
    ).toThrow(/--repo, --report-file, --item-number and --item-kind are all required/);
  });

  it("rejects invalid values and unknown options", () => {
    expect(() => parseCardSmokeArgs([...VALID.slice(0, -2), "--item-kind", "bug"])).toThrow(
      /--item-kind must be "issue" or "pr"/,
    );
    expect(() =>
      parseCardSmokeArgs(VALID.map((value) => (value === "2863" ? "0" : value))),
    ).toThrow(/--item-number must be a positive integer/);
    expect(() => parseCardSmokeArgs([...VALID, "--reported-at", "2024-06-01"])).toThrow(
      /--reported-at must be an ISO 8601 UTC timestamp/,
    );
    expect(() => parseCardSmokeArgs([...VALID, "--mask-issue-refs", "maybe"])).toThrow(
      /--mask-issue-refs must be "yes" or "no"/,
    );
    expect(() => parseCardSmokeArgs([...VALID, "--number", "1"])).toThrow(
      /Unknown option --number/,
    );
  });

  it("rejects options without a value", () => {
    expect(() => parseCardSmokeArgs([...VALID, "--corpus"])).toThrow(
      /Option --corpus needs a value/,
    );
  });

  it("skips the -- separator that pnpm forwards to the script", () => {
    const options = parseCardSmokeArgs(["--", ...VALID]);
    expect(options.repo).toBe("some/dir");
  });
});
