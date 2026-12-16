import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Claim } from "@signalkiln/core/claims";
import type { FixProposal } from "@signalkiln/core/fixed";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fixDecisionLines,
  parseSmokeArgs,
  resolveReportedTag,
  shouldSkipClaimExtraction,
} from "./claimsSmoke.ts";
import { createRepoSearch } from "./repoSearch.ts";

const execFileAsync = promisify(execFile);

const VALID = ["--repo", "some/dir", "--report-file", "report.txt"];

const ISO_UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

describe("parseSmokeArgs", () => {
  it("defaults to the claims check, the current time, no reported tag and no masking", () => {
    const options = parseSmokeArgs(VALID);
    expect(options.repo).toBe("some/dir");
    expect(options.reportFile).toBe("report.txt");
    expect(options.check).toBe("claims");
    expect(options.reportedTag).toBeNull();
    expect(options.maskIssueRefs).toBe(false);
    // The default is the current instant, so it must at least be a valid
    // UTC timestamp.
    expect(options.reportedAt).toMatch(ISO_UTC_TIMESTAMP_PATTERN);
  });

  it("accepts --check fixed, --reported-at, --reported-tag and --mask-issue-refs", () => {
    const options = parseSmokeArgs([
      ...VALID,
      "--check",
      "fixed",
      "--reported-at",
      "2024-06-01T12:00:00Z",
      "--reported-tag",
      "v1.0.0",
      "--mask-issue-refs",
      "yes",
    ]);
    expect(options).toEqual({
      repo: "some/dir",
      reportFile: "report.txt",
      check: "fixed",
      reportedAt: "2024-06-01T12:00:00Z",
      reportedTag: "v1.0.0",
      maskIssueRefs: true,
    });
  });

  it("accepts --mask-issue-refs no explicitly", () => {
    const options = parseSmokeArgs([...VALID, "--mask-issue-refs", "no"]);
    expect(options.maskIssueRefs).toBe(false);
  });

  it("rejects a --mask-issue-refs value other than yes or no", () => {
    expect(() => parseSmokeArgs([...VALID, "--mask-issue-refs", "maybe"])).toThrow(
      /--mask-issue-refs must be "yes" or "no"/,
    );
  });

  it("accepts millisecond precision in --reported-at", () => {
    const options = parseSmokeArgs([...VALID, "--reported-at", "2024-06-01T12:00:00.123Z"]);
    expect(options.reportedAt).toBe("2024-06-01T12:00:00.123Z");
  });

  it("rejects a value that is not an ISO 8601 UTC timestamp", () => {
    expect(() => parseSmokeArgs([...VALID, "--reported-at", "2024-06-01"])).toThrow(
      /--reported-at must be an ISO 8601 UTC timestamp/,
    );
  });

  it("rejects an invalid check and unknown options", () => {
    expect(() => parseSmokeArgs([...VALID, "--check", "bogus"])).toThrow(
      /--check must be "claims" or "fixed"/,
    );
    expect(() => parseSmokeArgs([...VALID, "--report-date", "2024-06-01"])).toThrow(
      /Unknown option --report-date/,
    );
  });

  it("rejects options without a value and missing required options", () => {
    expect(() => parseSmokeArgs([...VALID, "--reported-tag"])).toThrow(
      /Option --reported-tag needs a value/,
    );
    expect(() => parseSmokeArgs([...VALID, "--mask-issue-refs"])).toThrow(
      /Option --mask-issue-refs needs a value/,
    );
    expect(() => parseSmokeArgs(["--repo", "some/dir"])).toThrow(
      /Both --repo and --report-file are required/,
    );
  });

  it("skips the -- separator that pnpm forwards to the script", () => {
    const options = parseSmokeArgs(["--", ...VALID]);
    expect(options.repo).toBe("some/dir");
  });
});

describe("shouldSkipClaimExtraction", () => {
  it("skips claim extraction for the fixed check when --reported-tag is given", () => {
    const options = parseSmokeArgs([...VALID, "--check", "fixed", "--reported-tag", "v1.0.0"]);
    expect(shouldSkipClaimExtraction(options)).toBe(true);
  });

  it("does not skip without --reported-tag or outside the fixed check", () => {
    expect(shouldSkipClaimExtraction(parseSmokeArgs([...VALID, "--check", "fixed"]))).toBe(false);
    expect(
      shouldSkipClaimExtraction(
        parseSmokeArgs([...VALID, "--check", "claims", "--reported-tag", "v1.0.0"]),
      ),
    ).toBe(false);
    expect(shouldSkipClaimExtraction(parseSmokeArgs(VALID))).toBe(false);
  });
});

describe("fixDecisionLines", () => {
  const PROPOSAL_2863: FixProposal = {
    commit: "2623269dab4de9d47750b1a8af5ae44240e13cf6",
    quoteReport:
      "Black stops looking for config at first pyproject.toml file even if there's no black section in it",
    quoteCommit: "Ignore pyproject.toml missing tool.black section",
    reason: "The commit makes black skip pyproject.toml files without a tool.black section.",
  };

  it("prints the proposal and the quote-match diagnostics", () => {
    const lines = fixDecisionLines(PROPOSAL_2863);
    expect(lines).toContain(`proposal commit: ${PROPOSAL_2863.commit}`);
    expect(lines).toContain(`proposal quoteReport: ${PROPOSAL_2863.quoteReport}`);
    expect(lines).toContain(`proposal quoteCommit: ${PROPOSAL_2863.quoteCommit}`);
    expect(lines).toContain(`proposal reason: ${PROPOSAL_2863.reason}`);
    // 9 distinct report tokens and 5 commit tokens with 2 shared gives a
    // Jaccard of 2/12, and no contiguous run longer than 1 survives the
    // paraphrase.
    expect(lines).toContain(
      "match diagnostics: longest common token run 1, Jaccard 0.17, " +
        "shared tokens: pyproject.toml, section",
    );
  });

  it("prints every proposal field even for a null decision", () => {
    const lines = fixDecisionLines({
      commit: null,
      quoteReport: null,
      quoteCommit: null,
      reason: "No candidate commit fixed the bug.",
    });
    expect(lines).toEqual([
      "proposal commit: null",
      "proposal quoteReport: null",
      "proposal quoteCommit: null",
      "proposal reason: No candidate commit fixed the bug.",
      "match diagnostics: unavailable, a quote is missing",
    ]);
  });
});

describe("resolveReportedTag", () => {
  let repoDir: string;

  function versionClaim(value: string): Claim {
    return { kind: "version", value, file: null, line: null, quote: `version ${value}` };
  }

  beforeEach(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "signalkiln-smoketag-"));
    await execFileAsync("git", ["init", "-b", "main"], { cwd: repoDir });
    await writeFile(join(repoDir, "a.txt"), "a\n", "utf8");
    await execFileAsync("git", ["add", "-A"], { cwd: repoDir });
    await execFileAsync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.c", "commit", "-m", "base"],
      { cwd: repoDir },
    );
    await execFileAsync(
      "git",
      ["-c", "user.name=T", "-c", "user.email=t@example.c", "tag", "-a", "v1.0.0", "-m", "v1.0.0"],
      { cwd: repoDir },
    );
  });

  afterEach(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  it("rejects a --reported-tag that does not exist", async () => {
    const search = createRepoSearch({ repoDir });
    await expect(resolveReportedTag(search, "v9.9.9", [])).rejects.toThrow(
      /The reported tag v9.9.9 does not exist/,
    );
  });

  it("uses --reported-tag when it resolves, and says so", async () => {
    const search = createRepoSearch({ repoDir });
    const resolution = await resolveReportedTag(search, "1.0.0", [versionClaim("v0.1.0")]);
    expect(resolution).toEqual({ tag: "v1.0.0", source: "from --reported-tag 1.0.0" });
  });

  it("falls back to the version claim and says so", async () => {
    const search = createRepoSearch({ repoDir });
    const resolution = await resolveReportedTag(search, null, [versionClaim("1.0.0")]);
    expect(resolution).toEqual({ tag: "v1.0.0", source: "from version claim 1.0.0" });
  });

  it("fails clearly when there is no version claim", async () => {
    const search = createRepoSearch({ repoDir });
    await expect(resolveReportedTag(search, null, [])).rejects.toThrow(/No version claim/);
  });
});
