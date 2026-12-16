import { z } from "zod";

/**
 * One side of a duplicate pair. Both canonical and duplicate are the
 * IssueOrPullRequest union, so the query selects the number through inline
 * fragments on both members and asks for __typename to record which member the
 * number belongs to.
 */
export const issueOrPullRequestRefSchema = z.object({
  __typename: z.enum(["Issue", "PullRequest"]),
  number: z.number().int().positive(),
});
export type IssueOrPullRequestRef = z.output<typeof issueOrPullRequestRefSchema>;

const duplicateEventFields = {
  createdAt: z.string(),
  canonical: issueOrPullRequestRefSchema,
  duplicate: issueOrPullRequestRefSchema,
};

/**
 * A duplicate pair event. Both sides of the pair carry the event: on the
 * canonical issue, canonical = itself and duplicate = the other issue, and the
 * other way around. An UnmarkedAsDuplicateEvent cancels a previously marked
 * pair.
 */
export const duplicateEventSchema = z.discriminatedUnion("__typename", [
  z.object({
    __typename: z.literal("MarkedAsDuplicateEvent"),
    ...duplicateEventFields,
  }),
  z.object({
    __typename: z.literal("UnmarkedAsDuplicateEvent"),
    ...duplicateEventFields,
  }),
]);
export type DuplicateEvent = z.output<typeof duplicateEventSchema>;

/**
 * Shape of an Issue node as returned by the search query. GitHub API responses
 * are parsed through this schema before mapping, so a shape change on GitHub's
 * side fails loudly instead of silently producing bad records. Author fields
 * are deliberately not requested, so author logins are never stored.
 */
export const rawIssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  // GitHub's GraphQL StateReason enum names, uppercase as returned.
  stateReason: z.enum(["COMPLETED", "NOT_PLANNED", "REOPENED", "DUPLICATE"]).nullable(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  timelineItems: z.object({
    nodes: z.array(duplicateEventSchema),
  }),
  closedByPullRequestsReferences: z.object({
    nodes: z.array(
      z.object({
        number: z.number().int().positive(),
        mergedAt: z.string().nullable(),
        mergeCommit: z.object({ oid: z.string() }).nullable(),
      }),
    ),
  }),
});
export type RawIssue = z.output<typeof rawIssueSchema>;
