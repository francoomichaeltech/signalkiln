import { readFile } from "node:fs/promises";
import type { ClaimsOutput } from "@signalkiln/core/claims";
import {
  CLAIMS_SYSTEM_PROMPT,
  type ClaimCheckResult,
  claimsJsonSchema,
  claimsOutputSchema,
  filterGroundedClaims,
} from "@signalkiln/core/claims";
import { asUntrustedData, createFireworksClient } from "@signalkiln/llm";
import { createRepoSearch } from "./repoSearch.ts";

const USAGE =
  "Usage: pnpm --filter @signalkiln/action claims-smoke -- --repo <dir> --report-file <file>";

interface SmokeOptions {
  readonly repo: string;
  readonly reportFile: string;
}

function parseSmokeArgs(argv: ReadonlyArray<string>): SmokeOptions {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined || argument === "--") {
      continue;
    }
    if (!argument.startsWith("--")) {
      throw new Error(`Unexpected argument "${argument}". ${USAGE}`);
    }
    const value = argv[index + 1];
    index += 1;
    if (value === undefined || value === "") {
      throw new Error(`Option ${argument} needs a value. ${USAGE}`);
    }
    values.set(argument.slice(2), value);
  }
  const repo = values.get("repo");
  const reportFile = values.get("report-file");
  if (repo === undefined || reportFile === undefined) {
    throw new Error(`Both --repo and --report-file are required. ${USAGE}`);
  }
  return { repo, reportFile };
}

function describeEvidence(result: ClaimCheckResult): string {
  switch (result.kind) {
    case "found":
      return result.locations
        .map((location) => {
          const position =
            location.line === null ? location.path : `${location.path}:${location.line}`;
          return location.role === undefined ? position : `${position} (${location.role})`;
        })
        .join(", ");
    case "not_found":
      return `searched for ${result.ref}, nothing found`;
    case "unsupported":
      return "no check for this claim yet";
    case "error":
      return `check failed: ${result.message}`;
  }
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  verified: "Verified",
  failed: "Failed",
  unverified: "Unverified",
};

/**
 * Manual smoke test for the full claim pipeline: extract claims with the
 * Fireworks client, verify them against git objects, print one line per claim.
 * Not run in CI. Requires FIREWORKS_API_KEY; the key is never printed.
 */
async function main(argv: ReadonlyArray<string>): Promise<number> {
  let options: SmokeOptions;
  try {
    options = parseSmokeArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const apiKey = process.env.FIREWORKS_API_KEY;
  if (apiKey === undefined || apiKey === "") {
    console.error(
      "FIREWORKS_API_KEY is not set. Export it, for example: export FIREWORKS_API_KEY=fw_your_key, " +
        "then run the command again.",
    );
    return 1;
  }
  let report: string;
  try {
    report = await readFile(options.reportFile, "utf8");
  } catch (error) {
    console.error(
      `Could not read the report file ${options.reportFile}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return 1;
  }

  const client = createFireworksClient({ apiKey });
  const extraction = await client.completeJson({
    system: CLAIMS_SYSTEM_PROMPT,
    user: asUntrustedData("bug report", report),
    schemaName: "claims",
    jsonSchema: claimsJsonSchema,
    zodSchema: claimsOutputSchema,
    maxTokens: 512,
  });
  if (!extraction.ok) {
    console.error(`Claim extraction failed (${extraction.kind}): ${extraction.message}`);
    return 1;
  }
  const extracted: ClaimsOutput = extraction.data;
  const { kept, dropped } = filterGroundedClaims(report, extracted.claims);
  if (dropped.length > 0) {
    console.log(`Dropped ${dropped.length} ungrounded or duplicate claims.`);
  }

  const search = createRepoSearch({ repoDir: options.repo });
  const verification = await search.verifyClaims(kept);
  console.log(`ref: ${verification.ref} (${verification.refReason})`);
  for (const entry of verification.claims) {
    const label = STATUS_LABELS[entry.status] ?? entry.status;
    console.log(
      `${label} | ${entry.claim.kind} | ${entry.claim.value} | ref ${entry.ref} | ${describeEvidence(
        entry.result,
      )}`,
    );
  }
  console.log(`model: ${extraction.model}`);
  console.log(`costUsd: ${extraction.usage.costUsd}`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
