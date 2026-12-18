import { z } from "zod";

export const ACTION_MODE_MAX_BYTES = 64 * 1024;
export const INTEGRITY_ARCHIVE_MAX_BYTES = 1024 * 1024;

export function validateIntegrityArchiveSize(size: number): void {
  if (size > INTEGRITY_ARCHIVE_MAX_BYTES) {
    throw new Error(
      "Integrity artifact archive exceeds the 1 MB size limit. Reject it and rerun the workflow.",
    );
  }
}

export const modeSchema = z.enum([
  "check",
  "reproduce",
  "finalize",
  "integrity",
  "integrity-report",
]);
export type ActionMode = z.output<typeof modeSchema>;

// The validator bounds the script's own lines at 4096 bytes; an embedded
// reported input can add up to 4,000 characters, at most 4 UTF-8 bytes each.
const REPRO_PLAN_SCRIPT_MAX_CHARACTERS = 4096 + 4000 * 4 + 904;

export const reproPlanSchema = z.object({
  issueNumber: z.number().int().positive(),
  reportedTag: z.string().min(1).max(200),
  headSha: z.string().regex(/^[0-9a-f]{7,40}$/),
  script: z.string().min(1).max(REPRO_PLAN_SCRIPT_MAX_CHARACTERS),
  rationale: z.string().max(500),
  attemptsUsed: z.number().int().min(1).max(3),
  servedModel: z.string().max(200).nullable(),
  costUsd: z.number().nonnegative().nullable(),
  /** Present when the reported code block was over the cap, so no verbatim
   * embedding was required; the finalized row repeats it. */
  reportedInputNote: z.string().max(500).nullable().optional(),
});
export type ReproPlan = z.output<typeof reproPlanSchema>;

export const reproResultSchema = z.object({
  issueNumber: z.number().int().positive(),
  headSha: z.string().regex(/^[0-9a-f]{7,40}$/),
  reportedTag: z.string().min(1).max(200),
  reported: z.object({
    exitCode: z.number().int().nullable(),
    lastLine: z.string().nullable(),
    markerCount: z.number().int().nonnegative(),
  }),
  head: z.object({
    exitCode: z.number().int().nullable(),
    lastLine: z.string().nullable(),
    markerCount: z.number().int().nonnegative(),
  }),
  status: z.enum(["verified", "failed", "unverified"]),
  reason: z.string().max(2000),
  label: z.enum(["verified-repro"]).nullable(),
});
export type ReproLaneResult = z.output<typeof reproResultSchema>;

export const integrityArtifactSchema = z.object({
  prNumber: z.number().int().positive(),
  headSha: z.string().regex(/^[0-9a-f]{7,40}$/),
  baseSha: z.string().regex(/^[0-9a-f]{7,40}$/),
  findings: z
    .array(
      z.object({
        file: z.string().max(1000),
        line: z.number().int().positive(),
        kind: z.enum([
          "deleted-test-file",
          "deleted-test-function",
          "added-skip",
          "added-xfail",
          "added-only",
          "fewer-assertions",
          "assertion-loosened",
        ]),
        detail: z.string().max(1000),
      }),
    )
    .max(500),
  selectedTests: z.number().int().nonnegative(),
  baseFailed: z.number().int().nonnegative().nullable(),
  basePassed: z.number().int().nonnegative().nullable(),
  headPassed: z.number().int().nonnegative().nullable(),
  headFailed: z.number().int().nonnegative().nullable(),
  baseExitCode: z.number().int().nullable(),
  headExitCode: z.number().int().nullable(),
  reason: z.string().max(2000).nullable(),
});
export type IntegrityArtifact = z.output<typeof integrityArtifactSchema>;

export function parseJsonArtifact<T>(schema: z.ZodType<T>, content: string): T {
  if (new TextEncoder().encode(content).length > ACTION_MODE_MAX_BYTES) {
    throw new Error(
      "Untrusted artifact exceeded the 64 KB size limit. Reject it and rerun the workflow.",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error(
      `Could not parse the untrusted JSON artifact: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Could not validate the untrusted JSON artifact: ${result.error.message}.`);
  }
  return result.data;
}

export function validateFinalizeMatch(plan: ReproPlan, result: ReproLaneResult): void {
  if (result.issueNumber !== plan.issueNumber) {
    throw new Error(
      `Reproduction result issue number ${result.issueNumber} does not match plan issue number ${plan.issueNumber}.`,
    );
  }
  if (result.headSha !== plan.headSha) {
    throw new Error(
      `Reproduction result HEAD SHA ${result.headSha} does not match plan HEAD SHA ${plan.headSha}.`,
    );
  }
}

export function validateIntegrityHead(
  artifact: IntegrityArtifact,
  workflowHeadSha: string,
  openPrHeadSha: string,
): void {
  if (artifact.headSha !== workflowHeadSha) {
    throw new Error(
      `Integrity result HEAD SHA ${artifact.headSha} does not match workflow_run head SHA ${workflowHeadSha}.`,
    );
  }
  if (artifact.headSha !== openPrHeadSha) {
    throw new Error(
      `Integrity result HEAD SHA ${artifact.headSha} does not match the open PR head SHA ${openPrHeadSha}.`,
    );
  }
}

export function validateIntegrityPr(
  artifact: IntegrityArtifact,
  workflowHeadSha: string,
  prNumber: number,
  prState: "open" | "closed",
  prHeadSha: string,
): void {
  validateIntegrityHead(artifact, workflowHeadSha, prHeadSha);
  if (artifact.prNumber !== prNumber) {
    throw new Error(
      `Integrity result PR number ${artifact.prNumber} does not match resolved PR number ${prNumber}.`,
    );
  }
  if (prState !== "open") {
    throw new Error(
      `Resolved PR #${prNumber} is ${prState}, not open. Reject the integrity artifact.`,
    );
  }
}
