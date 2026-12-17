import { isManagedLabel } from "@signalkiln/core/card";

export const EVIDENCE_CARD_MARKER = "<!-- signalkiln:evidence-card v1 -->";

interface CommentRecord {
  readonly id: number;
  readonly body?: string | null | undefined;
  readonly user?: { readonly login?: string | null | undefined } | null | undefined;
}

export interface GitHubIssueClient {
  readonly users: {
    getAuthenticated(): Promise<{ readonly data: { readonly login: string } }>;
  };
  readonly issues: {
    listComments(params: {
      readonly owner: string;
      readonly repo: string;
      readonly issue_number: number;
      readonly per_page: number;
      readonly page: number;
    }): Promise<{ readonly data: ReadonlyArray<CommentRecord> }>;
    updateComment(params: {
      readonly owner: string;
      readonly repo: string;
      readonly comment_id: number;
      readonly body: string;
    }): Promise<unknown>;
    createComment(params: {
      readonly owner: string;
      readonly repo: string;
      readonly issue_number: number;
      readonly body: string;
    }): Promise<unknown>;
    listLabelsOnIssue(params: {
      readonly owner: string;
      readonly repo: string;
      readonly issue_number: number;
    }): Promise<{ readonly data: ReadonlyArray<{ readonly name: string } | string> }>;
    removeLabel(params: {
      readonly owner: string;
      readonly repo: string;
      readonly issue_number: number;
      readonly name: string;
    }): Promise<unknown>;
    addLabels(params: {
      readonly owner: string;
      readonly repo: string;
      readonly issue_number: number;
      readonly labels: ReadonlyArray<string>;
    }): Promise<unknown>;
    getLabel(params: {
      readonly owner: string;
      readonly repo: string;
      readonly name: string;
    }): Promise<unknown>;
    createLabel(params: {
      readonly owner: string;
      readonly repo: string;
      readonly name: string;
      readonly color: string;
      readonly description: string;
    }): Promise<unknown>;
  };
}

export interface UpsertCardInput {
  readonly owner: string;
  readonly repo: string;
  readonly issueNumber: number;
  readonly markdown: string;
}

/** Posts the Evidence Card once, or updates the token-owned existing card. */
export async function upsertCard(client: GitHubIssueClient, input: UpsertCardInput): Promise<void> {
  const identity = await client.users.getAuthenticated();
  const login = identity.data.login;
  for (let page = 1; ; page += 1) {
    const response = await client.issues.listComments({
      owner: input.owner,
      repo: input.repo,
      issue_number: input.issueNumber,
      per_page: 100,
      page,
    });
    const existing = response.data.find(
      (comment) =>
        comment.user?.login === login &&
        typeof comment.body === "string" &&
        comment.body.startsWith(EVIDENCE_CARD_MARKER),
    );
    if (existing !== undefined) {
      await client.issues.updateComment({
        owner: input.owner,
        repo: input.repo,
        comment_id: existing.id,
        body: input.markdown,
      });
      return;
    }
    if (response.data.length < 100) {
      break;
    }
  }
  await client.issues.createComment({
    owner: input.owner,
    repo: input.repo,
    issue_number: input.issueNumber,
    body: input.markdown,
  });
}

export interface SyncLabelsInput {
  readonly owner: string;
  readonly repo: string;
  readonly issueNumber: number;
  readonly labels: ReadonlyArray<string>;
}

function labelName(label: { readonly name: string } | string): string {
  return typeof label === "string" ? label : label.name;
}

/** Adds card labels and removes stale managed labels without touching maintainer labels. */
export async function syncLabels(client: GitHubIssueClient, input: SyncLabelsInput): Promise<void> {
  const desired = new Set(input.labels);
  const response = await client.issues.listLabelsOnIssue({
    owner: input.owner,
    repo: input.repo,
    issue_number: input.issueNumber,
  });

  for (const label of response.data) {
    const name = labelName(label);
    if (isManagedLabel(name) && !desired.has(name)) {
      await client.issues.removeLabel({
        owner: input.owner,
        repo: input.repo,
        issue_number: input.issueNumber,
        name,
      });
    }
  }

  const missing: string[] = [];
  for (const label of desired) {
    if (!response.data.some((existing) => labelName(existing) === label)) {
      missing.push(label);
    }
  }
  for (const label of missing) {
    try {
      await client.issues.getLabel({ owner: input.owner, repo: input.repo, name: label });
    } catch {
      await client.issues.createLabel({
        owner: input.owner,
        repo: input.repo,
        name: label,
        color: "ededed",
        description: "Managed by SignalKiln evidence checks",
      });
    }
  }
  if (missing.length > 0) {
    await client.issues.addLabels({
      owner: input.owner,
      repo: input.repo,
      issue_number: input.issueNumber,
      labels: missing,
    });
  }
}
