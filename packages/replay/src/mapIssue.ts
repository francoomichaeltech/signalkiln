import { isDuplicateIssue } from "./duplicateLabels.ts";
import type { DuplicateEvent, RawIssue } from "./rawIssue.ts";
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

export interface DuplicateRelations {
  readonly duplicateOf: number | null;
  readonly duplicatedBy: ReadonlyArray<number>;
}

interface PairState {
  readonly canonical: number;
  readonly duplicate: number;
  readonly event: DuplicateEvent;
}

/**
 * Decides the duplicate relations of an issue from its timeline events.
 *
 * Both sides of a pair carry the events, so this issue is the duplicate side
 * when an event has duplicate = this issue, and the canonical side when an
 * event has canonical = this issue. A pair is currently marked only when its
 * latest event is a marking: a later UnmarkedAsDuplicateEvent cancels the
 * pair, and a mark after an unmark makes it active again. The issue's own
 * number never appears in either result.
 */
export function duplicateRelations(issue: RawIssue): DuplicateRelations {
  // GitHub returns ISO 8601 timestamps in the same UTC format, so comparing
  // them as strings is equivalent to comparing them as dates.
  const latestByPair = new Map<string, PairState>();
  for (const event of issue.timelineItems.nodes) {
    const key = `${event.canonical.number}->${event.duplicate.number}`;
    const current = latestByPair.get(key);
    if (current === undefined || current.event.createdAt <= event.createdAt) {
      latestByPair.set(key, {
        canonical: event.canonical.number,
        duplicate: event.duplicate.number,
        event,
      });
    }
  }

  let duplicateOf: number | null = null;
  let duplicateOfMarkedAt = "";
  const duplicatedBy = new Set<number>();
  for (const pair of latestByPair.values()) {
    if (pair.event.__typename !== "MarkedAsDuplicateEvent") {
      continue;
    }
    // A self-referencing pair is bad data: never report the issue's own number.
    if (pair.canonical === issue.number && pair.duplicate === issue.number) {
      continue;
    }
    if (pair.duplicate === issue.number && pair.canonical !== issue.number) {
      // This issue is the duplicate side; the latest mark wins.
      if (duplicateOf === null || duplicateOfMarkedAt < pair.event.createdAt) {
        duplicateOf = pair.canonical;
        duplicateOfMarkedAt = pair.event.createdAt;
      }
    } else if (pair.canonical === issue.number && pair.duplicate !== issue.number) {
      // This issue is the canonical side.
      duplicatedBy.add(pair.duplicate);
    }
  }
  return { duplicateOf, duplicatedBy: [...duplicatedBy].sort((a, b) => a - b) };
}

/**
 * Maps a validated raw issue to an exported record. Pure: no I/O. isDuplicate
 * comes from stateReason and the repo's duplicate label only; the timeline
 * events decide duplicateOf and duplicatedBy.
 */
export function mapIssue(issue: RawIssue, repo: string): IssueRecord {
  const labels = issue.labels.nodes.map((label) => label.name);
  const relations = duplicateRelations(issue);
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
    duplicateOf: relations.duplicateOf,
    // In practice GitHub puts the marking only on the canonical timeline, so
    // this is almost always null here and gets filled after the whole export
    // is mapped.
    duplicateOfSource: relations.duplicateOf === null ? null : "canonical-timeline",
    // The record schema infers a mutable array, so copy the sorted values in.
    duplicatedBy: [...relations.duplicatedBy],
    closingPrs: issue.closedByPullRequestsReferences.nodes.map((pr) => ({
      number: pr.number,
      mergedAt: pr.mergedAt,
      mergeCommit: pr.mergeCommit?.oid ?? null,
    })),
  };
}
