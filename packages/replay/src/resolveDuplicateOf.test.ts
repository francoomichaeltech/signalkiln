import { describe, expect, it } from "vitest";
import type { RawComment } from "./rawComment.ts";
import type { IssueRecord } from "./record.ts";
import {
  applyCanonicalTimelineInversion,
  maintainerDuplicateReference,
} from "./resolveDuplicateOf.ts";

function buildRecord(overrides: Partial<IssueRecord>): IssueRecord {
  return {
    repo: "psf/black",
    number: 1,
    title: "title",
    body: "body",
    createdAt: "2024-01-01T00:00:00Z",
    closedAt: "2024-01-02T00:00:00Z",
    stateReason: "completed",
    labels: [],
    isDuplicate: false,
    duplicateOf: null,
    duplicateOfSource: null,
    duplicatedBy: [],
    closingPrs: [],
    ...overrides,
  };
}

function comment(body: string, authorAssociation: string): RawComment {
  return { body, authorAssociation };
}

describe("applyCanonicalTimelineInversion", () => {
  it("inverts duplicatedBy into duplicateOf for issues inside the export", () => {
    // psf/black #458 lists #3998 as a duplicate, but #3998 carries no
    // duplicate events of its own: the marking lives only on the canonical
    // issue's timeline.
    const records = applyCanonicalTimelineInversion([
      buildRecord({ number: 3998, isDuplicate: true }),
      buildRecord({ number: 458, duplicatedBy: [3998] }),
    ]);
    const duplicate = records.find((record) => record.number === 3998);
    const canonical = records.find((record) => record.number === 458);
    expect(duplicate?.duplicateOf).toBe(458);
    expect(duplicate?.duplicateOfSource).toBe("canonical-timeline");
    // The canonical record itself is unchanged.
    expect(canonical?.duplicateOf).toBeNull();
    expect(canonical?.duplicateOfSource).toBeNull();
    expect(canonical?.duplicatedBy).toEqual([3998]);
  });

  it("ignores duplicates that are not part of the export", () => {
    const records = applyCanonicalTimelineInversion([
      buildRecord({ number: 458, duplicatedBy: [3998] }),
    ]);
    expect(records).toHaveLength(1);
    expect(records[0]?.duplicateOf).toBeNull();
    expect(records[0]?.duplicateOfSource).toBeNull();
  });

  it("keeps a duplicateOf the issue already has", () => {
    const records = applyCanonicalTimelineInversion([
      buildRecord({ number: 10, duplicateOf: 99, duplicateOfSource: "canonical-timeline" }),
      buildRecord({ number: 20, duplicatedBy: [10] }),
    ]);
    expect(records[0]?.duplicateOf).toBe(99);
  });

  it("never produces a self-reference", () => {
    // Bad data: a canonical issue listing itself as its own duplicate.
    const records = applyCanonicalTimelineInversion([
      buildRecord({ number: 10, duplicatedBy: [10] }),
    ]);
    expect(records[0]?.duplicateOf).toBeNull();
    expect(records[0]?.duplicateOfSource).toBeNull();
  });
});

describe("maintainerDuplicateReference", () => {
  it("matches a maintainer comment on any line of the body", () => {
    const comments = [comment("Thanks for the report.\nDuplicate of #3998\nClosing.", "OWNER")];
    expect(maintainerDuplicateReference(comments, 458)).toBe(3998);
  });

  it("matches MEMBER and COLLABORATOR comments case-insensitively", () => {
    expect(maintainerDuplicateReference([comment("duplicate of #3998", "MEMBER")], 1)).toBe(3998);
    expect(maintainerDuplicateReference([comment("Duplicate Of #3998", "COLLABORATOR")], 1)).toBe(
      3998,
    );
  });

  it("ignores comments from non-maintainers", () => {
    const comments = [
      comment("duplicate of #3998", "CONTRIBUTOR"),
      comment("duplicate of #3998", "NONE"),
    ];
    expect(maintainerDuplicateReference(comments, 458)).toBeNull();
  });

  it("ignores maintainer comments without a duplicate reference", () => {
    expect(
      maintainerDuplicateReference([comment("Closing as a duplicate.", "OWNER")], 458),
    ).toBeNull();
  });

  it("skips a self-reference and keeps looking", () => {
    const comments = [
      comment("duplicate of #458", "OWNER"),
      comment("duplicate of #3998", "MEMBER"),
    ];
    expect(maintainerDuplicateReference(comments, 458)).toBe(3998);
  });

  it("returns null when there are no comments", () => {
    expect(maintainerDuplicateReference([], 458)).toBeNull();
  });
});
