export interface ExistingTag {
  readonly name: string;
  readonly createdAt: string;
}

export type ReportTagResolution =
  | {
      readonly tag: string;
      readonly source: string;
      readonly assumed: false;
      readonly kind: "single-text" | "claim" | "newest-text";
    }
  | {
      readonly tag: string;
      readonly source: string;
      readonly assumed: true;
      readonly kind: "latest-release";
    };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function newest(tags: ReadonlyArray<ExistingTag>): ExistingTag | null {
  return (
    [...tags].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.name.localeCompare(a.name),
    )[0] ?? null
  );
}

/** Selects a fallback tag deterministically from full report text and tag dates. */
export function resolveFallbackReportedTag(
  report: string,
  tags: ReadonlyArray<ExistingTag>,
  reportedAt: string,
): ReportTagResolution | null {
  const matches = new Set<string>();
  for (const tag of tags) {
    const pattern = new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(tag.name)}($|[^A-Za-z0-9])`, "m");
    if (pattern.test(report)) {
      matches.add(tag.name);
    }
  }
  const matched = tags.filter((tag) => matches.has(tag.name));
  if (matched.length === 1) {
    const tag = matched[0];
    if (tag !== undefined) {
      return {
        tag: tag.name,
        source: `version ${tag.name} found in the report text`,
        assumed: false,
        kind: "single-text",
      };
    }
  }
  if (matched.length > 1) {
    const tag = newest(matched);
    if (tag !== null) {
      return {
        tag: tag.name,
        source: `several versions in the report; searched from the newest, ${tag.name}`,
        assumed: false,
        kind: "newest-text",
      };
    }
  }
  const reportEpoch = Date.parse(reportedAt);
  const eligible = tags.filter((tag) => Date.parse(tag.createdAt) < reportEpoch);
  const latest = newest(eligible);
  if (latest !== null) {
    const older = [...eligible]
      .filter((tag) => tag.name !== latest.name)
      .sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.name.localeCompare(a.name),
      )[0];
    if (older === undefined) {
      return null;
    }
    return {
      tag: older.name,
      source:
        `no version in the report; searched from ${older.name}, ` +
        `the release before the latest (${latest.name})`,
      assumed: true,
      kind: "latest-release",
    };
  }
  return null;
}
