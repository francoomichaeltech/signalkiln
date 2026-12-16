import {
  CLAIMS_SYSTEM_PROMPT,
  type ClaimsOutput,
  claimsJsonSchema,
  claimsOutputSchema,
} from "@signalkiln/core/claims";
import { asUntrustedData, type CompleteJsonResult, createFireworksClient } from "./fireworks.ts";

const BUG_REPORT =
  "In v3.2, calling parse_date() in utils/dates.py raises ValueError: invalid format.";

/**
 * Manual smoke test for the Fireworks client using the core claims schema and
 * prompt. Not run in CI. Requires FIREWORKS_API_KEY; the key is never printed.
 */
async function main(): Promise<number> {
  const apiKey = process.env.FIREWORKS_API_KEY;
  if (apiKey === undefined || apiKey === "") {
    console.error(
      "FIREWORKS_API_KEY is not set. Export it, for example: export FIREWORKS_API_KEY=fw_your_key, " +
        "then run pnpm --filter @signalkiln/llm smoke again.",
    );
    return 1;
  }
  const client = createFireworksClient({ apiKey });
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
  console.log(`costUsd: ${result.usage.costUsd}`);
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
