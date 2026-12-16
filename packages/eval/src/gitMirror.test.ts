import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitMirror } from "./gitMirror.ts";

const execFileAsync = promisify(execFile);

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
): Promise<string> {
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
  const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repoDir });
  return stdout.trim();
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

// History (main):
//   2024-01-01  C0  base
//   2024-01-02  tag v0.9.0 (on C0)
//   2024-01-03  tag v1.0.0 (on C0, latest tag reachable from C0)
//   2024-03-01  C1  fix
//   2024-04-01  tag v1.1.0 (on C1)
//   2024-05-01  C2  follow-up
//   2024-06-01  tag v2.0.0 (on C2)
describe("createGitMirror", () => {
  let repoDir: string;
  let c0 = "";
  let c1 = "";
  let c2 = "";

  beforeAll(async () => {
    repoDir = await mkdtemp(join(tmpdir(), "signalkiln-mirror-"));
    await git(repoDir, ["init", "-b", "main"]);
    c0 = await commitFile(repoDir, "a.txt", "base\n", "base", "2024-01-01T12:00:00Z");
    await tagAnnotated(repoDir, "v0.9.0", "2024-01-02T12:00:00Z");
    await tagAnnotated(repoDir, "v1.0.0", "2024-01-03T12:00:00Z");
    c1 = await commitFile(repoDir, "a.txt", "fix\n", "fix", "2024-03-01T12:00:00Z");
    await tagAnnotated(repoDir, "v1.1.0", "2024-04-01T12:00:00Z");
    c2 = await commitFile(repoDir, "a.txt", "more\n", "follow-up", "2024-05-01T12:00:00Z");
    await tagAnnotated(repoDir, "v2.0.0", "2024-06-01T12:00:00Z");
  });

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true });
  });

  it("finds commits that exist and rejects malformed or unknown SHAs", async () => {
    const mirror = createGitMirror(repoDir);
    expect(await mirror.commitExists(c1)).toBe(true);
    expect(await mirror.commitExists("f".repeat(40))).toBe(false);
    expect(await mirror.commitExists("not-a-sha")).toBe(false);
  });

  it("picks the latest tag reachable from mergeCommit~1", async () => {
    const mirror = createGitMirror(repoDir);
    // c1's parent is c0, reachable tags are v0.9.0 and v1.0.0; v1.0.0 is later.
    expect(await mirror.latestTagReachableFromParent(c1)).toEqual({
      name: "v1.0.0",
      createdAt: Date.parse("2024-01-03T12:00:00Z"),
    });
    // c2's parent is c1, reachable tags are v0.9.0, v1.0.0 and v1.1.0.
    expect((await mirror.latestTagReachableFromParent(c2))?.name).toBe("v1.1.0");
    // The root commit has no parent, so no tag is reachable from it.
    expect(await mirror.latestTagReachableFromParent(c0)).toBeNull();
  });

  it("finds the earliest tag containing a commit created strictly before an instant", async () => {
    const mirror = createGitMirror(repoDir);
    // v1.1.0 (2024-04-01) is the earliest tag containing c1.
    expect(await mirror.firstTagContainingBefore(c1, Date.parse("2024-05-01T12:00:00Z"))).toBe(
      "v1.1.0",
    );
    // Even when v2.0.0 also qualifies, the earliest one wins.
    expect(await mirror.firstTagContainingBefore(c1, Date.parse("2024-06-15T12:00:00Z"))).toBe(
      "v1.1.0",
    );
    // No tag containing c1 existed before it was committed.
    expect(
      await mirror.firstTagContainingBefore(c1, Date.parse("2024-03-15T12:00:00Z")),
    ).toBeNull();
    // Only v2.0.0 contains c2.
    expect(await mirror.firstTagContainingBefore(c2, Date.parse("2024-06-15T12:00:00Z"))).toBe(
      "v2.0.0",
    );
    expect(
      await mirror.firstTagContainingBefore(c2, Date.parse("2024-05-15T12:00:00Z")),
    ).toBeNull();
  });

  it("counts window commits between the tag and HEAD dated strictly before the instant", async () => {
    const mirror = createGitMirror(repoDir);
    // v1.0.0..HEAD holds c1 and c2.
    expect(await mirror.windowSize("v1.0.0", Date.parse("2024-06-01T00:00:00Z"))).toBe(2);
    expect(await mirror.windowSize("v1.0.0", Date.parse("2024-04-01T00:00:00Z"))).toBe(1);
    expect(await mirror.windowSize("v1.0.0", Date.parse("2024-02-01T00:00:00Z"))).toBe(0);
    expect(await mirror.windowSize("v1.1.0", Date.parse("2024-06-01T00:00:00Z"))).toBe(1);
  });
});
