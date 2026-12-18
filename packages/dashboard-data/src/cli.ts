import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEvalData } from "./evalData.ts";
import { listRepositoryComments, type RestFetch } from "./githubComments.ts";
import { collectCardRecords } from "./snapshot.ts";

const USAGE = "Usage: pnpm data:sync [--repo OWNER/NAME]";

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const DEFAULT_FETCH: RestFetch = (url, init) =>
  fetch(url, { headers: init.headers }) as Promise<{ status: number; json(): Promise<unknown> }>;

function repositoryRoot(): string {
  // src/cli.ts sits three levels below the repository root.
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
}

async function writeSnapshot(repository: string, dataDir: string, token: string): Promise<void> {
  const [owner, name] = repository.split("/", 2);
  if (owner === undefined || name === undefined) {
    throw new Error(`Could not parse repository "${repository}". ${USAGE}`);
  }
  const comments = await listRepositoryComments({
    owner,
    repo: name,
    token,
    fetchImpl: DEFAULT_FETCH,
  });
  const snapshot = collectCardRecords(comments, {
    repository,
    generatedAt: new Date().toISOString(),
  });
  await writeFile(join(dataDir, "snapshot.json"), `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  console.log(
    `snapshot.json: ${snapshot.records.length} records, ${snapshot.rejected.length} rejected comments`,
  );
}

async function writeEvalData(dataDir: string, root: string): Promise<void> {
  const evalData = await buildEvalData({
    resultsDir: join(root, "eval", "results"),
    readText: (path) => readFile(path, "utf8"),
    listDir: (directory) => readdir(directory),
    generatedAt: new Date().toISOString(),
  });
  await writeFile(join(dataDir, "eval.json"), `${JSON.stringify(evalData, null, 2)}\n`, "utf8");
  console.log(
    `eval.json: ${evalData.duplicates.runs.length} duplicate runs, ${evalData.alreadyFixed.runs.length} already-fixed runs`,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const repository = args.includes("--repo") ? (args[args.indexOf("--repo") + 1] ?? "") : undefined;
  if (repository === "") {
    throw new Error(`--repo needs OWNER/NAME as its value. ${USAGE}`);
  }
  if (repository !== undefined && !REPOSITORY_PATTERN.test(repository)) {
    throw new Error(`"${repository}" is not a repository of the form OWNER/NAME. ${USAGE}`);
  }
  const token = process.env.GITHUB_TOKEN ?? "";
  const root = repositoryRoot();
  const dataDir = join(root, "apps", "web", "data");
  await mkdir(dataDir, { recursive: true });
  if (repository !== undefined) {
    await writeSnapshot(repository, dataDir, token);
  }
  await writeEvalData(dataDir, root);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
