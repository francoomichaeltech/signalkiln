import { z } from "zod";

/**
 * Why an issue was closed, in GitHub's lowercase REST form.
 */
export const stateReasonSchema = z.enum(["completed", "not_planned", "reopened", "duplicate"]);
export type StateReason = z.output<typeof stateReasonSchema>;

export const repoSchema = z.string().regex(/^[^/\s]+\/[^/\s]+$/, "must look like OWNER/NAME");

/**
 * A pull request that references the issue in a closing keyword. An unmerged
 * reference has null mergedAt and null mergeCommit.
 */
export const closingPrSchema = z.object({
  number: z.number().int().positive(),
  mergedAt: z.string().nullable(),
  mergeCommit: z.string().nullable(),
});
export type ClosingPr = z.output<typeof closingPrSchema>;

/**
 * One exported issue: everything needed to replay an evaluation offline.
 * Author logins are deliberately not part of the record.
 */
export const issueRecordSchema = z.object({
  repo: repoSchema,
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  stateReason: stateReasonSchema.nullable(),
  labels: z.array(z.string()),
  isDuplicate: z.boolean(),
  duplicateOf: z.number().int().positive().nullable(),
  /**
   * Where duplicateOf came from: inverting the canonical issue's duplicatedBy
   * list, or a maintainer's "duplicate of #123" comment. Null together with
   * duplicateOf.
   */
  duplicateOfSource: z.enum(["canonical-timeline", "maintainer-comment"]).nullable(),
  /** Numbers of issues currently marked as duplicates of this issue, sorted. */
  duplicatedBy: z.array(z.number().int().positive()),
  closingPrs: z.array(closingPrSchema),
});
export type IssueRecord = z.output<typeof issueRecordSchema>;
