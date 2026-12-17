import { describe, expect, it } from "vitest";
import { decideReproStatus, markerCount, validateReproScript } from "./repro.ts";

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
