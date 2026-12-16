import type { RawComment } from "./rawComment.ts";
import type { IssueRecord } from "./record.ts";

/**
 * Fills duplicateOf for issues inside the export by inverting duplicatedBy.
 *
 * GitHub records MarkedAsDuplicateEvent only on the canonical issue's
 * timeline, so a duplicate issue never learns its target from its own
 * timeline. The canonical issue's duplicatedBy list is the other side of the
 * same marking: any listed issue inside the export is a duplicate of it.
 * Pure: returns new records, leaves the input untouched.
 */
export function applyCanonicalTimelineInversion(
  records: ReadonlyArray<IssueRecord>,
): IssueRecord[] {
  const recordByNumber = new Map<number, IssueRecord>();
  for (const record of records) {
    recordByNumber.set(record.number, record);
  }
  const updates = new Map<number, IssueRecord>();
  // Process canonical records in number order so the outcome is deterministic
  // when more than one canonical lists the same duplicate.
  const canonicals = [...records].sort((a, b) => a.number - b.number);
  for (const canonical of canonicals) {
    for (const duplicateNumber of canonical.duplicatedBy) {
      // A self-referencing list entry is bad data: never report the issue's
      // own number.
      if (duplicateNumber === canonical.number) {
        continue;
      }
      const duplicate = recordByNumber.get(duplicateNumber);
      // Only issues inside the export can be updated.
      if (duplicate === undefined) {
        continue;
      }
      // Keep a target the issue already carries; first canonical wins.
      if (duplicate.duplicateOf !== null || updates.has(duplicateNumber)) {
        continue;
      }
      updates.set(duplicateNumber, {
        ...duplicate,
        duplicateOf: canonical.number,
        duplicateOfSource: "canonical-timeline",
      });
    }
  }
  return records.map((record) => updates.get(record.number) ?? record);
}

const MAINTAINER_ASSOCIATIONS: ReadonlySet<string> = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const DUPLICATE_REFERENCE_PATTERN = /^\s*duplicate of #(\d+)/im;

/**
 * Finds the issue a maintainer pointed at with a "duplicate of #123" comment.
 * Only comments from OWNER, MEMBER or COLLABORATOR authors count; a comment
 * from anyone else is contributor text and must never set a field. A
 * self-reference is skipped so an issue never becomes its own target.
 * Pure: no I/O. Returns the referenced issue number or null.
 */
export function maintainerDuplicateReference(
  comments: ReadonlyArray<RawComment>,
  issueNumber: number,
): number | null {
  for (const comment of comments) {
    if (!MAINTAINER_ASSOCIATIONS.has(comment.authorAssociation)) {
      continue;
    }
    const match = DUPLICATE_REFERENCE_PATTERN.exec(comment.body);
    if (match === null) {
      continue;
    }
    // The pattern guarantees digits, but the index access is still typed as
    // possibly undefined under noUncheckedIndexedAccess.
    const referenced = Number.parseInt(match[1] ?? "", 10);
    if (Number.isNaN(referenced)) {
      continue;
    }
    if (referenced === issueNumber) {
      continue;
    }
    return referenced;
  }
  return null;
}
