import { describe, expect, it } from "vitest";
import {
  type BuildEvidenceCardInput,
  buildEvidenceCard,
  type ClaimsCheckInput,
  type DuplicateCheckInput,
  type FixedCheckInput,
} from "./card.ts";
import { renderCardMarkdown } from "./cardMarkdown.ts";
import {
  buildEvidenceCardRecord,
  CARD_RECORD_COMMENT_END,
  CARD_RECORD_COMMENT_START,
  CARD_RECORD_MAX_ENCODED_CHARACTERS,
  type CardRecordParseResult,
  cardRecordFromComment,
  decodeBase64Utf8,
  encodeBase64Utf8,
  renderCardComment,
  renderCardRecordComment,
} from "./cardRecord.ts";

function claimsInput(overrides: Partial<ClaimsCheckInput> = {}): ClaimsCheckInput {
  return {
    ran: true,
    reason: null,
    ref: "24.1.1",
    claims: [
      {
        kind: "symbol",
        value: "parse_date",
        status: "verified",
        reason: "Found parse_date at src/dates.py:120.",
        checkable: true,
        path: "src/dates.py",
        line: 120,
      },
    ],
    servedModel: "glm-5p3",
    costUsd: 0.01,
    ...overrides,
  };
}

function fixedInput(overrides: Partial<FixedCheckInput> = {}): FixedCheckInput {
  return {
    ran: true,
    reason: null,
    verified: true,
    commit: "1234567890abcdef",
    releaseTag: "24.2.0",
    servedModel: "glm-5p3",
    costUsd: 0.005,
    attemptsUsed: 3,
    ...overrides,
  };
}

function duplicateInput(overrides: Partial<DuplicateCheckInput> = {}): DuplicateCheckInput {
  return {
    ran: true,
    reason: null,
    verified: false,
    duplicateOf: null,
    servedModel: null,
    costUsd: null,
    ...overrides,
  };
}

function cardInput(overrides: Partial<BuildEvidenceCardInput> = {}): BuildEvidenceCardInput {
  return {
    item: { number: 2863, kind: "issue" },
    claims: claimsInput(),
    fixed: fixedInput(),
    duplicate: duplicateInput(),
    ...overrides,
  };
}

describe("base64 of UTF-8", () => {
  it("round trips known vectors including padding and multibyte characters", () => {
    for (const text of [
      "",
      "M",
      "Ma",
      "Man",
      "hello world",
      "h\u00e9llo",
      "\u00e4\u00f6\u00fc\u00df\u2713",
    ]) {
      const encoded = encodeBase64Utf8(text);
      expect(decodeBase64Utf8(encoded)).toBe(text);
    }
    expect(encodeBase64Utf8("Man")).toBe("TWFu");
    expect(encodeBase64Utf8("Ma")).toBe("TWE=");
    expect(encodeBase64Utf8("M")).toBe("TQ==");
  });

  it("rejects invalid base64 instead of guessing", () => {
    expect(decodeBase64Utf8("TWFu!")).toBeNull();
    expect(decodeBase64Utf8("TW Fu")).toBeNull();
    expect(decodeBase64Utf8("TWF")).toBeNull();
    expect(decodeBase64Utf8("TW==Fu")).toBeNull();
    expect(decodeBase64Utf8("////")).toBeNull();
  });
});

describe("buildEvidenceCardRecord", () => {
  it("carries the item, the checks with attempts, summary and labels", () => {
    const card = buildEvidenceCard(cardInput());
    const record = buildEvidenceCardRecord({
      card,
      repository: "owner/name",
      title: "parse_date fails",
      url: "https://github.com/owner/name/issues/2863",
      updatedAt: "2026-12-18T10:00:00Z",
    });

    expect(record.version).toBe(1);
    expect(record.kind).toBe("issue");
    expect(record.repository).toBe("owner/name");
    expect(record.number).toBe(2863);
    expect(record.title).toBe("parse_date fails");
    expect(record.truncated).toBe(false);
    const fixed = record.checks.find((check) => check.id === "already-fixed");
    expect(fixed?.status).toBe("verified");
    expect(fixed?.attemptsUsed).toBe(3);
    expect(fixed?.servedModel).toBe("glm-5p3");
    expect(fixed?.costUsd).toBe(0.005);
    const claims = record.checks.find((check) => check.id === "claims");
    expect(claims?.evidence[0]?.link).toEqual({ kind: "file", path: "src/dates.py", line: 120 });
  });

  it("maps pull request items to pull_request", () => {
    const card = buildEvidenceCard({
      ...cardInput(),
      item: { number: 42, kind: "pr" },
    });
    const record = buildEvidenceCardRecord({
      card,
      repository: "owner/name",
      title: null,
      url: null,
      updatedAt: "2026-12-18T10:00:00Z",
    });
    expect(record.kind).toBe("pull_request");
    expect(record.title).toBeNull();
    expect(record.url).toBeNull();
  });
});

describe("card record round trip", () => {
  it("survives the comment byte for byte", () => {
    const card = buildEvidenceCard(cardInput());
    const record = buildEvidenceCardRecord({
      card,
      repository: "owner/name",
      title: "parse_date fails",
      url: "https://github.com/owner/name/issues/2863",
      updatedAt: "2026-12-18T10:00:00Z",
    });

    const comment = renderCardRecordComment(record);
    expect(comment.startsWith(CARD_RECORD_COMMENT_START)).toBe(true);
    expect(comment.endsWith(CARD_RECORD_COMMENT_END)).toBe(true);

    const parsed = cardRecordFromComment(`Some prose before.\n${comment}\n<!-- other comment -->`);
    expect(parsed).toEqual({ ok: true, record });
  });

  it("rejects a comment without the marker, bad base64 and schema violations", () => {
    const reasonOf = (result: CardRecordParseResult): string => {
      if (result.ok) {
        throw new Error("test setup: expected a rejected parse result");
      }
      return result.reason;
    };
    expect(reasonOf(cardRecordFromComment("just prose"))).toBe(
      "the comment contains no card record marker",
    );
    // "////" is valid base64 alphabet but decodes to invalid UTF-8 bytes.
    expect(
      reasonOf(cardRecordFromComment(`${CARD_RECORD_COMMENT_START}////${CARD_RECORD_COMMENT_END}`)),
    ).toContain("not valid base64");
    const notJson = encodeBase64Utf8("not json");
    expect(
      reasonOf(
        cardRecordFromComment(`${CARD_RECORD_COMMENT_START}${notJson}${CARD_RECORD_COMMENT_END}`),
      ),
    ).toContain("not valid JSON");
    const badStatus = encodeBase64Utf8(
      JSON.stringify({
        version: 1,
        repository: "owner/name",
        number: 1,
        kind: "issue",
        title: null,
        url: null,
        updatedAt: "2026-12-18T10:00:00Z",
        checks: [{ id: "claims", status: "maybe", evidence: [], servedModel: null, costUsd: null }],
        summary: "s",
        labels: [],
        truncated: false,
      }),
    );
    const rejected = cardRecordFromComment(
      `${CARD_RECORD_COMMENT_START}${badStatus}${CARD_RECORD_COMMENT_END}`,
    );
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.reason).toContain("v1 schema");
      expect(rejected.reason).toContain("status");
    }
  });
});

describe("the encoded size cap", () => {
  it("drops evidence lines from the end of each check and sets the truncated flag", () => {
    // A claim list long enough that the record cannot fit in 32 KB of base64.
    const longClaims = Array.from({ length: 150 }, (_, index) => ({
      kind: "symbol",
      value: `symbol_${index}`,
      status: "unverified" as const,
      reason: `Searched for symbol_${index} and found nothing. ${"detail ".repeat(80)}`,
      checkable: true,
      path: null,
      line: null,
    }));
    const heavy = buildEvidenceCard(
      cardInput({ claims: claimsInput({ claims: longClaims, ran: true }) }),
    );
    const record = buildEvidenceCardRecord({
      card: heavy,
      repository: "owner/name",
      title: "many claims",
      url: "https://github.com/owner/name/issues/1",
      updatedAt: "2026-12-18T10:00:00Z",
    });

    const comment = renderCardRecordComment(record);
    const encodedLength =
      comment.length - CARD_RECORD_COMMENT_START.length - CARD_RECORD_COMMENT_END.length;
    expect(encodedLength).toBeLessThanOrEqual(CARD_RECORD_MAX_ENCODED_CHARACTERS);

    const parsed = cardRecordFromComment(comment);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.record.truncated).toBe(true);
      const claims = parsed.record.checks.find((check) => check.id === "claims");
      // Dropped from the end: the first evidence line survives.
      expect(claims?.evidence.length).toBeLessThan(150);
      expect(claims?.evidence[0]?.text).toContain("symbol_0");
      expect(claims?.evidence.at(-1)?.text).not.toContain("symbol_149");
    }
  });
});

describe("renderCardComment", () => {
  it("keeps the visible card markdown unchanged byte for byte", () => {
    const card = buildEvidenceCard(cardInput());
    const options = { repoUrl: "https://github.com/owner/name", ref: "24.1.1" };
    const record = buildEvidenceCardRecord({
      card,
      repository: "owner/name",
      title: "parse_date fails",
      url: "https://github.com/owner/name/issues/2863",
      updatedAt: "2026-12-18T10:00:00Z",
    });

    const visible = renderCardMarkdown(card, options);
    const comment = renderCardComment(card, options, record);

    expect(comment.startsWith(visible)).toBe(true);
    expect(comment.slice(visible.length, -1)).toBe(renderCardRecordComment(record));
    expect(comment.endsWith("\n")).toBe(true);
  });
});
