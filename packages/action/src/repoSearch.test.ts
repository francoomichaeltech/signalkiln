import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Claim } from "@signalkiln/core/claims";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRepoSearch, type RepoSearch } from "./repoSearch.ts";

const execFileAsync = promisify(execFile);

const V1_DATES_PY = `def parse_date(fmt):
    return process_batch(fmt)


def legacy_parse(value):
    return value
`;

const V2_DATES_PY = `def parse_date(fmt):
    return process_batch(fmt)
`;

const NOTES_MD = "Run with --output=/tmp/x to write results.";

// Contributor-facing templates: they mention symbols and flags, but a claim
// found only here is not evidence about the project.
const ISSUE_TEMPLATE_YML = `name: Bug report
body:
  - The symbol template_only_symbol crashed
  - Run with --template-only-flag to reproduce
  - Related to parse_date
`;

const PULL_REQUEST_TEMPLATE_MD = "Describe the fix for pull_template_symbol here.";

let repoDir: string;
let search: RepoSearch;

async function git(args: ReadonlyArray<string>): Promise<void> {
  await execFileAsync("git", args, { cwd: repoDir });
}

async function commitFiles(
  files: ReadonlyArray<{ path: string; content: string }>,
  message: string,
) {
  for (const file of files) {
    await mkdir(dirname(join(repoDir, file.path)), { recursive: true });
    await writeFile(join(repoDir, file.path), file.content, "utf8");
  }
  await git(["add", "-A"]);
  await git([
    "-c",
    "user.name=SignalKiln Test",
    "-c",
    "user.email=test@signalkiln.example",
    "commit",
    "-m",
    message,
  ]);
}

function claim(overrides: Partial<Claim>): Claim {
  return {
    kind: "symbol",
    value: "parse_date",
    file: null,
    line: null,
    quote: "call",
    ...overrides,
  };
}

beforeEach(async () => {
  repoDir = await mkdtemp(join(tmpdir(), "signalkiln-reposearch-"));
  await git(["init"]);
  await commitFiles(
    [
      { path: "utils/dates.py", content: V1_DATES_PY },
      { path: "docs/notes.md", content: NOTES_MD },
      { path: ".github/ISSUE_TEMPLATE/bug_report.yml", content: ISSUE_TEMPLATE_YML },
      { path: ".github/PULL_REQUEST_TEMPLATE.md", content: PULL_REQUEST_TEMPLATE_MD },
    ],
    "first release",
  );
  await git(["tag", "v1.0.0"]);
  await commitFiles(
    [
      { path: "utils/dates.py", content: V2_DATES_PY },
      { path: "misc/notes.md", content: NOTES_MD },
    ],
    "second release",
  );
  await git(["tag", "v2.0.0"]);
  search = createRepoSearch({ repoDir });
});

afterEach(async () => {
  await rm(repoDir, { recursive: true, force: true });
});

describe("resolveVersion", () => {
  it("matches a tag with or without a leading v on either side", async () => {
    const fromClaim = await search.resolveVersion("1.0.0");
    expect(fromClaim?.tag).toBe("v1.0.0");
    const fromTag = await search.resolveVersion("v2.0.0");
    expect(fromTag?.tag).toBe("v2.0.0");
  });

  it("returns null for an unknown version", async () => {
    expect(await search.resolveVersion("v9.9.9")).toBeNull();
  });
});

describe("searchClaim", () => {
  it("finds an existing symbol as a definition", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "parse_date" }),
      "v1.0.0",
    );
    expect(result).toEqual({
      kind: "found",
      locations: [{ path: "utils/dates.py", line: 1, role: "definition" }],
    });
  });

  it("normalizes parse_date() before searching", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "parse_date()" }),
      "v1.0.0",
    );
    expect(result.kind).toBe("found");
    if (result.kind === "found") {
      expect(result.locations[0]?.path).toBe("utils/dates.py");
    }
  });

  it("reports a symbol with only references as found, marked reference", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "process_batch" }),
      "v2.0.0",
    );
    expect(result).toEqual({
      kind: "found",
      locations: [{ path: "utils/dates.py", line: 2, role: "reference" }],
    });
  });

  it("does not find a symbol that was removed in v2.0.0", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "legacy_parse" }),
      "v2.0.0",
    );
    expect(result).toEqual({ kind: "not_found", ref: "legacy_parse" });
  });

  it("finds a file at its exact path", async () => {
    const result = await search.searchClaim(
      claim({ kind: "file", value: "utils/dates.py" }),
      "v1.0.0",
    );
    expect(result).toEqual({ kind: "found", locations: [{ path: "utils/dates.py", line: null }] });
  });

  it("resolves a partial path by unique suffix", async () => {
    const result = await search.searchClaim(claim({ kind: "file", value: "dates.py" }), "v1.0.0");
    expect(result).toEqual({ kind: "found", locations: [{ path: "utils/dates.py", line: null }] });
  });

  it("fails a file that existed in history but is absent at the reported version", async () => {
    await commitFiles([{ path: "legacy/removed.py", content: "value = 1\n" }], "add removed file");
    await git(["rm", "-q", "legacy/removed.py"]);
    await commitFiles([], "remove the file again");

    const result = await search.searchClaim(
      claim({ kind: "file", value: "legacy/removed.py" }),
      "HEAD",
    );
    expect(result).toEqual({ kind: "not_found", ref: "legacy/removed.py" });
    const verification = await search.verifyClaims([
      claim({ kind: "version", value: "v2.0.0" }),
      claim({ kind: "file", value: "legacy/removed.py" }),
    ]);
    expect(verification.claims[1]?.status).toBe("failed");
    expect(verification.claims[1]?.reason).toContain("Searched for legacy/removed.py");
  });

  it("keeps unverified a file that never existed in the repository history", async () => {
    const result = await search.searchClaim(claim({ kind: "file", value: "bug.py" }), "v2.0.0");
    expect(result).toEqual({ kind: "not_in_repository" });
    const verification = await search.verifyClaims([
      claim({ kind: "version", value: "v2.0.0" }),
      claim({ kind: "file", value: "bug.py" }),
    ]);
    expect(verification.claims[1]?.status).toBe("unverified");
    expect(verification.claims[1]?.reason).toBe(
      "not part of the repository (likely the reporter's own file)",
    );
  });

  it("returns all matches for an ambiguous suffix", async () => {
    const result = await search.searchClaim(claim({ kind: "file", value: "notes.md" }), "v2.0.0");
    expect(result).toEqual({
      kind: "found",
      locations: [
        { path: "docs/notes.md", line: null },
        { path: "misc/notes.md", line: null },
      ],
    });
  });

  it("searches a term that looks like an option literally and creates no file", async () => {
    const result = await search.searchClaim(
      claim({ kind: "flag", value: "--output=/tmp/x" }),
      "v1.0.0",
    );
    expect(result).toEqual({
      kind: "found",
      locations: [{ path: "docs/notes.md", line: 1 }],
    });
    // The term must never be parsed as an option or executed.
    expect(existsSync("/tmp/x")).toBe(false);
    const status = await execFileAsync("git", ["status", "--porcelain"], { cwd: repoDir });
    expect(status.stdout.trim()).toBe("");
  });

  it("verifies a line claim only when the file is long enough", async () => {
    const within = await search.searchClaim(
      claim({ kind: "line", value: "2", file: "utils/dates.py" }),
      "v2.0.0",
    );
    expect(within).toEqual({ kind: "found", locations: [{ path: "utils/dates.py", line: 2 }] });
    const beyond = await search.searchClaim(
      claim({ kind: "line", value: "999", file: "utils/dates.py" }),
      "v2.0.0",
    );
    expect(beyond).toEqual({ kind: "not_found", ref: "utils/dates.py:999" });
  });

  it("returns an error result, not a throw, for an invalid ref", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "parse_date" }),
      "definitely-not-a-ref",
    );
    expect(result.kind).toBe("error");
    if (result.kind === "error") {
      expect(result.message).not.toContain("at ");
    }
    expect(result).not.toHaveProperty("stack");
  });

  it("rejects search terms longer than 200 characters", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "a".repeat(201) }),
      "v1.0.0",
    );
    expect(result.kind).toBe("error");
    if (result.kind === "error") {
      expect(result.message).toContain("201 characters");
    }
  });
});

describe("issue template exclusion", () => {
  it("gives template_only for a symbol found only in an issue template", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "template_only_symbol" }),
      "v1.0.0",
    );
    expect(result).toEqual({ kind: "template_only" });
    const verification = await search.verifyClaims([
      claim({ kind: "symbol", value: "template_only_symbol" }),
    ]);
    expect(verification.claims[0]?.status).toBe("unverified");
    expect(verification.claims[0]?.reason).toBe("found only in issue templates");
  });

  it("gives template_only for a flag found only in an issue template", async () => {
    const result = await search.searchClaim(
      claim({ kind: "flag", value: "--template-only-flag" }),
      "v1.0.0",
    );
    expect(result).toEqual({ kind: "template_only" });
    const verification = await search.verifyClaims([
      claim({ kind: "flag", value: "--template-only-flag" }),
    ]);
    expect(verification.claims[0]?.status).toBe("unverified");
    expect(verification.claims[0]?.reason).toBe("found only in issue templates");
  });

  it("gives template_only for a file claim naming an issue template itself", async () => {
    const result = await search.searchClaim(
      claim({ kind: "file", value: ".github/ISSUE_TEMPLATE/bug_report.yml" }),
      "v1.0.0",
    );
    expect(result).toEqual({ kind: "template_only" });
  });

  it("gives template_only for a symbol found only in the single-file pull request template", async () => {
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "pull_template_symbol" }),
      "v1.0.0",
    );
    expect(result).toEqual({ kind: "template_only" });
  });

  it("still finds a symbol that exists in the project and in a template, without the template hit", async () => {
    // parse_date appears in utils/dates.py and in the issue template; only the
    // project match counts.
    const result = await search.searchClaim(
      claim({ kind: "symbol", value: "parse_date" }),
      "v1.0.0",
    );
    expect(result).toEqual({
      kind: "found",
      locations: [{ path: "utils/dates.py", line: 1, role: "definition" }],
    });
  });
});

describe("verifyClaims", () => {
  it("verifies an existing symbol at the tag picked by the version claim", async () => {
    const verification = await search.verifyClaims([
      claim({ kind: "version", value: "1.0.0" }),
      claim({ kind: "symbol", value: "parse_date" }),
    ]);
    expect(verification.ref).toBe("v1.0.0");
    expect(verification.refReason).toContain("resolved to the tag v1.0.0");
    expect(verification.claims.map((entry) => entry.status)).toEqual(["verified", "verified"]);
  });

  it("fails a symbol removed in v2.0.0 and verifies it at v1.0.0", async () => {
    const atV2 = await search.verifyClaims([
      claim({ kind: "version", value: "v2.0.0" }),
      claim({ kind: "symbol", value: "legacy_parse" }),
    ]);
    expect(atV2.ref).toBe("v2.0.0");
    expect(atV2.claims[1]?.status).toBe("failed");
    expect(atV2.claims[1]?.reason).toContain("legacy_parse");

    const atV1 = await search.verifyClaims([
      claim({ kind: "version", value: "v1.0.0" }),
      claim({ kind: "symbol", value: "legacy_parse" }),
    ]);
    expect(atV1.claims[1]?.status).toBe("verified");
  });

  it("falls back to HEAD with the reason recorded when no version matches a tag", async () => {
    const verification = await search.verifyClaims([
      claim({ kind: "version", value: "v9.9.9" }),
      claim({ kind: "symbol", value: "parse_date" }),
      claim({ kind: "symbol", value: "legacy_parse" }),
    ]);
    expect(verification.ref).toBe("HEAD");
    expect(verification.refReason).toContain("v9.9.9");
    expect(verification.refReason).toContain("HEAD");
    // HEAD is the v2.0.0 content: parse_date exists, legacy_parse is gone.
    expect(verification.claims.map((entry) => entry.status)).toEqual([
      "unverified",
      "verified",
      "failed",
    ]);
  });
});
