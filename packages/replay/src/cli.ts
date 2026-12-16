import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { type CliOptions, parseArgs } from "./args.ts";
import { createGraphqlQuery, fetchClosedIssues, fetchIssueComments } from "./github.ts";
import { runExport } from "./runExport.ts";

/**
 * Runs the export CLI. Returns the process exit code: 0 on success, 1 on a
 * usage, token, or GitHub error. The GITHUB_TOKEN value is never printed or
 * written; it is only sent in the Authorization header.
 */
export async function main(
  argv: ReadonlyArray<string>,
  env: { readonly GITHUB_TOKEN?: string | undefined },
): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const token = env.GITHUB_TOKEN;
  if (token === undefined || token === "") {
    console.error(
      "GITHUB_TOKEN is not set. Export it with a read-only GitHub token that can read public " +
        "repositories, for example: export GITHUB_TOKEN=ghp_your_token, then run the command again.",
    );
    return 1;
  }
  try {
    const query = createGraphqlQuery(token);
    await runExport(options, {
      fetchClosedIssues: (repo, since, until) =>
        fetchClosedIssues(query, repo, since, until, console.log),
      fetchIssueComments: (repo, issueNumber) =>
        fetchIssueComments(query, repo, issueNumber, console.log),
      writeFile: async (path, contents) => {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, contents, "utf8");
      },
      log: (message) => {
        console.log(message);
      },
    });
  } catch (error) {
    console.error(`export failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  return 0;
}

// Only execute when run directly, not when imported by a test.
const invokedScript = process.argv[1];
if (invokedScript !== undefined && import.meta.url === pathToFileURL(invokedScript).href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
