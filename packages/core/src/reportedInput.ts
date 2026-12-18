// The reporter's own code, extracted from a bug report so the reproduction
// runs the exact reported input instead of a model rewrite of it.

export const REPORTED_INPUT_MAX_CHARACTERS = 4000;

export type ReportedInput =
  | { readonly kind: "none" }
  | { readonly kind: "code"; readonly text: string }
  | {
      readonly kind: "too_long";
      /** Length of the longest candidate block, over the cap. */
      readonly characters: number;
    };

// Blocks tagged as terminal sessions, prose or patches are not the reporter's
// code; untagged and language-tagged blocks are candidates.
const IGNORED_BLOCK_TAGS: ReadonlySet<string> = new Set([
  "console",
  "shell",
  "sh",
  "bash",
  "text",
  "diff",
]);

// A traceback header, a bare "SomeError: message" line or diff markers mark
// pasted output, not code.
const OUTPUT_PATTERN =
  /(^Traceback \(most recent call last\):$|^[A-Za-z_][\w.]*(?:Error|Exception): |^@@ |^\+\+\+ |^--- )/m;
// Shell and Python REPL prompts mark a transcript of commands and output.
const COMMAND_PATTERN = /^\s{0,3}(?:\$ |>>> |\.\.\. |PS> ?)/m;

/**
 * Splits text into lines, strips trailing whitespace from each line and drops
 * leading and trailing blank lines. Shared by the extraction and the verbatim
 * check, so both normalize the reported input the same way. Pure.
 */
export function normalizeReportedInputLines(text: string): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/[ \t]+$/, ""));
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start] === "") {
    start += 1;
  }
  while (end > start && lines[end - 1] === "") {
    end -= 1;
  }
  return lines.slice(start, end);
}

/**
 * Extracts the reported input from a bug report body: the longest fenced code
 * block that is not tagged console, shell, sh, bash, text or diff and does not
 * look like a traceback or command output. A block over
 * REPORTED_INPUT_MAX_CHARACTERS enforces nothing (the card says so), and a
 * report without usable code blocks enforces nothing either. Pure.
 */
export function extractReportedInput(reportBody: string): ReportedInput {
  const candidates: string[] = [];
  for (const match of reportBody.matchAll(/```([^\r\n`]*)\r?\n([\s\S]*?)```/g)) {
    const tag = (match[1] ?? "").trim().toLowerCase();
    if (IGNORED_BLOCK_TAGS.has(tag)) {
      continue;
    }
    const body = normalizeReportedInputLines(match[2] ?? "").join("\n");
    if (body === "" || OUTPUT_PATTERN.test(body) || COMMAND_PATTERN.test(body)) {
      continue;
    }
    candidates.push(body);
  }
  if (candidates.length === 0) {
    return { kind: "none" };
  }
  const longest = candidates.reduce((longestSoFar, candidate) =>
    candidate.length > longestSoFar.length ? candidate : longestSoFar,
  );
  if (longest.length > REPORTED_INPUT_MAX_CHARACTERS) {
    return { kind: "too_long", characters: longest.length };
  }
  return { kind: "code", text: longest };
}
