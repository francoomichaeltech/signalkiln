import { execFile } from "node:child_process";
import type { CheckStatus } from "@signalkiln/core";
import {
  type Claim,
  type ClaimCheckResult,
  decideClaimStatus,
  normalizePath,
  normalizeSymbol,
  normalizeVersion,
} from "@signalkiln/core/claims";

const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const MAX_TERM_LENGTH = 200;

// Contributor-facing templates, not project files: a claim found only here is
// not evidence about the project. Each prefix covers the directory form
// (.github/ISSUE_TEMPLATE/bug.yml) and the single-file form
// (.github/ISSUE_TEMPLATE.md).
const TEMPLATE_PATH_PREFIXES: ReadonlyArray<string> = [
  ".github/ISSUE_TEMPLATE",
  ".github/PULL_REQUEST_TEMPLATE",
  ".github/DISCUSSION_TEMPLATE",
];

function isTemplatePath(path: string): boolean {
  return TEMPLATE_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}.`),
  );
}

export interface ResolvedVersion {
  /** The commit the tag points at; every search happens here. */
  readonly ref: string;
  /** The tag name as git lists it, for display and reporting. */
  readonly tag: string;
}

export interface ClaimVerification {
  readonly claim: Claim;
  /** The ref the claim was verified at: a tag name, or HEAD. */
  readonly ref: string;
  readonly result: ClaimCheckResult;
  readonly status: CheckStatus;
  readonly reason: string;
}

export interface ClaimsVerification {
  /** The ref every claim was verified at: a tag name, or HEAD. */
  readonly ref: string;
  /** Why this ref was chosen. */
  readonly refReason: string;
  readonly claims: ReadonlyArray<ClaimVerification>;
}

export interface RepoSearchOptions {
  readonly repoDir: string;
}

export interface RepoSearch {
  resolveVersion(version: string): Promise<ResolvedVersion | null>;
  listTags(): Promise<ReadonlyArray<string>>;
  listTagDetails(): Promise<ReadonlyArray<{ readonly name: string; readonly createdAt: string }>>;
  searchClaim(claim: Claim, ref: string): Promise<ClaimCheckResult>;
  verifyClaims(claims: ReadonlyArray<Claim>): Promise<ClaimsVerification>;
}

interface GrepMatch {
  readonly path: string;
  readonly line: number;
  readonly content: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeRegExp(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function exitCodeOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "number" ? code : undefined;
}

/**
 * A match line is a definition when the term directly follows a definition
 * keyword (Python def/class, JS/TS function/class/const/let/var or an export
 * of the name); everything else is a reference.
 */
function classifyMatch(content: string, term: string): "definition" | "reference" {
  const escaped = escapeRegExp(term);
  const definition = new RegExp(
    String.raw`^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:(?:def|class|function\*?|const|let|var)\s+)` +
      escaped +
      String.raw`\b`,
  );
  const exported = new RegExp(
    String.raw`^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\s+)?` +
      escaped +
      String.raw`\b`,
  );
  return definition.test(content) || exported.test(content) ? "definition" : "reference";
}

function countLines(content: string): number {
  if (content === "") {
    return 0;
  }
  return content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
}

/**
 * A git failure. Carries the exit code so callers can tell expected non-zero
 * exits (git grep exits 1 on no match) from real failures. Only the message
 * ever reaches a result; the stack trace never does.
 */
class GitError extends Error {
  readonly exitCode: number | undefined;

  constructor(message: string, exitCode: number | undefined) {
    super(message);
    this.exitCode = exitCode;
  }
}

/**
 * Reads a repository at refs without ever checking out or running repository
 * code: only git plumbing that reads objects (rev-parse, cat-file, ls-tree,
 * grep, tag) is used.
 */
export function createRepoSearch(options: RepoSearchOptions): RepoSearch {
  const repoDir = options.repoDir;

  // execFile with an argument array never starts a shell, so search terms
  // cannot be interpreted as options or commands.
  function runGit(args: ReadonlyArray<string>): Promise<string> {
    return new Promise((resolve, reject) => {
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
            reject(new GitError(`git command failed: ${detail}`, exitCodeOf(error)));
            return;
          }
          resolve(stdout);
        },
      );
    });
  }

  async function resolveCommitRef(ref: string): Promise<string> {
    const stdout = await runGit(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    const sha = stdout.trim();
    if (sha === "") {
      throw new Error(`git rev-parse returned no commit for ${ref}.`);
    }
    return sha;
  }

  async function listPaths(sha: string): Promise<string[]> {
    const stdout = await runGit(["ls-tree", "-r", "--name-only", sha]);
    return stdout
      .split("\n")
      .map((path) => path.trim())
      .filter((path) => path !== "");
  }

  async function objectExistsAt(sha: string, path: string): Promise<boolean> {
    try {
      await runGit(["cat-file", "-e", `${sha}:${path}`]);
      return true;
    } catch {
      // A resolved sha is valid, so a failure here means no object sits at
      // the path; a real infrastructure failure resurfaces in the next call.
      return false;
    }
  }

  async function grepMatches(
    sha: string,
    term: string,
    wordBoundary: boolean,
  ): Promise<GrepMatch[]> {
    const args: string[] = ["grep", "--full-name", "-n", "-F"];
    if (wordBoundary) {
      args.push("-w");
    }
    args.push("-e", term, sha, "--");
    let stdout: string;
    try {
      stdout = await runGit(args);
    } catch (error) {
      // git grep exits 1 when nothing matched; that is a result, not a failure.
      if (error instanceof GitError && error.exitCode === 1) {
        return [];
      }
      throw error;
    }
    const prefix = `${sha}:`;
    const matches: GrepMatch[] = [];
    for (const rawLine of stdout.split("\n")) {
      if (rawLine === "" || !rawLine.startsWith(prefix)) {
        continue;
      }
      const parsed = /^(.*):(\d+):(.*)$/.exec(rawLine.slice(prefix.length));
      if (parsed === null) {
        continue;
      }
      const line = Number.parseInt(parsed[2] ?? "", 10);
      if (Number.isNaN(line)) {
        continue;
      }
      matches.push({ path: parsed[1] ?? "", line, content: parsed[3] ?? "" });
    }
    return matches;
  }

  function termTooLong(term: string): ClaimCheckResult | null {
    if (term.length > MAX_TERM_LENGTH) {
      return {
        kind: "error",
        message: `The search term is ${term.length} characters long; the limit is ${MAX_TERM_LENGTH}. Shorten the claim value and try again.`,
      };
    }
    return null;
  }

  /**
   * True when any commit in the repository history touched the path. A path
   * that never existed at any version is the reporter's own local file; only a
   * path that existed and is absent at the reported version is disproven.
   */
  async function pathExistsInHistory(path: string): Promise<boolean> {
    // literal-pathspecs keeps a claim like "*.py" from matching every file in
    // history as if it were a glob.
    const stdout = await runGit(["--literal-pathspecs", "log", "--all", "--format=%H", "--", path]);
    return stdout.trim() !== "";
  }

  async function searchFileClaim(claim: Claim, sha: string): Promise<ClaimCheckResult> {
    const { path, line } = normalizePath(claim.value);
    if (path === "") {
      return { kind: "not_found", ref: claim.value };
    }
    const tooLong = termTooLong(path);
    if (tooLong !== null) {
      return tooLong;
    }
    if (!isTemplatePath(path) && (await objectExistsAt(sha, path))) {
      return { kind: "found", locations: [{ path, line }] };
    }
    const paths = await listPaths(sha);
    const suffixMatches = paths.filter(
      (candidate) => candidate === path || candidate.endsWith(`/${path}`),
    );
    if (suffixMatches.length === 0) {
      if (await pathExistsInHistory(path)) {
        return { kind: "not_found", ref: path };
      }
      return { kind: "not_in_repository" };
    }
    const projectMatches = suffixMatches.filter((candidate) => !isTemplatePath(candidate));
    if (projectMatches.length === 0) {
      return { kind: "template_only" };
    }
    return {
      kind: "found",
      locations: projectMatches.map((candidate) => ({ path: candidate, line: null })),
    };
  }

  async function searchSymbolClaim(claim: Claim, sha: string): Promise<ClaimCheckResult> {
    const term = normalizeSymbol(claim.value).qualified;
    if (term === "") {
      return { kind: "not_found", ref: claim.value };
    }
    const tooLong = termTooLong(term);
    if (tooLong !== null) {
      return tooLong;
    }
    const matches = await grepMatches(sha, term, true);
    if (matches.length === 0) {
      return { kind: "not_found", ref: term };
    }
    const projectMatches = matches.filter((match) => !isTemplatePath(match.path));
    if (projectMatches.length === 0) {
      return { kind: "template_only" };
    }
    const locations = projectMatches
      .map((match) => ({
        path: match.path,
        line: match.line,
        role: classifyMatch(match.content, term),
      }))
      // Definitions are the evidence a reviewer wants first.
      .sort((a, b) =>
        a.role === b.role ? a.path.localeCompare(b.path) : a.role === "definition" ? -1 : 1,
      );
    return { kind: "found", locations };
  }

  async function searchLineClaim(claim: Claim, sha: string): Promise<ClaimCheckResult> {
    const parsed = normalizePath(claim.value);
    const path = claim.file !== null ? normalizePath(claim.file).path : parsed.path;
    // The line number can ride along the value ("path:42"), the line field, or
    // be the whole value when the file is named in the file field.
    const bareNumber = /^\d+$/.test(claim.value.trim())
      ? Number.parseInt(claim.value.trim(), 10)
      : null;
    const lineNumber = parsed.line ?? claim.line ?? bareNumber;
    if (path === "" || lineNumber === null || lineNumber < 1) {
      return { kind: "not_found", ref: claim.value };
    }
    const tooLong = termTooLong(path);
    if (tooLong !== null) {
      return tooLong;
    }
    const paths = await listPaths(sha);
    const searched = `${path}:${lineNumber}`;
    if (!paths.includes(path)) {
      return { kind: "not_found", ref: searched };
    }
    const content = await runGit(["cat-file", "blob", `${sha}:${path}`]);
    if (countLines(content) < lineNumber) {
      return { kind: "not_found", ref: searched };
    }
    return { kind: "found", locations: [{ path, line: lineNumber }] };
  }

  async function searchFlagClaim(claim: Claim, sha: string): Promise<ClaimCheckResult> {
    const term = claim.value.trim();
    if (term === "") {
      return { kind: "not_found", ref: claim.value };
    }
    const tooLong = termTooLong(term);
    if (tooLong !== null) {
      return tooLong;
    }
    const matches = await grepMatches(sha, term, false);
    if (matches.length === 0) {
      return { kind: "not_found", ref: term };
    }
    const projectMatches = matches.filter((match) => !isTemplatePath(match.path));
    if (projectMatches.length === 0) {
      return { kind: "template_only" };
    }
    return {
      kind: "found",
      locations: projectMatches.map((match) => ({ path: match.path, line: match.line })),
    };
  }

  async function resolveVersion(version: string): Promise<ResolvedVersion | null> {
    const comparison = normalizeVersion(version).comparison;
    if (comparison === "") {
      return null;
    }
    const stdout = await runGit(["tag", "--list"]);
    const tags = stdout
      .split("\n")
      .map((tag) => tag.trim())
      .filter((tag) => tag !== "");
    // Match with or without a leading v on either side.
    const tag = tags.find((candidate) => normalizeVersion(candidate).comparison === comparison);
    if (tag === undefined) {
      return null;
    }
    return { ref: await resolveCommitRef(tag), tag };
  }

  async function listTags(): Promise<ReadonlyArray<string>> {
    const stdout = await runGit(["tag", "--list"]);
    return stdout
      .split("\n")
      .map((tag) => tag.trim())
      .filter((tag) => tag !== "");
  }

  async function listTagDetails(): Promise<
    ReadonlyArray<{ readonly name: string; readonly createdAt: string }>
  > {
    const stdout = await runGit([
      "for-each-ref",
      "refs/tags",
      "--format=%(refname:short)%09%(creatordate:iso-strict)",
    ]);
    return stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((line) => {
        const separator = line.indexOf("\t");
        if (separator === -1) {
          return null;
        }
        const name = line.slice(0, separator);
        const createdAt = line.slice(separator + 1);
        return name === "" || createdAt === "" ? null : { name, createdAt };
      })
      .filter((tag): tag is { readonly name: string; readonly createdAt: string } => tag !== null);
  }

  async function searchClaim(claim: Claim, ref: string): Promise<ClaimCheckResult> {
    let sha: string;
    try {
      sha = await resolveCommitRef(ref);
    } catch (error) {
      return { kind: "error", message: messageOf(error) };
    }
    try {
      switch (claim.kind) {
        case "file":
          return await searchFileClaim(claim, sha);
        case "symbol":
          return await searchSymbolClaim(claim, sha);
        case "line":
          return await searchLineClaim(claim, sha);
        case "flag":
          return await searchFlagClaim(claim, sha);
        case "version":
          // Handled by resolveVersion inside verifyClaims.
          return { kind: "unsupported" };
        case "error":
          // Confirmed by reproduction, which runs in a later step.
          return { kind: "unsupported" };
      }
    } catch (error) {
      return { kind: "error", message: messageOf(error) };
    }
  }

  async function verifyClaims(claims: ReadonlyArray<Claim>): Promise<ClaimsVerification> {
    // Resolve every version claim once; the first that matches a tag picks
    // the ref for the whole report.
    const versionResolutions = new Map<number, ResolvedVersion | null>();
    let chosenIndex: number | null = null;
    for (let index = 0; index < claims.length; index += 1) {
      // The loop bound guarantees the value exists, but noUncheckedIndexedAccess
      // types it as possibly undefined.
      const claim = claims[index];
      if (claim === undefined || claim.kind !== "version") {
        continue;
      }
      let resolution: ResolvedVersion | null = null;
      try {
        resolution = await resolveVersion(claim.value);
      } catch {
        // A git failure here resurfaces when HEAD is resolved below.
        resolution = null;
      }
      versionResolutions.set(index, resolution);
      if (resolution !== null && chosenIndex === null) {
        chosenIndex = index;
      }
    }

    let ref: string;
    let searchRef: string;
    let refReason: string;
    const chosen = chosenIndex === null ? undefined : versionResolutions.get(chosenIndex);
    if (chosen !== undefined && chosen !== null) {
      ref = chosen.tag;
      searchRef = chosen.ref;
      const chosenClaim = claims[chosenIndex ?? 0];
      refReason = `The version claim ${chosenClaim?.value ?? ""} resolved to the tag ${chosen.tag}.`;
    } else {
      ref = "HEAD";
      searchRef = "HEAD";
      const versionValues = claims
        .filter((claim) => claim.kind === "version")
        .map((claim) => claim.value);
      refReason =
        versionValues.length === 0
          ? "The report contains no version claim, so HEAD was used."
          : `No version claim (${versionValues.join(", ")}) matched a tag, so HEAD was used.`;
    }

    const verifications: ClaimVerification[] = [];
    for (let index = 0; index < claims.length; index += 1) {
      const claim = claims[index];
      if (claim === undefined) {
        continue;
      }
      let result: ClaimCheckResult;
      if (claim.kind === "version") {
        const resolution = versionResolutions.get(index) ?? null;
        result =
          resolution === null
            ? { kind: "not_found", ref: normalizeVersion(claim.value).comparison }
            : { kind: "found", locations: [{ path: resolution.tag, line: null }] };
      } else {
        result = await searchClaim(claim, searchRef);
      }
      const decision = decideClaimStatus(claim, result);
      verifications.push({
        claim,
        ref,
        result,
        status: decision.status,
        reason: decision.reason,
      });
    }
    return { ref, refReason, claims: verifications };
  }

  return { resolveVersion, listTags, listTagDetails, searchClaim, verifyClaims };
}
