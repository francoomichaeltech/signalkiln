import type { EvidenceCardRecord } from "@signalkiln/core/cardRecord";
import { cardRecordFromComment, renderCardRecordComment } from "@signalkiln/core/cardRecord";
import { describe, expect, it, vi } from "vitest";
import {
  EVIDENCE_CARD_MARKER,
  type GitHubIssueClient,
  replaceCardRow,
  replaceRecordComment,
  syncLabels,
  upsertCard,
} from "./card.ts";

function clientWithComments(
  comments: ReadonlyArray<{
    readonly id: number;
    readonly body?: string | null;
    readonly user?: { readonly login?: string | null } | null;
  }>,
): GitHubIssueClient {
  return {
    users: { getAuthenticated: vi.fn(async () => ({ data: { login: "signalkiln-bot" } })) },
    issues: {
      listComments: vi.fn(async () => ({ data: comments })),
      updateComment: vi.fn(async () => ({})),
      createComment: vi.fn(async () => ({})),
      listLabelsOnIssue: vi.fn(async () => ({ data: [] })),
      removeLabel: vi.fn(async () => ({})),
      addLabels: vi.fn(async () => ({})),
      getLabel: vi.fn(async () => ({})),
      createLabel: vi.fn(async () => ({})),
    },
  };
}

describe("upsertCard", () => {
  it("falls back to github-actions[bot] after /user 403 and edits without duplicating", async () => {
    const client = clientWithComments([
      {
        id: 12,
        body: `${EVIDENCE_CARD_MARKER}\nold`,
        user: { login: "github-actions[bot]" },
      },
    ]);
    client.users.getAuthenticated = vi.fn(async () => {
      const error = new Error("Resource not accessible by integration");
      Object.assign(error, { status: 403 });
      throw error;
    });
    await upsertCard(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      markdown: `${EVIDENCE_CARD_MARKER}\nnew`,
    });
    expect(client.issues.updateComment).toHaveBeenCalledWith(
      expect.objectContaining({ comment_id: 12, body: `${EVIDENCE_CARD_MARKER}\nnew` }),
    );
    expect(client.issues.createComment).not.toHaveBeenCalled();
  });

  it("uses bot-login instead of calling /user", async () => {
    const client = clientWithComments([
      { id: 13, body: `${EVIDENCE_CARD_MARKER}\nold`, user: { login: "custom-bot" } },
    ]);
    await upsertCard(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      markdown: `${EVIDENCE_CARD_MARKER}\nnew`,
      botLogin: "custom-bot",
    });
    expect(client.users.getAuthenticated).not.toHaveBeenCalled();
    expect(client.issues.updateComment).toHaveBeenCalledWith(
      expect.objectContaining({ comment_id: 13 }),
    );
  });

  it("edits an existing card owned by the token identity", async () => {
    const client = clientWithComments([
      { id: 10, body: `${EVIDENCE_CARD_MARKER}\nold`, user: { login: "signalkiln-bot" } },
    ]);
    await upsertCard(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      markdown: `${EVIDENCE_CARD_MARKER}\nnew`,
    });
    expect(client.issues.updateComment).toHaveBeenCalledWith(
      expect.objectContaining({ comment_id: 10, body: `${EVIDENCE_CARD_MARKER}\nnew` }),
    );
    expect(client.issues.createComment).not.toHaveBeenCalled();
  });

  it("creates exactly one card when none exists", async () => {
    const client = clientWithComments([]);
    await upsertCard(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      markdown: `${EVIDENCE_CARD_MARKER}\ncard`,
    });
    expect(client.issues.createComment).toHaveBeenCalledTimes(1);
  });

  it("ignores a lookalike comment from another author", async () => {
    const client = clientWithComments([
      { id: 11, body: `${EVIDENCE_CARD_MARKER}\nother`, user: { login: "maintainer" } },
    ]);
    await upsertCard(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      markdown: `${EVIDENCE_CARD_MARKER}\ncard`,
    });
    expect(client.issues.updateComment).not.toHaveBeenCalled();
    expect(client.issues.createComment).toHaveBeenCalledTimes(1);
  });

  it("names the failed API call and issues write permission", async () => {
    const client = clientWithComments([]);
    client.issues.createComment = vi.fn(async () => {
      throw new Error("403 Forbidden");
    });
    await expect(
      upsertCard(client, {
        owner: "owner",
        repo: "repo",
        issueNumber: 7,
        markdown: `${EVIDENCE_CARD_MARKER}\ncard`,
        botLogin: "github-actions[bot]",
      }),
    ).rejects.toThrow(/POST .*issues.*comments.*issues: write/);
  });
});

describe("replaceCardRow", () => {
  function recordWith(status: "unverified" | "verified", updatedAt: string): EvidenceCardRecord {
    return {
      version: 1,
      repository: "owner/repo",
      number: 7,
      kind: "issue",
      title: "Bug",
      url: "https://github.com/owner/repo/issues/7",
      updatedAt,
      checks: [
        {
          id: "reproduction",
          status,
          evidence: [{ text: `reproduction ${status}`, quote: null, link: null }],
          servedModel: null,
          costUsd: null,
        },
      ],
      summary: "",
      labels: [],
      truncated: false,
    };
  }

  it("replaces the reproduction row and the record comment together", async () => {
    const oldRecord = recordWith("unverified", "2026-12-18T10:00:00Z");
    const newRecord = recordWith("verified", "2026-12-18T12:00:00Z");
    const body = [
      EVIDENCE_CARD_MARKER,
      "",
      "| Check | Status | Evidence | Model | Cost |",
      "| ----- | ------ | -------- | ----- | ---- |",
      "| Reproduction | Unverified | pending | no model | $0 |",
      "",
      "**Summary:** Nothing could be verified from this report; more evidence is needed.",
      "",
      "SignalKiln reports evidence only. It never closes, approves or merges anything.",
      renderCardRecordComment(oldRecord),
      "",
    ].join("\n");
    const client = clientWithComments([{ id: 21, body, user: { login: "signalkiln-bot" } }]);

    await replaceCardRow(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      markdown: `${EVIDENCE_CARD_MARKER}\nfallback`,
      rowTitle: "Reproduction",
      row: "| Reproduction | Verified | reproduces on reported tag | no model | $0 |",
      cardRecord: newRecord,
    });

    const updated = vi.mocked(client.issues.updateComment).mock.calls[0]?.[0];
    expect(updated?.body).toContain("| Reproduction | Verified | reproduces on reported tag");
    expect(updated?.body).not.toContain("| Reproduction | Unverified |");
    const parsed = cardRecordFromComment(updated?.body ?? "");
    expect(parsed).toEqual({ ok: true, record: newRecord });
  });

  it("appends the record comment when the body has none", () => {
    const record = recordWith("verified", "2026-12-18T12:00:00Z");
    const updated = replaceRecordComment(
      `${EVIDENCE_CARD_MARKER}\nSignalKiln reports evidence only. It never closes, approves or merges anything.\n`,
      record,
    );
    expect(cardRecordFromComment(updated)).toEqual({ ok: true, record });
  });
});

describe("syncLabels", () => {
  it("removes stale managed labels and keeps foreign labels", async () => {
    const client = clientWithComments([]);
    client.issues.listLabelsOnIssue = vi.fn(async () => ({
      data: [{ name: "needs-evidence" }, { name: "bug" }, { name: "likely-fixed:v1" }],
    }));
    await syncLabels(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      labels: ["duplicate-candidate"],
    });
    expect(client.issues.removeLabel).toHaveBeenCalledWith(
      expect.objectContaining({ name: "needs-evidence" }),
    );
    expect(client.issues.removeLabel).toHaveBeenCalledWith(
      expect.objectContaining({ name: "likely-fixed:v1" }),
    );
    expect(client.issues.removeLabel).not.toHaveBeenCalledWith(
      expect.objectContaining({ name: "bug" }),
    );
  });

  it("creates a missing managed label with neutral metadata", async () => {
    const client = clientWithComments([]);
    client.issues.listLabelsOnIssue = vi.fn(async () => ({ data: [] }));
    client.issues.getLabel = vi.fn(async () => {
      throw new Error("missing");
    });
    await syncLabels(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      labels: ["claims-unverified"],
    });
    expect(client.issues.createLabel).toHaveBeenCalledWith(
      expect.objectContaining({ name: "claims-unverified", color: "ededed" }),
    );
  });
});
