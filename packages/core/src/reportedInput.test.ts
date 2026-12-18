import { describe, expect, it } from "vitest";
import {
  extractReportedInput,
  REPORTED_INPUT_MAX_CHARACTERS,
  type ReportedInput,
} from "./reportedInput.ts";

// A shortened version of the psf/black 3925 report: the bug depends on the
// trailing comments inside the assignment right-hand side.
const COMMENTED_RHS = `if True:
    if True:
        value = (
            alpha
            | (
                # Blablablablablablablablablablablabl
                # blablablablablablablablabla - (
                beta - (gamma | delta)
            )
        )`;

function codeBlock(tag: string, body: string): string {
  return `\`\`\`${tag}\n${body}\n\`\`\``;
}

describe("extractReportedInput", () => {
  it("picks the code block and skips console, diff and traceback blocks", () => {
    const body = [
      "The formatter crashes on 23.9.1.",
      "",
      codeBlock("console", "$ black --check --diff bug.py\nwould reformat bug.py"),
      "",
      codeBlock("diff", "+ value = alpha | beta\n- value = alpha"),
      "",
      codeBlock("python", COMMENTED_RHS),
      "",
      codeBlock(
        "",
        'Traceback (most recent call last):\n  File "bug.py", line 1\nValueError: invalid',
      ),
    ].join("\n");

    expect(extractReportedInput(body)).toEqual({ kind: "code", text: COMMENTED_RHS });
  });

  it("skips untagged blocks that look like shell command output", () => {
    const body = [
      codeBlock("", "$ pip install black\nSuccessfully installed black"),
      "",
      codeBlock("", COMMENTED_RHS),
    ].join("\n");

    expect(extractReportedInput(body)).toEqual({ kind: "code", text: COMMENTED_RHS });
  });

  it("keeps the longest candidate block", () => {
    const short = "value = 1";
    const body = [codeBlock("python", short), "", codeBlock("", COMMENTED_RHS)].join("\n");

    expect(extractReportedInput(body)).toEqual({ kind: "code", text: COMMENTED_RHS });
  });

  it("enforces nothing for a report without code blocks", () => {
    const input: ReportedInput = extractReportedInput("It crashes. No code attached.");
    expect(input).toEqual({ kind: "none" });
  });

  it("enforces nothing when the longest block is over the cap", () => {
    const overCap = "a".repeat(REPORTED_INPUT_MAX_CHARACTERS + 1);
    const body = [codeBlock("python", COMMENTED_RHS), "", codeBlock("python", overCap)].join("\n");

    expect(extractReportedInput(body)).toEqual({
      kind: "too_long",
      characters: REPORTED_INPUT_MAX_CHARACTERS + 1,
    });
  });

  it("keeps a block at exactly the cap", () => {
    const atCap = "a".repeat(REPORTED_INPUT_MAX_CHARACTERS);
    expect(extractReportedInput(codeBlock("python", atCap))).toEqual({
      kind: "code",
      text: atCap,
    });
  });
});
