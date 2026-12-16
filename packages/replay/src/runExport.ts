import type { CliOptions } from "./args.ts";
import { mapIssue } from "./mapIssue.ts";
import type { RawIssue } from "./rawIssue.ts";
import type { IssueRecord } from "./record.ts";

/**
 * I/O is injected so the export flow can be tested without the network or a
 * filesystem.
 */
export interface ExportDependencies {
  readonly fetchClosedIssues: (repo: string, since: string, until: string) => Promise<RawIssue[]>;
  readonly writeFile: (path: string, contents: string) => Promise<void>;
  readonly log: (message: string) => void;
}

/**
 * Renders records as JSON Lines, sorted by issue number, one object per line.
 */
export function recordsToLines(records: ReadonlyArray<IssueRecord>): string {
  const sorted = [...records].sort((a, b) => a.number - b.number);
  if (sorted.length === 0) {
    return "";
  }
  return `${sorted.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

/**
 * Runs the export: fetch raw issues, map them to records, write them sorted by
 * issue number as JSON Lines.
 */
export async function runExport(
  options: CliOptions,
  dependencies: ExportDependencies,
): Promise<void> {
  const rawIssues = await dependencies.fetchClosedIssues(
    options.repo,
    options.since,
    options.until,
  );
  const records = rawIssues.map((issue) => mapIssue(issue, options.repo));
  await dependencies.writeFile(options.out, recordsToLines(records));
  dependencies.log(
    `Exported ${records.length} closed issues from ${options.repo} to ${options.out}.`,
  );
}
