import {
  CLAIMS_SYSTEM_PROMPT,
  type ClaimsOutput,
  claimsJsonSchema,
  claimsOutputSchema,
} from "@signalkiln/core/claims";
import {
  asUntrustedData,
  type CompleteJsonResult,
  createLlmClient,
  type LlmConfig,
  resolveLlmConfig,
} from "./fireworks.ts";

const BUG_REPORT =
  "In v3.2, calling parse_date() in utils/dates.py raises ValueError: invalid format.";

/**
 * Manual smoke test for the model client using the core claims schema and
 * prompt. Not run in CI. The provider is configured with the SIGNALKILN_LLM_*
 * variables (FIREWORKS_API_KEY falls back to the Fireworks default); the key
 * is never printed.
 */
async function main(): Promise<number> {
  let config: LlmConfig;
  try {
    config = resolveLlmConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const client = createLlmClient(config);
  const result: CompleteJsonResult<ClaimsOutput> = await client.completeJson({
    system: CLAIMS_SYSTEM_PROMPT,
    user: asUntrustedData("bug report", BUG_REPORT),
    schemaName: "claims",
    jsonSchema: claimsJsonSchema,
    zodSchema: claimsOutputSchema,
    maxTokens: 512,
  });

  if (!result.ok) {
    console.error(`Smoke test failed (${result.kind}): ${result.message}`);
    return 1;
  }
  console.log(`model: ${result.model}`);
  console.log(`costUsd: ${result.usage.costUsd ?? "cost not reported"}`);
  console.log(`latencyMs: ${result.latencyMs}`);
  console.log(`claims: ${result.data.claims.length}`);
  for (const claim of result.data.claims) {
    console.log(
      `- kind: ${claim.kind}, value: ${claim.value}, file: ${claim.file ?? "null"}, line: ${
        claim.line ?? "null"
      }`,
    );
  }
  return 0;
}

process.exitCode = await main();
