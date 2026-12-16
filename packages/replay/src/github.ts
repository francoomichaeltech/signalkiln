import { graphql } from "@octokit/graphql";
import { type DateWindow, splitWindowByMonth } from "./monthWindows.ts";
import { type RawComment, rawCommentSchema } from "./rawComment.ts";
import { type RawIssue, rawIssueSchema } from "./rawIssue.ts";

/**
 * A callable GraphQL endpoint. Kept as a bare function type so tests and the
 * CLI can substitute their own implementation.
 */
export type GraphqlQuery = <T>(query: string, parameters: Record<string, unknown>) => Promise<T>;

/**
 * The GraphQL search endpoint returns at most 1000 results per query, which is
 * why the export window is split by month.
 */
const SEARCH_RESULT_CAP = 1000;

const MAX_ATTEMPTS = 5;
const RETRY_BASE_DELAY_MS = 2000;

const SEARCH_CLOSED_ISSUES_QUERY = `
  query SearchClosedIssues($searchQuery: String!, $after: String) {
    search(query: $searchQuery, type: ISSUE, first: 100, after: $after) {
      issueCount
      nodes {
        ... on Issue {
          number
          title
          body
          createdAt
          closedAt
          stateReason
          labels(first: 100) {
            nodes {
              name
            }
          }
          timelineItems(itemTypes: [MARKED_AS_DUPLICATE_EVENT, UNMARKED_AS_DUPLICATE_EVENT], first: 100) {
            nodes {
              __typename
              ... on MarkedAsDuplicateEvent {
                createdAt
                canonical {
                  ...issueOrPullRequestRef
                }
                duplicate {
                  ...issueOrPullRequestRef
                }
              }
              ... on UnmarkedAsDuplicateEvent {
                createdAt
                canonical {
                  ...issueOrPullRequestRef
                }
                duplicate {
                  ...issueOrPullRequestRef
                }
              }
            }
          }
          closedByPullRequestsReferences(first: 10) {
            nodes {
              number
              mergedAt
              mergeCommit {
                oid
              }
            }
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

// Both duplicate events appear on the timelines of both sides of the pair: on
// the canonical issue, canonical = itself and duplicate = the other issue, and
// the other way around. The mapping decides which side this issue is on, so
// the query must fetch both fields. UnmarkedAsDuplicateEvent cancels a pair.
const ISSUE_OR_PULL_REQUEST_REF_FRAGMENT = `
  fragment issueOrPullRequestRef on IssueOrPullRequest {
    __typename
    ... on Issue {
      number
    }
    ... on PullRequest {
      number
    }
  }
`;

const SEARCH_CLOSED_ISSUES_DOCUMENT = `${SEARCH_CLOSED_ISSUES_QUERY}
${ISSUE_OR_PULL_REQUEST_REF_FRAGMENT}`;

/**
 * Creates a GraphQL query function authenticated with the given token. The
 * token is only sent in the Authorization header and is never logged.
 */
export function createGraphqlQuery(token: string): GraphqlQuery {
  const client = graphql.defaults({ headers: { authorization: `Bearer ${token}` } });
  return <T>(query: string, parameters: Record<string, unknown>) => client<T>(query, parameters);
}

function searchQueryFor(repo: string, window: DateWindow): string {
  return `repo:${repo} is:issue is:closed closed:${window.since}..${window.until}`;
}

/**
 * Rate limit errors report themselves in the error message, either as a
 * primary or a secondary rate limit; there is no dedicated error code to check.
 */
function isRateLimitError(error: unknown): boolean {
  return error instanceof Error && /rate limit/i.test(error.message);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function queryWithRetry<T>(
  query: GraphqlQuery,
  document: string,
  parameters: Record<string, unknown>,
  log: (message: string) => void,
): Promise<T> {
  let attempt = 1;
  for (;;) {
    try {
      return await query<T>(document, parameters);
    } catch (error) {
      if (!isRateLimitError(error) || attempt === MAX_ATTEMPTS) {
        throw error;
      }
      const delayMs = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      log(
        `GitHub rate limit reached. Waiting ${delayMs / 1000} seconds before retry ` +
          `${attempt + 1} of ${MAX_ATTEMPTS}.`,
      );
      await sleep(delayMs);
      attempt += 1;
    }
  }
}

interface SearchIssuesResponse {
  search: {
    issueCount: number;
    nodes: ReadonlyArray<unknown>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
}

function validateIssue(node: unknown, repo: string): RawIssue {
  const result = rawIssueSchema.safeParse(node);
  if (!result.success) {
    throw new Error(
      `GitHub returned an issue in ${repo} that SignalKiln could not parse: ${result.error.message}. ` +
        "Please report this as a SignalKiln bug.",
    );
  }
  return result.data;
}

/**
 * Fetches all issues closed between since and until (inclusive), one month at a
 * time to stay under the search result cap. Logs progress per month.
 */
export async function fetchClosedIssues(
  query: GraphqlQuery,
  repo: string,
  since: string,
  until: string,
  log: (message: string) => void = () => {},
): Promise<RawIssue[]> {
  const issues: RawIssue[] = [];
  const windows = splitWindowByMonth(since, until);
  for (const window of windows) {
    log(`Fetching closed issues for ${repo} from ${window.since} to ${window.until}.`);
    let after: string | null = null;
    let foundInWindow = 0;
    let issueCount: number | null = null;
    do {
      // The annotation breaks a circular inference: the parameters object
      // references `after`, whose type would otherwise flow back from response.
      const response: SearchIssuesResponse = await queryWithRetry<SearchIssuesResponse>(
        query,
        SEARCH_CLOSED_ISSUES_DOCUMENT,
        { searchQuery: searchQueryFor(repo, window), after },
        log,
      );
      issueCount = response.search.issueCount;
      for (const node of response.search.nodes) {
        issues.push(validateIssue(node, repo));
        foundInWindow += 1;
      }
      after = response.search.pageInfo.hasNextPage ? response.search.pageInfo.endCursor : null;
    } while (after !== null);
    if (issueCount !== null && issueCount >= SEARCH_RESULT_CAP) {
      log(
        `Warning: ${repo} has ${issueCount} closed issues between ${window.since} and ` +
          `${window.until}, which reaches the GitHub search cap of ${SEARCH_RESULT_CAP}. ` +
          "Some issues in this month may be missing from the export.",
      );
    }
    log(`Found ${foundInWindow} closed issues in ${window.since} to ${window.until}.`);
  }
  return issues;
}

const ISSUE_COMMENTS_QUERY = `
  query IssueComments($owner: String!, $name: String!, $number: Int!, $after: String) {
    repository(owner: $owner, name: $name) {
      issue(number: $number) {
        comments(first: 100, after: $after) {
          nodes {
            body
            authorAssociation
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    }
  }
`;

interface IssueCommentsResponse {
  repository: {
    issue: {
      comments: {
        nodes: ReadonlyArray<unknown>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } | null;
  } | null;
}

function validateComment(node: unknown, repo: string, issueNumber: number): RawComment {
  const result = rawCommentSchema.safeParse(node);
  if (!result.success) {
    throw new Error(
      `GitHub returned a comment on ${repo}#${issueNumber} that SignalKiln could not parse: ` +
        `${result.error.message}. Please report this as a SignalKiln bug.`,
    );
  }
  return result.data;
}

/**
 * Fetches all comments of one issue, oldest first as GitHub returns them. The
 * bodies are untrusted contributor text and are only matched against a
 * duplicate-reference pattern later. Log output is limited to rate limit
 * retries, so a long export does not become noisy.
 */
export async function fetchIssueComments(
  query: GraphqlQuery,
  repo: string,
  issueNumber: number,
  log: (message: string) => void = () => {},
): Promise<RawComment[]> {
  const separatorIndex = repo.indexOf("/");
  const owner = repo.slice(0, separatorIndex);
  const name = repo.slice(separatorIndex + 1);
  if (separatorIndex === -1 || owner === "" || name === "" || name.includes("/")) {
    throw new Error(`--repo must look like OWNER/NAME, for example pypa/pip. Got "${repo}".`);
  }
  const comments: RawComment[] = [];
  let after: string | null = null;
  do {
    const response: IssueCommentsResponse = await queryWithRetry<IssueCommentsResponse>(
      query,
      ISSUE_COMMENTS_QUERY,
      { owner, name, number: issueNumber, after },
      log,
    );
    const issue = response.repository?.issue;
    if (issue === null || issue === undefined) {
      throw new Error(
        `GitHub returned no issue ${issueNumber} in ${repo}, so its comments could not be fetched.`,
      );
    }
    for (const node of issue.comments.nodes) {
      comments.push(validateComment(node, repo, issueNumber));
    }
    after = issue.comments.pageInfo.hasNextPage ? issue.comments.pageInfo.endCursor : null;
  } while (after !== null);
  return comments;
}
