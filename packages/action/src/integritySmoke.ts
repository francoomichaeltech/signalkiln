import { pathToFileURL } from "node:url";
import { runPrIntegrity } from "./untrusted/prIntegrity.ts";

const USAGE = "Usage: pnpm integrity-smoke -- --repo <dir> --base <sha> --head <sha> [--no-run]";

export interface IntegritySmokeOptions {
  readonly repo: string;
  readonly base: string;
  readonly head: string;
  readonly noRun: boolean;
}

export function parseIntegritySmokeArgs(argv: ReadonlyArray<string>): IntegritySmokeOptions {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined || argument === "--") continue;
    if (!argument.startsWith("--")) throw new Error(`Unexpected argument "${argument}". ${USAGE}`);
    if (argument === "--no-run") {
      values.set("no-run", "yes");
      continue;
    }
    const name = argument.slice(2);
    if (name !== "repo" && name !== "base" && name !== "head") {
      throw new Error(`Unknown option ${argument}. ${USAGE}`);
    }
    const value = argv[index + 1];
    if (value === undefined || value === "") throw new Error(`Option ${argument} needs a value.`);
    values.set(name, value);
    index += 1;
  }
  const repo = values.get("repo");
  const base = values.get("base");
  const head = values.get("head");
  if (repo === undefined || base === undefined || head === undefined) {
    throw new Error(`--repo, --base and --head are required. ${USAGE}`);
  }
  return { repo, base, head, noRun: values.has("no-run") };
}

export function renderIntegrityCardRow(result: Awaited<ReturnType<typeof runPrIntegrity>>): string {
  const status =
    result.findings.length > 0
      ? "Failed"
      : result.baseExitCode === 1 && result.headExitCode === 0
        ? "Verified"
        : "Unverified";
  return `| Integrity | ${status} | ${result.reason ?? `${result.findings.length} findings`} | none | cost not reported |`;
}

async function main(argv: ReadonlyArray<string>): Promise<number> {
  try {
    const options = parseIntegritySmokeArgs(argv);
    const result = await runPrIntegrity({
      repoDir: options.repo,
      baseSha: options.base,
      headSha: options.head,
      noRun: options.noRun,
    });
    console.log(JSON.stringify(result, null, 2));
    console.log(renderIntegrityCardRow(result));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const invokedScript = process.argv[1];
if (invokedScript !== undefined && import.meta.url === pathToFileURL(invokedScript).href) {
  process.exitCode = await main(process.argv.slice(2));
}
