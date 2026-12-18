import { REPRO_SYSTEM_PROMPT } from "@signalkiln/core/repro";
import { asUntrustedData, type CompleteTextRequest } from "@signalkiln/llm";

export const REPRO_SCRIPT_MAX_TOKENS = 12_000;

export function createReproScriptRequest(compactedReport: string): CompleteTextRequest {
  return {
    system: REPRO_SYSTEM_PROMPT,
    user: asUntrustedData("bug report", compactedReport),
    maxTokens: REPRO_SCRIPT_MAX_TOKENS,
    reasoningEffort: "low",
  };
}
