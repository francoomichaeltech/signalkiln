import { execFile } from "node:child_process";

const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;

export interface MirrorTag {
  readonly name: string;
  /** Tag creation time, epoch ms (git's creatordate). */
  readonly createdAt: number;
}

export interface GitMirror {
  /** True when sha names a commit in the mirror. */
  commitExists(sha: string): Promise<boolean>;
  /**
   * Latest tag reachable from mergeCommit~1 by creation date, or null when no
   * tag is reachable or the commit has no parent.
   */
  latestTagReachableFromParent(mergeCommit: string): Promise<MirrorTag | null>;
  /**
   * Earliest tag containing sha that was created strictly before the instant
   * (epoch ms), or null when none did.
   */
  firstTagContainingBefore(sha: string, beforeEpochMs: number): Promise<string | null>;
  /** Commits in tagName..HEAD dated strictly before the instant (epoch ms). */
  windowSize(tagName: string, beforeEpochMs: number): Promise<number>;
}

/**
 * Read-only git queries against a local mirror, used to resolve the
 * already-fixed ground truth. Reads git objects only: execFile with argument
 * arrays (never a shell), a 10 s timeout and a bounded buffer. Never checks
 * out or runs repository code.
 */
export function createGitMirror(repoDir: string): GitMirror {
  const runGit = (args: ReadonlyArray<string>): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile(
        "git",
        args,
        {
          cwd: repoDir,
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER_BYTES,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error !== null) {
            const detail = stderr.trim() !== "" ? stderr.trim() : error.message;
            reject(new Error(`git command failed in ${repoDir}: ${detail}`));
            return;
          }
          resolve(stdout);
        },
      );
    });

  // Some probes (a missing commit, a root commit with no parent) fail as the
  // expected answer, not as an error.
  const tryGit = async (args: ReadonlyArray<string>): Promise<string | null> => {
    try {
      return await runGit(args);
    } catch {
      return null;
    }
  };

  let tagDates: Promise<ReadonlyMap<string, number>> | null = null;
  const loadTagDates = (): Promise<ReadonlyMap<string, number>> => {
    tagDates ??= runGit([
      "for-each-ref",
      "refs/tags",
      "--format=%(refname:short) %(creatordate:unix)",
    ]).then((stdout) => {
      const dates = new Map<string, number>();
      for (const line of stdout.split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "") {
          continue;
        }
        const separator = trimmed.lastIndexOf(" ");
        if (separator === -1) {
          continue;
        }
        const name = trimmed.slice(0, separator);
        const epoch = Number.parseInt(trimmed.slice(separator + 1), 10);
        if (name !== "" && !Number.isNaN(epoch)) {
          dates.set(name, epoch);
        }
      }
      return dates;
    });
    return tagDates;
  };

  const tagShas = new Map<string, string>();
  const resolveTagSha = async (tagName: string): Promise<string> => {
    const cached = tagShas.get(tagName);
    if (cached !== undefined) {
      return cached;
    }
    const stdout = await runGit([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${tagName}^{commit}`,
    ]);
    const sha = stdout.trim();
    if (!FULL_SHA_PATTERN.test(sha)) {
      throw new Error(`git rev-parse returned no commit for tag ${tagName}.`);
    }
    tagShas.set(tagName, sha);
    return sha;
  };

  return {
    async commitExists(sha: string): Promise<boolean> {
      if (!FULL_SHA_PATTERN.test(sha)) {
        return false;
      }
      const stdout = await tryGit(["rev-parse", "--verify", "--end-of-options", `${sha}^{commit}`]);
      return stdout !== null && stdout.trim() === sha;
    },

    async latestTagReachableFromParent(mergeCommit: string): Promise<MirrorTag | null> {
      if (!FULL_SHA_PATTERN.test(mergeCommit)) {
        return null;
      }
      const parent = await tryGit([
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${mergeCommit}~1^{commit}`,
      ]);
      if (parent === null) {
        return null;
      }
      const reachable = await tryGit(["tag", "--merged", parent.trim()]);
      if (reachable === null) {
        return null;
      }
      const dates = await loadTagDates();
      const tags = reachable
        .split("\n")
        .map((line) => line.trim())
        .filter((name) => name !== "")
        .map((name) => ({ name, epoch: dates.get(name) }))
        .filter((entry): entry is { name: string; epoch: number } => entry.epoch !== undefined)
        // Latest by creation date; ties break by name so the choice is stable.
        .sort((a, b) => b.epoch - a.epoch || a.name.localeCompare(b.name));
      const latest = tags.at(0);
      return latest === undefined ? null : { name: latest.name, createdAt: latest.epoch * 1000 };
    },

    async firstTagContainingBefore(sha: string, beforeEpochMs: number): Promise<string | null> {
      if (!FULL_SHA_PATTERN.test(sha)) {
        return null;
      }
      const containing = await tryGit(["tag", "--contains", sha]);
      if (containing === null) {
        return null;
      }
      const dates = await loadTagDates();
      const eligible = containing
        .split("\n")
        .map((line) => line.trim())
        .filter((name) => name !== "")
        .map((name) => ({ name, epoch: dates.get(name) }))
        .filter((entry): entry is { name: string; epoch: number } => entry.epoch !== undefined)
        // Strictly before: a tag created at the report instant did not exist
        // when the report was filed.
        .filter((entry) => entry.epoch * 1000 < beforeEpochMs)
        .sort((a, b) => a.epoch - b.epoch || a.name.localeCompare(b.name));
      return eligible.at(0)?.name ?? null;
    },

    async windowSize(tagName: string, beforeEpochMs: number): Promise<number> {
      const tagSha = await resolveTagSha(tagName);
      const stdout = await runGit(["log", `${tagSha}..HEAD`, "--format=%cI"]);
      let count = 0;
      for (const line of stdout.split("\n")) {
        const trimmed = line.trim();
        if (trimmed !== "" && Date.parse(trimmed) < beforeEpochMs) {
          count += 1;
        }
      }
      return count;
    },
  };
}
