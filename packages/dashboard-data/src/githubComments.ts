import { z } from "zod";
import type { CommentSummary } from "./snapshot.ts";

// Lists issue and pull request comments of a public repository through the
// GitHub REST API. Both issues and pull requests are issue comments, so one
// endpoint covers both. A token is optional and only ever travels in the
// Authorization header, never in output or error messages.

export const MAX_COMMENT_PAGES = 30;

export interface RestFetchResponse {
  readonly status: number;
  json(): Promise<unknown>;
}

export type RestFetch = (
  url: string,
  init: { readonly headers: Record<string, string> },
) => Promise<RestFetchResponse>;

export interface ListCommentsInput {
  readonly owner: string;
  readonly repo: string;
  /** A GitHub token, or the empty string for unauthenticated access. */
  readonly token: string;
  readonly fetchImpl: RestFetch;
}

const restCommentSchema = z.object({
  id: z.number().int(),
  body: z.string().nullable().optional(),
  user: z.object({ login: z.string().nullable() }).nullish(),
  updated_at: z.string(),
});

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function commentsUrl(owner: string, repo: string, page: number): string {
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/comments?per_page=100&page=${page}`;
}

/**
 * Fetches every comment of every issue and pull request in the repository,
 * newest pagination until a short page. Fails with what failed and what to do
 * next; the token never appears in any message.
 */
export async function listRepositoryComments(
  input: ListCommentsInput,
): Promise<ReadonlyArray<CommentSummary>> {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };
  if (input.token !== "") {
    headers.authorization = `Bearer ${input.token}`;
  }
  const comments: CommentSummary[] = [];
  for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
    let response: RestFetchResponse;
    try {
      response = await input.fetchImpl(commentsUrl(input.owner, input.repo, page), { headers });
    } catch (error) {
      throw new Error(
        `Could not reach api.github.com while listing comments for ${input.owner}/${input.repo}: ${messageOf(error)}. Check the network connection and try again.`,
      );
    }
    if (response.status === 403 || response.status === 429) {
      throw new Error(
        `GitHub refused to list comments for ${input.owner}/${input.repo} (HTTP ${response.status}). The rate limit is likely exhausted; set GITHUB_TOKEN to a valid token and try again.`,
      );
    }
    if (response.status === 404) {
      throw new Error(
        `GitHub reported no repository ${input.owner}/${input.repo} (HTTP 404). Check OWNER/NAME and try again.`,
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `Listing comments for ${input.owner}/${input.repo} failed with HTTP ${response.status}. Check the repository name and try again.`,
      );
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      throw new Error(
        `GitHub returned a comment list that is not JSON for ${input.owner}/${input.repo}: ${messageOf(error)}. Please report this as a dashboard-data bug.`,
      );
    }
    const parsed = z.array(restCommentSchema).safeParse(body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues.at(0);
      throw new Error(
        `GitHub returned comments in an unexpected shape for ${input.owner}/${input.repo}: ${firstIssue?.path.join(".") ?? ""} ${firstIssue?.message ?? "schema mismatch"}. Please report this as a dashboard-data bug.`,
      );
    }
    for (const comment of parsed.data) {
      comments.push({
        id: comment.id,
        body: comment.body ?? null,
        author: comment.user?.login ?? null,
        updatedAt: comment.updated_at,
      });
    }
    if (parsed.data.length < 100) {
      return comments;
    }
  }
  throw new Error(
    `${input.owner}/${input.repo} has more than ${MAX_COMMENT_PAGES * 100} comments; the snapshot reads only the first ${MAX_COMMENT_PAGES * 100}. Report this limit before snapshotting the repository.`,
  );
}
