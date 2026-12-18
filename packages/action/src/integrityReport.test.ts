import { renderCardMarkdown } from "@signalkiln/core/cardMarkdown";
import { describe, expect, it, vi } from "vitest";
import {
  buildIntegrityEvidenceCard,
  formatIntegrityCardRow,
  type IntegrityReportClient,
  type IntegrityWorkflowRun,
  resolveIntegrityReport,
} from "./integrityReport.ts";
import { integrityCardRecord } from "./trusted.ts";

const run: IntegrityWorkflowRun = {
  id: 501,
  head_sha: "7f650218adbe879e52202de1a60b98a0cae1b84f",
  conclusion: "success",
  repository: { full_name: "owner/source-repo" },
};

const artifactContent = JSON.stringify({
  prNumber: 5,
  headSha: run.head_sha,
  baseSha: "c70f61449f29f2944dff1ca5be4ddfbb4a4a4fd5",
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

function makeClient(
  overrides: {
    readonly list?: IntegrityReportClient["actions"]["listWorkflowRunArtifacts"];
    readonly download?: IntegrityReportClient["actions"]["downloadArtifact"];
    readonly getPull?: IntegrityReportClient["pulls"]["get"];
  } = {},
): IntegrityReportClient {
  return {
    actions: {
      listWorkflowRunArtifacts:
        overrides.list ??
        vi.fn(async () => ({
          data: { artifacts: [{ id: 99, name: "signalkiln-integrity", size_in_bytes: 128 }] },
        })),
      downloadArtifact:
        overrides.download ??
        vi.fn(async () => ({
          data: new Uint8Array([1, 2, 3]),
        })),
    },
    pulls: {
      get:
        overrides.getPull ??
        vi.fn(async () => ({
          data: {
            number: 5,
            state: "open" as const,
            head: { sha: run.head_sha },
          },
        })),
    },
  };
}

const extractJson = async (): Promise<string> => artifactContent;

describe("integrity-report mode", () => {
  it("verifies fail-before/pass-after evidence with the test counts", () => {
    const formatted = formatIntegrityCardRow({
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
    expect(formatted.status).toBe("Verified");
    expect(formatted.checkStatus).toBe("verified");
    expect(formatted.row).toContain("3 of 4 selected tests fail before, 4 of 4 pass after");
    expect(formatted.weakened).toBe(false);
  });

  it("renders a complete PR Evidence Card in the standard format", () => {
    const markdown = renderCardMarkdown(
      buildIntegrityEvidenceCard(5, {
        findings: [],
        selectedTests: 4,
        baseFailed: 3,
        basePassed: 1,
        headPassed: 4,
        headFailed: 0,
        baseExitCode: 1,
        headExitCode: 0,
        reason: null,
      }),
      { repoUrl: "https://github.com/owner/repo", ref: run.head_sha },
    );
    expect(markdown).toBe(`<!-- signalkiln:evidence-card v1 -->

### Evidence card for PR #5

| Check | Status | Evidence | Model | Cost |
| ----- | ------ | -------- | ----- | ---- |
| Integrity | Verified | 3 of 4 selected tests fail before, 4 of 4 pass after | no model | $0 |

**Summary:** 3 of 4 selected tests fail before, 4 of 4 pass after

**Labels:** none

SignalKiln reports evidence only. It never closes, approves or merges anything.
`);
  });

  it("shows an audit finding as Failed even when the test phases cannot run", () => {
    const formatted = formatIntegrityCardRow({
      findings: [
        {
          file: "tests/test_black.py",
          line: 151,
          kind: "added-skip",
          detail: "An added skip marker disables a test.",
        },
      ],
      selectedTests: 5,
      baseFailed: null,
      basePassed: null,
      headPassed: null,
      headFailed: null,
      baseExitCode: 4,
      headExitCode: 4,
      reason: "pytest exit 4: usage error",
    });
    expect(formatted.status).toBe("Failed");
    expect(formatted.weakened).toBe(true);
    expect(formatted.row).toContain("phases unavailable: pytest exit 4: usage error");
    expect(formatted.row).toContain("tests/test_black.py:151");
    expect(formatted.row).not.toContain("0 of 5");
  });

  it("lists artifacts for the triggering workflow_run repository and ID", async () => {
    const list = vi.fn(async () => ({
      data: { artifacts: [{ id: 99, name: "signalkiln-integrity", size_in_bytes: 128 }] },
    }));
    const download = vi.fn(async () => ({ data: new Uint8Array([1]) }));
    const getPull = vi.fn(async () => ({
      data: {
        number: 5,
        state: "open" as const,
        head: { sha: run.head_sha },
      },
    }));
    const result = await resolveIntegrityReport({
      workflowRun: run,
      client: makeClient({ list, download, getPull }),
      extractJson,
    });
    expect(result.kind).toBe("ready");
    expect(list).toHaveBeenCalledWith({
      owner: "owner",
      repo: "source-repo",
      run_id: 501,
    });
    expect(download).toHaveBeenCalledWith({
      owner: "owner",
      repo: "source-repo",
      artifact_id: 99,
      archive_format: "zip",
      request: { redirect: "follow" },
    });
    expect(getPull).toHaveBeenCalledWith({
      owner: "owner",
      repo: "source-repo",
      pull_number: 5,
    });
  });

  it("carries the PR title and URL from the pulls.get response into the card record", async () => {
    const getPull = vi.fn(async () => ({
      data: {
        number: 5,
        state: "open" as const,
        title: "Fix crash on formatted expressions",
        html_url: "https://github.com/owner/source-repo/pull/5",
        head: { sha: run.head_sha },
      },
    }));
    const resolution = await resolveIntegrityReport({
      workflowRun: run,
      client: makeClient({ getPull }),
      extractJson,
    });
    expect(resolution.kind).toBe("ready");
    if (resolution.kind !== "ready") {
      expect.unreachable("expected a ready resolution");
    }

    const record = integrityCardRecord({
      owner: resolution.owner,
      repo: resolution.repo,
      pullRequestNumber: resolution.pullRequestNumber,
      pullRequestTitle: resolution.pullRequestTitle,
      pullRequestUrl: resolution.pullRequestUrl,
      integrity: resolution.integrity,
      updatedAt: "2026-12-18T12:00:00Z",
    });

    expect(record.kind).toBe("pull_request");
    expect(record.title).toBe("Fix crash on formatted expressions");
    expect(record.url).toBe("https://github.com/owner/source-repo/pull/5");
    expect(record.checks.map((check) => check.id)).toEqual(["integrity"]);
  });

  it("falls back to the constructed PR URL when pulls.get carries no html_url", () => {
    const record = integrityCardRecord({
      owner: "owner",
      repo: "source-repo",
      pullRequestNumber: 5,
      pullRequestTitle: null,
      pullRequestUrl: null,
      integrity: {
        findings: [],
        selectedTests: 4,
        baseFailed: 3,
        basePassed: 1,
        headPassed: 4,
        headFailed: 0,
        baseExitCode: 1,
        headExitCode: 0,
        reason: null,
      },
      updatedAt: "2026-12-18T12:00:00Z",
    });

    expect(record.title).toBeNull();
    expect(record.url).toBe("https://github.com/owner/source-repo/pull/5");
  });

  it.each([
    ["listing artifacts", "list"],
    ["downloading artifact", "download"],
    ["resolving PR #5", "pull"],
  ] as const)("names a 404 while %s", async (step, failingCall) => {
    const notFound = Object.assign(new Error("Not Found"), { status: 404 });
    const client = makeClient(
      failingCall === "list"
        ? { list: vi.fn(async () => Promise.reject(notFound)) }
        : failingCall === "download"
          ? { download: vi.fn(async () => Promise.reject(notFound)) }
          : { getPull: vi.fn(async () => Promise.reject(notFound)) },
    );
    await expect(resolveIntegrityReport({ workflowRun: run, client, extractJson })).rejects.toThrow(
      `integrity-report: ${step}`,
    );
  });

  it("returns a notice without further API calls when the artifact is missing", async () => {
    const download = vi.fn(async () => ({ data: new Uint8Array() }));
    const getPull = vi.fn(async () => ({
      data: { number: 5, state: "open" as const, head: { sha: run.head_sha } },
    }));
    const client = makeClient({
      list: vi.fn(async () => ({ data: { artifacts: [] } })),
      download,
      getPull,
    });
    await expect(
      resolveIntegrityReport({ workflowRun: run, client, extractJson }),
    ).resolves.toEqual({
      kind: "notice",
      message:
        "integrity-report: run 501 has no signalkiln-integrity artifact; no card was posted.",
    });
    expect(download).not.toHaveBeenCalled();
    expect(getPull).not.toHaveBeenCalled();
  });

  it("returns a notice and makes no API calls for an unsuccessful upstream run", async () => {
    const list = vi.fn(async () => ({ data: { artifacts: [] } }));
    const result = await resolveIntegrityReport({
      workflowRun: { ...run, conclusion: "failure" },
      client: makeClient({ list }),
      extractJson,
    });
    expect(result).toMatchObject({ kind: "notice" });
    expect(list).not.toHaveBeenCalled();
  });
});
