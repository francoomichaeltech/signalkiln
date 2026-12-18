import { describe, expect, it } from "vitest";
import {
  appendReportedInput,
  decideReproStatus,
  markerCount,
  parseReproScriptBlock,
  REPORTED_INPUT_DELIMITER,
  validateReproScript,
} from "./repro.ts";

describe("parseReproScriptBlock", () => {
  it("extracts the script from exactly one Python fenced block", () => {
    expect(
      parseReproScriptBlock("Use this script:\n```python\nprint('BUG_PRESENT')\n```\n"),
    ).toEqual({
      ok: true,
      script: "print('BUG_PRESENT')",
    });
  });

  it("rejects zero or multiple fenced blocks", () => {
    expect(parseReproScriptBlock("print('BUG_PRESENT')")).toMatchObject({
      ok: false,
      reason: "Expected exactly one fenced Python code block; found 0.",
    });
    expect(
      parseReproScriptBlock("```python\nprint('BUG_PRESENT')\n```\n```python\npass\n```"),
    ).toMatchObject({
      ok: false,
      reason: "Expected exactly one fenced Python code block; found 2.",
    });
  });

  it("requires the single block to be marked Python", () => {
    expect(parseReproScriptBlock("```text\nprint('BUG_PRESENT')\n```")).toMatchObject({
      ok: false,
      reason: "The fenced code block must be marked python.",
    });
  });
});

describe("decideReproStatus", () => {
  it("is Verified fixed between reported and HEAD", () => {
    expect(
      decideReproStatus(
        { exitCode: 0, lastLine: "BUG_PRESENT" },
        { exitCode: 0, lastLine: "BUG_ABSENT" },
      ),
    ).toMatchObject({ status: "verified", label: "verified-repro" });
  });

  it("is Verified present on both", () => {
    expect(
      decideReproStatus(
        { exitCode: 0, lastLine: "BUG_PRESENT" },
        { exitCode: 0, lastLine: "BUG_PRESENT" },
      ),
    ).toMatchObject({ status: "verified", label: "verified-repro" });
  });

  it("is Unverified absent on reported tag", () => {
    expect(
      decideReproStatus(
        { exitCode: 0, lastLine: "BUG_ABSENT" },
        { exitCode: 0, lastLine: "BUG_ABSENT" },
      ).status,
    ).toBe("unverified");
  });

  it("is Unverified on non-zero exit or unknown last line", () => {
    expect(
      decideReproStatus(
        { exitCode: 2, lastLine: "BUG_PRESENT" },
        { exitCode: 0, lastLine: "BUG_ABSENT" },
      ).reason,
    ).toContain("could not run");
    expect(
      decideReproStatus({ exitCode: 0, lastLine: "other" }, { exitCode: 0, lastLine: "BUG_ABSENT" })
        .reason,
    ).toContain("could not run");
  });
});

describe("validateReproScript", () => {
  it("rejects absolute path literals, home lookup, expanduser and absolute directory changes", () => {
    const invalidScripts = [
      {
        script: "open('/root/.gitignore')",
        reason: "absolute path string literals",
      },
      {
        script: "Path('~/project/.gitignore')",
        reason: "absolute path string literals",
      },
      {
        script: "Path.home() / '.gitignore'",
        reason: "Path.home()",
      },
      {
        script: "os.path.expanduser('~/.gitignore')",
        reason: "expanduser()",
      },
      {
        script: "expanduser('~/project')",
        reason: "expanduser()",
      },
      {
        script: "os.chdir('/root')",
        reason: "os.chdir() with an absolute path",
      },
      {
        script: "Path('/')",
        reason: "Path('/')",
      },
    ];

    for (const { script, reason } of invalidScripts) {
      expect(validateReproScript(script), script).toMatchObject({
        valid: false,
        reason: expect.stringContaining(reason),
      });
    }
  });

  it("accepts the issue 4 pattern with a temporary directory and patched project-root lookup", () => {
    const script = `import tempfile
from pathlib import Path
from unittest.mock import patch
import black.files

with tempfile.TemporaryDirectory() as temporary_directory:
    root = Path(temporary_directory)
    (root / "pyproject.toml").write_text("[tool.black]\\n")
    with patch("black.files.find_project_root", return_value=(root, "pyproject.toml")):
        project_root, _ = black.files.find_project_root((root / "sample.py",), None)
        assert project_root == root
print("BUG_PRESENT")`;

    expect(validateReproScript(script)).toEqual({ valid: true, reason: null });
  });

  it("rejects the /root/.gitignore read pattern", () => {
    const validation = validateReproScript(
      'from pathlib import Path\nPath("/root/.gitignore").read_text()',
    );
    expect(validation.valid).toBe(false);
    expect(validation.reason).toContain("absolute path string literals");
  });

  it("rejects each forbidden import", () => {
    for (const forbidden of ["socket", "urllib", "requests", "http", "subprocess", "ctypes"]) {
      const script =
        forbidden === "urllib"
          ? "import urllib.request\nprint('BUG_PRESENT')"
          : `import ${forbidden}\nprint('BUG_PRESENT')`;
      expect(validateReproScript(script).valid, forbidden).toBe(false);
    }
  });

  it("rejects oversized scripts", () => {
    expect(validateReproScript("x = 1\n".repeat(500)).valid).toBe(false);
  });

  it("counts only non-blank, non-comment lines toward the 80-line limit", () => {
    const script = Array.from({ length: 80 }, () => "value = 1\n\n# note").join("\n");
    expect(validateReproScript(script).valid).toBe(true);

    const overLimit = `${script}\nvalue = 2`;
    expect(validateReproScript(overLimit)).toMatchObject({
      valid: false,
      reason: "The reproduction script is over 80 non-blank, non-comment lines.",
    });
  });

  it("accepts a small standard-library script", () => {
    expect(validateReproScript("print('BUG_ABSENT')").valid).toBe(true);
  });

  it("rejects Exception, BaseException and bare except catches", () => {
    for (const catcher of [
      "try:\n    pass\nexcept Exception:\n    pass",
      "try:\n    pass\nexcept BaseException:\n    pass",
      "try:\n    pass\nexcept:\n    pass",
    ]) {
      expect(validateReproScript(catcher).valid).toBe(false);
    }
  });

  describe("reported input enforcement", () => {
    const REPORTED_INPUT = `if True:
    if True:
        value = (
            alpha
            | (
                # Blablablablablablablablablablablabl
                # blablablablablablablablabla - (
                beta - (gamma | delta)
            )
        )`;

    function embed(input: string): string {
      return [
        "import black",
        "",
        'reported_input = """',
        input,
        '"""',
        "",
        "formatted = black.format_str(reported_input, mode=black.Mode(line_length=88))",
        'print("BUG_PRESENT" if any(len(line) > 88 for line in formatted.splitlines()) else "BUG_ABSENT")',
      ].join("\n");
    }

    it("accepts a script that embeds the reported input", () => {
      expect(validateReproScript(embed(REPORTED_INPUT), REPORTED_INPUT)).toEqual({
        valid: true,
        reason: null,
      });
    });

    it("accepts an embedded input with CRLF line endings and trailing spaces", () => {
      const crlf = REPORTED_INPUT.split("\n")
        .map((line) => `${line}   `)
        .join("\r\n");
      expect(validateReproScript(embed(crlf), REPORTED_INPUT)).toEqual({
        valid: true,
        reason: null,
      });
    });

    it("rejects a script that drops the reported input's comment lines", () => {
      const withoutComments = REPORTED_INPUT.split("\n")
        .filter((line) => !line.trim().startsWith("#"))
        .join("\n");
      expect(validateReproScript(embed(withoutComments), REPORTED_INPUT)).toEqual({
        valid: false,
        reason: "the script does not contain the reported input verbatim",
      });
    });

    it("does not count the embedded input toward the 80-line limit", () => {
      const hundredLines = Array.from({ length: 100 }, (_, index) => `value_${index} = 1`).join(
        "\n",
      );
      expect(validateReproScript(embed(hundredLines), hundredLines).valid).toBe(true);

      const eightyOneOwnLines = [
        ...Array.from({ length: 81 }, (_, index) => `own_${index} = 1`),
        ...embed(REPORTED_INPUT).split("\n"),
      ].join("\n");
      expect(validateReproScript(eightyOneOwnLines, REPORTED_INPUT)).toMatchObject({
        valid: false,
        reason: "The reproduction script is over 80 non-blank, non-comment lines.",
      });
    });

    it("does not count the embedded input toward the 4096-byte limit", () => {
      const longLine = "a".repeat(3900);
      const script = `import black\n\nreported_input = """${longLine}"""\n\nprint("BUG_ABSENT")`;
      expect(validateReproScript(script, longLine).valid).toBe(true);
    });
  });

  describe("appendReportedInput", () => {
    it("wraps the input in a delimited block and strips delimiter text inside it", () => {
      const user = appendReportedInput("bug report", `value = 1\n${REPORTED_INPUT_DELIMITER}`);
      expect(user).toContain("bug report");
      expect(user).toContain("Begin reported input.");
      expect(user.split(REPORTED_INPUT_DELIMITER).length).toBe(5);
    });
  });

  it("requires exactly one marker", () => {
    expect(markerCount("BUG_PRESENT\n")).toBe(1);
    expect(markerCount("BUG_PRESENT\nBUG_PRESENT\n")).toBe(2);
    expect(markerCount("nothing else\n")).toBe(0);
  });

  it("returns Unverified for marker count zero or multiple", () => {
    expect(
      decideReproStatus(
        { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 0 },
        { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
      ).reason,
    ).toBe("could not run: marker printed 0 times");
    expect(
      decideReproStatus(
        { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 2 },
        { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
      ).reason,
    ).toBe("could not run: marker printed 2 times");
  });
});
