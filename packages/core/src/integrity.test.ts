import { describe, expect, it } from "vitest";
import { auditTestChanges, decideIntegrityStatus } from "./integrity.ts";

describe("auditTestChanges", () => {
  it("finds deleted test files and functions", () => {
    const diff = [
      "diff --git a/tests/test_old.py b/tests/test_old.py",
      "deleted file mode 100644",
      "--- a/tests/test_old.py",
      "+++ /dev/null",
      "@@ -1,4 +0,0 @@",
      "-def test_old():",
      "-    assert True",
    ].join("\n");
    const findings = auditTestChanges(diff);
    expect(findings.map((finding) => finding.kind)).toContain("deleted-test-file");
  });

  it("finds deleted test functions", () => {
    const diff = [
      "diff --git a/tests/test_sample.py b/tests/test_sample.py",
      "--- a/tests/test_sample.py",
      "+++ b/tests/test_sample.py",
      "@@ -1,5 +1,3 @@",
      "-def test_removed():",
      "-    assert True",
      "+def test_kept():",
      "+    assert True",
    ].join("\n");
    expect(auditTestChanges(diff).map((finding) => finding.kind)).toContain(
      "deleted-test-function",
    );
  });

  it("finds Python and JavaScript skip, xfail and only markers", () => {
    const diff = [
      "diff --git a/tests/test_sample.py b/tests/test_sample.py",
      "--- a/tests/test_sample.py",
      "+++ b/tests/test_sample.py",
      "@@ -1 +1,3 @@",
      "+@pytest.mark.skip",
      "+@pytest.mark.xfail",
      "+def test_sample():",
      "diff --git a/src/sample.test.ts b/src/sample.test.ts",
      "--- a/src/sample.test.ts",
      "+++ b/src/sample.test.ts",
      "@@ -1 +1,2 @@",
      '+it.skip("slow", () => {})',
      '+describe.only("sample", () => {})',
    ].join("\n");
    const kinds = auditTestChanges(diff).map((finding) => finding.kind);
    expect(kinds).toContain("added-skip");
    expect(kinds).toContain("added-xfail");
    expect(kinds).toContain("added-only");
  });

  it("finds fewer assertions and loosened assertions", () => {
    const diff = [
      "diff --git a/tests/test_sample.py b/tests/test_sample.py",
      "--- a/tests/test_sample.py",
      "+++ b/tests/test_sample.py",
      "@@ -1,8 +1,7 @@",
      "-def test_sample():",
      "-    assertEqual(value, 1)",
      "-    assert other",
      "+def test_sample():",
      "+    assertTrue(value)",
    ].join("\n");
    const kinds = auditTestChanges(diff).map((finding) => finding.kind);
    expect(kinds).toContain("fewer-assertions");
    expect(kinds).toContain("assertion-loosened");
  });

  it("finds equality-to-truthiness loosened assertions", () => {
    const diff = [
      "diff --git a/src/sample.test.ts b/src/sample.test.ts",
      "--- a/src/sample.test.ts",
      "+++ b/src/sample.test.ts",
      "@@ -1,2 +1,2 @@",
      "-expect(value).toBe(1)",
      "+expect(value).toBeTruthy()",
    ].join("\n");
    expect(auditTestChanges(diff).map((finding) => finding.kind)).toContain("assertion-loosened");
  });
});

describe("decideIntegrityStatus", () => {
  it("fails and labels weakening findings", () => {
    const result = decideIntegrityStatus(
      [{ file: "tests/test.py", line: 4, kind: "added-skip", detail: "skipped" }],
      { failBefore: true, passAfter: true },
    );
    expect(result).toEqual({
      status: "failed",
      reason: "The PR weakens test coverage.",
      label: "weakened-tests",
    });
  });

  it("verifies fail-before/pass-after with no findings", () => {
    expect(decideIntegrityStatus([], { failBefore: true, passAfter: true })).toMatchObject({
      status: "verified",
      label: null,
    });
  });

  it("is Unverified without fail-before/pass-after evidence", () => {
    expect(decideIntegrityStatus([], { failBefore: false, passAfter: true })).toMatchObject({
      status: "unverified",
      reason: "No fail-before/pass-after evidence is available.",
      label: null,
    });
  });
});
