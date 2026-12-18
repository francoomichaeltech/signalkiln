import { buildEvidenceCard } from "@signalkiln/core/card";
import {
  buildEvidenceCardRecord,
  type EvidenceCardRecord,
  renderCardRecordComment,
} from "@signalkiln/core/cardRecord";
import { describe, expect, it } from "vitest";
import { CARD_COMMENT_AUTHOR, type CommentSummary, collectCardRecords } from "./snapshot.ts";

function record(number: number, updatedAt: string): EvidenceCardRecord {
  const card = buildEvidenceCard({
    item: { number, kind: "issue" },
    claims: {
      ran: true,
      reason: null,
      ref: "24.1.1",
      claims: [],
      servedModel: null,
      costUsd: null,
    },
    fixed: {
      ran: false,
      reason: "budget reached",
      verified: false,
      commit: null,
      releaseTag: null,
      servedModel: null,
      costUsd: null,
    },
    duplicate: {
      ran: false,
      reason: "budget reached",
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    },
  });
  return buildEvidenceCardRecord({
    card,
    repository: "owner/name",
    title: `Issue ${number}`,
    url: `https://github.com/owner/name/issues/${number}`,
    updatedAt,
  });
}

function botComment(id: number, body: string, updatedAt = "2026-12-18T10:00:00Z"): CommentSummary {
  return { id, body, author: CARD_COMMENT_AUTHOR, updatedAt };
}

describe("collectCardRecords", () => {
  it("keeps only github-actions[bot] comments with the card marker, sorted by item number", () => {
    const commentWithRecord = (id: number, number: number, updatedAt: string): CommentSummary =>
      botComment(
        id,
        `visible card\n${renderCardRecordComment(record(number, updatedAt))}`,
        updatedAt,
      );
    const snapshot = collectCardRecords(
      [
        commentWithRecord(1, 9, "2026-12-18T09:00:00Z"),
        commentWithRecord(2, 3, "2026-12-18T09:00:00Z"),
        // A maintainer posting a copied card is not the source of truth.
        {
          id: 3,
          body: renderCardRecordComment(record(5, "2026-12-18T09:00:00Z")),
          author: "maintainer",
          updatedAt: "2026-12-18T09:00:00Z",
        },
        // A bot comment without the card marker is not a card.
        botComment(4, "SignalKiln ran but posted no record"),
        // A comment with no body at all.
        { id: 5, body: null, author: CARD_COMMENT_AUTHOR, updatedAt: "2026-12-18T09:00:00Z" },
      ],
      { repository: "owner/name", generatedAt: "2026-12-18T12:00:00Z" },
    );

    expect(snapshot.repository).toBe("owner/name");
    expect(snapshot.generatedAt).toBe("2026-12-18T12:00:00Z");
    expect(snapshot.records.map((entry) => entry.number)).toEqual([3, 9]);
    expect(snapshot.records[0]?.title).toBe("Issue 3");
    expect(snapshot.rejected).toEqual([]);
  });

  it("rejects a comment whose record fails validation with a reason", () => {
    const snapshot = collectCardRecords(
      [
        // The marker is present, but the payload is not valid base64 of UTF-8.
        botComment(7, "<!-- signalkiln:card-json v1 //// -->"),
        botComment(8, "<!-- signalkiln:card-json v1 aGVsbG8= -->"),
        botComment(9, renderCardRecordComment(record(2, "2026-12-18T09:00:00Z"))),
      ],
      { repository: "owner/name", generatedAt: "2026-12-18T12:00:00Z" },
    );

    expect(snapshot.records.map((entry) => entry.number)).toEqual([2]);
    expect(snapshot.rejected).toHaveLength(2);
    expect(snapshot.rejected[0]?.commentId).toBe(7);
    expect(snapshot.rejected[0]?.reason).toContain("not valid base64");
    expect(snapshot.rejected[1]?.commentId).toBe(8);
    expect(snapshot.rejected[1]?.reason).toContain("not valid JSON");
  });

  it("keeps the newest record when one item has two card comments", () => {
    const snapshot = collectCardRecords(
      [
        botComment(
          1,
          renderCardRecordComment(record(4, "2026-12-18T09:00:00Z")),
          "2026-12-18T09:00:00Z",
        ),
        botComment(
          2,
          renderCardRecordComment(record(4, "2026-12-18T11:00:00Z")),
          "2026-12-18T11:00:00Z",
        ),
      ],
      { repository: "owner/name", generatedAt: "2026-12-18T12:00:00Z" },
    );

    expect(snapshot.records).toHaveLength(1);
    expect(snapshot.records[0]?.updatedAt).toBe("2026-12-18T11:00:00Z");
  });
});
