import { calendarDate, isCalendarDate } from "./dates.ts";

export interface CliOptions {
  readonly repo: string;
  readonly since: string;
  readonly until: string;
  readonly out: string;
}

const USAGE =
  "Usage: pnpm --filter @signalkiln/replay export -- --repo OWNER/NAME --since YYYY-MM-DD --until YYYY-MM-DD --out PATH";

const REPO_PATTERN = /^[^/\s]+\/[^/\s]+$/;

function requireOption(values: ReadonlyMap<string, string>, name: string): string {
  const value = values.get(name);
  if (value === undefined) {
    throw new Error(`Missing required option --${name}. ${USAGE}`);
  }
  return value;
}

/**
 * Parses and validates CLI options. Supports both "--name value" and
 * "--name=value" forms. Throws errors that name the problem and show usage.
 */
export function parseArgs(argv: ReadonlyArray<string>): CliOptions {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    // The loop bound guarantees the value exists, but noUncheckedIndexedAccess
    // types it as possibly undefined, so the check is needed to satisfy the
    // compiler.
    const argument = argv[index];
    if (argument === undefined) {
      continue;
    }
    // pnpm forwards the "--" separator it uses for script arguments to the
    // script itself, so treat it as an end-of-options marker and skip it.
    if (argument === "--") {
      continue;
    }
    let name: string;
    let value: string | undefined;
    const separatorIndex = argument.indexOf("=");
    if (argument.startsWith("--") && separatorIndex !== -1) {
      name = argument.slice(2, separatorIndex);
      value = argument.slice(separatorIndex + 1);
    } else if (argument.startsWith("--")) {
      name = argument.slice(2);
      value = argv[index + 1];
      index += 1;
    } else {
      throw new Error(`Unexpected argument "${argument}". ${USAGE}`);
    }
    if (value === undefined || value === "") {
      throw new Error(`Option --${name} needs a value. ${USAGE}`);
    }
    if (values.has(name)) {
      throw new Error(`Option --${name} was given more than once. ${USAGE}`);
    }
    values.set(name, value);
  }

  const repo = requireOption(values, "repo");
  const since = requireOption(values, "since");
  const until = requireOption(values, "until");
  const out = requireOption(values, "out");

  if (!REPO_PATTERN.test(repo)) {
    throw new Error(
      `--repo must look like OWNER/NAME, for example pypa/pip. Got "${repo}". ${USAGE}`,
    );
  }
  if (!isCalendarDate(since)) {
    throw new Error(`--since must be a calendar date in YYYY-MM-DD form. Got "${since}". ${USAGE}`);
  }
  if (!isCalendarDate(until)) {
    throw new Error(`--until must be a calendar date in YYYY-MM-DD form. Got "${until}". ${USAGE}`);
  }
  if (calendarDate(since).getTime() > calendarDate(until).getTime()) {
    throw new Error(
      `--since (${since}) is after --until (${until}). Swap them and try again. ${USAGE}`,
    );
  }
  return { repo, since, until, out };
}
