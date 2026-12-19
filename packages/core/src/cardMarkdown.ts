import type {
  EvidenceCard,
  EvidenceCardCheck,
  EvidenceCardEvidence,
  EvidenceCardLink,
} from "./card.ts";

/** The hidden marker every rendered card starts with, for later updates. */
export const EVIDENCE_CARD_MARKER = "<!-- signalkiln:evidence-card v1 -->";

/** Contributor quotes are capped at this many characters in the card. */
export const MAX_QUOTE_CHARACTERS = 200;

export interface CardMarkdownOptions {
  /** Repository web URL, for example https://github.com/owner/name. Empty for no links. */
  readonly repoUrl: string;
  /** Ref the file links point at, for example a tag name or HEAD. */
  readonly ref: string;
}

const STATUS_WORDS: Readonly<Record<string, string>> = {
  verified: "Verified",
  failed: "Failed",
  unverified: "Unverified",
};

function capQuote(text: string): string {
  if (text.length <= MAX_QUOTE_CHARACTERS) {
    return text;
  }
  return `${text.slice(0, MAX_QUOTE_CHARACTERS - 3)}...`;
}

/**
 * Breaks @mentions so contributor text can never notify anyone: the at sign
 * becomes "(at)". Pure.
 */
function neutralizeMentions(text: string): string {
  return text.replace(/@([A-Za-z0-9_-]+)/g, "(at)$1");
}

/**
 * Neutralizes contributor text rendered outside a code span: markdown links
 * and images become plain text, bare URLs cannot autolink, raw HTML is
 * escaped, and @mentions are broken. Pure.
 */
function neutralizeText(text: string): string {
  return neutralizeMentions(text)
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, "$1 ($2)")
    .replace(/(https?:\/\/)/g, "$1\u200b")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Wraps text in a markdown code span, choosing a backtick run longer than any
 * inside the text and padding when the content touches a backtick, so the
 * content cannot break out of the span. Pure.
 */
function codeSpan(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const delimiter = "`".repeat(Math.max(1, longest + 1));
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${delimiter}${pad}${text}${pad}${delimiter}`;
}

/**
 * Renders a contributor quote: capped at 200 characters, @mentions broken,
 * and wrapped in a code span so backticks, raw HTML and markdown links inside
 * it render as literal text. Pure.
 */
function renderQuote(text: string): string {
  return codeSpan(neutralizeMentions(capQuote(text)));
}

function encodeRef(ref: string): string {
  return encodeURIComponent(ref);
}

function encodePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function linkTargetText(link: EvidenceCardLink): string {
  switch (link.kind) {
    case "file":
      return link.line === null ? link.path : `${link.path}:${link.line}`;
    case "commit":
      return link.sha.slice(0, 7);
    case "issue":
      return `#${link.number}`;
    case "tree":
      return link.tag;
  }
}

function renderLink(link: EvidenceCardLink, options: CardMarkdownOptions): string {
  const text = linkTargetText(link);
  if (options.repoUrl === "") {
    // No repository URL: show the target as plain text, never as a link.
    return codeSpan(text);
  }
  switch (link.kind) {
    case "file": {
      const fragment = link.line === null ? "" : `#L${link.line}`;
      const href = `${options.repoUrl}/blob/${encodeRef(options.ref)}/${encodePath(link.path)}${fragment}`;
      return `[${codeSpan(text)}](${href})`;
    }
    case "commit":
      return `[${codeSpan(text)}](${options.repoUrl}/commit/${link.sha})`;
    case "issue":
      return `[${codeSpan(text)}](${options.repoUrl}/issues/${link.number})`;
    // A version claim points at the tag itself: the tree view of the tag,
    // never blob/<tag>/<tag>.
    case "tree":
      return `[${codeSpan(text)}](${options.repoUrl}/tree/${encodeRef(link.tag)})`;
  }
}

function renderEntry(entry: EvidenceCardEvidence, options: CardMarkdownOptions): string {
  const parts: string[] = [];
  if (entry.quote !== null) {
    parts.push(renderQuote(entry.quote));
  }
  parts.push(neutralizeText(entry.text));
  if (entry.link !== null) {
    parts.push(renderLink(entry.link, options));
  }
  return parts.join(" ");
}

function renderCost(costUsd: number | null): string {
  // US dollars rounded to 4 decimals for display; totals use unrounded values.
  return costUsd === null ? "cost not reported" : `$${costUsd.toFixed(4)}`;
}

export function renderModelAndCost(
  servedModel: string | null,
  costUsd: number | null,
): { readonly model: string; readonly cost: string } {
  if (servedModel === null) {
    return { model: "no model", cost: "$0" };
  }
  return { model: codeSpan(servedModel), cost: renderCost(costUsd) };
}

function renderCheckRow(check: EvidenceCardCheck, options: CardMarkdownOptions): string {
  const statusWord = STATUS_WORDS[check.status] ?? check.status;
  const status = check.statusDetail === null ? statusWord : `${statusWord} (${check.statusDetail})`;
  const evidence =
    check.evidence.length === 0
      ? "no evidence recorded"
      : check.evidence.map((entry) => renderEntry(entry, options)).join("<br>");
  const attribution = renderModelAndCost(check.servedModel, check.costUsd);
  return `| ${neutralizeText(check.title)} | ${status} | ${evidence} | ${attribution.model} | ${attribution.cost} |`;
}

/**
 * Renders the card's Labels line from the decided labels, one code span per
 * label, or "none". Shared by the full render and by updates that rewrite the
 * line in place. Pure.
 */
export function renderLabelsLine(labels: ReadonlyArray<string>): string {
  const rendered = labels.length === 0 ? "none" : labels.map((label) => codeSpan(label)).join(", ");
  return `**Labels:** ${rendered}`;
}

/**
 * Renders an Evidence Card as GitHub markdown. The output starts with the
 * hidden marker, shows one table of checks with the status as a word and the
 * evidence links, and ends with the footer that SignalKiln never closes,
 * approves or merges anything. Contributor text (quotes, evidence text,
 * summary, ask-back) is data: quotes are capped and rendered in code spans
 * with backticks escaped, and @mentions, raw HTML and markdown links are
 * neutralized. Pure.
 */
export function renderCardMarkdown(card: EvidenceCard, options: CardMarkdownOptions): string {
  const itemKind = card.item.kind === "pr" ? "PR" : "issue";
  const lines: string[] = [
    EVIDENCE_CARD_MARKER,
    "",
    `### Evidence card for ${itemKind} #${card.item.number}`,
    "",
    "| Check | Status | Evidence | Model | Cost |",
    "| ----- | ------ | -------- | ----- | ---- |",
  ];
  for (const check of card.checks) {
    lines.push(renderCheckRow(check, options));
  }
  lines.push("");
  lines.push(`**Summary:** ${neutralizeText(card.summary)}`);
  lines.push("");
  lines.push(renderLabelsLine(card.labels));
  if (card.askBack !== null) {
    lines.push("");
    lines.push(`**Question for the reporter:** ${neutralizeText(card.askBack)}`);
  }
  lines.push("");
  lines.push("SignalKiln reports evidence only. It never closes, approves or merges anything.");
  return `${lines.join("\n")}\n`;
}
