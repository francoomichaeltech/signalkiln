import { type EvidenceCardRecord, evidenceCardRecordSchema } from "@signalkiln/core/cardRecord";
import { z } from "zod";
import evalJson from "../../data/eval.json";
import snapshotJson from "../../data/snapshot.json";

// The website reads only the generated data files. Both are validated at
// build time with the same schema that produced them, so a stale or corrupt
// file fails the build with the file name and the offending field.

const rejectedCommentSchema = z.object({
  commentId: z.number().int(),
  reason: z.string(),
});

const snapshotSchema = z.object({
  generatedAt: z.string(),
  repository: z.string(),
  records: z.array(evidenceCardRecordSchema),
  rejected: z.array(rejectedCommentSchema),
});

export interface Snapshot {
  readonly generatedAt: string;
  readonly repository: string;
  readonly records: ReadonlyArray<EvidenceCardRecord>;
  readonly rejected: ReadonlyArray<z.output<typeof rejectedCommentSchema>>;
}

/** Formats a Zod issue path as a readable field path. Pure. */
function fieldPathOf(path: ReadonlyArray<PropertyKey>): string {
  return path
    .map((key) => (typeof key === "number" ? `[${key}]` : key))
    .join(".")
    .replace(/\.\[/g, "[");
}

function parseOrThrow<T>(schema: z.ZodType<T>, raw: unknown, file: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const firstIssue = result.error.issues.at(0);
    throw new Error(
      `${file}: the field ${fieldPathOf(firstIssue?.path ?? [])} ${firstIssue?.message ?? "did not match the schema"}. ` +
        "Regenerate the file with pnpm data:sync and build again.",
    );
  }
  return result.data;
}

/**
 * Validates raw snapshot data. Throws with the file name and the failing
 * field, so an invalid file fails the build with a readable message. Pure.
 */
export function parseSnapshot(raw: unknown, file: string): Snapshot {
  return parseOrThrow(snapshotSchema, raw, file);
}

const countsSchema = z.object({
  positives: z.number(),
  negatives: z.number(),
  eligible: z.number(),
  flagged: z.number(),
  correct: z.number(),
  clusterCorrect: z.number(),
  falsePositives: z.number(),
  truncatedCalls: z.number(),
});

const dupesRunSchema = z.object({
  file: z.string(),
  date: z.string(),
  mode: z.string(),
  retrieval: z.string(),
  repos: z.array(z.string()),
  precision: z.number().nullable(),
  clusterPrecision: z.number().nullable(),
  recallAt5: z.number(),
  recallAt10: z.number(),
  recallAt20: z.number(),
  counts: countsSchema,
  costUsd: z.number(),
  misses: z.object({
    wrongOriginals: z.array(
      z.object({
        number: z.number().int(),
        flaggedDuplicateOf: z.number().int(),
        groundTruth: z.number().int(),
        sameCluster: z.boolean(),
      }),
    ),
    falsePositiveNumbers: z.array(z.number().int()),
    unverifiedPositives: z.array(
      z.object({ number: z.number().int(), reasonCode: z.string().nullable() }),
    ),
  }),
});

const fixedCountsSchema = z.object({
  positives: z.number(),
  negatives: z.number(),
  flagged: z.number(),
  correctFlags: z.number(),
  falseFlags: z.number(),
  labelCorrect: z.number(),
  labelChecked: z.number(),
  candidateHits: z.number(),
  candidateHitRate: z.number(),
  truncatedCalls: z.number(),
});

const fixedRunSchema = z.object({
  file: z.string(),
  date: z.string(),
  mode: z.string(),
  repo: z.string(),
  sample: z.number(),
  seed: z.number(),
  precision: z.number().nullable(),
  recall: z.number(),
  counts: fixedCountsSchema,
  costUsd: z.number(),
  misses: z.object({
    positives: z.array(z.object({ number: z.number().int(), reasonCode: z.string().nullable() })),
    falseFlagNumbers: z.array(z.number().int()),
    truncatedCalls: z.array(z.object({ number: z.number().int() })),
  }),
});

const evalSchema = z.object({
  generatedAt: z.string(),
  duplicates: z.object({ runs: z.array(dupesRunSchema) }),
  alreadyFixed: z.object({ runs: z.array(fixedRunSchema) }),
});

export type DupesRun = z.output<typeof dupesRunSchema>;
export type FixedRun = z.output<typeof fixedRunSchema>;
export type EvalData = z.output<typeof evalSchema>;

/**
 * Validates raw eval data. Throws with the file name and the failing field.
 * Pure.
 */
export function parseEvalData(raw: unknown, file: string): EvalData {
  return parseOrThrow(evalSchema, raw, file);
}

export const SNAPSHOT_FILE = "apps/web/data/snapshot.json";
export const EVAL_FILE = "apps/web/data/eval.json";

/** The snapshot, validated at build time. */
export const snapshot: Snapshot = parseSnapshot(snapshotJson, SNAPSHOT_FILE);

// A record without a title is shown as "Issue #N" or "Pull request #N" and
// warned about at build time, so the missing title is fixed at the source.
for (const record of snapshot.records) {
  if (record.title === null || record.title === "") {
    const label = record.kind === "issue" ? "Issue" : "Pull request";
    console.warn(
      `${SNAPSHOT_FILE}: record ${record.kind} ${record.number} has no title; the site shows "${label} #${record.number}". Re-run SignalKiln on that item so the card record carries its title.`,
    );
  }
}

/** The eval data, validated at build time. */
export const evalData: EvalData = parseEvalData(evalJson, EVAL_FILE);
