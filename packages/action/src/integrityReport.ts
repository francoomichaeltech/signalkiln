import type { CheckStatus } from "@signalkiln/core";
import { decideLabels, type EvidenceCard } from "@signalkiln/core/card";
import { renderModelAndCost } from "@signalkiln/core/cardMarkdown";
import { decideIntegrityStatus } from "@signalkiln/core/integrity";
import {
  type IntegrityArtifact,
  integrityArtifactSchema,
  parseJsonArtifact,
  validateIntegrityArchiveSize,
  validateIntegrityPr,
} from "./modes.ts";

export interface IntegrityWorkflowRun {
  readonly id: number;
  readonly head_sha: string;
  readonly conclusion: string | null;
  readonly repository?: { readonly full_name?: string } | null;
}

interface WorkflowRunArtifact {
  readonly id: number;
  readonly name: string;
  readonly size_in_bytes: number;
}

export interface IntegrityReportClient {
  readonly actions: {
    listWorkflowRunArtifacts(input: {
      readonly owner: string;
      readonly repo: string;
      readonly run_id: number;
    }): Promise<{ readonly data: { readonly artifacts: ReadonlyArray<WorkflowRunArtifact> } }>;
    downloadArtifact(input: {
      readonly owner: string;
      readonly repo: string;
      readonly artifact_id: number;
      readonly archive_format: "zip";
      readonly request: { readonly redirect: "follow" };
    }): Promise<{ readonly data: unknown }>;
  };
  readonly pulls: {
    get(input: {
      readonly owner: string;
      readonly repo: string;
      readonly pull_number: number;
    }): Promise<{
      readonly data: {
        readonly number: number;
        readonly state: "open" | "closed";
        /** Present in the GitHub REST response; optional so test fakes stay small. */
        readonly title?: string | null | undefined;
        readonly html_url?: string | null | undefined;
        readonly head: { readonly sha: string };
      };
    }>;
  };
}

export type IntegrityReportResolution =
  | { readonly kind: "notice"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly owner: string;
      readonly repo: string;
      readonly integrity: IntegrityArtifact;
      readonly pullRequestNumber: number;
      /** The PR title from the pulls.get response, null when it carried none. */
      readonly pullRequestTitle: string | null;
      /** The PR html_url from the pulls.get response, null when it carried none. */
      readonly pullRequestUrl: string | null;
    };

export interface ResolveIntegrityReportInput {
  readonly workflowRun: IntegrityWorkflowRun;
  readonly client: IntegrityReportClient;
  readonly extractJson: (archive: unknown) => Promise<string>;
}

export interface IntegrityCardRow {
  readonly status: "Verified" | "Failed" | "Unverified";
  readonly checkStatus: CheckStatus;
  readonly evidence: string;
  readonly row: string;
  readonly weakened: boolean;
}

export type IntegrityCardInput = Pick<
  IntegrityArtifact,
  | "findings"
  | "selectedTests"
  | "baseFailed"
  | "basePassed"
  | "headPassed"
  | "headFailed"
  | "baseExitCode"
  | "headExitCode"
  | "reason"
>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatIntegrityCardRow(integrity: IntegrityCardInput): IntegrityCardRow {
  const decision = decideIntegrityStatus(integrity.findings, {
    failBefore: integrity.baseExitCode === 1,
    passAfter: integrity.headExitCode === 0,
    reason: integrity.reason ?? undefined,
  });
  const detail =
    integrity.selectedTests === 0
      ? (integrity.reason ?? "no tests selected")
      : integrity.baseFailed !== null && integrity.headPassed !== null
        ? `${integrity.baseFailed} of ${integrity.selectedTests} selected tests fail before, ` +
          `${integrity.headPassed} of ${integrity.selectedTests} pass after`
        : `${integrity.selectedTests} selected tests; phases unavailable` +
          (integrity.reason === null ? "" : `: ${integrity.reason}`);
  const findings = integrity.findings
    .map((finding) => `${finding.file}:${finding.line} (${finding.detail})`)
    .join(", ");
  const explanation =
    decision.status === "unverified" && integrity.selectedTests > 0 ? `; ${decision.reason}` : "";
  const rowDetail = [detail, findings === "" ? "" : findings, explanation]
    .filter((part) => part !== "")
    .join("; ");
  const status =
    decision.status === "verified"
      ? "Verified"
      : decision.status === "failed"
        ? "Failed"
        : "Unverified";
  const attribution = renderModelAndCost(null, null);
  return {
    status,
    checkStatus: decision.status,
    evidence: rowDetail,
    row: `| Integrity | ${status} | ${rowDetail} | ${attribution.model} | ${attribution.cost} |`,
    weakened: decision.label === "weakened-tests",
  };
}

export function buildIntegrityEvidenceCard(
  prNumber: number,
  integrity: IntegrityCardInput,
): EvidenceCard {
  const row = formatIntegrityCardRow(integrity);
  return {
    item: { number: prNumber, kind: "pr" },
    checks: [
      {
        id: "integrity",
        title: "Integrity",
        status: row.checkStatus,
        statusDetail: null,
        evidence: [{ text: row.evidence, quote: null, link: null }],
        servedModel: null,
        costUsd: null,
      },
    ],
    summary: row.evidence,
    labels: decideLabels([
      {
        id: "integrity",
        status: row.checkStatus,
        label: row.weakened ? "weakened-tests" : null,
      },
    ]),
    askBack: null,
  };
}

function repositoryParts(fullName: string): { readonly owner: string; readonly repo: string } {
  const [owner, repo] = fullName.split("/", 2);
  if (owner === undefined || repo === undefined) {
    throw new Error("integrity-report: workflow_run.repository.full_name is invalid.");
  }
  return { owner, repo };
}

export async function resolveIntegrityReport(
  input: ResolveIntegrityReportInput,
): Promise<IntegrityReportResolution> {
  const { workflowRun, client } = input;
  if (workflowRun.conclusion !== "success") {
    return {
      kind: "notice",
      message: `integrity-report: upstream workflow run ${workflowRun.id} concluded ${workflowRun.conclusion ?? "without a conclusion"}; no card was posted.`,
    };
  }
  const fullName = workflowRun.repository?.full_name;
  if (fullName === undefined) {
    throw new Error(
      "integrity-report: workflow_run.repository.full_name was not present in the event payload.",
    );
  }
  const { owner, repo } = repositoryParts(fullName);
  let artifactResponse: Awaited<
    ReturnType<IntegrityReportClient["actions"]["listWorkflowRunArtifacts"]>
  >;
  try {
    artifactResponse = await client.actions.listWorkflowRunArtifacts({
      owner,
      repo,
      run_id: workflowRun.id,
    });
  } catch (error) {
    throw new Error(
      `integrity-report: listing artifacts for run ${workflowRun.id} failed: ${messageOf(error)}`,
    );
  }
  const artifact = artifactResponse.data.artifacts.find(
    (candidate) => candidate.name === "signalkiln-integrity",
  );
  if (artifact === undefined) {
    return {
      kind: "notice",
      message: `integrity-report: run ${workflowRun.id} has no signalkiln-integrity artifact; no card was posted.`,
    };
  }
  validateIntegrityArchiveSize(artifact.size_in_bytes);
  let archive: Awaited<ReturnType<IntegrityReportClient["actions"]["downloadArtifact"]>>;
  try {
    // Follow GitHub's redirect to the signed artifact ZIP URL.
    archive = await client.actions.downloadArtifact({
      owner,
      repo,
      artifact_id: artifact.id,
      archive_format: "zip",
      request: { redirect: "follow" },
    });
  } catch (error) {
    throw new Error(
      `integrity-report: downloading artifact ${artifact.id} for run ${workflowRun.id} failed: ${messageOf(error)}`,
    );
  }
  let content: string;
  try {
    content = await input.extractJson(archive.data);
  } catch (error) {
    throw new Error(
      `integrity-report: extracting the artifact for run ${workflowRun.id} failed: ${messageOf(error)}`,
    );
  }
  const integrity = parseJsonArtifact(integrityArtifactSchema, content);
  let pullRequest: Awaited<ReturnType<IntegrityReportClient["pulls"]["get"]>>;
  try {
    pullRequest = await client.pulls.get({
      owner,
      repo,
      pull_number: integrity.prNumber,
    });
  } catch (error) {
    throw new Error(
      `integrity-report: resolving PR #${integrity.prNumber} failed: ${messageOf(error)}`,
    );
  }
  validateIntegrityPr(
    integrity,
    workflowRun.head_sha,
    pullRequest.data.number,
    pullRequest.data.state,
    pullRequest.data.head.sha,
  );
  return {
    kind: "ready",
    owner,
    repo,
    integrity,
    pullRequestNumber: pullRequest.data.number,
    pullRequestTitle: pullRequest.data.title ?? null,
    pullRequestUrl: pullRequest.data.html_url ?? null,
  };
}
