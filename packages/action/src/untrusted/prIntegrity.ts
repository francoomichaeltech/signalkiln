import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getgid, getuid } from "node:process";
import { promisify } from "node:util";
import { auditTestChanges } from "@signalkiln/core/integrity";
import { z } from "zod";

const execFileAsync = promisify(execFile);
export const INTEGRITY_RESULT_MAX_BYTES = 64 * 1024;
export const DOCKER_IMAGE = "python:3.12-slim";
export const TEST_MEMORY_LIMIT = "2g";

const findingSchema = z.object({
  file: z.string().max(1000),
  line: z.number().int().positive(),
  kind: z.enum([
    "deleted-test-file",
    "deleted-test-function",
    "added-skip",
    "added-xfail",
    "added-only",
    "fewer-assertions",
    "assertion-loosened",
  ]),
  detail: z.string().max(1000),
});

export const integrityResultSchema = z.object({
  findings: z.array(findingSchema).max(500),
  baseInstallExitCode: z.number().int().nullable(),
  headInstallExitCode: z.number().int().nullable(),
  baseExitCode: z.number().int().nullable(),
  headExitCode: z.number().int().nullable(),
  baseOutput: z.array(z.string().max(1000)).max(40),
  headOutput: z.array(z.string().max(1000)).max(40),
  installOutput: z.array(z.string().max(1000)).max(40),
  durationsMs: z.object({
    baseInstall: z.number().int().nonnegative(),
    headInstall: z.number().int().nonnegative(),
    base: z.number().int().nonnegative(),
    head: z.number().int().nonnegative(),
  }),
  baseVersion: z.string().nullable(),
  headVersion: z.string().nullable(),
  reason: z.string().max(2000).nullable(),
  selectionMode: z.enum(["nodeids", "files", "none"]),
  selectedTests: z.number().int().nonnegative(),
  basePassed: z.number().int().nonnegative().nullable(),
  baseFailed: z.number().int().nonnegative().nullable(),
  headPassed: z.number().int().nonnegative().nullable(),
  headFailed: z.number().int().nonnegative().nullable(),
  cleanupWarning: z.string().max(2000).nullable(),
});
export type IntegrityResult = z.output<typeof integrityResultSchema>;

export interface PrIntegrityInput {
  readonly repoDir: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly noRun?: boolean | undefined;
  readonly dockerAvailableCheck?: (() => Promise<boolean>) | undefined;
}

function lastLines(output: string): string[] {
  return output
    .replace(/\0/g, "")
    .split("\n")
    .slice(-40)
    .map((line) => line.slice(0, 1000));
}

export function usefulInstallOutput(output: string): string[] {
  const lines = output
    .replace(/\0/g, "")
    .split("\n")
    .map((line) => line.slice(0, 1000));
  const interesting = lines.filter((line) => /\bError\b|error:|Invalid/i.test(line));
  const selected = [...interesting.slice(0, 20), ...lines.slice(-20)];
  return [...new Set(selected)].slice(0, 40);
}

export function buildTestDockerArgs(
  workMount: string,
  targets: ReadonlyArray<string>,
  root: "base" | "head" = "base",
): string[] {
  const uid = typeof getuid === "function" ? getuid() : 1000;
  const gid = typeof getgid === "function" ? getgid() : 1000;
  const venv = root === "base" ? "/w/.sk-venv-base" : "/w/.sk-venv-head";
  const tests =
    targets.length === 0 ? "" : ` ${targets.map((target) => `/w/${root}/${target}`).join(" ")}`;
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
    DOCKER_IMAGE,
    "sh",
    "-c",
    `cd /w/${root} && ${venv}/bin/python -m pytest -q${tests}`,
  ];
}

function testFile(path: string): boolean {
  return (
    /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path) ||
    /(^|\/)tests?\/[^/]+$/.test(path) ||
    /\.(test|spec)\.(js|jsx|ts|tsx)$/.test(path)
  );
}

export function derivePytestNodeIds(
  unifiedDiff: string,
  headSourceByFile?: ReadonlyMap<string, string>,
): string[] {
  const ids = new Set<string>();
  let file = "";
  let className: string | null = null;
  let functionName: string | null = null;
  let hunkChanged = false;
  for (const line of unifiedDiff.split("\n")) {
    if (line.startsWith("+++ b/")) {
      file = line.slice(6);
      className = null;
      functionName = null;
      continue;
    }
    if (line.startsWith("@@")) {
      hunkChanged = false;
      continue;
    }
    if (line.startsWith("diff --git ")) {
      file = "";
      className = null;
      functionName = null;
      continue;
    }
    if (!file.endsWith(".py") || !testFile(file)) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      hunkChanged = true;
      const text = line.slice(1);
      const classMatch = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(text);
      if (classMatch !== null) className = classMatch[1] ?? null;
      const testMatch = /^\s*(?:async\s+)?def\s+(test[A-Za-z0-9_]*)\s*\(/.exec(text);
      if (testMatch !== null) {
        functionName = testMatch[1] ?? null;
        ids.add(`${file}::${className === null ? "" : `${className}::`}${functionName}`);
      }
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      hunkChanged = true;
    } else if (line.startsWith(" ")) {
      const text = line.slice(1);
      const classMatch = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(text);
      if (classMatch !== null) className = classMatch[1] ?? null;
      const testMatch = /^\s*(?:async\s+)?def\s+(test[A-Za-z0-9_]*)\s*\(/.exec(text);
      if (testMatch !== null) functionName = testMatch[1] ?? null;
      if (hunkChanged && functionName !== null) {
        ids.add(`${file}::${className === null ? "" : `${className}::`}${functionName}`);
      }
    }
  }
  const qualified = new Set<string>();
  for (const id of ids) {
    const [file, maybeClass, maybeFunction] = id.split("::");
    if (file === undefined) continue;
    const functionName = maybeFunction === undefined ? maybeClass : maybeFunction;
    if (functionName === undefined) continue;
    if (headSourceByFile === undefined) {
      qualified.add(id);
      continue;
    }
    const source = headSourceByFile.get(file);
    if (source === undefined) {
      qualified.add(`${file}::${functionName}`);
      continue;
    }
    const enclosingClasses: { readonly name: string; readonly indentation: number }[] = [];
    for (const sourceLine of source.split("\n")) {
      if (sourceLine.trim() === "") continue;
      const indentation = sourceLine.match(/^\s*/)?.[0].length ?? 0;
      while (
        enclosingClasses.length > 0 &&
        (enclosingClasses.at(-1)?.indentation ?? -1) >= indentation
      ) {
        enclosingClasses.pop();
      }
      const classMatch = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(sourceLine);
      if (classMatch !== null) {
        enclosingClasses.push({ name: classMatch[1] ?? "", indentation });
      }
      const functionMatch = /^\s*(?:async\s+)?def\s+(test[A-Za-z0-9_]*)\s*\(/.exec(sourceLine);
      if (functionMatch?.[1] === functionName) {
        break;
      }
    }
    const className = enclosingClasses.at(-1)?.name ?? null;
    qualified.add(
      className === null ? `${file}::${functionName}` : `${file}::${className}::${functionName}`,
    );
  }
  return [...qualified].sort();
}

async function dockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["info"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

function exitCode(error: unknown): number {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code?: unknown }).code;
    if (typeof code === "number") return code;
  }
  return 1;
}

export function stripLeadingV(version: string): string {
  return version.trim().replace(/^v/, "");
}

export function pep440VersionFromDescribe(described: string): string {
  const cleaned = stripLeadingV(described);
  if (cleaned === "") return "0.0.0";
  const distance = /^(.+)-(\d+)-g([0-9a-f]+)$/.exec(cleaned);
  const candidate =
    distance === null
      ? cleaned
      : `${stripLeadingV(distance[1] ?? "")}.post${distance[2]}+g${distance[3]}`;
  const pep440 =
    /^(?:[1-9]\d*!)?(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))*(?:(?:a|b|rc)[0-9]+)*(?:\.post[0-9]+)*(?:\.dev[0-9]+)*(?:\+[a-z0-9]+(?:[.-][a-z0-9]+)*)?$/i;
  return pep440.test(candidate) ? candidate : "0.0.0";
}

export async function describeCommitVersion(repoDir: string, sha: string): Promise<string> {
  try {
    const described = await execFileAsync("git", ["describe", "--tags", "--always", sha], {
      cwd: repoDir,
      timeout: 30_000,
    });
    return pep440VersionFromDescribe(described.stdout.trim());
  } catch {
    return "0.0.0";
  }
}

export function pytestPhaseStats(
  output: string,
  didRun: boolean,
): {
  readonly passed: number | null;
  readonly failed: number | null;
} {
  if (!didRun) return { passed: null, failed: null };
  const passed = /(\d+) passed/.exec(output);
  const failed = /(\d+) failed/.exec(output);
  if (passed !== null || failed !== null) {
    return {
      passed: Number.parseInt(passed?.[1] ?? "0", 10),
      failed: Number.parseInt(failed?.[1] ?? "0", 10),
    };
  }
  return { passed: null, failed: null };
}

export function pytestExitMeaning(code: number | null): string | null {
  switch (code) {
    case 2:
      return "pytest exit 2: collection or execution interrupted";
    case 3:
      return "pytest exit 3: internal error";
    case 4:
      return "pytest exit 4: usage error";
    case 5:
      return "pytest exit 5: no tests collected";
    default:
      return null;
  }
}

export function integrityPhaseReason(
  baseInstallExitCode: number | null,
  headInstallExitCode: number | null,
  baseExitCode: number | null,
  headExitCode: number | null,
): string | null {
  const baseMeaning = pytestExitMeaning(baseExitCode);
  if (baseMeaning !== null) return baseMeaning;
  const headMeaning = pytestExitMeaning(headExitCode);
  if (headMeaning !== null) return headMeaning;
  if (baseInstallExitCode !== 0 || headInstallExitCode !== 0) {
    if (baseInstallExitCode !== 0 && baseInstallExitCode !== null) {
      return `base install phase failed with exit code ${baseInstallExitCode}`;
    }
    if (headInstallExitCode !== 0 && headInstallExitCode !== null) {
      return `head install phase failed with exit code ${headInstallExitCode}`;
    }
    return "install phase did not complete";
  }
  if (baseExitCode !== 1) {
    return baseExitCode === 0
      ? "base phase passed; expected pytest exit 1 for a failing test"
      : `base phase returned unexpected pytest exit code ${baseExitCode}`;
  }
  if (headExitCode !== 0) {
    return headExitCode === 1
      ? "head phase has test failures; expected pytest exit 0"
      : `head phase returned unexpected pytest exit code ${headExitCode}`;
  }
  return null;
}

export async function runPrIntegrity(input: PrIntegrityInput): Promise<IntegrityResult> {
  if (input.noRun === true) {
    return parseIntegrityResult({
      findings: [],
      baseInstallExitCode: null,
      headInstallExitCode: null,
      baseExitCode: null,
      headExitCode: null,
      baseOutput: [],
      headOutput: [],
      installOutput: [],
      durationsMs: { baseInstall: 0, headInstall: 0, base: 0, head: 0 },
      baseVersion: null,
      headVersion: null,
      reason: "test run skipped (--no-run)",
      selectionMode: "none",
      selectedTests: 0,
      basePassed: null,
      baseFailed: null,
      headPassed: null,
      headFailed: null,
      cleanupWarning: null,
    });
  }
  const available = input.dockerAvailableCheck
    ? await input.dockerAvailableCheck()
    : await dockerAvailable();
  if (!available) {
    return parseIntegrityResult({
      findings: [],
      baseInstallExitCode: null,
      headInstallExitCode: null,
      baseExitCode: null,
      headExitCode: null,
      baseOutput: [],
      headOutput: [],
      installOutput: [],
      durationsMs: { baseInstall: 0, headInstall: 0, base: 0, head: 0 },
      baseVersion: null,
      headVersion: null,
      reason: "no sandbox available",
      selectionMode: "none",
      selectedTests: 0,
      basePassed: null,
      baseFailed: null,
      headPassed: null,
      headFailed: null,
      cleanupWarning: null,
    });
  }

  let diff = "";
  try {
    const diffResult = await execFileAsync(
      "git",
      ["diff", "--unified=3", input.baseSha, input.headSha],
      { cwd: input.repoDir, timeout: 30_000, maxBuffer: 10 * 1024 * 1024 },
    );
    diff = diffResult.stdout;
  } catch (error) {
    throw new Error(
      `Could not compute the PR diff with git: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }
  const findings = auditTestChanges(diff);
  const namesResult = await execFileAsync(
    "git",
    ["diff", "--name-only", "--diff-filter=ACMR", input.baseSha, input.headSha],
    { cwd: input.repoDir, timeout: 30_000, maxBuffer: 10 * 1024 * 1024 },
  );
  const testFiles = namesResult.stdout
    .split("\n")
    .map((name) => name.trim())
    .filter((name) => testFile(name));
  const workMount = await mkdtemp(join(tmpdir(), "signalkiln-pr-"));
  const baseDir = join(workMount, "base");
  const headDir = join(workMount, "head");
  let cleanupWarning: string | null = null;
  let resultValue: {
    findings: typeof findings;
    baseInstallExitCode: number | null;
    headInstallExitCode: number | null;
    baseExitCode: number | null;
    headExitCode: number | null;
    baseOutput: string[];
    headOutput: string[];
    installOutput: string[];
    durationsMs: { baseInstall: number; headInstall: number; base: number; head: number };
    baseVersion: string | null;
    headVersion: string | null;
    reason: string | null;
    selectionMode: "nodeids" | "files" | "none";
    selectedTests: number;
    basePassed: number | null;
    baseFailed: number | null;
    headPassed: number | null;
    headFailed: number | null;
    cleanupWarning: string | null;
  } | null = null;
  try {
    await mkdir(baseDir, { recursive: true });
    await mkdir(headDir, { recursive: true });
    await execFileAsync("git", ["worktree", "add", "--detach", baseDir, input.baseSha], {
      cwd: input.repoDir,
      timeout: 30_000,
    });
    await execFileAsync("git", ["worktree", "add", "--detach", headDir, input.headSha], {
      cwd: input.repoDir,
      timeout: 30_000,
    });
    for (const testFilePath of testFiles) {
      const target = join(baseDir, testFilePath);
      await mkdir(dirname(target), { recursive: true });
      await cp(join(headDir, testFilePath), target);
    }
    const headSourceByFile = new Map<string, string>();
    for (const testFilePath of testFiles) {
      try {
        headSourceByFile.set(testFilePath, await readFile(join(headDir, testFilePath), "utf8"));
      } catch {
        headSourceByFile.delete(testFilePath);
      }
    }
    const nodeIds = derivePytestNodeIds(diff, headSourceByFile);
    const selectionMode = nodeIds.length > 0 ? "nodeids" : testFiles.length > 0 ? "files" : "none";
    const targets = nodeIds.length > 0 ? nodeIds : testFiles;

    const baseVersion = await describeCommitVersion(input.repoDir, input.baseSha);
    const headVersion = await describeCommitVersion(input.repoDir, input.headSha);

    const baseInstallStarted = Date.now();
    let installOutput = "";
    let baseInstallExitCode: number | null = null;
    try {
      const baseInstall = await execFileAsync(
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
          `SETUPTOOLS_SCM_PRETEND_VERSION=${baseVersion}`,
          "--env",
          `SETUPTOOLS_SCM_PRETEND_VERSION_FOR=${baseVersion}`,
          "-v",
          `${workMount}:/w`,
          DOCKER_IMAGE,
          "sh",
          "-c",
          "python -m venv /w/.sk-venv-base && /w/.sk-venv-base/bin/python -m pip install -q -e /w/base pytest",
        ],
        { timeout: 600_000, maxBuffer: 10 * 1024 * 1024 },
      );
      installOutput = `${baseInstall.stdout}\n${baseInstall.stderr}`;
      baseInstallExitCode = 0;
    } catch (error) {
      baseInstallExitCode = exitCode(error);
      if (typeof error === "object" && error !== null && "stdout" in error) {
        const stdout = (error as { stdout?: unknown }).stdout;
        const stderr = (error as { stderr?: unknown }).stderr;
        installOutput = `${typeof stdout === "string" ? stdout : ""}\n${typeof stderr === "string" ? stderr : ""}`;
      }
    }
    const baseInstallDuration = Date.now() - baseInstallStarted;

    const headInstallStarted = Date.now();
    let headInstallExitCode: number | null = null;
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
          "python -m venv /w/.sk-venv-head && /w/.sk-venv-head/bin/python -m pip install -q -e /w/head pytest",
        ],
        { timeout: 600_000, maxBuffer: 10 * 1024 * 1024 },
      );
      installOutput = `${installOutput}\n${headInstall.stdout}\n${headInstall.stderr}`;
      headInstallExitCode = 0;
    } catch (error) {
      headInstallExitCode = exitCode(error);
      if (typeof error === "object" && error !== null && "stdout" in error) {
        const stdout = (error as { stdout?: unknown }).stdout;
        const stderr = (error as { stderr?: unknown }).stderr;
        installOutput = `${installOutput}\n${typeof stdout === "string" ? stdout : ""}\n${typeof stderr === "string" ? stderr : ""}`;
      }
    }
    const headInstallDuration = Date.now() - headInstallStarted;

    let baseOutput = "";
    let baseExitCode: number | null = null;
    const baseStarted = Date.now();
    if (baseInstallExitCode === 0 && headInstallExitCode === 0) {
      const args = buildTestDockerArgs(workMount, targets, "base");
      try {
        const base = await execFileAsync("docker", args, {
          timeout: 600_000,
          maxBuffer: 10 * 1024 * 1024,
        });
        baseOutput = `${base.stdout}\n${base.stderr}`;
        baseExitCode = 0;
      } catch (error) {
        baseExitCode = exitCode(error);
        if (typeof error === "object" && error !== null) {
          const stdout = (error as { stdout?: unknown }).stdout;
          const stderr = (error as { stderr?: unknown }).stderr;
          baseOutput = `${typeof stdout === "string" ? stdout : ""}\n${typeof stderr === "string" ? stderr : ""}`;
        }
      }
    }
    const baseDuration = Date.now() - baseStarted;

    let headOutput = "";
    let headExitCode: number | null = null;
    const headStarted = Date.now();
    if (baseInstallExitCode === 0 && headInstallExitCode === 0) {
      const args = buildTestDockerArgs(workMount, targets, "head");
      try {
        const head = await execFileAsync("docker", args, {
          timeout: 600_000,
          maxBuffer: 10 * 1024 * 1024,
        });
        headOutput = `${head.stdout}\n${head.stderr}`;
        headExitCode = 0;
      } catch (error) {
        headExitCode = exitCode(error);
        if (typeof error === "object" && error !== null) {
          const stdout = (error as { stdout?: unknown }).stdout;
          const stderr = (error as { stderr?: unknown }).stderr;
          headOutput = `${typeof stdout === "string" ? stdout : ""}\n${typeof stderr === "string" ? stderr : ""}`;
        }
      }
    }
    const headDuration = Date.now() - headStarted;

    const didBaseRun =
      baseInstallExitCode === 0 && headInstallExitCode === 0 && baseExitCode !== null;
    const didHeadRun =
      baseInstallExitCode === 0 && headInstallExitCode === 0 && headExitCode !== null;
    const baseStats = pytestPhaseStats(baseOutput, didBaseRun);
    const headStats = pytestPhaseStats(headOutput, didHeadRun);
    const baseCount =
      baseStats.passed !== null && baseStats.failed !== null
        ? baseStats.passed + baseStats.failed
        : 0;
    const headCount =
      headStats.passed !== null && headStats.failed !== null
        ? headStats.passed + headStats.failed
        : 0;
    const selectedTestCount =
      selectionMode === "nodeids"
        ? targets.length
        : baseCount > 0
          ? baseCount
          : headCount > 0
            ? headCount
            : targets.length;
    const reason = integrityPhaseReason(
      baseInstallExitCode,
      headInstallExitCode,
      baseExitCode,
      headExitCode,
    );
    resultValue = {
      findings,
      baseInstallExitCode,
      headInstallExitCode,
      baseExitCode,
      headExitCode,
      baseOutput: lastLines(baseOutput),
      headOutput: lastLines(headOutput),
      installOutput: usefulInstallOutput(installOutput),
      durationsMs: {
        baseInstall: baseInstallDuration,
        headInstall: headInstallDuration,
        base: baseDuration,
        head: headDuration,
      },
      baseVersion,
      headVersion,
      reason,
      selectionMode,
      selectedTests: selectedTestCount,
      basePassed: baseStats.passed,
      baseFailed: baseStats.failed,
      headPassed: headStats.passed,
      headFailed: headStats.failed,
      cleanupWarning,
    };
  } finally {
    try {
      await execFileAsync("git", ["worktree", "remove", "--force", baseDir], {
        cwd: input.repoDir,
      });
    } catch (error) {
      cleanupWarning = `Could not clean base worktree: ${error instanceof Error ? error.message : String(error)}`;
    }
    try {
      await execFileAsync("git", ["worktree", "remove", "--force", headDir], {
        cwd: input.repoDir,
      });
    } catch (error) {
      const detail = `Could not clean head worktree: ${error instanceof Error ? error.message : String(error)}`;
      cleanupWarning = cleanupWarning === null ? detail : `${cleanupWarning}; ${detail}`;
    }
    try {
      await rm(workMount, { recursive: true, force: true });
    } catch (error) {
      const detail = `Could not remove work directory: ${error instanceof Error ? error.message : String(error)}`;
      cleanupWarning = cleanupWarning === null ? detail : `${cleanupWarning}; ${detail}`;
    }
    if (resultValue !== null) {
      resultValue.cleanupWarning = cleanupWarning;
    }
  }
  if (resultValue === null) {
    throw new Error("PR integrity run completed without a result.");
  }
  return parseIntegrityResult(resultValue);
}

export function parseIntegrityResult(value: unknown): IntegrityResult {
  const parsed = integrityResultSchema.parse(value);
  let json = JSON.stringify(parsed);
  if (json.length <= INTEGRITY_RESULT_MAX_BYTES) return parsed;
  const baseOutput = parsed.baseOutput.slice(-40).map((line) => line.slice(0, 500));
  const headOutput = parsed.headOutput.slice(-40).map((line) => line.slice(0, 500));
  const installOutput = parsed.installOutput.slice(-40).map((line) => line.slice(0, 500));
  const capped = integrityResultSchema.parse({ ...parsed, baseOutput, headOutput, installOutput });
  json = JSON.stringify(capped);
  if (json.length <= INTEGRITY_RESULT_MAX_BYTES) return capped;
  return integrityResultSchema.parse({
    ...capped,
    findings: capped.findings.slice(0, 10).map((finding) => ({
      ...finding,
      detail: finding.detail.slice(0, 200),
    })),
    baseOutput: capped.baseOutput.slice(0, 10).map((line) => line.slice(0, 200)),
    headOutput: capped.headOutput.slice(0, 10).map((line) => line.slice(0, 200)),
    installOutput: capped.installOutput.slice(0, 10).map((line) => line.slice(0, 200)),
  });
}
