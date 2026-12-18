// Copy for the site, taken from the approved design (apps/web/design/site.html).
// Numbers are never stored here: they are read from the data files or the
// sourced quotes at render time.

export const REPOSITORY_URL = "https://github.com/francoomichaeltech/signalkiln";
export const DEMO_REPOSITORY_URL = "https://github.com/francoomichaeltech/signalkiln-demo";
export const INSTALL_USES = "uses: francoomichaeltech/signalkiln@main";

export interface Quote {
  readonly text: string;
  readonly source: string;
}

export const QUOTES: ReadonlyArray<Quote> = [
  {
    text: "Has basically made the security list almost entirely unmanageable, with enormous duplication.",
    source: "Linus Torvalds · CNX Software, December 2, 2026",
  },
  {
    text: "20 to 50 reports in a week could be a full day just reviewing.",
    source: "RubyGems maintainers · LeadDev, February 17, 2026",
  },
  {
    text: 'Make "the LLM+reporter do a larger share of the work to reduce the time spent triaging."',
    source: "Willy Tarreau · The Register, April 6, 2026",
  },
];

export type CheckIcon = "search" | "link" | "overlap" | "terminal" | "diff" | "chat";

export interface CheckFeature {
  readonly icon: CheckIcon;
  readonly title: string;
  readonly sentence: string;
}

export const CHECK_FEATURES: ReadonlyArray<CheckFeature> = [
  {
    icon: "search",
    title: "Claim check",
    sentence: "Files, symbols, flags, and versions are looked up at the version the reporter used.",
  },
  {
    icon: "link",
    title: "Already fixed",
    sentence:
      "Commits after the reported release are searched for the fix, and the card names the release that shipped it.",
  },
  {
    icon: "overlap",
    title: "Duplicates",
    sentence: "A match must quote the same text from both items. Nothing is closed for you.",
  },
  {
    icon: "terminal",
    title: "Reproduction",
    sentence:
      "The reporter's own input runs on the reported tag and on HEAD, with the network off.",
  },
  {
    icon: "diff",
    title: "Pull request integrity",
    sentence:
      "New tests must fail before the change and pass after it. Skipped or deleted tests are flagged.",
  },
  {
    icon: "chat",
    title: "Ask-back",
    sentence: "When evidence is missing, the card asks the contributor for exactly that, once.",
  },
];

export interface Step {
  readonly number: number;
  readonly title: string;
  readonly sentence: string;
}

export const STEPS: ReadonlyArray<Step> = [
  {
    number: 1,
    title: "An item arrives",
    sentence: "A new or edited issue, or a pull request, starts the workflow in your repository.",
  },
  {
    number: 2,
    title: "The model proposes",
    sentence:
      "It lists the claims, picks candidate fixes and duplicates, and writes a short reproduction script.",
  },
  {
    number: 3,
    title: "Code verifies",
    sentence:
      "Searches, git history, exit codes, and test results decide each status. Nothing else can.",
  },
  {
    number: 4,
    title: "One card is posted",
    sentence:
      "The same comment is edited on every run, with labels only from checks that proved them.",
  },
];

export const SECURITY_STATEMENTS: ReadonlyArray<string> = [
  "Contributor code never runs where your model key lives.",
  "Tests and scripts run in a container with the network disabled.",
  "Report text reaches the model as data, never as instructions.",
  "No pull_request_target. No write access for contributor code.",
];

export interface FaqEntry {
  readonly question: string;
  readonly answer: string;
}

export const FAQ: ReadonlyArray<FaqEntry> = [
  {
    question: "What does it cost?",
    answer:
      "SignalKiln is free and open source. You pay your model provider for the calls it makes. On the demo repository a full issue card cost between about $0.003 and $0.06 in model calls. Pull request integrity makes no model calls.",
  },
  {
    question: "Which models does it use?",
    answer:
      "By default, open-weight models on Fireworks with automatic routing. The card names the model that served each check. Any OpenAI-compatible endpoint works, including one you host yourself.",
  },
  {
    question: "Does it work on private repositories?",
    answer:
      "Yes. It runs on your own GitHub Actions runners with your repository's token. Only text taken from the report is sent to the model provider you configure. Your code stays on the runner.",
  },
  {
    question: "Will it close, approve, or merge anything?",
    answer: "Never. It edits one comment per item and adds or removes only its own labels.",
  },
  {
    question: "Which languages are supported?",
    answer:
      "Claim, already-fixed, duplicate, and ask-back checks work for any language. Reproduction and the before-and-after test run support Python today. The weakened-test audit also reads JavaScript and TypeScript.",
  },
  {
    question: "Can a contributor trick it?",
    answer:
      "Report text is passed to the model as data, not instructions, and the model never sets a status. Asking the bot to mark something verified changes nothing.",
  },
  {
    question: "Is it safe to test a pull request from a fork?",
    answer:
      "Yes. Its tests run in a job with no secrets and a read-only token, inside a container with the network disabled. A separate job posts the result only after validating it.",
  },
  {
    question: "How do I remove it?",
    answer: "Delete the three workflow files. Existing cards stay as ordinary comments.",
  },
];

export const KNOWN_LIMITS: ReadonlyArray<string> = [
  "The already-fixed check sends at most 40 candidate commits to the model. A fix outside them is not found.",
  "Reproduction and the before-and-after test run support Python only.",
  "Reproduction scripts are written by a model. Code validates them and limits them to a temporary directory, but a weak script can miss a real bug.",
  "Very long reports can stop the model at its token limit. The card then says so.",
  "Matching rules were tuned on psf/black and measured on small samples.",
];

export const MODES: ReadonlyArray<{
  readonly mode: string;
  readonly event: string;
  readonly secrets: string;
  readonly does: string;
}> = [
  {
    mode: "check",
    event: "issues",
    secrets: "Model key",
    does: "Claims, already fixed, duplicates, ask-back; writes the card and a reproduction plan",
  },
  {
    mode: "reproduce",
    event: "issues",
    secrets: "None",
    does: "Runs the planned script in the sandbox on the reported tag and on HEAD",
  },
  {
    mode: "finalize",
    event: "issues",
    secrets: "None",
    does: "Adds the reproduction result to the same card",
  },
  {
    mode: "integrity",
    event: "pull_request",
    secrets: "None",
    does: "Runs the change's tests before and after; audits the diff for weakened tests",
  },
  {
    mode: "integrity-report",
    event: "workflow_run",
    secrets: "None",
    does: "Validates the result and posts the pull request card",
  },
];

export const PERMISSIONS: ReadonlyArray<{
  readonly job: string;
  readonly permissions: string;
}> = [
  { job: "evidence", permissions: "contents: read, issues: write" },
  { job: "reproduce, integrity", permissions: "contents: read" },
  { job: "finalize", permissions: "contents: read, issues: write" },
  {
    job: "report",
    permissions: "actions: read, contents: read, pull-requests: write, issues: write",
  },
];
