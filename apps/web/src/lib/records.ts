import type { CardRecordCheck, EvidenceCardRecord } from "@signalkiln/core/cardRecord";

// Pure helpers over the card records: display words, money, queue ordering,
// KPIs, per-model cost, and the demo markers. Nothing here fetches or
// mutates; every number comes from the records themselves.

export type CheckStatus = "verified" | "failed" | "unverified";

const STATUS_WORDS: Readonly<Record<CheckStatus, string>> = {
  verified: "Verified",
  failed: "Failed",
  unverified: "Unverified",
};

const CHECK_TITLES: Readonly<Record<string, string>> = {
  claims: "Claims",
  "already-fixed": "Already fixed",
  duplicate: "Duplicate",
  reproduction: "Reproduction",
  integrity: "Integrity",
};

export function statusWord(status: CheckStatus): string {
  return STATUS_WORDS[status] ?? status;
}

export function checkTitle(checkId: string): string {
  return CHECK_TITLES[checkId] ?? checkId;
}

/** A check served by no model is code only and cost nothing. */
export function modelText(servedModel: string | null): string {
  return servedModel ?? "no model";
}

/** The cost of a check as the provider reported it; code-only checks are $0. */
export function costText(servedModel: string | null, costUsd: number | null): string {
  if (costUsd === null) {
    return servedModel === null ? "$0" : "cost not reported";
  }
  return `$${costUsd.toFixed(4)}`;
}

export function checkSpend(check: CardRecordCheck): number {
  return check.costUsd ?? 0;
}

export function recordSpend(record: EvidenceCardRecord): number {
  return record.checks.reduce((total, check) => total + checkSpend(check), 0);
}

export function hasVerifiedFixOrDuplicate(record: EvidenceCardRecord): boolean {
  return record.checks.some(
    (check) =>
      check.status === "verified" && (check.id === "already-fixed" || check.id === "duplicate"),
  );
}

export function hasFailedCheck(record: EvidenceCardRecord): boolean {
  return record.checks.some((check) => check.status === "failed");
}

export function hasVerifiedReproduction(record: EvidenceCardRecord): boolean {
  return record.checks.some((check) => check.id === "reproduction" && check.status === "verified");
}

/**
 * Queue rank: items with a Failed check or a verified fix or duplicate come
 * first, then verified reproductions, then the rest. Pure.
 */
export function queueRank(record: EvidenceCardRecord): number {
  if (hasFailedCheck(record) || hasVerifiedFixOrDuplicate(record)) {
    return 0;
  }
  if (hasVerifiedReproduction(record)) {
    return 1;
  }
  return 2;
}

/** The demo table order: queue rank first, then item number. Pure. */
export function queueOrder(records: ReadonlyArray<EvidenceCardRecord>): EvidenceCardRecord[] {
  return [...records].sort(
    (left, right) => queueRank(left) - queueRank(right) || left.number - right.number,
  );
}

export type ItemKind = "all" | "issue" | "pull_request";

/** Applies the kind filter and the free-text filter. Pure. */
export function filterRecords(
  records: ReadonlyArray<EvidenceCardRecord>,
  kind: ItemKind,
  query: string,
): EvidenceCardRecord[] {
  const needle = query.trim().toLowerCase();
  return queueOrder(records).filter((record) => {
    if (kind !== "all" && record.kind !== kind) {
      return false;
    }
    if (needle === "") {
      return true;
    }
    const haystack = [String(record.number), record.title ?? "", ...record.labels]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

export interface DemoKpis {
  readonly items: number;
  readonly verifiedChecks: number;
  readonly failedChecks: number;
  readonly unverifiedChecks: number;
  readonly modelSpend: number;
}

/** The demo KPI row, computed from the records. Pure. */
export function demoKpis(records: ReadonlyArray<EvidenceCardRecord>): DemoKpis {
  const checks = records.flatMap((record) => record.checks);
  return {
    items: records.length,
    verifiedChecks: checks.filter((check) => check.status === "verified").length,
    failedChecks: checks.filter((check) => check.status === "failed").length,
    unverifiedChecks: checks.filter((check) => check.status === "unverified").length,
    modelSpend: checks.reduce((total, check) => total + checkSpend(check), 0),
  };
}

export interface CostByModelRow {
  readonly model: string;
  readonly cost: number | null;
}

/**
 * Cost per served model over all records, most expensive first. A model whose
 * checks reported no cost at all shows as cost not reported; code-only checks
 * (no model) show as no model with $0. Pure.
 */
export function costByModel(records: ReadonlyArray<EvidenceCardRecord>): CostByModelRow[] {
  const byModel = new Map<string, { cost: number; unreported: boolean }>();
  for (const record of records) {
    for (const check of record.checks) {
      const key = modelText(check.servedModel);
      const entry = byModel.get(key) ?? { cost: 0, unreported: false };
      if (check.costUsd === null) {
        if (check.servedModel !== null) {
          entry.unreported = true;
        }
      } else {
        entry.cost += check.costUsd;
      }
      byModel.set(key, entry);
    }
  }
  return [...byModel.entries()]
    .map(([model, entry]) => ({ model, cost: entry.unreported ? null : entry.cost }))
    .sort(
      (left, right) =>
        (right.cost ?? 0) - (left.cost ?? 0) || left.model.localeCompare(right.model),
    );
}

/** The display title; records without a title show their item number. Pure. */
export function recordTitle(record: EvidenceCardRecord): string {
  if (record.title !== null && record.title !== "") {
    return record.title;
  }
  return record.kind === "issue" ? `Issue ${record.number}` : `Pull request ${record.number}`;
}

/** Constructed demo pull requests are titled to say so. Pure. */
export function isConstructedDemo(record: EvidenceCardRecord): boolean {
  return record.kind === "pull_request" && (record.title ?? "").startsWith("Demo");
}

const FORK_SOURCE_PATTERN =
  /from (?:the )?fork ([A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)?)/i;

/**
 * The source of a fork pull request, when the record carries it in its title
 * or evidence text. Pure; returns null when the record says nothing.
 */
export function forkSourceOf(record: EvidenceCardRecord): string | null {
  const texts = [
    record.title ?? "",
    ...record.checks.flatMap((check) => check.evidence.map((line) => line.text)),
  ];
  for (const text of texts) {
    const match = FORK_SOURCE_PATTERN.exec(text);
    if (match !== null) {
      return (match[1] ?? "").replace(/[.,;:]+$/, "");
    }
  }
  return null;
}

const INTEGRITY_COUNTS_PATTERN =
  /^(\d+) of (\d+) selected tests fail before, (\d+) of (\d+) pass after/;

export interface IntegrityCounts {
  readonly baseFailed: number;
  readonly selected: number;
  readonly headPassed: number;
}

/**
 * The before-and-after test counts of an integrity check, parsed from the
 * evidence line that carries them. Pure; null when the line is absent.
 */
export function integrityCountsOf(record: EvidenceCardRecord): IntegrityCounts | null {
  for (const check of record.checks) {
    for (const line of check.evidence) {
      const match = INTEGRITY_COUNTS_PATTERN.exec(line.text);
      if (match !== null) {
        return {
          baseFailed: Number.parseInt(match[1] ?? "0", 10),
          selected: Number.parseInt(match[2] ?? "0", 10),
          headPassed: Number.parseInt(match[3] ?? "0", 10),
        };
      }
    }
  }
  return null;
}

/** The record the home page product shot shows: issue 7, else the most verified. */
export function productShotRecord(
  records: ReadonlyArray<EvidenceCardRecord>,
): EvidenceCardRecord | null {
  const issue7 = records.find((record) => record.number === 7 && record.kind === "issue");
  if (issue7 !== undefined) {
    return issue7;
  }
  return (
    [...records].sort(
      (left, right) =>
        right.checks.filter((check) => check.status === "verified").length -
          left.checks.filter((check) => check.status === "verified").length ||
        left.number - right.number,
    )[0] ?? null
  );
}

function checkById(record: EvidenceCardRecord, id: string): CardRecordCheck | null {
  return record.checks.find((check) => check.id === id) ?? null;
}

/**
 * The claim-check proof line from a record: how many quoted claims were
 * verified, and the tag they were verified at. Pure; null without claims.
 */
export function claimCheckProof(record: EvidenceCardRecord): string | null {
  const claims = checkById(record, "claims");
  if (claims === null) {
    return null;
  }
  const quoted = claims.evidence.filter((entry) => entry.quote !== null);
  if (quoted.length === 0) {
    return null;
  }
  const verified = quoted.filter((entry) => entry.text.startsWith("verified")).length;
  const treeLink = claims.evidence.find((entry) => entry.link?.kind === "tree");
  const at = treeLink?.link?.kind === "tree" ? ` at ${treeLink.link.tag}` : "";
  return `issue ${record.number} · ${verified} of ${quoted.length} verified${at}`;
}

/**
 * The already-fixed proof line from a verified record: the short commit SHA
 * and the release that first shipped it. Pure; null when not verified.
 */
export function alreadyFixedProof(record: EvidenceCardRecord): string | null {
  const fixed = checkById(record, "already-fixed");
  if (fixed === null || fixed.status !== "verified") {
    return null;
  }
  const commitLink = fixed.evidence.find((entry) => entry.link?.kind === "commit");
  const sha = commitLink?.link?.kind === "commit" ? commitLink.link.sha.slice(0, 7) : null;
  const releaseMatch = fixed.evidence
    .map((entry) => /first released in (\S+)/.exec(entry.text))
    .find((match) => match !== null);
  const release = releaseMatch?.[1]?.replace(/\.$/, "") ?? null;
  if (sha === null) {
    return null;
  }
  return `issue ${record.number} · ${sha}${release === null ? "" : ` · ${release}`}`;
}

/**
 * The reproduction proof line from a verified reproduction: the last-line
 * marker on the reported tag and on HEAD. Pure; null when not verified.
 */
export function reproductionProof(record: EvidenceCardRecord): string | null {
  const reproduction = checkById(record, "reproduction");
  if (reproduction === null || reproduction.status !== "verified") {
    return null;
  }
  const text = reproduction.evidence.map((entry) => entry.text).join(" ");
  const reported = /reported last line ([A-Z_]+)/.exec(text)?.[1];
  const head = /HEAD last line ([A-Z_]+)/.exec(text)?.[1];
  if (reported === undefined || head === undefined) {
    return null;
  }
  return reported === head
    ? `issue ${record.number} · ${reported} on both`
    : `issue ${record.number} · ${reported} on the reported tag`;
}

/** The ask-back proof line: the first record carrying the needs-evidence label. Pure. */
export function askBackProof(records: ReadonlyArray<EvidenceCardRecord>): string | null {
  const record = records.find((candidate) => candidate.labels.includes("needs-evidence"));
  return record === undefined ? null : `issue ${record.number} · labelled needs-evidence`;
}
