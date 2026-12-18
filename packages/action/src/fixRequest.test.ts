import type { FixProposal } from "@signalkiln/core/fixed";
import type {
  CompleteJsonRequest,
  CompleteJsonResult,
  CompleteTextResult,
  LlmClient,
} from "@signalkiln/llm";
import { describe, expect, it, vi } from "vitest";
import {
  createFixDecisionRequest,
  decideFix,
  FIX_DECISION_MAX_TOKENS,
  MAX_FIX_DECISION_ATTEMPTS,
} from "./fixRequest.ts";

const PROPOSAL: FixProposal = {
  commit: null,
  quoteReport: null,
  quoteCommit: null,
  reason: "No commit in the list matches the report.",
};

function ok(model: string, costUsd: number): CompleteJsonResult<FixProposal> {
  return {
    ok: true,
    data: { ...PROPOSAL },
    model,
    finishReason: "stop",
    usage: { promptTokens: 100, completionTokens: 50, costUsd },
    latencyMs: 1,
  };
}

function truncated(model: string, costUsd: number): CompleteJsonResult<FixProposal> {
  return {
    ok: false,
    kind: "truncated",
    message: "generation truncated",
    model,
    finishReason: "length",
    usage: { promptTokens: 100, completionTokens: 50, costUsd },
  };
}

function invalidOutput(model: string, costUsd: number): CompleteJsonResult<FixProposal> {
  return {
    ok: false,
    kind: "invalid_output",
    message: "The model output was empty after two attempts.",
    model,
    finishReason: "stop",
    usage: { promptTokens: 100, completionTokens: 50, costUsd },
  };
}

function createClient(responses: ReadonlyArray<CompleteJsonResult<FixProposal>>) {
  const pending = [...responses];
  const completeJson = vi.fn(
    async <T>(_request: CompleteJsonRequest<T>): Promise<CompleteJsonResult<T>> => {
      const response = pending.shift();
      if (response === undefined) {
        throw new Error("test setup: unexpected extra fix decision attempt");
      }
      // The fake serves one fixed proposal type; the generic client contract
      // only asks the caller's schema to match its own result type.
      return response as unknown as CompleteJsonResult<T>;
    },
  );
  const client: LlmClient = {
    completeJson: completeJson as unknown as LlmClient["completeJson"],
    completeText: async (_request): Promise<CompleteTextResult> => {
      throw new Error("test setup: completeText should not be called");
    },
  };
  return { client, completeJson };
}

describe("createFixDecisionRequest", () => {
  it("uses the larger fix decision budget with low reasoning effort", () => {
    const request = createFixDecisionRequest("report and candidates");

    expect(FIX_DECISION_MAX_TOKENS).toBeGreaterThan(1000);
    expect(request.maxTokens).toBe(FIX_DECISION_MAX_TOKENS);
    expect(request.maxTokens).toBe(12_000);
    expect(request.reasoningEffort).toBe("low");
    expect(request.schemaName).toBe("fix-proposal");
    expect(request.user).toBe("report and candidates");
  });
});

describe("decideFix", () => {
  it("accepts a valid decision on the first attempt", async () => {
    const { client, completeJson } = createClient([ok("model-one", 0.001)]);

    const result = await decideFix(client, "report and candidates");

    expect(result).toMatchObject({
      ok: true,
      proposal: PROPOSAL,
      attemptsUsed: 1,
      servedModel: "model-one",
      costUsd: 0.001,
    });
    expect(completeJson).toHaveBeenCalledTimes(1);
  });

  it("succeeds on attempt three after a truncated and an invalid response", async () => {
    const { client, completeJson } = createClient([
      truncated("model-one", 0.001),
      invalidOutput("model-two", 0.002),
      ok("model-three", 0.003),
    ]);

    const result = await decideFix(client, "report and candidates");
    const secondUserMessage = completeJson.mock.calls[1]?.[0].user ?? "";
    const thirdUserMessage = completeJson.mock.calls[2]?.[0].user ?? "";

    expect(result).toMatchObject({
      ok: true,
      proposal: PROPOSAL,
      attemptsUsed: 3,
      servedModel: "model-three",
      costUsd: 0.006,
    });
    expect(secondUserMessage).toContain(
      "Your previous attempt was rejected: generation truncated.",
    );
    expect(thirdUserMessage).toContain(
      "Your previous attempt was rejected: The model output was empty after two attempts.",
    );
    expect(completeJson).toHaveBeenCalledTimes(MAX_FIX_DECISION_ATTEMPTS);
  });

  it("stops after three rejected attempts and returns the last rejection reason", async () => {
    const { client, completeJson } = createClient([
      truncated("model-one", 0.001),
      truncated("model-two", 0.002),
      truncated("model-three", 0.003),
    ]);

    const result = await decideFix(client, "report and candidates");

    expect(result).toMatchObject({
      ok: false,
      attemptsUsed: MAX_FIX_DECISION_ATTEMPTS,
      reason: "generation truncated",
      servedModel: "model-three",
      costUsd: 0.006,
    });
    expect(completeJson).toHaveBeenCalledTimes(MAX_FIX_DECISION_ATTEMPTS);
  });

  it("stops at the first non-retryable failure without spending more attempts", async () => {
    const { client, completeJson } = createClient([
      {
        ok: false,
        kind: "auth",
        message: "The model provider rejected the request as unauthorized (HTTP 401).",
      },
    ]);

    const result = await decideFix(client, "report and candidates");

    expect(result).toMatchObject({
      ok: false,
      attemptsUsed: 1,
      reason: "auth: The model provider rejected the request as unauthorized (HTTP 401).",
      servedModel: null,
      costUsd: null,
    });
    expect(completeJson).toHaveBeenCalledTimes(1);
  });

  it("reports no cost when one attempt reported none", async () => {
    const { client } = createClient([
      truncated("model-one", 0.001),
      {
        ...ok("model-two", 0.002),
        usage: { promptTokens: 100, completionTokens: 50, costUsd: null },
      },
    ]);

    const result = await decideFix(client, "report and candidates");

    expect(result).toMatchObject({
      ok: true,
      attemptsUsed: 2,
      servedModel: "model-two",
      costUsd: null,
    });
  });
});
