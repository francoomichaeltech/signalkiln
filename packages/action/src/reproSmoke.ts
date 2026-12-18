import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { compactReport } from "@signalkiln/core/claims";
import {
  decideReproStatus,
  parseReproScriptBlock,
  validateReproScript,
} from "@signalkiln/core/repro";
import { createLlmClient, resolveLlmConfig } from "@signalkiln/llm";
import { createReproScriptRequest } from "./reproRequest.ts";
import { runRepro } from "./untrusted/repro.ts";

const execFileAsync = promisify(execFile);

const USAGE =
  "Usage: pnpm repro-smoke -- --repo <dir> --report-file <file> --reported-tag <tag> [--head <ref>] [--script-file <file>]";

export interface ReproSmokeOptions {
  readonly repo: string;
  readonly reportFile: string;
  readonly reportedTag: string;
  readonly head: string;
  readonly scriptFile: string | null;
}

export function parseReproSmokeArgs(argv: ReadonlyArray<string>): ReproSmokeOptions {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined || argument === "--") continue;
    if (!argument.startsWith("--")) throw new Error(`Unexpected argument "${argument}". ${USAGE}`);
    const name = argument.slice(2);
    if (!["repo", "report-file", "reported-tag", "head", "script-file"].includes(name)) {
      throw new Error(`Unknown option ${argument}. ${USAGE}`);
    }
    const value = argv[index + 1];
    if (value === undefined || value === "") throw new Error(`Option ${argument} needs a value.`);
    values.set(name, value);
    index += 1;
  }
  const repo = values.get("repo");
  const reportFile = values.get("report-file");
  const reportedTag = values.get("reported-tag");
  if (repo === undefined || reportFile === undefined || reportedTag === undefined) {
    throw new Error(`--repo, --report-file and --reported-tag are required. ${USAGE}`);
  }
  return {
    repo,
    reportFile,
    reportedTag,
    head: values.get("head") ?? "HEAD",
    scriptFile: values.get("script-file") ?? null,
  };
}

async function main(argv: ReadonlyArray<string>): Promise<number> {
  try {
    const options = parseReproSmokeArgs(argv);
    const report = await readFile(options.reportFile, "utf8");
    let script: string;
    if (options.scriptFile !== null) {
      script = await readFile(options.scriptFile, "utf8");
    } else {
      const llm = createLlmClient(resolveLlmConfig(process.env));
      const extraction = await llm.completeText(createReproScriptRequest(compactReport(report)));
      if (!extraction.ok) {
        console.error(
          `Could not generate reproduction script (${extraction.kind}): ${extraction.message}`,
        );
        return 1;
      }
      const parsed = parseReproScriptBlock(extraction.content);
      if (!parsed.ok) {
        console.error(parsed.reason);
        return 1;
      }
      script = parsed.script;
    }
    const validation = validateReproScript(script);
    if (!validation.valid) {
      console.log(script);
      console.error(validation.reason);
      return 1;
    }
    console.log("script:");
    console.log(script);
    const result = await runRepro({
      repoDir: options.repo,
      reportedTag: options.reportedTag,
      headRef: options.head,
      script,
    });
    console.log("reported run:", JSON.stringify(result.reported));
    console.log("head run:", JSON.stringify(result.head));
    if (result.reportedInstallExitCode !== 0 || result.headInstallExitCode !== 0) {
      console.log(
        `| Reproduction | Unverified | reported tag ${options.reportedTag}; HEAD unknown; could not install reported tag or HEAD | none | cost not reported |`,
      );
      return 0;
    }
    const decision = decideReproStatus(
      {
        exitCode: result.reported.exitCode ?? 1,
        lastLine: result.reported.lastLine ?? "",
        markerCount: result.reported.markerCount,
      },
      {
        exitCode: result.head.exitCode ?? 1,
        lastLine: result.head.lastLine ?? "",
        markerCount: result.head.markerCount,
      },
    );
    let headSha = "unknown";
    try {
      const resolved = await execFileAsync(
        "git",
        ["rev-parse", "--verify", "--end-of-options", `${options.head}^{commit}`],
        { cwd: options.repo, timeout: 30_000 },
      );
      headSha = resolved.stdout.trim().slice(0, 7);
    } catch {
      headSha = "unknown";
    }
    const detail =
      `reported tag ${options.reportedTag}; HEAD ${headSha}; ` +
      `reported last line ${result.reported.lastLine ?? "none"}; ` +
      `HEAD last line ${result.head.lastLine ?? "none"}; ${decision.reason}`;
    console.log(
      `| Reproduction | ${decision.status === "verified" ? "Verified" : "Unverified"} | ${detail} | none | cost not reported |`,
    );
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
