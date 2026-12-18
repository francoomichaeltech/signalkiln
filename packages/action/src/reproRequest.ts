import {
  appendReportedInput,
  parseReproScriptBlock,
  REPRO_SYSTEM_PROMPT,
  validateReproScript,
} from "@signalkiln/core/repro";
import { asUntrustedData, type CompleteTextRequest, type LlmClient } from "@signalkiln/llm";

export const REPRO_SCRIPT_MAX_TOKENS = 12_000;
export const MAX_REPRO_SCRIPT_ATTEMPTS = 3;

export function createReproScriptRequest(
  compactedReport: string,
  reportedInput: string | null = null,
): CompleteTextRequest {
  const report = asUntrustedData("bug report", compactedReport);
  return {
    system: REPRO_SYSTEM_PROMPT,
    user: reportedInput === null ? report : appendReportedInput(report, reportedInput),
    maxTokens: REPRO_SCRIPT_MAX_TOKENS,
    reasoningEffort: "low",
  };
}

export type ReproScriptGenerationResult =
  | {
      readonly ok: true;
      readonly script: string;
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

export async function generateReproScript(
  llmClient: LlmClient,
  compactedReport: string,
  reportedInput: string | null = null,
): Promise<ReproScriptGenerationResult> {
  const baseRequest = createReproScriptRequest(compactedReport, reportedInput);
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

  for (let attempt = 1; attempt <= MAX_REPRO_SCRIPT_ATTEMPTS; attempt += 1) {
    attemptsUsed = attempt;
    const user =
      lastReason === null
        ? baseRequest.user
        : `${baseRequest.user}\nYour previous attempt was rejected: ${lastReason}. Return a shorter script that follows every rule.`;
    const response = await llmClient.completeText({ ...baseRequest, user });
    if (response.model !== undefined && response.model !== null) {
      servedModel = response.model;
    }
    const attemptCost = response.usage?.costUsd ?? null;
    if (attemptCost === null) {
      allCostsKnown = false;
    } else {
      totalCostUsd += attemptCost;
    }

    if (!response.ok) {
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

    const parsed = parseReproScriptBlock(response.content);
    if (!parsed.ok) {
      lastReason = parsed.reason;
      continue;
    }
    const validation = validateReproScript(parsed.script, reportedInput);
    if (!validation.valid) {
      lastReason = validation.reason ?? "the script failed validation";
      continue;
    }
    return {
      ok: true,
      script: parsed.script,
      attemptsUsed,
      ...accounting(),
    };
  }

  return {
    ok: false,
    attemptsUsed,
    reason: lastReason ?? "the script failed validation",
    ...accounting(),
  };
}
