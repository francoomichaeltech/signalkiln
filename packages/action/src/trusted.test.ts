import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ClaimsCheckInput, DuplicateCheckInput, FixedCheckInput } from "@signalkiln/core/card";
import { buildEvidenceCard } from "@signalkiln/core/card";
import type { EvidenceCardRecord } from "@signalkiln/core/cardRecord";
import {
  buildEvidenceCardRecord,
  cardRecordFromComment,
  renderCardComment,
} from "@signalkiln/core/cardRecord";
import type { Claim } from "@signalkiln/core/claims";
import { compactReport } from "@signalkiln/core/claims";
import type { LlmClient } from "@signalkiln/llm";
import { describe, expect, it, vi } from "vitest";
import { type GitHubIssueClient, replaceCardRow } from "./github/card.ts";
import type { ReproLaneResult, ReproPlan } from "./modes.ts";
import { createReproScriptRequest, REPRO_SCRIPT_MAX_TOKENS } from "./reproRequest.ts";
import {
  createModelBudget,
  formatFinalizeReproRow,
  isPythonProject,
  reproFinalRecord,
  resolveTrustedReportedTag,
  run,
  setReproPlannedOutput,
} from "./trusted.ts";

function reproPlan(overrides: Partial<ReproPlan> = {}): ReproPlan {
  return {
    issueNumber: 4,
    reportedTag: "26.10.1",
    headSha: "7d21b9b1234567890abcdef1234567890abcdef12",
    script: "print('BUG_PRESENT')",
    rationale: "",
    attemptsUsed: 3,
    servedModel: "deepseek-v4p1-flash-1214-ultrafast",
    costUsd: 0.0031,
    ...overrides,
  };
}

function reproResult(overrides: Partial<ReproLaneResult> = {}): ReproLaneResult {
  return {
    issueNumber: 4,
    headSha: "7d21b9b1234567890abcdef1234567890abcdef12",
    reportedTag: "26.10.1",
    reported: { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 1 },
    head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
    status: "verified",
    reason: "reproduces on reported tag, not on HEAD",
    label: "verified-repro",
    ...overrides,
  };
}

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
    completeText: vi.fn(async () => {
      throw new Error("model unavailable");
    }),
  };
}

describe("trusted run", () => {
  it("keeps the script model and cost from the plan in the finalized row", () => {
    const row = formatFinalizeReproRow(
      {
        issueNumber: 4,
        reportedTag: "26.10.1",
        headSha: "7d21b9b",
        script: "print('BUG_PRESENT')",
        rationale: "",
        attemptsUsed: 3,
        servedModel: "deepseek-v4p1-flash-1214-ultrafast",
        costUsd: 0.0031,
      },
      {
        issueNumber: 4,
        headSha: "7d21b9b",
        reportedTag: "26.10.1",
        reported: { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        status: "verified",
        reason: "reproduces on 26.10.1, not on HEAD",
        label: "verified-repro",
      },
    );

    expect(row).toContain("| `deepseek-v4p1-flash-1214-ultrafast` | $0.0031 |");
    expect(row).toContain("script accepted on attempt 3 of 3");
  });

  it("keeps the reported input note in the finalized row", () => {
    const row = formatFinalizeReproRow(
      {
        issueNumber: 4,
        reportedTag: "26.10.1",
        headSha: "7d21b9b",
        script: "print('BUG_PRESENT')",
        rationale: "",
        attemptsUsed: 1,
        servedModel: "deepseek-v4p1-flash-1214-ultrafast",
        costUsd: 0.0031,
        reportedInputNote:
          "the reported code block is 5123 characters, over the 4000 character cap, so embedding it verbatim was not required",
      },
      {
        issueNumber: 4,
        headSha: "7d21b9b",
        reportedTag: "26.10.1",
        reported: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        status: "unverified",
        reason: "does not reproduce on reported tag",
        label: null,
      },
    );

    expect(row).toContain("does not reproduce on reported tag");
    expect(row).toContain("over the 4000 character cap");
  });

  it("builds a fresh record when the card comment has no readable record", () => {
    const record = reproFinalRecord({
      previous: null,
      repository: "owner/name",
      issueNumber: 4,
      title: "Reformat produces a line too long",
      url: "https://github.com/owner/name/issues/4",
      updatedAt: "2026-12-18T12:00:00Z",
      plan: reproPlan(),
      result: reproResult(),
    });

    expect(record.version).toBe(1);
    expect(record.kind).toBe("issue");
    expect(record.checks).toHaveLength(1);
    expect(record.checks[0]).toMatchObject({
      id: "reproduction",
      status: "verified",
      servedModel: "deepseek-v4p1-flash-1214-ultrafast",
      costUsd: 0.0031,
      attemptsUsed: 3,
    });
    expect(record.checks[0]?.evidence[0]?.text).toContain("reproduces on reported tag");
    expect(record.labels).toEqual(["verified-repro"]);
    expect(record.truncated).toBe(false);
  });

  it("replaces only the reproduction check of a previous record", () => {
    const previous: EvidenceCardRecord = {
      version: 1,
      repository: "owner/name",
      number: 4,
      kind: "issue",
      title: "Reformat produces a line too long",
      url: "https://github.com/owner/name/issues/4",
      updatedAt: "2026-12-18T11:00:00Z",
      checks: [
        {
          id: "claims",
          status: "verified",
          evidence: [{ text: "1 claim verified", quote: null, link: null }],
          servedModel: "glm-5p3",
          costUsd: 0.01,
        },
        {
          id: "reproduction",
          status: "unverified",
          evidence: [{ text: "pending", quote: null, link: null }],
          servedModel: null,
          costUsd: null,
        },
      ],
      summary: "1 claim verified.",
      labels: ["claims-unverified"],
      truncated: false,
    };

    const record = reproFinalRecord({
      previous,
      repository: "owner/name",
      issueNumber: 4,
      title: "Reformat produces a line too long",
      url: "https://github.com/owner/name/issues/4",
      updatedAt: "2026-12-18T12:00:00Z",
      plan: reproPlan(),
      result: reproResult(),
    });

    expect(record.checks.map((check) => check.id)).toEqual(["claims", "reproduction"]);
    expect(record.checks.find((check) => check.id === "claims")).toEqual(previous.checks[0]);
    expect(record.checks.find((check) => check.id === "reproduction")?.status).toBe("verified");
    expect(record.labels).toEqual(["claims-unverified", "verified-repro"]);
    expect(record.updatedAt).toBe("2026-12-18T12:00:00Z");
  });

  it("sets repro-planned true and false outputs", () => {
    const trueValues = new Map<string, string>();
    setReproPlannedOutput((name, value) => trueValues.set(name, value), true);
    expect(trueValues.get("repro-planned")).toBe("true");
    const falseValues = new Map<string, string>();
    setReproPlannedOutput((name, value) => falseValues.set(name, value), false);
    expect(falseValues.get("repro-planned")).toBe("false");
  });
  it("uses the larger script budget and compacted claim report", () => {
    const body = [
      "A report with a long diagnostic block.",
      "```text",
      ...Array.from({ length: 300 }, (_, index) => `detail line ${index}`),
      "```",
    ].join("\n");
    const compactedReport = compactReport(body, "Reproduction request");
    const request = createReproScriptRequest(compactedReport);

    expect(REPRO_SCRIPT_MAX_TOKENS).toBeGreaterThan(2000);
    expect(request.maxTokens).toBe(REPRO_SCRIPT_MAX_TOKENS);
    expect(request.maxTokens).toBe(12_000);
    expect(request.reasoningEffort).toBe("low");
    expect(request).not.toHaveProperty("responseFormat");
    expect(request).not.toHaveProperty("jsonSchema");
    expect(request.user).toContain(compactedReport);
    expect(request.user).not.toContain(body);
  });
  it("recognizes Python projects from their project markers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "signalkiln-python-project-"));
    try {
      await promisify(execFile)("git", ["init", "--initial-branch=main"], { cwd: directory });
      expect(await isPythonProject(directory)).toBe(false);
      await writeFile(join(directory, "pyproject.toml"), "[project]\nname = 'sample'\n");
      expect(await isPythonProject(directory)).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("recognizes Python repositories from tracked source files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "signalkiln-python-source-"));
    try {
      await promisify(execFile)("git", ["init", "--initial-branch=main"], { cwd: directory });
      await writeFile(join(directory, "main.py"), "print('hello')\n");
      await promisify(execFile)("git", ["add", "main.py"], { cwd: directory });
      expect(await isPythonProject(directory)).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("resolves tag order a, b, c and d", async () => {
    const tags = [
      { name: "v0.9.0", createdAt: "2021-01-01T00:00:00Z" },
      { name: "v1.0.0", createdAt: "2022-01-01T00:00:00Z" },
      { name: "v2.0.0", createdAt: "2023-01-01T00:00:00Z" },
    ];
    const search = {
      resolveVersion: vi.fn(async (value: string) =>
        value === "v2.0.0" ? { ref: "sha", tag: "v2.0.0" } : null,
      ),
      listTagDetails: vi.fn(async () => tags),
      listTags: vi.fn(async () => tags.map((tag) => tag.name)),
      searchClaim: vi.fn(),
      verifyClaims: vi.fn(),
    };
    const versionClaim: Claim = {
      kind: "version",
      value: "v2.0.0",
      file: null,
      line: null,
      quote: "v2.0.0",
    };
    const claimResult = await resolveTrustedReportedTag(
      search,
      "No version in prose",
      "2024-01-01T00:00:00Z",
      [versionClaim],
    );
    expect(claimResult?.source).toBe("version v2.0.0 from the report's claims");

    const single = await resolveTrustedReportedTag(
      search,
      "Running v2.0.0 fails",
      "2024-01-01T00:00:00Z",
      [],
    );
    expect(single?.source).toBe("version v2.0.0 found in the report text");

    const several = await resolveTrustedReportedTag(
      search,
      "Both v1.0.0 and v2.0.0 fail",
      "2024-01-01T00:00:00Z",
      [],
    );
    expect(several?.source).toBe(
      "several versions in the report; searched from the newest, v2.0.0",
    );

    const assumed = await resolveTrustedReportedTag(
      search,
      "The formatter crashes",
      "2022-06-01T00:00:00Z",
      [],
    );
    expect(assumed?.tag).toBe("v0.9.0");
    expect(assumed?.assumed).toBe(true);
  });
  it("retries claim extraction once with a 3,000-character report", async () => {
    const truncated = {
      ok: false as const,
      kind: "truncated" as const,
      message: "truncated",
    };
    const llm: LlmClient = {
      completeJson: vi.fn().mockResolvedValueOnce(truncated).mockResolvedValueOnce(truncated),
      completeText: vi.fn(async () => ({
        ok: false as const,
        kind: "unavailable" as const,
        message: "not used in this test",
      })),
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

describe("finalize keeps the card labels, the record labels and the applied labels in step", () => {
  const headSha = "316fa27e3f5a4b1c2d3e4f5061728394a5b6c7d8";

  function labelsFromCard(body: string): string[] {
    const match = /^\*\*Labels:\*\* (.*)$/m.exec(body);
    const text = match?.[1] ?? "";
    if (text === "none") {
      return [];
    }
    return text.split(", ").map((label) => label.replace(/^`+|`+$/g, ""));
  }

  function checkJobCard(
    overrides: {
      readonly claims?: ClaimsCheckInput;
      readonly fixed?: FixedCheckInput;
      readonly duplicate?: DuplicateCheckInput;
    } = {},
  ): { readonly body: string; readonly record: EvidenceCardRecord } {
    const card = buildEvidenceCard({
      item: { number: 7, kind: "issue" },
      claims: overrides.claims ?? {
        ran: true,
        reason: null,
        ref: "23.9.1",
        claims: [
          {
            kind: "version",
            value: "23.9.1",
            status: "verified",
            reason: "Verified 23.9.1.",
            checkable: true,
            path: "23.9.1",
            line: null,
          },
        ],
        servedModel: "deepseek-v4p1-flash-1214-ultrafast",
        costUsd: 0.0016,
      },
      fixed: overrides.fixed ?? {
        ran: true,
        reason: null,
        verified: false,
        commit: null,
        releaseTag: null,
        servedModel: "deepseek-v4p1-flash-1214-ultrafast",
        costUsd: 0.0088,
      },
      duplicate: overrides.duplicate ?? {
        ran: true,
        reason: null,
        verified: false,
        duplicateOf: null,
        servedModel: "glm-5p3",
        costUsd: 0.0009,
      },
      reproduction: {
        ran: false,
        reason: "pending",
        status: "unverified",
        label: null,
        planned: true,
        attemptsUsed: 2,
        reportedTag: "23.9.1",
        headSha,
        servedModel: "deepseek-v4p1-flash-1214-ultrafast",
        costUsd: 0.0213,
      },
    });
    const record = buildEvidenceCardRecord({
      card,
      repository: "owner/name",
      title: "Black 23.9.1 reformat already clean code expression and creates a line too long",
      url: "https://github.com/owner/name/issues/7",
      updatedAt: "2026-12-18T11:00:00Z",
    });
    const body = renderCardComment(
      card,
      { repoUrl: "https://github.com/owner/name", ref: "23.9.1" },
      record,
    );
    return { body, record };
  }

  function finalizeResult(overrides: Partial<ReproLaneResult> = {}): ReproLaneResult {
    return {
      issueNumber: 7,
      headSha,
      reportedTag: "23.9.1",
      reported: { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 1 },
      head: { exitCode: 0, lastLine: "BUG_PRESENT", markerCount: 1 },
      status: "verified",
      reason: "reproduces on reported tag and on HEAD",
      label: "verified-repro",
      ...overrides,
    };
  }

  async function finalizeUpdate(
    previousBody: string,
    previousRecord: EvidenceCardRecord | null,
    result: ReproLaneResult,
  ): Promise<{ readonly body: string; readonly record: EvidenceCardRecord }> {
    const plan = reproPlan({ issueNumber: 7, headSha, reportedTag: "23.9.1", attemptsUsed: 2 });
    const record = reproFinalRecord({
      previous: previousRecord,
      repository: "owner/name",
      issueNumber: 7,
      title: "Black 23.9.1 reformat already clean code expression and creates a line too long",
      url: "https://github.com/owner/name/issues/7",
      updatedAt: "2026-12-18T12:00:00Z",
      plan,
      result,
    });
    const client = githubClient();
    client.issues.listComments = vi.fn(async () => ({
      data: [{ id: 31, body: previousBody, user: { login: "signalkiln-bot" } }],
    }));
    await replaceCardRow(client, {
      owner: "owner",
      repo: "repo",
      issueNumber: 7,
      markdown: "<!-- signalkiln:evidence-card v1 -->\nfallback",
      rowTitle: "Reproduction",
      row: formatFinalizeReproRow(plan, result),
      cardRecord: record,
    });
    const body = vi.mocked(client.issues.updateComment).mock.calls[0]?.[0]?.body ?? "";
    return { body, record };
  }

  it("turns the Labels line to verified-repro when finalize verifies Reproduction with BUG_PRESENT", async () => {
    const checkJob = checkJobCard();
    expect(labelsFromCard(checkJob.body)).toEqual([]);

    const { body, record } = await finalizeUpdate(checkJob.body, checkJob.record, finalizeResult());

    expect(body).toContain("| Reproduction | Verified |");
    expect(body).toContain("BUG_PRESENT");
    expect(labelsFromCard(body)).toContain("verified-repro");
    expect(labelsFromCard(body)).toEqual([...record.labels]);
    const parsed = cardRecordFromComment(body);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.record.labels).toEqual(["verified-repro"]);
      expect(parsed.record.labels).toEqual([...record.labels]);
      expect(parsed.record.checks.find((check) => check.id === "reproduction")?.status).toBe(
        "verified",
      );
    }
  });

  it("leaves the Labels line unchanged from the check job when finalize does not verify", async () => {
    const checkJob = checkJobCard();
    const labelsLineBefore = /^\*\*Labels:\*\*.*$/m.exec(checkJob.body)?.[0] ?? "";
    expect(labelsLineBefore).toBe("**Labels:** none");

    const { body, record } = await finalizeUpdate(
      checkJob.body,
      checkJob.record,
      finalizeResult({
        status: "unverified",
        reason: "does not reproduce on reported tag",
        label: null,
        reported: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
      }),
    );

    expect(/^\*\*Labels:\*\*.*$/m.exec(body)?.[0]).toBe(labelsLineBefore);
    expect(labelsFromCard(body)).toEqual([]);
    expect(record.labels).toEqual([]);
    const parsed = cardRecordFromComment(body);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.record.labels).toEqual([]);
    }
  });

  it("keeps a check job's needs-evidence label when finalize does not verify", async () => {
    const checkJob = checkJobCard({
      claims: {
        ran: true,
        reason: null,
        ref: "23.9.1",
        claims: [],
        servedModel: "glm-5p3",
        costUsd: 0.001,
      },
    });
    const labelsLineBefore = /^\*\*Labels:\*\*.*$/m.exec(checkJob.body)?.[0] ?? "";
    expect(labelsLineBefore).toBe("**Labels:** `needs-evidence`");

    const { body, record } = await finalizeUpdate(
      checkJob.body,
      checkJob.record,
      finalizeResult({
        status: "unverified",
        reason: "does not reproduce on reported tag",
        label: null,
        reported: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
      }),
    );

    expect(/^\*\*Labels:\*\*.*$/m.exec(body)?.[0]).toBe(labelsLineBefore);
    expect(record.labels).toEqual(["needs-evidence"]);
  });

  it("renders the same labels in the card line and the record for every fixture after finalize", async () => {
    const claimsFixtures: ClaimsCheckInput[] = [
      {
        ran: true,
        reason: null,
        ref: "23.9.1",
        claims: [
          {
            kind: "version",
            value: "23.9.1",
            status: "verified",
            reason: "Verified 23.9.1.",
            checkable: true,
            path: "23.9.1",
            line: null,
          },
        ],
        servedModel: "glm-5p3",
        costUsd: 0.001,
      },
      {
        ran: true,
        reason: null,
        ref: "23.9.1",
        claims: [
          {
            kind: "file",
            value: "bug.py",
            status: "failed",
            reason: "Not found.",
            checkable: true,
            path: null,
            line: null,
          },
        ],
        servedModel: "glm-5p3",
        costUsd: 0.001,
      },
      { ran: true, reason: null, ref: null, claims: [], servedModel: null, costUsd: null },
      {
        ran: false,
        reason: "The claim check failed.",
        ref: null,
        claims: [],
        servedModel: null,
        costUsd: null,
      },
    ];
    const fixedFixtures: FixedCheckInput[] = [
      {
        ran: true,
        reason: null,
        verified: false,
        commit: null,
        releaseTag: null,
        servedModel: null,
        costUsd: null,
      },
      {
        ran: true,
        reason: null,
        verified: true,
        commit: "7d21b9b1234567890abcdef1234567890abcdef12",
        releaseTag: "26.12.0",
        servedModel: "glm-5p3",
        costUsd: 0.005,
      },
      {
        ran: true,
        reason: null,
        verified: true,
        commit: "7d21b9b1234567890abcdef1234567890abcdef12",
        releaseTag: null,
        servedModel: "glm-5p3",
        costUsd: 0.005,
      },
    ];
    const duplicateFixtures: DuplicateCheckInput[] = [
      {
        ran: true,
        reason: null,
        verified: false,
        duplicateOf: null,
        servedModel: null,
        costUsd: null,
      },
      {
        ran: true,
        reason: null,
        verified: true,
        duplicateOf: 12,
        servedModel: "glm-5p3",
        costUsd: 0.002,
      },
    ];
    const outcomes: ReproLaneResult[] = [
      finalizeResult(),
      finalizeResult({
        status: "unverified",
        reason: "does not reproduce on reported tag",
        label: null,
        reported: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
        head: { exitCode: 0, lastLine: "BUG_ABSENT", markerCount: 1 },
      }),
    ];

    let checked = 0;
    for (const claims of claimsFixtures) {
      for (const fixed of fixedFixtures) {
        for (const duplicate of duplicateFixtures) {
          const checkJob = checkJobCard({ claims, fixed, duplicate });
          for (const outcome of outcomes) {
            const { body, record } = await finalizeUpdate(checkJob.body, checkJob.record, outcome);
            const rendered = labelsFromCard(body);
            expect(rendered).toEqual([...record.labels]);
            const parsed = cardRecordFromComment(body);
            expect(parsed.ok).toBe(true);
            if (parsed.ok) {
              expect(parsed.record.labels).toEqual(rendered);
            }
            expect(body.match(/^\*\*Labels:\*\*/gm)).toHaveLength(1);
            if (outcome.status === "verified") {
              expect(rendered).toContain("verified-repro");
            }
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(
      claimsFixtures.length * fixedFixtures.length * duplicateFixtures.length * outcomes.length,
    );
  });
});
