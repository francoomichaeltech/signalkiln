import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { type FixProposal, verifyFixProposal } from "@signalkiln/core/fixed";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type FoundFixCandidate, findFixCandidates, maskIssueRefs } from "./fixSearch.ts";

const execFileAsync = promisify(execFile);

const REPORTED_AT = "2024-06-01T12:00:00Z";
const REPORTED_TAG = "v1.0.0";

// Report text used for message ranking and the verification tests.
const REPORT =
  "Since v1.0.0, parse_date in utils/dates.py raises ValueError: invalid format when called on " +
  "malformed input. Also the date parser crashes on malformed input during parse_date.";

async function git(repoDir: string, args: ReadonlyArray<string>, date?: string): Promise<void> {
  const env = { ...process.env };
  if (date !== undefined) {
    env.GIT_AUTHOR_DATE = date;
    env.GIT_COMMITTER_DATE = date;
  }
  await execFileAsync("git", args, { cwd: repoDir, env });
}

async function commitFile(
  repoDir: string,
  path: string,
  content: string,
  message: string,
  date: string,
): Promise<void> {
  await mkdir(dirname(join(repoDir, path)), { recursive: true });
  await writeFile(join(repoDir, path), content, "utf8");
  await git(repoDir, ["add", "-A"]);
  await git(
    repoDir,
    [
      "-c",
      "user.name=SignalKiln Test",
      "-c",
      "user.email=test@signalkiln.example",
      "commit",
      "-m",
      message,
    ],
    date,
  );
}

async function tagAnnotated(repoDir: string, name: string, date: string): Promise<void> {
  await git(
    repoDir,
    [
      "-c",
      "user.name=SignalKiln Test",
      "-c",
      "user.email=test@signalkiln.example",
      "tag",
      "-a",
      name,
      "-m",
      name,
    ],
    date,
  );
}

async function headSha(repoDir: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDir });
  return stdout.trim();
}

describe("maskIssueRefs", () => {
  it("replaces #123 references and GitHub issue or pull URLs with #ref", () => {
    expect(
      maskIssueRefs("Fixes #2863, closes https://github.com/psf/black/issues/2862 and #12"),
    ).toBe("Fixes #ref, closes #ref and #ref");
    expect(maskIssueRefs("see https://github.com/psf/black/pull/2861#discussion")).toBe(
      "see #ref#discussion",
    );
  });

  it("leaves text without references untouched", () => {
    expect(maskIssueRefs("tweak the config loader for v3.2")).toBe(
      "tweak the config loader for v3.2",
    );
  });
});

// Small repository: the whole window (five commits) is returned as-is.
describe("findFixCandidates in a small window", () => {
  // History (default branch main), reportedAt = 2024-06-01T12:00:00Z:
  //   2023-12-15  P0  add utils/dates.py           (before the reported tag)
  //   2023-12-20  tag v1.0.0
  //   2024-02-01  F1  fix parse_date               (released in v1.1.0)
  //   2024-02-20  D1  update docs, see #2863       (touches no named path)
  //   2024-03-01  tag v1.1.0
  //   2024-05-01  F3  guard the parser             (no release before reportedAt)
  //   2024-05-15  S1  register the new hook        (symbol-only)
  //   06-01 11:59 F0  last minute before the report
  //   06-01 12:01 F2  one minute after the report  (never a candidate)
  //   06-01 12:01 tag v2.0.0                       (one minute after, ignored)
  const F1_SUBJECT =
    "Fix parsing so parse_date no longer raises ValueError: invalid format on malformed input.";
  const F3_SUBJECT = "guard the date parser against malformed input in parse_date";
  const F0_SUBJECT = "last minute before the report";
  const F2_SUBJECT = "one minute after the report";
  const D1_SUBJECT = "update docs, see #2863 and https://github.com/psf/black/issues/2862";

  let repoDir: string;
  let f0Sha = "";
  let f1Sha = "";
  let f3Sha = "";

  beforeEach(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "signalkiln-fixsmall-"));
    await git(repoDir, ["init", "-b", "main"]);
    await commitFile(
      repoDir,
      "utils/dates.py",
      "def parse_date(fmt):\n    return fmt\n",
      "add utils/dates.py",
      "2023-12-15T12:00:00Z",
    );
    await tagAnnotated(repoDir, "v1.0.0", "2023-12-20T12:00:00Z");
    await commitFile(
      repoDir,
      "utils/dates.py",
      "def parse_date(fmt):\n    raise ValueError('invalid format')\n",
      F1_SUBJECT,
      "2024-02-01T12:00:00Z",
    );
    f1Sha = await headSha(repoDir);
    await commitFile(repoDir, "docs/readme.md", "docs\n", D1_SUBJECT, "2024-02-20T12:00:00Z");
    await tagAnnotated(repoDir, "v1.1.0", "2024-03-01T12:00:00Z");
    await commitFile(
      repoDir,
      "utils/dates.py",
      "def parse_date(fmt):\n    raise ValueError('invalid format')\n\ndef guard():\n    pass\n",
      F3_SUBJECT,
      "2024-05-01T12:00:00Z",
    );
    f3Sha = await headSha(repoDir);
    await commitFile(
      repoDir,
      "tools/hooks.py",
      "def setup():\n    register_hook()\n",
      "register the new hook",
      "2024-05-15T12:00:00Z",
    );
    await commitFile(
      repoDir,
      "utils/dates.py",
      "def parse_date(fmt):\n    raise ValueError('invalid format')\n\ndef guard():\n    pass\n\n# tweak\n",
      F0_SUBJECT,
      "2024-06-01T11:59:00Z",
    );
    f0Sha = await headSha(repoDir);
    await commitFile(
      repoDir,
      "utils/dates.py",
      "def parse_date(fmt):\n    raise ValueError('invalid format')\n\ndef guard():\n    pass\n\n# tweak\n# later\n",
      F2_SUBJECT,
      "2024-06-01T12:01:00Z",
    );
    await tagAnnotated(repoDir, "v2.0.0", "2024-06-01T12:01:00Z");
  });

  afterEach(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  function find(overrides: Partial<Parameters<typeof findFixCandidates>[0]> = {}) {
    return findFixCandidates({
      repoDir,
      reportedTag: REPORTED_TAG,
      reportedAt: REPORTED_AT,
      reportText: REPORT,
      paths: ["utils/dates.py"],
      symbols: [],
      ...overrides,
    });
  }

  it("returns every commit in a window of at most 40, newest first", async () => {
    const candidates = await find();
    expect(candidates.map((candidate) => candidate.subject)).toEqual([
      F0_SUBJECT,
      "register the new hook",
      F3_SUBJECT,
      D1_SUBJECT,
      F1_SUBJECT,
    ]);
    expect(candidates.every((candidate) => candidate.matchReason === "small-window")).toBe(true);
    const f1 = candidates.find((candidate) => candidate.sha === f1Sha);
    expect(f1?.releaseTag).toBe("v1.1.0");
    expect(f1?.filesChanged).toEqual(["utils/dates.py"]);
    expect(f1?.text).toContain(F1_SUBJECT);
    expect(f1?.date).toContain("2024-02-01");
  });

  it("includes a commit one minute before reportedAt", async () => {
    const candidates = await find();
    const f0 = candidates.find((candidate) => candidate.sha === f0Sha);
    expect(f0?.subject).toBe(F0_SUBJECT);
    expect(f0?.date).toBe("2024-06-01T11:59:00Z");
  });

  it("excludes a commit one minute after reportedAt", async () => {
    const candidates = await find();
    expect(candidates.some((candidate) => candidate.subject === F2_SUBJECT)).toBe(false);
  });

  it("does not use a release tag created one minute after reportedAt", async () => {
    const candidates = await find();
    expect(candidates.find((candidate) => candidate.sha === f0Sha)?.releaseTag).toBeNull();
    expect(candidates.find((candidate) => candidate.sha === f3Sha)?.releaseTag).toBeNull();
    expect(candidates.find((candidate) => candidate.sha === f1Sha)?.releaseTag).toBe("v1.1.0");
  });

  it("never considers commits before the reported tag", async () => {
    const candidates = await find();
    expect(candidates.some((candidate) => candidate.subject === "add utils/dates.py")).toBe(false);
  });

  it("returns the whole window whatever paths and symbols are named", async () => {
    const candidates = await find({ paths: [], symbols: ["register_hook"] });
    expect(candidates).toHaveLength(5);
    expect(candidates.every((candidate) => candidate.matchReason === "small-window")).toBe(true);
  });

  it("searches from a later reported tag in that tag's own range", async () => {
    const candidates = await find({ reportedTag: "v1.1.0" });
    expect(candidates.map((candidate) => candidate.subject)).toEqual([
      F0_SUBJECT,
      "register the new hook",
      F3_SUBJECT,
    ]);
  });

  it("returns nothing when the reported tag is the newest pre-report commit", async () => {
    const pinned = await findFixCandidates({
      repoDir,
      reportedTag: f0Sha,
      reportedAt: REPORTED_AT,
      reportText: REPORT,
      paths: ["utils/dates.py"],
      symbols: [],
    });
    expect(pinned).toEqual([]);
  });

  it("masks issue references in subjects and messages when asked", async () => {
    const candidates = await find({ maskIssueRefs: true });
    const docs = candidates.find((candidate) => candidate.subject.startsWith("update docs"));
    expect(docs?.subject).toBe("update docs, see #ref and #ref");
    expect(docs?.message).not.toContain("#2863");
    expect(docs?.message).not.toContain("issues/2862");
    // Without the option the references stay.
    const raw = await find();
    expect(raw.find((candidate) => candidate.subject.startsWith("update docs"))?.subject).toBe(
      D1_SUBJECT,
    );
  });

  it("rejects search terms longer than 200 characters", async () => {
    await expect(find({ paths: ["a".repeat(201)] })).rejects.toThrow(/201 characters long/);
  });

  it("rejects input that is not a full ISO 8601 UTC timestamp", async () => {
    await expect(find({ reportedAt: "2024-06-01" })).rejects.toThrow(
      /not an ISO 8601 UTC timestamp/,
    );
    await expect(find({ reportedAt: "2024-06-01T12:00:00" })).rejects.toThrow(
      /not an ISO 8601 UTC timestamp/,
    );
    await expect(find({ reportedAt: "2024-02-30T12:00:00Z" })).rejects.toThrow(
      /not a valid timestamp/,
    );
  });

  it("verifies candidates end to end", async () => {
    const candidates = await find();
    function fixProposal(
      candidate: FoundFixCandidate,
      quotes: { quoteReport: string; quoteCommit: string },
    ): FixProposal {
      return {
        commit: candidate.sha,
        quoteReport: quotes.quoteReport,
        quoteCommit: quotes.quoteCommit,
        reason: "Both the report and the commit describe the same fix.",
      };
    }
    const f1 = candidates.find((candidate) => candidate.sha === f1Sha);
    expect(f1).toBeDefined();
    if (f1 !== undefined) {
      const released = verifyFixProposal({
        proposal: fixProposal(f1, {
          quoteReport: "parse_date in utils/dates.py raises ValueError: invalid format",
          quoteCommit: "raises ValueError: invalid format on malformed input",
        }),
        reportText: REPORT,
        candidates,
      });
      expect(released.status).toBe("verified");
      if (released.status === "verified") {
        expect(released.label).toBe("likely-fixed:v1.1.0");
      }
    }
    const f3 = candidates.find((candidate) => candidate.sha === f3Sha);
    expect(f3).toBeDefined();
    if (f3 !== undefined) {
      const unreleased = verifyFixProposal({
        proposal: fixProposal(f3, {
          quoteReport: "the date parser crashes on malformed input during parse_date",
          quoteCommit: "guard the date parser against malformed input in parse_date",
        }),
        reportText: REPORT,
        candidates,
      });
      expect(unreleased.status).toBe("verified");
      if (unreleased.status === "verified") {
        expect(unreleased.label).toBe("fixed-unreleased");
      }
    }
  });
});

// Large repository: 53 window commits, so only matches are returned.
describe("findFixCandidates in a large window", () => {
  const PATH_SUBJECT = "tweak the config loader";
  const SYMBOL_SUBJECT = "wire up the runner";
  const MESSAGE_SUBJECT = "parse_date raises ValueError: invalid format for bad input";
  const NOISE_COUNT = 50;

  let repoDir: string;
  let messageFixSha = "";

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "signalkiln-fixlarge-"));
    await git(repoDir, ["init", "-b", "main"]);
    await commitFile(
      repoDir,
      "utils/dates.py",
      "def parse_date(fmt):\n    return fmt\n",
      "base",
      "2024-01-01T12:00:00Z",
    );
    await tagAnnotated(repoDir, "v1.0.0", "2024-01-01T13:00:00Z");
    for (let index = 0; index < NOISE_COUNT; index += 1) {
      const padded = String(index).padStart(2, "0");
      const date = new Date(Date.parse("2024-01-02T10:00:00Z") + index * 3_600_000).toISOString();
      await commitFile(
        repoDir,
        `noise/${padded}.txt`,
        `filler ${index}\n`,
        `noise commit ${padded} touches filler file`,
        date,
      );
    }
    await commitFile(
      repoDir,
      "utils/dates.py",
      "def parse_date(fmt):\n    validate(fmt)\n    return fmt\n",
      PATH_SUBJECT,
      "2024-05-20T12:00:00Z",
    );
    await commitFile(
      repoDir,
      "tools/hooks.py",
      "def setup():\n    special_hook()\n",
      SYMBOL_SUBJECT,
      "2024-05-21T12:00:00Z",
    );
    await commitFile(repoDir, "misc/notes.txt", "notes\n", MESSAGE_SUBJECT, "2024-05-22T12:00:00Z");
    messageFixSha = await headSha(repoDir);
    await commitFile(
      repoDir,
      "noise/late.txt",
      "late filler\n",
      "noise commit late touches filler file",
      "2024-06-15T12:00:00Z",
    );
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  function find(overrides: Partial<Parameters<typeof findFixCandidates>[0]> = {}) {
    return findFixCandidates({
      repoDir,
      reportedTag: REPORTED_TAG,
      reportedAt: REPORTED_AT,
      reportText: REPORT,
      paths: ["utils/dates.py"],
      symbols: ["special_hook"],
      ...overrides,
    });
  }

  it("selects path, symbol and message matches with their reasons, newest first", async () => {
    const candidates = await find();
    expect(candidates.map((candidate) => candidate.subject)).toEqual([
      MESSAGE_SUBJECT,
      SYMBOL_SUBJECT,
      PATH_SUBJECT,
    ]);
    expect(candidates.map((candidate) => candidate.matchReason)).toEqual([
      "message",
      "symbol",
      "path",
    ]);
    // Noise commits and the post-report commit are never selected.
    expect(candidates.some((candidate) => candidate.subject.includes("noise"))).toBe(false);
  });

  it("ranks message matches even when no paths or symbols are given", async () => {
    const candidates = await find({ paths: [], symbols: [] });
    expect(candidates.map((candidate) => candidate.subject)).toEqual([MESSAGE_SUBJECT]);
    expect(candidates[0]?.matchReason).toBe("message");
    expect(candidates[0]?.sha).toBe(messageFixSha);
  });

  it("caps the union at 40 candidates, keeping the newest", async () => {
    const candidates = await find({ paths: ["noise"], symbols: [] });
    expect(candidates).toHaveLength(40);
    // Newest first: the message match, then the newest 39 path matches.
    expect(candidates[0]?.subject).toBe(MESSAGE_SUBJECT);
    expect(candidates[0]?.matchReason).toBe("message");
    expect(
      candidates.some((candidate) => candidate.subject === "noise commit 11 touches filler file"),
    ).toBe(true);
    expect(
      candidates.some((candidate) => candidate.subject === "noise commit 10 touches filler file"),
    ).toBe(false);
    expect(candidates.slice(1).every((candidate) => candidate.matchReason === "path")).toBe(true);
  });
});
