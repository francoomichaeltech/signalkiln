import type { CliOptions } from "./args.ts";
import { mapIssue } from "./mapIssue.ts";
import type { RawComment } from "./rawComment.ts";
import type { RawIssue } from "./rawIssue.ts";
import type { IssueRecord } from "./record.ts";
import {
  applyCanonicalTimelineInversion,
  maintainerDuplicateReference,
} from "./resolveDuplicateOf.ts";

/**
 * I/O is injected so the export flow can be tested without the network or a
 * filesystem.
 */
export interface ExportDependencies {
  readonly fetchClosedIssues: (repo: string, since: string, until: string) => Promise<RawIssue[]>;
  readonly fetchIssueComments: (repo: string, issueNumber: number) => Promise<RawComment[]>;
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
 * Resolves duplicate targets that the timeline inversion could not. Only
 * isDuplicate issues without a duplicateOf are looked up, and only a
 * maintainer's comment can name the target. Pure apart from the injected
 * comment fetching, which happens sequentially to be gentle on the API.
 */
async function resolveFromComments(
  records: ReadonlyArray<IssueRecord>,
  repo: string,
  dependencies: ExportDependencies,
): Promise<IssueRecord[]> {
  const unresolved = records.filter((record) => record.isDuplicate && record.duplicateOf === null);
  if (unresolved.length > 0) {
    dependencies.log(
      `Resolving duplicate targets from maintainer comments for ${unresolved.length} issues.`,
    );
  }
  const resolved: IssueRecord[] = [];
  for (const record of records) {
    if (!record.isDuplicate || record.duplicateOf !== null) {
      resolved.push(record);
      continue;
    }
    const comments = await dependencies.fetchIssueComments(repo, record.number);
    const reference = maintainerDuplicateReference(comments, record.number);
    resolved.push(
      reference === null
        ? record
        : {
            ...record,
            duplicateOf: reference,
            duplicateOfSource: "maintainer-comment",
          },
    );
  }
  return resolved;
}

/**
 * Runs the export: fetch raw issues, map them to records, fill duplicateOf by
 * inverting duplicatedBy across the export, fall back to maintainer comments
 * for isDuplicate issues still without a target, and write everything sorted
 * by issue number as JSON Lines.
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
  const mapped = rawIssues.map((issue) => mapIssue(issue, options.repo));
  const inverted = applyCanonicalTimelineInversion(mapped);
  const records = await resolveFromComments(inverted, options.repo, dependencies);
  await dependencies.writeFile(options.out, recordsToLines(records));
  dependencies.log(
    `Exported ${records.length} closed issues from ${options.repo} to ${options.out}.`,
  );
}
