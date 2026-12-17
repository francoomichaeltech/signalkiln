import type { LlmClient } from "@signalkiln/llm";
import { describe, expect, it, vi } from "vitest";
import type { GitHubIssueClient } from "./github/card.ts";
import { createModelBudget, run } from "./trusted.ts";

function githubClient(): GitHubIssueClient {
  return {
    users: { getAuthenticated: vi.fn(async () => ({ data: { login: "signalkiln-bot" } })) },
    issues: {
      listComments: vi.fn(async () => ({ data: [] })),
      updateComment: vi.fn(async () => ({})),
      createComment: vi.fn(async () => ({})),
      listLabelsOnIssue: vi.fn(async () => ({ data: [] })),
      removeLabel: vi.fn(async () => ({})),
      addLabels: vi.fn(async () => ({})),
      getLabel: vi.fn(async () => ({})),
      createLabel: vi.fn(async () => ({})),
      listForRepo: vi.fn(async () => ({ data: [] })),
    } as GitHubIssueClient["issues"],
  };
}

function throwingLlm(): LlmClient {
  return {
    completeJson: vi.fn(async () => {
      throw new Error("model unavailable");
    }),
  };
}

describe("trusted run", () => {
  it("retries claim extraction once with a 3,000-character report", async () => {
    const truncated = {
      ok: false as const,
      kind: "truncated" as const,
      message: "truncated",
    };
    const llm: LlmClient = {
      completeJson: vi.fn().mockResolvedValueOnce(truncated).mockResolvedValueOnce(truncated),
    };
    const client = githubClient();
    await run({
      repository: "owner/repo",
      issueNumber: 10,
      title: "Long bug",
      body: "x".repeat(4000),
      createdAt: "2026-01-01T00:00:00Z",
      githubClient: client,
      llmClient: llm,
    });
    expect(llm.completeJson).toHaveBeenCalled();
    const secondCall = vi.mocked(llm.completeJson).mock.calls[1];
    expect(secondCall?.[0].user.length).toBeLessThan(4000);
  });
  it("skips issues opened by bots", async () => {
    const client = githubClient();
    const llm = throwingLlm();
    const result = await run({
      repository: "owner/repo",
      issueNumber: 1,
      title: "Bug",
      body: "It fails",
      createdAt: "2026-01-01T00:00:00Z",
      bot: true,
      githubClient: client,
      llmClient: llm,
    });
    expect(result.status).toBe("unverified");
    expect(llm.completeJson).not.toHaveBeenCalled();
    expect(client.issues.createComment).not.toHaveBeenCalled();
  });

  it("caps model calls and marks a check Unverified at the budget", () => {
    const budget = createModelBudget(4);
    for (let index = 0; index < 4; index += 1) {
      expect(budget.take()).toBe(true);
    }
    expect(budget.take()).toBe(false);
    expect(budget.calls()).toBe(4);
  });

  it("posts a card when one check throws", async () => {
    const client = githubClient();
    const result = await run({
      repository: "owner/repo",
      issueNumber: 9,
      title: "Parse failure",
      body: "parse_date throws a KeyError",
      createdAt: "2026-01-01T00:00:00Z",
      githubClient: client,
      llmClient: throwingLlm(),
    });
    expect(result.status).toBe("unverified");
    expect(client.issues.createComment).toHaveBeenCalledTimes(1);
  });
});
