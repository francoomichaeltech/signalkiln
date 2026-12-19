import { isManagedLabel } from "@signalkiln/core/card";
import { renderLabelsLine } from "@signalkiln/core/cardMarkdown";
import { type EvidenceCardRecord, renderCardRecordComment } from "@signalkiln/core/cardRecord";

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
  readonly botLogin?: string | undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  if ("status" in error && typeof error.status === "number") {
    return error.status;
  }
  if ("response" in error && typeof error.response === "object" && error.response !== null) {
    const response = error.response as { readonly status?: unknown };
    return typeof response.status === "number" ? response.status : null;
  }
  return null;
}

function isIntegrationForbidden(error: unknown): boolean {
  return (
    statusOf(error) === 403 || messageOf(error).includes("Resource not accessible by integration")
  );
}

async function commentAuthorIdentity(
  client: GitHubIssueClient,
  botLogin: string | undefined,
): Promise<string> {
  if (botLogin !== undefined && botLogin.trim() !== "") {
    return botLogin.trim();
  }
  try {
    const identity = await client.users.getAuthenticated();
    return identity.data.login;
  } catch (error) {
    if (isIntegrationForbidden(error)) {
      return "github-actions[bot]";
    }
    throw new Error(
      `GitHub API call GET /user failed: ${messageOf(error)}. This call needs the token to read the authenticated user; configure bot-login or grant read access.`,
    );
  }
}

/** Posts the Evidence Card once, or updates the token-owned existing card. */
export async function upsertCard(client: GitHubIssueClient, input: UpsertCardInput): Promise<void> {
  const login = await commentAuthorIdentity(client, input.botLogin);
  for (let page = 1; ; page += 1) {
    let response: Awaited<ReturnType<GitHubIssueClient["issues"]["listComments"]>>;
    try {
      response = await client.issues.listComments({
        owner: input.owner,
        repo: input.repo,
        issue_number: input.issueNumber,
        per_page: 100,
        page,
      });
    } catch (error) {
      throw new Error(
        `GitHub API call GET /repos/${input.owner}/${input.repo}/issues/${input.issueNumber}/comments failed: ${messageOf(error)}. It needs issues: read.`,
      );
    }
    const existing = response.data.find(
      (comment) =>
        comment.user?.login === login &&
        typeof comment.body === "string" &&
        comment.body.startsWith(EVIDENCE_CARD_MARKER),
    );
    if (existing !== undefined) {
      try {
        await client.issues.updateComment({
          owner: input.owner,
          repo: input.repo,
          comment_id: existing.id,
          body: input.markdown,
        });
      } catch (error) {
        throw new Error(
          `GitHub API call PATCH /repos/${input.owner}/${input.repo}/issues/comments/${existing.id} failed: ${messageOf(error)}. It needs issues: write.`,
        );
      }
      return;
    }
    if (response.data.length < 100) {
      break;
    }
  }

  try {
    await client.issues.createComment({
      owner: input.owner,
      repo: input.repo,
      issue_number: input.issueNumber,
      body: input.markdown,
    });
  } catch (error) {
    throw new Error(
      `GitHub API call POST /repos/${input.owner}/${input.repo}/issues/${input.issueNumber}/comments failed: ${messageOf(error)}. It needs issues: write.`,
    );
  }
}

export interface FoundCardComment {
  readonly id: number;
  readonly body: string;
}

/** Returns the token-owned Evidence Card comment, or null when there is none. */
export async function findCardComment(
  client: GitHubIssueClient,
  input: {
    readonly owner: string;
    readonly repo: string;
    readonly issueNumber: number;
    readonly botLogin?: string | undefined;
  },
): Promise<FoundCardComment | null> {
  const identity = await commentAuthorIdentity(client, input.botLogin);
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
        comment.user?.login === identity &&
        typeof comment.body === "string" &&
        comment.body.startsWith(EVIDENCE_CARD_MARKER),
    );
    if (existing !== undefined && typeof existing.body === "string") {
      return { id: existing.id, body: existing.body };
    }
    if (response.data.length < 100) break;
  }
  return null;
}

export async function replaceCardRow(
  client: GitHubIssueClient,
  input: UpsertCardInput & {
    readonly rowTitle: "Reproduction" | "Integrity";
    readonly row: string;
    /** When present, the card record comment is replaced or appended too. */
    readonly cardRecord?: EvidenceCardRecord | undefined;
  },
): Promise<void> {
  const existing = await findCardComment(client, input);
  if (existing === null) {
    await upsertCard(client, input);
    return;
  }
  const body = existing.body;
  const rowPattern = new RegExp(`\\| ${input.rowTitle} \\|[^\\n]*`);
  let updated = rowPattern.test(body)
    ? body.replace(rowPattern, input.row.trim())
    : body.replace(
        /\nSignalKiln reports evidence only/,
        `\n${input.row}\n\nSignalKiln reports evidence only`,
      );
  if (input.cardRecord !== undefined) {
    updated = replaceLabelsLine(updated, input.cardRecord.labels);
    updated = replaceRecordComment(updated, input.cardRecord);
  }
  await client.issues.updateComment({
    owner: input.owner,
    repo: input.repo,
    comment_id: existing.id,
    body: updated,
  });
}

/**
 * Rewrites the visible Labels line of a card body to the labels decided for
 * the final check results, inserting it before the footer when the body has
 * none. Pure.
 */
export function replaceLabelsLine(body: string, labels: ReadonlyArray<string>): string {
  const line = renderLabelsLine(labels);
  const pattern = /^\*\*Labels:\*\*[^\n]*/m;
  if (pattern.test(body)) {
    return body.replace(pattern, () => line);
  }
  const footer = /\nSignalKiln reports evidence only/;
  if (footer.test(body)) {
    return body.replace(footer, () => `\n${line}\n\nSignalKiln reports evidence only`);
  }
  return `${body.replace(/\n*$/, "")}\n${line}\n`;
}

/**
 * Swaps the card record comment inside a card body for the new record,
 * appending it when the body has none. Pure.
 */
export function replaceRecordComment(body: string, record: EvidenceCardRecord): string {
  const comment = renderCardRecordComment(record);
  const pattern = /<!-- signalkiln:card-json v1 [A-Za-z0-9+/=]* -->/;
  if (pattern.test(body)) {
    return body.replace(pattern, comment);
  }
  return `${body.replace(/\n*$/, "")}\n${comment}\n`;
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
  let response: Awaited<ReturnType<GitHubIssueClient["issues"]["listLabelsOnIssue"]>>;
  try {
    response = await client.issues.listLabelsOnIssue({
      owner: input.owner,
      repo: input.repo,
      issue_number: input.issueNumber,
    });
  } catch (error) {
    throw new Error(
      `GitHub API call GET /repos/${input.owner}/${input.repo}/issues/${input.issueNumber}/labels failed: ${messageOf(error)}. It needs issues: read.`,
    );
  }

  for (const label of response.data) {
    const name = labelName(label);
    if (isManagedLabel(name) && !desired.has(name)) {
      try {
        await client.issues.removeLabel({
          owner: input.owner,
          repo: input.repo,
          issue_number: input.issueNumber,
          name,
        });
      } catch (error) {
        throw new Error(
          `GitHub API call DELETE /repos/${input.owner}/${input.repo}/issues/${input.issueNumber}/labels/${encodeURIComponent(name)} failed: ${messageOf(error)}. It needs issues: write.`,
        );
      }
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
    } catch (error) {
      const detail = messageOf(error).toLowerCase();
      if (statusOf(error) !== 404 && !detail.includes("not found") && !detail.includes("missing")) {
        throw new Error(
          `GitHub API call GET /repos/${input.owner}/${input.repo}/labels/${encodeURIComponent(label)} failed: ${messageOf(error)}. It needs issues: read.`,
        );
      }
      try {
        await client.issues.createLabel({
          owner: input.owner,
          repo: input.repo,
          name: label,
          color: "ededed",
          description: "Managed by SignalKiln evidence checks",
        });
      } catch (createError) {
        throw new Error(
          `GitHub API call POST /repos/${input.owner}/${input.repo}/labels failed: ${messageOf(createError)}. It needs issues: write.`,
        );
      }
    }
  }
  if (missing.length > 0) {
    try {
      await client.issues.addLabels({
        owner: input.owner,
        repo: input.repo,
        issue_number: input.issueNumber,
        labels: missing,
      });
    } catch (error) {
      throw new Error(
        `GitHub API call POST /repos/${input.owner}/${input.repo}/issues/${input.issueNumber}/labels failed: ${messageOf(error)}. It needs issues: write.`,
      );
    }
  }
}
