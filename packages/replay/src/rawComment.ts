import { z } from "zod";

/**
 * Shape of an issue comment as returned by the comments query. Comment bodies
 * are untrusted contributor text; they are only ever matched against a
 * duplicate-reference pattern, never executed or interpreted.
 *
 * authorAssociation is kept as a plain string: GitHub adds values to its
 * CommentAuthorAssociation enum over time, and an unknown value must not fail
 * the whole export. The maintainer check happens in pure code.
 */
export const rawCommentSchema = z.object({
  body: z.string(),
  authorAssociation: z.string(),
});
export type RawComment = z.output<typeof rawCommentSchema>;
