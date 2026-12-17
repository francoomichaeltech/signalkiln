import { z } from "zod";

/**
 * Identifies a deterministic check that can produce machine evidence.
 */
export type CheckId = string;

/**
 * The outcome SignalKiln reports for a claim. Only deterministic code sets a
 * status; model output never does.
 */
export type CheckStatus = "verified" | "failed" | "unverified";

/**
 * Where a claim was extracted from. Contributor text is untrusted data.
 */
export type ClaimSource = "issue" | "pull-request" | "comment";

export const checkIdSchema = z.string().min(1);
export const checkStatusSchema = z.enum(["verified", "failed", "unverified"]);
export const claimSourceSchema = z.enum(["issue", "pull-request", "comment"]);

/**
 * A statement extracted from contributor text that a check may prove or disprove.
 */
export interface Claim {
  readonly id: string;
  readonly text: string;
  readonly source: ClaimSource;
  /**
   * The check that can prove or disprove this claim, when one applies.
   */
  readonly checkId?: CheckId | undefined;
}

export const claimSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  source: claimSourceSchema,
  checkId: checkIdSchema.optional(),
});

/**
 * Provenance of a piece of evidence. Only "machine" evidence may decide a
 * status; "model" evidence is a lead, never a verdict.
 */
export type EvidenceSource = "machine" | "model";

/**
 * How a piece of evidence relates to its claim.
 */
export type EvidenceRelation = "supports" | "refutes";

export const evidenceSourceSchema = z.enum(["machine", "model"]);
export const evidenceRelationSchema = z.enum(["supports", "refutes"]);

/**
 * A single observation attached to a claim.
 */
export interface Evidence {
  readonly id: string;
  readonly claimId: string;
  readonly source: EvidenceSource;
  readonly relation: EvidenceRelation;
  readonly summary: string;
}

export const evidenceSchema = z.object({
  id: z.string().min(1),
  claimId: z.string().min(1),
  source: evidenceSourceSchema,
  relation: evidenceRelationSchema,
  summary: z.string().min(1),
});

/**
 * A deterministic check that turns a claim into machine evidence.
 */
export interface Check {
  readonly id: CheckId;
  readonly title: string;
  readonly description: string;
}

export const checkSchema = z.object({
  id: checkIdSchema,
  title: z.string().min(1),
  description: z.string().min(1),
});

/**
 * A claim together with its evidence and the status decided from that
 * evidence. The card for a whole issue or pull request is EvidenceCard in
 * card.ts.
 */
export interface ClaimEvidenceCard {
  readonly claim: Claim;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly status: CheckStatus;
}

export const claimEvidenceCardSchema = z.object({
  claim: claimSchema,
  evidence: z.array(evidenceSchema),
  status: checkStatusSchema,
});
