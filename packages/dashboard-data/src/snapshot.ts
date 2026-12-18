import { cardRecordFromComment, type EvidenceCardRecord } from "@signalkiln/core/cardRecord";

// The dashboard snapshot: card records collected from the card comments of a
// public repository. The Evidence Card comment is the single source of truth;
// nothing here parses the visible markdown.

export const CARD_COMMENT_AUTHOR = "github-actions[bot]";

const CARD_RECORD_MARKER_PATTERN = /<!-- signalkiln:card-json v1 /;

/** One repository comment, reduced to the fields the snapshot reads. */
export interface CommentSummary {
  readonly id: number;
  readonly body: string | null;
  readonly author: string | null;
  readonly updatedAt: string;
}

/** A comment that claimed to carry a record but failed to validate. */
export interface RejectedComment {
  readonly commentId: number;
  readonly reason: string;
}

export interface Snapshot {
  readonly generatedAt: string;
  readonly repository: string;
  /** The valid records, sorted by item number. */
  readonly records: ReadonlyArray<EvidenceCardRecord>;
  readonly rejected: ReadonlyArray<RejectedComment>;
}

/**
 * Collects card records from repository comments: only comments by
 * github-actions[bot] that contain the card record marker count, each record
 * is decoded and validated with the v1 schema, the newest record per item
 * wins, and the records are sorted by item number. Comments that contain the
 * marker but fail validation are skipped and listed with their reason. Pure.
 */
export function collectCardRecords(
  comments: ReadonlyArray<CommentSummary>,
  input: { readonly repository: string; readonly generatedAt: string },
): Snapshot {
  const rejected: RejectedComment[] = [];
  const byNumber = new Map<number, EvidenceCardRecord>();
  for (const comment of comments) {
    if (comment.author !== CARD_COMMENT_AUTHOR || comment.body === null) {
      continue;
    }
    if (!CARD_RECORD_MARKER_PATTERN.test(comment.body)) {
      continue;
    }
    const parsed = cardRecordFromComment(comment.body);
    if (!parsed.ok) {
      rejected.push({ commentId: comment.id, reason: parsed.reason });
      continue;
    }
    const existing = byNumber.get(parsed.record.number);
    // Two card comments for one item should not happen; keep the newest.
    if (existing === undefined || parsed.record.updatedAt >= existing.updatedAt) {
      byNumber.set(parsed.record.number, parsed.record);
    }
  }
  const records = [...byNumber.values()].sort((left, right) => left.number - right.number);
  return { generatedAt: input.generatedAt, repository: input.repository, records, rejected };
}
