import { isDuplicateIssue } from "./duplicateLabels.ts";
import type { RawIssue } from "./rawIssue.ts";
import type { IssueRecord, StateReason } from "./record.ts";

const STATE_REASONS: Readonly<Record<string, StateReason>> = {
  COMPLETED: "completed",
  NOT_PLANNED: "not_planned",
  REOPENED: "reopened",
  DUPLICATE: "duplicate",
};

/**
 * Converts a raw GraphQL StateReason to the lowercase record form. Unknown
 * values become null rather than failing the export.
 */
export function normalizeStateReason(raw: string | null): StateReason | null {
  if (raw === null) {
    return null;
  }
  return STATE_REASONS[raw] ?? null;
}

/**
 * The number of the canonical issue or pull request this one was marked a
 * duplicate of, or null. The query asks for a single MarkedAsDuplicateEvent,
 * so the first node is the one. A pull request target is common when a PR
 * tracks the same problem.
 */
export function duplicateOf(issue: RawIssue): number | null {
  const event = issue.timelineItems.nodes.at(0);
  return event?.canonical.number ?? null;
}

/**
 * Maps a validated raw issue to an exported record. Pure: no I/O.
 */
export function mapIssue(issue: RawIssue, repo: string): IssueRecord {
  const labels = issue.labels.nodes.map((label) => label.name);
  return {
    repo,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    createdAt: issue.createdAt,
    closedAt: issue.closedAt,
    stateReason: normalizeStateReason(issue.stateReason),
    labels,
    isDuplicate: isDuplicateIssue({ repo, stateReason: issue.stateReason, labels }),
    duplicateOf: duplicateOf(issue),
    closingPrs: issue.closedByPullRequestsReferences.nodes.map((pr) => ({
      number: pr.number,
      mergedAt: pr.mergedAt,
      mergeCommit: pr.mergeCommit?.oid ?? null,
    })),
  };
}
