import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getgid, getuid } from "node:process";
import { promisify } from "node:util";
import { z } from "zod";
import {
  DOCKER_IMAGE,
  describeCommitVersion,
  TEST_MEMORY_LIMIT,
  usefulInstallOutput,
} from "./prIntegrity.ts";

const execFileAsync = promisify(execFile);

export const reproResultSchema = z.object({
  reported: z.object({
    exitCode: z.number().int().nullable(),
    lastLine: z.string().nullable(),
    markerCount: z.number().int().nonnegative(),
    output: z.array(z.string().max(1000)).max(40),
  }),
  head: z.object({
    exitCode: z.number().int().nullable(),
    lastLine: z.string().nullable(),
    markerCount: z.number().int().nonnegative(),
    output: z.array(z.string().max(1000)).max(40),
  }),
  reportedInstallExitCode: z.number().int().nullable(),
  headInstallExitCode: z.number().int().nullable(),
  reportedVersion: z.string().nullable(),
  headVersion: z.string().nullable(),
  installOutput: z.array(z.string().max(1000)).max(40),
  reason: z.string().max(2000).nullable(),
});
export type ReproResult = z.output<typeof reproResultSchema>;

export interface ReproRunInput {
  readonly repoDir: string;
  readonly reportedTag: string;
  readonly headRef: string;
  readonly script: string;
  readonly noDocker?: boolean | undefined;
  readonly dockerAvailableCheck?: (() => Promise<boolean>) | undefined;
}

function lastLines(output: string): string[] {
  return output
    .replace(/\0/g, "")
    .split("\n")
    .slice(-40)
    .map((line) => line.slice(0, 1000));
}

export function lastNonEmptyLine(output: string): string | null {
  for (const line of output.split("\n").reverse()) {
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed;
  }
  return null;
}

export function markerCount(output: string): number {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line === "BUG_PRESENT" || line === "BUG_ABSENT").length;
}

function exitCode(error: unknown): number {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code === "number") return code;
  }
  return 1;
}

async function dockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["info"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export function buildReproDockerArgs(
  workMount: string,
  venv: "/w/.sk-repro-reported" | "/w/.sk-repro-head",
  root: "/w/reported" | "/w/head",
): string[] {
  const uid = typeof getuid === "function" ? getuid() : 1000;
  const gid = typeof getgid === "function" ? getgid() : 1000;
  return [
    "run",
    "--rm",
    "--network",
    "none",
    "--memory",
    TEST_MEMORY_LIMIT,
    "--user",
    `${uid}:${gid}`,
    "--env",
    "HOME=/tmp",
    "--env",
    "PIP_NO_CACHE_DIR=1",
    "--mount",
    `type=bind,src=${workMount},dst=/w,ro=false`,
    "--mount",
    `type=bind,src=${workMount}/repro.py,dst=/w/repro.py,ro=true`,
    DOCKER_IMAGE,
    "sh",
    "-c",
    `cd ${root} && ${venv}/bin/python /w/repro.py`,
  ];
}

export async function runRepro(input: ReproRunInput): Promise<ReproResult> {
  const unavailable = (): ReproResult =>
    reproResultSchema.parse({
      reported: { exitCode: null, lastLine: null, markerCount: 0, output: [] },
      head: { exitCode: null, lastLine: null, markerCount: 0, output: [] },
      reportedInstallExitCode: null,
      headInstallExitCode: null,
      reportedVersion: null,
      headVersion: null,
      installOutput: [],
      reason: "no sandbox available",
    });
  if (input.noDocker === true) return unavailable();
  const available = input.dockerAvailableCheck
    ? await input.dockerAvailableCheck()
    : await dockerAvailable();
  if (!available) return unavailable();

  const workMount = await mkdtemp(join(tmpdir(), "signalkiln-repro-"));
  const reportedDir = join(workMount, "reported");
  const headDir = join(workMount, "head");
  try {
    await mkdir(reportedDir, { recursive: true });
    await mkdir(headDir, { recursive: true });
    await execFileAsync("git", ["worktree", "add", "--detach", reportedDir, input.reportedTag], {
      cwd: input.repoDir,
      timeout: 30_000,
    });
    await execFileAsync("git", ["worktree", "add", "--detach", headDir, input.headRef], {
      cwd: input.repoDir,
      timeout: 30_000,
    });
    await writeFile(join(workMount, "repro.py"), input.script, { encoding: "utf8", mode: 0o444 });

    const reportedVersion = await describeCommitVersion(input.repoDir, input.reportedTag);
    const headVersion = await describeCommitVersion(input.repoDir, input.headRef);
    let installOutput = "";
    let reportedInstallExitCode: number | null = null;
    let headInstallExitCode: number | null = null;

    try {
      const reportedInstall = await execFileAsync(
        "docker",
        [
          "run",
          "--rm",
          "--user",
          `${typeof getuid === "function" ? getuid() : 1000}:${typeof getgid === "function" ? getgid() : 1000}`,
          "--env",
          "HOME=/tmp",
          "--env",
          "PIP_NO_CACHE_DIR=1",
          "--env",
          `SETUPTOOLS_SCM_PRETEND_VERSION=${reportedVersion}`,
          "--env",
          `SETUPTOOLS_SCM_PRETEND_VERSION_FOR=${reportedVersion}`,
          "-v",
          `${workMount}:/w`,
          DOCKER_IMAGE,
          "sh",
          "-c",
          "python -m venv /w/.sk-repro-reported && /w/.sk-repro-reported/bin/python -m pip install -q -e /w/reported",
        ],
        { timeout: 600_000, maxBuffer: 10 * 1024 * 1024 },
      );
      installOutput = `${reportedInstall.stdout}\n${reportedInstall.stderr}`;
      reportedInstallExitCode = 0;
    } catch (error) {
      reportedInstallExitCode = exitCode(error);
      if (typeof error === "object" && error !== null && "stdout" in error) {
        installOutput = `${(error as { stdout?: string }).stdout ?? ""}\n${(error as { stderr?: string }).stderr ?? ""}`;
      }
    }

    try {
      const headInstall = await execFileAsync(
        "docker",
        [
          "run",
          "--rm",
          "--user",
          `${typeof getuid === "function" ? getuid() : 1000}:${typeof getgid === "function" ? getgid() : 1000}`,
          "--env",
          "HOME=/tmp",
          "--env",
          "PIP_NO_CACHE_DIR=1",
          "--env",
          `SETUPTOOLS_SCM_PRETEND_VERSION=${headVersion}`,
          "--env",
          `SETUPTOOLS_SCM_PRETEND_VERSION_FOR=${headVersion}`,
          "-v",
          `${workMount}:/w`,
          DOCKER_IMAGE,
          "sh",
          "-c",
          "python -m venv /w/.sk-repro-head && /w/.sk-repro-head/bin/python -m pip install -q -e /w/head",
        ],
        { timeout: 600_000, maxBuffer: 10 * 1024 * 1024 },
      );
      installOutput = `${installOutput}\n${headInstall.stdout}\n${headInstall.stderr}`;
      headInstallExitCode = 0;
    } catch (error) {
      headInstallExitCode = exitCode(error);
      if (typeof error === "object" && error !== null && "stdout" in error) {
        installOutput = `${installOutput}\n${(error as { stdout?: string }).stdout ?? ""}\n${(error as { stderr?: string }).stderr ?? ""}`;
      }
    }

    let reportedExitCode: number | null = null;
    let reportedOutput = "";
    if (reportedInstallExitCode === 0 && headInstallExitCode === 0) {
      try {
        const run = await execFileAsync(
          "docker",
          buildReproDockerArgs(workMount, "/w/.sk-repro-reported", "/w/reported"),
          { timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
        );
        reportedOutput = `${run.stdout}\n${run.stderr}`;
        reportedExitCode = 0;
      } catch (error) {
        reportedExitCode = exitCode(error);
        if (typeof error === "object" && error !== null) {
          reportedOutput = `${(error as { stdout?: string }).stdout ?? ""}\n${(error as { stderr?: string }).stderr ?? ""}`;
        }
      }
    }

    let headExitCode: number | null = null;
    let headOutput = "";
    if (reportedInstallExitCode === 0 && headInstallExitCode === 0) {
      try {
        const run = await execFileAsync(
          "docker",
          buildReproDockerArgs(workMount, "/w/.sk-repro-head", "/w/head"),
          { timeout: 120_000, maxBuffer: 10 * 1024 * 1024 },
        );
        headOutput = `${run.stdout}\n${run.stderr}`;
        headExitCode = 0;
      } catch (error) {
        headExitCode = exitCode(error);
        if (typeof error === "object" && error !== null) {
          headOutput = `${(error as { stdout?: string }).stdout ?? ""}\n${(error as { stderr?: string }).stderr ?? ""}`;
        }
      }
    }

    const reportedLines = lastLines(reportedOutput);
    const headLines = lastLines(headOutput);
    return reproResultSchema.parse({
      reported: {
        exitCode: reportedExitCode,
        lastLine: lastNonEmptyLine(reportedOutput),
        markerCount: markerCount(reportedOutput),
        output: reportedLines,
      },
      head: {
        exitCode: headExitCode,
        lastLine: lastNonEmptyLine(headOutput),
        markerCount: markerCount(headOutput),
        output: headLines,
      },
      reportedInstallExitCode,
      headInstallExitCode,
      reportedVersion,
      headVersion,
      installOutput: usefulInstallOutput(installOutput).slice(-40),
      reason:
        reportedInstallExitCode !== 0 || headInstallExitCode !== 0
          ? "could not install reported tag or HEAD"
          : null,
    });
  } finally {
    await execFileAsync("git", ["worktree", "remove", "--force", reportedDir], {
      cwd: input.repoDir,
    }).catch(() => undefined);
    await execFileAsync("git", ["worktree", "remove", "--force", headDir], {
      cwd: input.repoDir,
    }).catch(() => undefined);
    await rm(workMount, { recursive: true, force: true }).catch(() => undefined);
  }
}
