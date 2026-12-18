import { describe, expect, it } from "vitest";
import {
  buildTestDockerArgs,
  derivePytestNodeIds,
  INTEGRITY_RESULT_MAX_BYTES,
  integrityPhaseReason,
  integrityResultSchema,
  parseIntegrityResult,
  pep440VersionFromDescribe,
  pytestExitMeaning,
  pytestPhaseStats,
  runPrIntegrity,
  stripLeadingV,
  usefulInstallOutput,
} from "./prIntegrity.ts";

describe("PR integrity Docker command", () => {
  it("uses network none and a memory limit for test execution", () => {
    const args = buildTestDockerArgs("/tmp/work", ["tests/test_sample.py"]);
    expect(args).toContain("none");
    expect(args).toContain("--network");
    expect(args).toContain("2g");
    expect(args).toContain("--memory");
    expect(args).toContain("--user");
    expect(args).toContain("HOME=/tmp");
    expect(args).toContain("PIP_NO_CACHE_DIR=1");
    expect(args.join(" ")).toContain(".sk-venv-base");
    expect(buildTestDockerArgs("/tmp/work", ["tests/test_sample.py"], "head").join(" ")).toContain(
      ".sk-venv-head",
    );
  });

  it("does not execute anything or require Docker when no-run is set", async () => {
    let checked = false;
    const result = await runPrIntegrity({
      repoDir: "/tmp/repo",
      baseSha: "base",
      headSha: "head",
      noRun: true,
      dockerAvailableCheck: async () => {
        checked = true;
        return true;
      },
    });
    expect(checked).toBe(false);
    expect(result.reason).toBe("test run skipped (--no-run)");
  });

  it("returns no sandbox and stops before git or Docker without Docker", async () => {
    const result = await runPrIntegrity({
      repoDir: "/tmp/repo",
      baseSha: "base",
      headSha: "head",
      dockerAvailableCheck: async () => false,
    });
    expect(result.reason).toBe("no sandbox available");
    expect(result.baseExitCode).toBeNull();
  });

  it("validates and caps the result JSON", () => {
    const parsed = integrityResultSchema.parse({
      findings: [],
      baseInstallExitCode: 0,
      headInstallExitCode: 0,
      baseExitCode: 0,
      headExitCode: 1,
      baseOutput: ["ok"],
      headOutput: ["failed"],
      installOutput: ["installed"],
      durationsMs: { baseInstall: 1, headInstall: 1, base: 2, head: 3 },
      baseVersion: "26.1.0",
      headVersion: "26.2.0",
      reason: null,
      selectionMode: "nodeids",
      selectedTests: 1,
      basePassed: 0,
      baseFailed: 1,
      headPassed: 1,
      headFailed: 0,
      cleanupWarning: null,
    });
    expect(JSON.stringify(parsed).length).toBeLessThan(INTEGRITY_RESULT_MAX_BYTES);
    const capped = parseIntegrityResult({
      ...parsed,
      findings: Array.from({ length: 500 }, (_, index) => ({
        file: `tests/test_${index}.py`,
        line: 1,
        kind: "added-skip",
        detail: "x".repeat(1000),
      })),
      baseOutput: Array.from({ length: 40 }, () => "x".repeat(1000)),
    });
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(INTEGRITY_RESULT_MAX_BYTES);
  });

  it("derives pytest node ids from changed methods and falls back to files", () => {
    const diff = [
      "diff --git a/tests/test_sample.py b/tests/test_sample.py",
      "--- a/tests/test_sample.py",
      "+++ b/tests/test_sample.py",
      "@@ -1,8 +1,8 @@",
      " class TestSample:",
      "-    def test_old_behavior(self):",
      "+    def test_old_behavior(self):",
      "         assert False",
    ].join("\n");
    expect(derivePytestNodeIds(diff)).toEqual([
      "tests/test_sample.py::TestSample::test_old_behavior",
    ]);
  });

  it("qualifies pytest methods with their class from head source", () => {
    const diff = [
      "diff --git a/tests/test_sample.py b/tests/test_sample.py",
      "--- a/tests/test_sample.py",
      "+++ b/tests/test_sample.py",
      "@@ -1,4 +1,4 @@",
      "+    def test_added(self):",
    ].join("\n");
    const source = "class TestSample:\\n    def test_added(self):\\n";
    expect(derivePytestNodeIds(diff, new Map([["tests/test_sample.py", source]]))).toEqual([
      "tests/test_sample.py::TestSample::test_added",
    ]);
  });

  it("does not qualify a top-level pytest function with a later class", () => {
    const diff = [
      "diff --git a/tests/test_sample.py b/tests/test_sample.py",
      "--- a/tests/test_sample.py",
      "+++ b/tests/test_sample.py",
      "@@ -1,2 +1,3 @@",
      "+@pytest.mark.skip",
      " def test_top_level(self):",
    ].join("\n");
    const source = [
      "def test_top_level(self):",
      "    assert True",
      "",
      "class TestLater:",
      "    def test_other(self):",
      "        assert True",
    ].join("\n");
    expect(derivePytestNodeIds(diff, new Map([["tests/test_sample.py", source]]))).toEqual([
      "tests/test_sample.py::test_top_level",
    ]);
  });

  it("reports pytest exit meanings and only real phase counts", () => {
    expect(pytestExitMeaning(2)).toContain("interrupted");
    expect(pytestExitMeaning(4)).toContain("usage");
    expect(pytestExitMeaning(5)).toContain("no tests collected");
    expect(pytestPhaseStats("1 failed, 2 passed in 1.2s", true)).toEqual({
      passed: 2,
      failed: 1,
    });
    expect(pytestPhaseStats("", false)).toEqual({ passed: null, failed: null });
  });

  it("requires base exit 1 and head exit 0", () => {
    expect(integrityPhaseReason(0, 0, 1, 0)).toBeNull();
    expect(integrityPhaseReason(0, 0, 0, 0)).toContain("expected pytest exit 1");
    expect(integrityPhaseReason(0, 0, 1, 1)).toContain("head phase has test failures");
    expect(integrityPhaseReason(1, 0, null, null)).toContain("base install phase");
  });

  it("strips a leading v and defaults can be represented by 0.0.0", () => {
    expect(stripLeadingV("v26.12.0")).toBe("26.12.0");
  });

  it("converts git describe values to PEP 440", () => {
    expect(pep440VersionFromDescribe("26.10.1")).toBe("26.10.1");
    expect(pep440VersionFromDescribe("v26.10.1")).toBe("26.10.1");
    expect(pep440VersionFromDescribe("26.10.1-76-g2231c387")).toBe("26.10.1.post76+g2231c387");
  });

  it("falls back to 0.0.0 for invalid PEP 440 describe output", () => {
    expect(pep440VersionFromDescribe("not a version")).toBe("0.0.0");
  });

  it("keeps matching error lines plus the last 20 install lines", () => {
    const lines = [
      "Error: first",
      ...Array.from({ length: 30 }, (_, index) => `line ${index}`),
      "metadata-generation-failed",
      "Invalid requirement",
      "error: final",
    ];
    const selected = usefulInstallOutput(lines.join("\n"));
    expect(selected).toContain("Error: first");
    expect(selected).toContain("Invalid requirement");
    expect(selected).toContain("error: final");
  });

  it("records install failure with test phases not run", () => {
    const result = parseIntegrityResult({
      findings: [],
      baseInstallExitCode: 1,
      headInstallExitCode: 0,
      baseExitCode: null,
      headExitCode: null,
      baseOutput: [],
      headOutput: [],
      installOutput: ["install failed"],
      durationsMs: { baseInstall: 10, headInstall: 10, base: 0, head: 0 },
      baseVersion: "26.12.0",
      headVersion: "26.12.0",
      reason: "base install phase failed with exit code 1",
      selectionMode: "nodeids",
      selectedTests: 1,
      basePassed: null,
      baseFailed: null,
      headPassed: null,
      headFailed: null,
      cleanupWarning: null,
    });
    expect(result.baseExitCode).toBeNull();
    expect(result.headExitCode).toBeNull();
    expect(result.basePassed).toBeNull();
    expect(result.baseFailed).toBeNull();
    expect(result.headPassed).toBeNull();
    expect(result.headFailed).toBeNull();
  });
});
