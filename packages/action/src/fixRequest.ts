import {
  FIXED_SYSTEM_PROMPT,
  type FixProposal,
  fixProposalJsonSchema,
  fixProposalSchema,
} from "@signalkiln/core/fixed";
import type { CompleteJsonRequest, CompleteJsonResult, LlmClient } from "@signalkiln/llm";

export const FIX_DECISION_MAX_TOKENS = 12_000;
export const MAX_FIX_DECISION_ATTEMPTS = 3;

export function createFixDecisionRequest(user: string): CompleteJsonRequest<FixProposal> {
  return {
    system: FIXED_SYSTEM_PROMPT,
    user,
    schemaName: "fix-proposal",
    jsonSchema: fixProposalJsonSchema,
    zodSchema: fixProposalSchema,
    maxTokens: FIX_DECISION_MAX_TOKENS,
    reasoningEffort: "low",
  };
}

export type FixDecisionResult =
  | {
      readonly ok: true;
      readonly proposal: FixProposal;
      readonly attemptsUsed: number;
      readonly servedModel: string | null;
      readonly costUsd: number | null;
    }
  | {
      readonly ok: false;
      readonly attemptsUsed: number;
      readonly reason: string;
      readonly servedModel: string | null;
      readonly costUsd: number | null;
    };

/**
 * Asks the model for the already-fixed decision, retrying up to
 * MAX_FIX_DECISION_ATTEMPTS times on a truncated or invalid response. Each
 * retry carries only the rejection reason, never the rejected output. Cost is
 * summed across attempts, and null when any attempt reported no cost.
 */
export async function decideFix(client: LlmClient, user: string): Promise<FixDecisionResult> {
  const baseRequest = createFixDecisionRequest(user);
  let attemptsUsed = 0;
  let lastReason: string | null = null;
  let servedModel: string | null = null;
  let totalCostUsd = 0;
  let allCostsKnown = true;

  const accounting = (): {
    readonly servedModel: string | null;
    readonly costUsd: number | null;
  } => ({
    servedModel,
    costUsd: allCostsKnown ? totalCostUsd : null,
  });

  for (let attempt = 1; attempt <= MAX_FIX_DECISION_ATTEMPTS; attempt += 1) {
    attemptsUsed = attempt;
    const attemptUser: string =
      lastReason === null
        ? baseRequest.user
        : `${baseRequest.user}\nYour previous attempt was rejected: ${lastReason}. Return a valid JSON decision that follows every rule.`;
    const response: CompleteJsonResult<FixProposal> = await client.completeJson({
      ...baseRequest,
      user: attemptUser,
    });
    if (response.model !== undefined && response.model !== null) {
      servedModel = response.model;
    }
    const attemptCost = response.usage?.costUsd ?? null;
    if (attemptCost === null) {
      allCostsKnown = false;
    } else {
      totalCostUsd += attemptCost;
    }

    if (response.ok) {
      return {
        ok: true,
        proposal: response.data,
        attemptsUsed,
        ...accounting(),
      };
    }
    lastReason = response.message;
    if (response.kind === "truncated" || response.kind === "invalid_output") {
      continue;
    }
    return {
      ok: false,
      attemptsUsed,
      reason: `${response.kind}: ${response.message}`,
      ...accounting(),
    };
  }

  return {
    ok: false,
    attemptsUsed,
    reason: lastReason ?? "the fix decision failed",
    ...accounting(),
  };
}
