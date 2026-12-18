// Public surface of the dashboard data package: the snapshot collector, the
// GitHub comment lister and the eval data builder. The CLI lives in cli.ts.

export { buildEvalData, type DupesEvalRun, type EvalData, type FixedEvalRun } from "./evalData.ts";
export { listRepositoryComments, type RestFetch } from "./githubComments.ts";
export {
  CARD_COMMENT_AUTHOR,
  type CommentSummary,
  collectCardRecords,
  type RejectedComment,
  type Snapshot,
} from "./snapshot.ts";
