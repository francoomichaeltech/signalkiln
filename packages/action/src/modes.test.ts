import { describe, expect, it } from "vitest";
import {
  ACTION_MODE_MAX_BYTES,
  integrityArtifactSchema,
  modeSchema,
  parseJsonArtifact,
  reproPlanSchema,
  reproResultSchema,
  validateFinalizeMatch,
  validateIntegrityArchiveSize,
  validateIntegrityHead,
  validateIntegrityPr,
} from "./modes.ts";

describe("action modes", () => {
  it("dispatches all named modes and rejects unknown modes", () => {
    expect(modeSchema.parse("check")).toBe("check");
    expect(modeSchema.parse("reproduce")).toBe("reproduce");
    expect(modeSchema.parse("finalize")).toBe("finalize");
    expect(modeSchema.parse("integrity")).toBe("integrity");
    expect(modeSchema.parse("integrity-report")).toBe("integrity-report");
    expect(modeSchema.safeParse("unknown").success).toBe(false);
  });

  it("validates plan and result schemas", () => {
    const plan = parseJsonArtifact(
      reproPlanSchema,
      JSON.stringify({
        issueNumber: 3,
        reportedTag: "26.10.1",
        headSha: "7d21b9b",
        script: "print('BUG_PRESENT')",
        rationale: "small reproduction",
        attemptsUsed: 3,
        servedModel: "deepseek-v4p1-flash-1214-ultrafast",
        costUsd: 0.0031,
      }),
    );
    expect(plan.issueNumber).toBe(3);
    expect(plan.servedModel).toBe("deepseek-v4p1-flash-1214-ultrafast");
    expect(plan.costUsd).toBe(0.0031);
    expect(plan.attemptsUsed).toBe(3);
    expect(
      reproPlanSchema.safeParse({
        ...plan,
        servedModel: "m".repeat(201),
      }).success,
    ).toBe(false);
    expect(
      reproResultSchema.safeParse({
        issueNumber: 3,
        headSha: "7d21b9b",
        reportedTag: "26.10.1",
        reported: { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        status: "verified",
        reason: "reproduces on 26.10.1, not on HEAD",
        label: "verified-repro",
      }).success,
    ).toBe(true);
  });

  it("caps plan and result artifacts at 64 KB", () => {
    expect(() =>
      parseJsonArtifact(
        reproPlanSchema,
        JSON.stringify({
          issueNumber: 3,
          reportedTag: "26.10.1",
          headSha: "7d21b9b",
          script: "x".repeat(70 * 1024),
          rationale: "",
          attemptsUsed: 1,
          servedModel: null,
          costUsd: null,
        }),
      ),
    ).toThrow(/64 KB/);
  });

  it("validates integrity artifacts", () => {
    const artifact = integrityArtifactSchema.parse({
      prNumber: 42,
      headSha: "7d21b9b",
      baseSha: "deadbee",
      findings: [],
      selectedTests: 4,
      baseFailed: 3,
      basePassed: 1,
      headPassed: 4,
      headFailed: 0,
      baseExitCode: 1,
      headExitCode: 0,
      reason: null,
    });
    expect(validateIntegrityHead).toBeTypeOf("function");
    expect(() => validateIntegrityHead(artifact, "deadbee", "7d21b9b")).toThrow(
      /workflow_run head SHA/,
    );
  });

  it("rejects artifact workflow/head mismatches and closed PRs", () => {
    const artifact = integrityArtifactSchema.parse({
      prNumber: 42,
      headSha: "7d21b9b",
      baseSha: "deadbee",
      findings: [],
      selectedTests: 1,
      baseFailed: 1,
      basePassed: 0,
      headPassed: 1,
      headFailed: 0,
      baseExitCode: 1,
      headExitCode: 0,
      reason: null,
    });
    expect(() => validateIntegrityPr(artifact, "deadbee", 42, "open", "7d21b9b")).toThrow(
      /workflow_run head SHA/,
    );
    expect(() => validateIntegrityPr(artifact, "7d21b9b", 42, "open", "deadbee")).toThrow(
      /open PR head SHA/,
    );
    expect(() => validateIntegrityPr(artifact, "7d21b9b", 42, "closed", "7d21b9b")).toThrow(
      /not open/,
    );
  });

  it("rejects an artifact 64 KB plus 1 byte", () => {
    expect(() => parseJsonArtifact(reproPlanSchema, " ".repeat(ACTION_MODE_MAX_BYTES + 1))).toThrow(
      /64 KB/,
    );
  });

  it("rejects integrity archives over 1 MB", () => {
    expect(() => validateIntegrityArchiveSize(1024 * 1024 + 1)).toThrow(/1 MB/);
  });

  it("rejects mismatch issue and SHA in finalize checks", () => {
    const plan = {
      issueNumber: 3,
      reportedTag: "26.10.1",
      headSha: "7d21b9b",
      script: "print('BUG_PRESENT')",
      rationale: "r",
      attemptsUsed: 1,
      servedModel: null,
      costUsd: null,
    };
    expect(() =>
      validateFinalizeMatch(plan, {
        issueNumber: 4,
        headSha: "7d21b9b",
        reportedTag: "26.10.1",
        reported: { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        status: "verified",
        reason: "fixed",
        label: "verified-repro",
      }),
    ).toThrow(/issue number/);
    expect(() =>
      validateFinalizeMatch(plan, {
        issueNumber: 3,
        headSha: "deadbee",
        reportedTag: "26.10.1",
        reported: { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        status: "verified",
        reason: "fixed",
        label: "verified-repro",
      }),
    ).toThrow(/HEAD SHA/);
  });
});
