import type { CheckStatus } from "./index.ts";

export type IntegrityFindingKind =
  | "deleted-test-file"
  | "deleted-test-function"
  | "added-skip"
  | "added-xfail"
  | "added-only"
  | "fewer-assertions"
  | "assertion-loosened";

export interface IntegrityFinding {
  readonly file: string;
  readonly line: number;
  readonly kind: IntegrityFindingKind;
  readonly detail: string;
}

function testFile(path: string): boolean {
  return (
    /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path) ||
    (/(^|\/)tests?\/[^/]+$/.test(path) && /\.(py|js|jsx|ts|tsx)$/.test(path)) ||
    /\.(test|spec)\.(js|jsx|ts|tsx)$/.test(path)
  );
}

function lineNumberFromHunk(hunkHeader: string, offset: number, side: "old" | "new"): number {
  const match = /@@ -(\d+)(?:,\d+)? \+(?:(\d+)(?:,\d+)?) @@/.exec(hunkHeader);
  if (match === null) {
    return offset + 1;
  }
  const start =
    side === "old" ? Number.parseInt(match[1] ?? "1", 10) : Number.parseInt(match[2] ?? "1", 10);
  return start + offset;
}

function functionName(line: string): string | null {
  const python = /^\s*(?:async\s+)?def\s+(test[^(.\s]+)\s*\(/.exec(line);
  if (python !== null) return python[1] ?? null;
  const js = /^\s*(?:export\s+)?(?:it|test)\s*\(\s*["'`]([^"'`]+)["'`]/.exec(line);
  if (js !== null) return js[1] ?? null;
  const jsArrow = /^\s*(?:export\s+)?(?:it|test)\s*\(\s*["'`]([^"'`]+)["'`]/.exec(line);
  return jsArrow?.[1] ?? null;
}

const SKIP_PATTERNS = [
  /pytest\.mark\.skip\b/,
  /pytest\.mark\.skipif\b/,
  /unittest\.skip\b/,
  /(?:it|test|describe)\.skip\b/,
];
const XFAIL_PATTERNS = [/pytest\.mark\.xfail\b/];
const ONLY_PATTERNS = [/(?:it|test|describe)\.only\b/];

export function auditTestChanges(unifiedDiff: string): IntegrityFinding[] {
  const findings: IntegrityFinding[] = [];
  const lines = unifiedDiff.split("\n");
  let file = "";
  let hunkHeader = "";
  let oldOffset = 0;
  let newOffset = 0;
  let oldAssertionLines: string[] = [];
  let newAssertionLines: string[] = [];
  let currentOldFunction: string | null = null;
  let currentNewFunction: string | null = null;
  const oldFunctions = new Map<string, number>();
  const newFunctions = new Map<string, number>();
  const oldAssertions = new Map<string, number>();
  const newAssertions = new Map<string, number>();

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.startsWith("+++ b/")) {
      file = line.slice(6);
      continue;
    }
    if (line.startsWith("--- a/")) {
      const deletedPath = line.slice(6);
      if (testFile(deletedPath) && lines[index + 1]?.startsWith("+++ /dev/null")) {
        findings.push({
          file: deletedPath,
          line: 1,
          kind: "deleted-test-file",
          detail: "A test file was deleted.",
        });
      }
      continue;
    }
    if (line.startsWith("@@")) {
      for (
        let pair = 0;
        pair < Math.min(oldAssertionLines.length, newAssertionLines.length);
        pair += 1
      ) {
        const detail = assertionLoosened(
          oldAssertionLines[pair] ?? "",
          newAssertionLines[pair] ?? "",
        );
        if (detail !== null) {
          findings.push({
            file,
            line: lineNumberFromHunk(hunkHeader, pair, "new"),
            kind: "assertion-loosened",
            detail,
          });
        }
      }
      hunkHeader = line;
      oldOffset = 0;
      newOffset = 0;
      oldAssertionLines = [];
      newAssertionLines = [];
      currentOldFunction = null;
      currentNewFunction = null;
      continue;
    }
    if (line.startsWith("diff --git ")) {
      hunkHeader = "";
      oldOffset = 0;
      newOffset = 0;
      continue;
    }
    if (line.startsWith("-") && !line.startsWith("---")) {
      const text = line.slice(1);
      if (/\bassertEqual\s*\(|==|\.toBe\s*\(/.test(text)) oldAssertionLines.push(text);
      const name = functionName(text);
      if (name !== null) {
        oldFunctions.set(name, lineNumberFromHunk(hunkHeader, oldOffset, "old"));
        currentOldFunction = name;
      }
      if (
        currentOldFunction !== null &&
        /^\s*(?:assert[A-Za-z]*\b|self\.assert[A-Za-z]*\s*\(|expect\s*\()/i.test(text)
      ) {
        oldAssertions.set(currentOldFunction, (oldAssertions.get(currentOldFunction) ?? 0) + 1);
      }
      if (
        testFile(file) &&
        name !== null &&
        oldFunctions.has(name) &&
        (text.match(/^\s*(?:async\s+)?def\s+test/) !== null || /^\s*(?:it|test)\s*\(/.test(text))
      ) {
        // Deleted function is recorded after the hunk only if no matching new function.
      }
      const loosened = assertionLoosened(text, null);
      if (loosened !== null) {
        findings.push({
          file,
          line: lineNumberFromHunk(hunkHeader, oldOffset, "old"),
          kind: "assertion-loosened",
          detail: loosened,
        });
      }
      oldOffset += 1;
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const text = line.slice(1);
      if (/assertTrue\s*\(|assert\s+|\.toBeTruthy\(\)|[!=<>]=?|\.toBe\(/.test(text))
        newAssertionLines.push(text);
      const name = functionName(text);
      if (name !== null) {
        newFunctions.set(name, lineNumberFromHunk(hunkHeader, newOffset, "new"));
        currentNewFunction = name;
        newAssertions.set(name, 0);
      }

      if (testFile(file)) {
        if (SKIP_PATTERNS.some((pattern) => pattern.test(text))) {
          findings.push({
            file,
            line: lineNumberFromHunk(hunkHeader, newOffset, "new"),
            kind: "added-skip",
            detail: "An added skip marker disables a test.",
          });
        }
        if (XFAIL_PATTERNS.some((pattern) => pattern.test(text))) {
          findings.push({
            file,
            line: lineNumberFromHunk(hunkHeader, newOffset, "new"),
            kind: "added-xfail",
            detail: "An added xfail marker weakens a test.",
          });
        }
        if (ONLY_PATTERNS.some((pattern) => pattern.test(text))) {
          findings.push({
            file,
            line: lineNumberFromHunk(hunkHeader, newOffset, "new"),
            kind: "added-only",
            detail: "An added only marker narrows test execution.",
          });
        }
      }
      if (
        currentNewFunction !== null &&
        (/^\s*assert(?:True|False)?\s*\(/.test(text) ||
          /^\s*self\.assert[A-Za-z]*\s*\(/.test(text) ||
          /^\s*expect\s*\(/.test(text))
      ) {
        newAssertions.set(currentNewFunction, (newAssertions.get(currentNewFunction) ?? 0) + 1);
      }
      newOffset += 1;
    } else if (line !== "" && !line.startsWith("diff --git")) {
      oldOffset += 1;
      newOffset += 1;
    }
  }

  for (const [name, oldLine] of oldFunctions) {
    if (!newFunctions.has(name)) {
      findings.push({
        file,
        line: oldLine,
        kind: "deleted-test-function",
        detail: `Test function "${name}" was deleted.`,
      });
    } else {
      const oldCount = oldAssertions.get(name) ?? 0;
      const newCount = newAssertions.get(name) ?? 0;
      if (newCount < oldCount) {
        findings.push({
          file,
          line: newFunctions.get(name) ?? oldLine,
          kind: "fewer-assertions",
          detail: `Test "${name}" has fewer assertions (${oldCount} to ${newCount}).`,
        });
      }
    }
  }
  for (
    let pair = 0;
    pair < Math.min(oldAssertionLines.length, newAssertionLines.length);
    pair += 1
  ) {
    const detail = assertionLoosened(oldAssertionLines[pair] ?? "", newAssertionLines[pair] ?? "");
    if (detail !== null) {
      findings.push({
        file,
        line: lineNumberFromHunk(hunkHeader, pair, "new"),
        kind: "assertion-loosened",
        detail,
      });
    }
  }
  return deduplicate(findings);
}

function assertionLoosened(oldLine: string, newLine: string | null): string | null {
  if (
    /\bassertEqual\s*\(/.test(oldLine) &&
    newLine !== null &&
    (/assertTrue\s*\(/.test(newLine) || (/assert\s+/.test(newLine) && !/assertEqual/.test(newLine)))
  ) {
    return "An equal assertion was replaced by a weaker truthiness assertion.";
  }
  if (
    (/==/.test(oldLine) || /\.toBe\s*\(/.test(oldLine)) &&
    newLine !== null &&
    (/\.toBeTruthy\(\)/.test(newLine) || /\b(?:!=|<=|>=|>|<)\b/.test(newLine))
  ) {
    return "An equality assertion was replaced by a weaker comparison.";
  }
  return null;
}

function deduplicate(findings: ReadonlyArray<IntegrityFinding>): IntegrityFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = `${finding.file}:${finding.line}:${finding.kind}:${finding.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface IntegrityEvidence {
  readonly failBefore: boolean;
  readonly passAfter: boolean;
  readonly reason?: string | undefined;
}

export function decideIntegrityStatus(
  findings: ReadonlyArray<IntegrityFinding>,
  evidence: IntegrityEvidence,
): {
  readonly status: CheckStatus;
  readonly reason: string;
  readonly label: "weakened-tests" | null;
} {
  if (findings.length > 0) {
    return { status: "failed", reason: "The PR weakens test coverage.", label: "weakened-tests" };
  }
  if (evidence.failBefore && evidence.passAfter) {
    return {
      status: "verified",
      reason: "Tests fail before the change and pass after it.",
      label: null,
    };
  }
  return {
    status: "unverified",
    reason: evidence.reason ?? "No fail-before/pass-after evidence is available.",
    label: null,
  };
}
