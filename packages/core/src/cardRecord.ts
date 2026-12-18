import { z } from "zod";
import type { EvidenceCard, EvidenceCardEvidence, EvidenceCardLink } from "./card.ts";
import { type CardMarkdownOptions, renderCardMarkdown } from "./cardMarkdown.ts";
import { checkStatusSchema } from "./index.ts";

// The machine-readable Evidence Card record (v1). The visible card markdown is
// for humans; this record is the single source of truth for the public
// dashboard, embedded in the same GitHub comment as one hidden HTML comment.

export const CARD_RECORD_MARKER = "signalkiln:card-json v1";
export const CARD_RECORD_COMMENT_START = `<!-- ${CARD_RECORD_MARKER} `;
export const CARD_RECORD_COMMENT_END = " -->";
/** The encoded record, base64 characters only, is capped at this size. */
export const CARD_RECORD_MAX_ENCODED_CHARACTERS = 32 * 1024;

const ISO_UTC_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

const cardRecordLinkSchema = z.union([
  z.strictObject({
    kind: z.literal("file"),
    path: z.string().min(1),
    line: z.number().int().nullable(),
  }),
  z.strictObject({ kind: z.literal("commit"), sha: z.string().min(1) }),
  z.strictObject({ kind: z.literal("issue"), number: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("tree"), tag: z.string().min(1) }),
]);

const cardRecordEvidenceSchema = z.strictObject({
  text: z.string(),
  quote: z.string().nullable(),
  link: cardRecordLinkSchema.nullable(),
});

export const cardRecordCheckSchema = z.strictObject({
  id: z.string().min(1).max(100),
  status: checkStatusSchema,
  evidence: z.array(cardRecordEvidenceSchema),
  servedModel: z.string().max(200).nullable(),
  costUsd: z.number().nonnegative().nullable(),
  attemptsUsed: z.number().int().min(1).max(10).nullable().optional(),
});
export type CardRecordCheck = z.output<typeof cardRecordCheckSchema>;

export const evidenceCardRecordSchema = z.strictObject({
  version: z.literal(1),
  repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "must be OWNER/NAME"),
  number: z.number().int().positive(),
  kind: z.enum(["issue", "pull_request"]),
  title: z.string().nullable(),
  url: z.string().nullable(),
  updatedAt: z.string().regex(ISO_UTC_PATTERN, "must be an ISO 8601 UTC timestamp"),
  checks: z.array(cardRecordCheckSchema),
  summary: z.string(),
  labels: z.array(z.string().min(1).max(100)),
  truncated: z.boolean(),
});
export type EvidenceCardRecord = z.output<typeof evidenceCardRecordSchema>;

/** What buildEvidenceCardRecord needs beyond the card itself. */
export interface CardRecordInput {
  readonly card: EvidenceCard;
  /** The repository as OWNER/NAME. */
  readonly repository: string;
  /** The item title, null when the flow that posts the card does not know it. */
  readonly title: string | null;
  /** The item URL, null when the flow that posts the card does not know it. */
  readonly url: string | null;
  /** The update instant, a full ISO 8601 UTC timestamp. */
  readonly updatedAt: string;
}

function recordLink(link: EvidenceCardLink): CardRecordCheck["evidence"][number]["link"] {
  switch (link.kind) {
    case "file":
      return { kind: "file", path: link.path, line: link.line };
    case "commit":
      return { kind: "commit", sha: link.sha };
    case "issue":
      return { kind: "issue", number: link.number };
    case "tree":
      return { kind: "tree", tag: link.tag };
  }
}

function recordEvidence(entry: EvidenceCardEvidence): CardRecordCheck["evidence"][number] {
  return {
    text: entry.text,
    quote: entry.quote,
    link: entry.link === null ? null : recordLink(entry.link),
  };
}

/**
 * Builds the v1 record from a card and its context. Pure; the truncated flag
 * starts false and is only set by the size cap when rendering the comment.
 */
export function buildEvidenceCardRecord(input: CardRecordInput): EvidenceCardRecord {
  return {
    version: 1,
    repository: input.repository,
    number: input.card.item.number,
    kind: input.card.item.kind === "pr" ? "pull_request" : "issue",
    title: input.title,
    url: input.url,
    updatedAt: input.updatedAt,
    checks: input.card.checks.map((check) => ({
      id: check.id,
      status: check.status,
      evidence: check.evidence.map(recordEvidence),
      servedModel: check.servedModel,
      costUsd: check.costUsd,
      attemptsUsed: check.attemptsUsed ?? null,
    })),
    summary: input.card.summary,
    labels: [...input.card.labels],
    truncated: false,
  };
}

// Base64 of UTF-8, implemented without Node or browser globals so core stays
// platform-neutral. Pure.

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return bytes;
}

function base64Value(character: string): number {
  return BASE64_ALPHABET.indexOf(character);
}

/** Encodes text as base64 of its UTF-8 bytes. Pure. */
export function encodeBase64Utf8(text: string): string {
  const bytes = utf8Bytes(text);
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const byte0 = bytes[index] ?? 0;
    const byte1 = index + 1 < bytes.length ? (bytes[index + 1] ?? 0) : 0;
    const byte2 = index + 2 < bytes.length ? (bytes[index + 2] ?? 0) : 0;
    const hasByte1 = index + 1 < bytes.length;
    const hasByte2 = index + 2 < bytes.length;
    encoded += BASE64_ALPHABET[byte0 >> 2];
    encoded += BASE64_ALPHABET[((byte0 & 0x03) << 4) | (byte1 >> 4)];
    encoded += hasByte1 ? BASE64_ALPHABET[((byte1 & 0x0f) << 2) | (byte2 >> 6)] : "=";
    encoded += hasByte2 ? BASE64_ALPHABET[byte2 & 0x3f] : "=";
  }
  return encoded;
}

function decodeUtf8(bytes: ReadonlyArray<number>): string | null {
  let text = "";
  let index = 0;
  while (index < bytes.length) {
    const byte0 = bytes[index] ?? 0;
    if (byte0 < 0x80) {
      text += String.fromCharCode(byte0);
      index += 1;
      continue;
    }
    let length = 0;
    let codePoint = 0;
    if (byte0 >= 0xc2 && byte0 <= 0xdf) {
      length = 2;
      codePoint = byte0 & 0x1f;
    } else if (byte0 >= 0xe0 && byte0 <= 0xef) {
      length = 3;
      codePoint = byte0 & 0x0f;
    } else if (byte0 >= 0xf0 && byte0 <= 0xf4) {
      length = 4;
      codePoint = byte0 & 0x07;
    } else {
      return null;
    }
    if (index + length > bytes.length) {
      return null;
    }
    for (let offset = 1; offset < length; offset += 1) {
      const continuation = bytes[index + offset] ?? 0;
      if ((continuation & 0xc0) !== 0x80) {
        return null;
      }
      codePoint = (codePoint << 6) | (continuation & 0x3f);
    }
    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return null;
    }
    text += String.fromCodePoint(codePoint);
    index += length;
  }
  return text;
}

/** Decodes strict base64 of UTF-8 bytes; null when the input is not valid. Pure. */
export function decodeBase64Utf8(encoded: string): string | null {
  if (encoded.length % 4 !== 0) {
    return null;
  }
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const dataLength = encoded.length - padding;
  const bytes: number[] = [];
  for (let index = 0; index < encoded.length; index += 4) {
    const values: number[] = [];
    for (let offset = 0; offset < 4; offset += 1) {
      const position = index + offset;
      // Padding positions carry no data; every data position must be a
      // base64 character.
      values.push(position >= dataLength ? 0 : base64Value(encoded[position] ?? ""));
    }
    if (values.some((value) => value === -1)) {
      return null;
    }
    const value0 = values[0] ?? 0;
    const value1 = values[1] ?? 0;
    const value2 = values[2] ?? 0;
    const value3 = values[3] ?? 0;
    bytes.push((value0 << 2) | (value1 >> 4));
    if (dataLength - index > 2) {
      bytes.push(((value1 & 0x0f) << 4) | (value2 >> 2));
    }
    if (dataLength - index > 3) {
      bytes.push(((value2 & 0x03) << 6) | value3);
    }
  }
  return decodeUtf8(bytes);
}

/**
 * Drops the last evidence entry of every check that still has one, for the
 * size cap. Returns null when no check has evidence left. Pure.
 */
function dropLastEvidenceLine(record: EvidenceCardRecord): EvidenceCardRecord | null {
  let dropped = false;
  const checks = record.checks.map((check) => {
    if (check.evidence.length === 0) {
      return check;
    }
    dropped = true;
    return { ...check, evidence: check.evidence.slice(0, -1) };
  });
  return dropped ? { ...record, checks } : null;
}

/**
 * Encodes the record as base64 within the size cap: while the encoding is too
 * large, evidence entries are dropped from the end of each check and the
 * truncated flag is set. Throws when the record cannot fit without evidence.
 */
export function encodeCardRecord(record: EvidenceCardRecord): string {
  let candidate = record;
  for (;;) {
    const encoded = encodeBase64Utf8(JSON.stringify(candidate));
    if (encoded.length <= CARD_RECORD_MAX_ENCODED_CHARACTERS) {
      return encoded;
    }
    const trimmed = dropLastEvidenceLine(candidate);
    if (trimmed === null) {
      throw new Error(
        `The card record is over ${CARD_RECORD_MAX_ENCODED_CHARACTERS} base64 characters even without evidence lines. ` +
          "This is a SignalKiln bug; please report it with the item that produced the card.",
      );
    }
    candidate = { ...trimmed, truncated: true };
  }
}

/** Renders the record as the single hidden HTML comment after the card. */
export function renderCardRecordComment(record: EvidenceCardRecord): string {
  return `${CARD_RECORD_COMMENT_START}${encodeCardRecord(record)}${CARD_RECORD_COMMENT_END}`;
}

/**
 * Renders the visible card exactly as before, followed by the record comment.
 * The visible markdown is byte for byte what renderCardMarkdown returns.
 */
export function renderCardComment(
  card: EvidenceCard,
  options: CardMarkdownOptions,
  record: EvidenceCardRecord,
): string {
  return `${renderCardMarkdown(card, options)}${renderCardRecordComment(record)}\n`;
}

export type CardRecordParseResult =
  | { readonly ok: true; readonly record: EvidenceCardRecord }
  | { readonly ok: false; readonly reason: string };

const CARD_RECORD_COMMENT_PATTERN = /<!-- signalkiln:card-json v1 ([A-Za-z0-9+/=]+) -->/;

/**
 * Extracts and validates the record from a comment body. The encoded record is
 * untrusted input: it is decoded and schema-validated, and any failure carries
 * a reason. Pure.
 */
export function cardRecordFromComment(body: string): CardRecordParseResult {
  const match = body.match(CARD_RECORD_COMMENT_PATTERN);
  if (match === null) {
    return { ok: false, reason: "the comment contains no card record marker" };
  }
  const decoded = decodeBase64Utf8(match[1] ?? "");
  if (decoded === null) {
    return { ok: false, reason: "the card record is not valid base64 of UTF-8 text" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    return { ok: false, reason: "the card record is not valid JSON" };
  }
  const validated = evidenceCardRecordSchema.safeParse(parsed);
  if (!validated.success) {
    const firstIssue = validated.error.issues.at(0);
    return {
      ok: false,
      reason: `the card record does not match the v1 schema: ${firstIssue?.path.join(".") ?? ""} ${firstIssue?.message ?? "schema mismatch"}`,
    };
  }
  return { ok: true, record: validated.data };
}
