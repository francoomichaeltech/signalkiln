import { execFile } from "node:child_process";
import { type Bm25Document, createBm25Index } from "@signalkiln/core/dupes";
import { asUntrustedData } from "@signalkiln/llm";

const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const MAX_TERM_LENGTH = 200;
// A window this size or smaller returns every commit; larger windows select.
const MAX_WINDOW_FOR_ALL = 40;
// The union of matches is capped at this many candidates.
const MAX_CANDIDATES = 40;
const ISO_UTC_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;
// Every window commit is already dated before the report instant, so a
// far-future cutoff lets the BM25 ranker consider them all.
const FAR_FUTURE = "9999-12-31T23:59:59Z";

const GITHUB_ISSUE_URL_PATTERN =
  /https?:\/\/(?:www\.)?github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pull)\/\d+/g;
const ISSUE_REF_PATTERN = /#\d+/g;

export type FixMatchReason = "small-window" | "path" | "symbol" | "message";

/**
 * Replaces every #123 reference and every GitHub issue or pull URL with
 * "#ref", so issue pointers cannot leak the answer to the model. Pure.
 */
export function maskIssueRefs(text: string): string {
  return text.replace(GITHUB_ISSUE_URL_PATTERN, "#ref").replace(ISSUE_REF_PATTERN, "#ref");
}

export interface FoundFixCandidate {
  readonly sha: string;
  /** Commit date, ISO 8601. */
  readonly date: string;
  readonly subject: string;
  /** Full commit message. */
  readonly message: string;
  /** Repository-relative paths the commit changed. */
  readonly filesChanged: ReadonlyArray<string>;
  /** Message plus changed file names; the text quoteCommit is verified against. */
  readonly text: string;
  /**
   * First release tag containing the commit when that tag was created strictly
   * before the report instant; null when no release contained it at report
   * time.
   */
  readonly releaseTag: string | null;
  /** Why the commit was selected. */
  readonly matchReason: FixMatchReason;
}

/**
 * Builds the user message for the fix decision: the report and the fix
 * candidates in untrusted-data blocks, with the fields the model chooses
 * from. The same builder serves the smoke pipeline and the replay eval, so
 * the two cannot drift. Pure.
 */
export function buildFixPrompt(
  report: string,
  candidates: ReadonlyArray<FoundFixCandidate>,
): string {
  const parts = [
    "Bug report:",
    asUntrustedData("bug report", report),
    "Fix candidates (choose at most one commit SHA, or null):",
  ];
  for (const candidate of candidates) {
    parts.push(`Commit ${candidate.sha} (${candidate.date.slice(0, 10)}): ${candidate.subject}`);
    // Commit messages are text from repository history, so they get the same
    // untrusted-data boundary as the report.
    parts.push(asUntrustedData("commit message", candidate.message));
    parts.push(`Changed files: ${candidate.filesChanged.join(", ")}`);
    parts.push(
      candidate.releaseTag === null
        ? "Not released before the report instant."
        : `Released in: ${candidate.releaseTag}`,
    );
  }
  return parts.join("\n");
}

export interface FindFixCandidatesInput {
  readonly repoDir: string;
  /** The version tag the report was made against, for example v1.0.0. */
  readonly reportedTag: string;
  /** The instant the report was filed, a full ISO 8601 UTC timestamp. */
  readonly reportedAt: string;
  /** The report text; ranks commits by message similarity in large windows. */
  readonly reportText: string;
  /** File paths a fix commit may touch. */
  readonly paths: ReadonlyArray<string>;
  /** Symbols a fix commit may add or remove. */
  readonly symbols: ReadonlyArray<string>;
  /**
   * Replace issue references and issue or pull URLs in subjects and messages
   * with "#ref". Default false.
   */
  readonly maskIssueRefs?: boolean | undefined;
  readonly onStats?:
    | ((stats: { readonly searchedCommits: number; readonly sentCandidates: number }) => void)
    | undefined;
}

/**
 * A git failure. Carries the exit code so callers can tell expected non-zero
 * exits from real failures. Only the message ever reaches a caller; the stack
 * trace never does.
 */
class GitError extends Error {
  readonly exitCode: number | undefined;

  constructor(message: string, exitCode: number | undefined) {
    super(message);
    this.exitCode = exitCode;
  }
}

function exitCodeOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "number" ? code : undefined;
}

interface CommitSummary {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
}

/**
 * Finds candidate fix commits for a reported bug, reading only git objects:
 * execFile with argument arrays (never a shell), a 10 s timeout, a bounded
 * buffer, "--" before any pathspec, refs validated with rev-parse
 * --verify --end-of-options, and terms capped at 200 characters. Never checks
 * out or runs repository code.
 *
 * The window is the commits reachable from HEAD after the reported tag and
 * strictly before reportedAt. A window of at most 40 commits returns all of
 * them (matchReason "small-window"). Larger windows return, capped at 40 and
 * newest first, the union of commits that touch a named path ("path"), add or
 * remove a named symbol ("symbol"), or rank in the top BM25 matches of commit
 * subject plus message against the report text ("message"); the BM25 index
 * comes from core/dupes, it is not reimplemented here. Each candidate carries
 * its first release tag containing it, when that tag was created strictly
 * before reportedAt. With maskIssueRefs, #123 references and GitHub issue or
 * pull URLs in subjects and messages become "#ref" before ranking and before
 * the candidates leave this function.
 */
export async function findFixCandidates(
  input: FindFixCandidatesInput,
): Promise<FoundFixCandidate[]> {
  const mask = input.maskIssueRefs ?? false;
  const reportedAtEpoch = parseIsoTimestamp(input.reportedAt);
  for (const term of [...input.paths, ...input.symbols]) {
    if (term.length > MAX_TERM_LENGTH) {
      throw new Error(
        `The search term is ${term.length} characters long; the limit is ${MAX_TERM_LENGTH}. ` +
          "Shorten the term and try again.",
      );
    }
  }

  const runGit = (args: ReadonlyArray<string>): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile(
        "git",
        args,
        {
          cwd: input.repoDir,
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER_BYTES,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error !== null) {
            const detail = stderr.trim() !== "" ? stderr.trim() : error.message;
            reject(new GitError(`git command failed: ${detail}`, exitCodeOf(error)));
            return;
          }
          resolve(stdout);
        },
      );
    });

  const resolveCommitRef = async (ref: string): Promise<string> => {
    const stdout = await runGit(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    const sha = stdout.trim();
    if (!FULL_SHA_PATTERN.test(sha)) {
      throw new Error(`git rev-parse returned no commit for ${ref}.`);
    }
    return sha;
  };

  const tagSha = await resolveCommitRef(input.reportedTag);
  const range = `${tagSha}..HEAD`;

  // The window: commits reachable from HEAD after the tag, dated strictly
  // before the report instant. The log is newest first.
  const allCommits = parseCommitSummaries(
    await runGit(["log", range, "--format=%H%x1f%cI%x1f%s"]),
  ).filter((commit) => Date.parse(commit.date) < reportedAtEpoch);
  if (allCommits.length === 0) {
    return [];
  }

  const reasons = new Map<string, FixMatchReason>();
  if (allCommits.length <= MAX_WINDOW_FOR_ALL) {
    for (const commit of allCommits) {
      reasons.set(commit.sha, "small-window");
    }
  } else {
    const windowShas = new Set(allCommits.map((commit) => commit.sha));
    // Path and symbol matches win over message matches: they come from the
    // report's own claims.
    for (const sha of await shasMatchingPaths(runGit, range, input.paths)) {
      if (windowShas.has(sha)) {
        reasons.set(sha, "path");
      }
    }
    for (const sha of await shasMatchingSymbols(runGit, range, input.symbols)) {
      if (windowShas.has(sha) && !reasons.has(sha)) {
        reasons.set(sha, "symbol");
      }
    }
    // Message matches: BM25 over subject plus message, against the report
    // text, reusing the ranker from core/dupes.
    const messages = await loadCommitMessages(runGit, range);
    const documents: Bm25Document[] = allCommits.map((commit, index) => {
      const subject = mask ? maskIssueRefs(commit.subject) : commit.subject;
      const message = messages.get(commit.sha) ?? "";
      const body = mask ? maskIssueRefs(message) : message;
      return { number: index, createdAt: commit.date, title: subject, body };
    });
    const ranked = createBm25Index(documents).search(input.reportText, {
      before: FAR_FUTURE,
      k: allCommits.length,
    });
    for (const document of ranked) {
      const commit = allCommits[document.number];
      if (commit !== undefined && !reasons.has(commit.sha)) {
        reasons.set(commit.sha, "message");
      }
    }
  }

  const selected = allCommits
    .filter((commit) => reasons.has(commit.sha))
    .slice(0, MAX_CANDIDATES)
    .map((commit) => ({ commit, matchReason: reasons.get(commit.sha) ?? "message" }));
  input.onStats?.({ searchedCommits: allCommits.length, sentCandidates: selected.length });
  if (selected.length === 0) {
    return [];
  }

  const tagDates = await loadTagDates(runGit);
  const candidates: FoundFixCandidate[] = [];
  for (const { commit, matchReason } of selected) {
    if (!FULL_SHA_PATTERN.test(commit.sha)) {
      throw new Error(
        `git returned a malformed commit id "${commit.sha}"; this is a SignalKiln bug.`,
      );
    }
    const rawMessage = (await runGit(["show", "-s", "--format=%B", commit.sha])).trim();
    const subject = mask ? maskIssueRefs(commit.subject) : commit.subject;
    const message = mask ? maskIssueRefs(rawMessage) : rawMessage;
    const filesChanged = (
      await runGit(["diff-tree", "--no-commit-id", "--name-only", "-r", commit.sha])
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const releaseTag = await firstReleaseTag(runGit, tagDates, commit.sha, reportedAtEpoch);
    candidates.push({
      sha: commit.sha,
      date: commit.date,
      subject,
      message,
      filesChanged,
      text: `${message}\n${filesChanged.join("\n")}`,
      releaseTag,
      matchReason,
    });
  }
  return candidates;
}

async function shasMatchingPaths(
  runGit: (args: ReadonlyArray<string>) => Promise<string>,
  range: string,
  paths: ReadonlyArray<string>,
): Promise<ReadonlySet<string>> {
  const shas = new Set<string>();
  if (paths.length === 0) {
    return shas;
  }
  for (const sha of (await runGit(["log", range, "--format=%H", "--", ...paths]))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")) {
    shas.add(sha);
  }
  return shas;
}

async function shasMatchingSymbols(
  runGit: (args: ReadonlyArray<string>) => Promise<string>,
  range: string,
  symbols: ReadonlyArray<string>,
): Promise<ReadonlySet<string>> {
  const shas = new Set<string>();
  for (const symbol of symbols) {
    for (const sha of (await runGit(["log", range, "--format=%H", "-S", symbol, "--"]))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")) {
      shas.add(sha);
    }
  }
  return shas;
}

function parseCommitSummaries(stdout: string): CommitSummary[] {
  const commits: CommitSummary[] = [];
  for (const line of stdout.split("\n")) {
    const [sha, date, ...subjectParts] = line.split("\x1f");
    if (sha === undefined || date === undefined) {
      continue;
    }
    const subject = subjectParts.join("\x1f");
    if (!FULL_SHA_PATTERN.test(sha)) {
      continue;
    }
    commits.push({ sha, date, subject });
  }
  return commits;
}

async function loadCommitMessages(
  runGit: (args: ReadonlyArray<string>) => Promise<string>,
  range: string,
): Promise<ReadonlyMap<string, string>> {
  // \x1e separates records because commit bodies span lines.
  const stdout = await runGit(["log", range, "--format=%H%x1f%B%x1e"]);
  const messages = new Map<string, string>();
  for (const record of stdout.split("\x1e")) {
    const trimmed = record.trim();
    if (trimmed === "") {
      continue;
    }
    const separator = trimmed.indexOf("\x1f");
    if (separator === -1) {
      continue;
    }
    const sha = trimmed.slice(0, separator);
    const body = trimmed.slice(separator + 1).trim();
    if (FULL_SHA_PATTERN.test(sha)) {
      messages.set(sha, body);
    }
  }
  return messages;
}

async function loadTagDates(
  runGit: (args: ReadonlyArray<string>) => Promise<string>,
): Promise<ReadonlyMap<string, number>> {
  const stdout = await runGit([
    "for-each-ref",
    "refs/tags",
    "--format=%(refname:short) %(creatordate:unix)",
  ]);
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
}

async function firstReleaseTag(
  runGit: (args: ReadonlyArray<string>) => Promise<string>,
  tagDates: ReadonlyMap<string, number>,
  sha: string,
  reportedAtEpochMs: number,
): Promise<string | null> {
  const containing = (await runGit(["tag", "--contains", sha]))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const eligible = containing
    .map((name) => ({ name, epoch: tagDates.get(name) }))
    .filter((entry): entry is { name: string; epoch: number } => entry.epoch !== undefined)
    // Tag dates come back in epoch seconds; the report instant is in
    // milliseconds. Strictly before: a tag created at the instant the report
    // was filed did not exist when it was filed.
    .filter((entry) => entry.epoch * 1000 < reportedAtEpochMs)
    .sort((a, b) => a.epoch - b.epoch || a.name.localeCompare(b.name));
  return eligible.at(0)?.name ?? null;
}

function parseIsoTimestamp(value: string): number {
  const match = ISO_UTC_TIMESTAMP_PATTERN.exec(value);
  if (match === null) {
    throw new Error(`"${value}" is not an ISO 8601 UTC timestamp in YYYY-MM-DDTHH:MM:SSZ form.`);
  }
  const year = Number.parseInt(match[1] ?? "", 10);
  const month = Number.parseInt(match[2] ?? "", 10);
  const day = Number.parseInt(match[3] ?? "", 10);
  const hour = Number.parseInt(match[4] ?? "", 10);
  const minute = Number.parseInt(match[5] ?? "", 10);
  const second = Number.parseInt(match[6] ?? "", 10);
  const fraction = match[7] ?? "";
  const millis = fraction === "" ? 0 : Number.parseInt(fraction.padEnd(3, "0"), 10);
  const epoch = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const date = new Date(epoch);
  // Date.UTC rolls impossible values over (February 30 becomes March 1), so
  // the components must survive a round trip unchanged.
  const roundTrips =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second &&
    date.getUTCMilliseconds() === millis;
  if (!roundTrips) {
    throw new Error(`"${value}" is not a valid timestamp.`);
  }
  return epoch;
}
