import { describe, expect, it } from "vitest";
import {
  listRepositoryComments,
  type RestFetch,
  type RestFetchResponse,
} from "./githubComments.ts";

function jsonResponse(status: number, body: unknown): RestFetchResponse {
  return { status, json: async () => body };
}

function rawComment(id: number, body: string, login: string) {
  return { id, body, user: { login }, updated_at: "2026-12-18T09:00:00Z" };
}

describe("listRepositoryComments", () => {
  it("paginates until a short page and sends the token only in the header", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      rawComment(index + 1, `comment ${index + 1}`, "github-actions[bot]"),
    );
    const secondPage = [rawComment(101, "last", "maintainer")];
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl: RestFetch = async (url, init) => {
      calls.push({ url, headers: init.headers });
      return jsonResponse(
        200,
        new URL(url).searchParams.get("page") === "1" ? firstPage : secondPage,
      );
    };

    const comments = await listRepositoryComments({
      owner: "owner",
      repo: "name",
      token: "secret-token",
      fetchImpl,
    });

    expect(comments).toHaveLength(101);
    expect(comments[100]).toEqual({
      id: 101,
      body: "last",
      author: "maintainer",
      updatedAt: "2026-12-18T09:00:00Z",
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(
      "https://api.github.com/repos/owner/name/issues/comments?per_page=100&page=1",
    );
    expect(calls[0]?.headers.authorization).toBe("Bearer secret-token");
  });

  it("works unauthenticated when no token is set", async () => {
    let seenHeaders: Record<string, string> = {};
    const fetchImpl: RestFetch = async (_url, init) => {
      seenHeaders = init.headers;
      return jsonResponse(200, []);
    };
    const comments = await listRepositoryComments({
      owner: "owner",
      repo: "name",
      token: "",
      fetchImpl,
    });
    expect(comments).toEqual([]);
    expect(seenHeaders.authorization).toBeUndefined();
  });

  it("names the failure and never leaks the token in error messages", async () => {
    const fetchImpl: RestFetch = async () => jsonResponse(403, {});
    await expect(
      listRepositoryComments({ owner: "owner", repo: "name", token: "secret-token", fetchImpl }),
    ).rejects.toThrow(/rate limit.*GITHUB_TOKEN/);

    try {
      await listRepositoryComments({
        owner: "owner",
        repo: "name",
        token: "secret-token",
        fetchImpl,
      });
      expect.unreachable("expected a failure");
    } catch (error) {
      expect(error instanceof Error ? error.message : String(error)).not.toContain("secret-token");
    }

    await expect(
      listRepositoryComments({
        owner: "owner",
        repo: "missing",
        token: "",
        fetchImpl: async () => jsonResponse(404, {}),
      }),
    ).rejects.toThrow(/no repository owner\/missing/);
  });
});
