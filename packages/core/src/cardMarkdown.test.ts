import { describe, expect, it } from "vitest";
import { type BuildEvidenceCardInput, buildEvidenceCard } from "./card.ts";
import { EVIDENCE_CARD_MARKER, MAX_QUOTE_CHARACTERS, renderCardMarkdown } from "./cardMarkdown.ts";

const HOSTILE_QUOTE =
  "crash in parse_date <script>alert(1)</script> [docs](https://evil.example) @maintainer";

function input(quote: string, reason: string): BuildEvidenceCardInput {
  return {
    item: { number: 2863, kind: "issue" },
    claims: {
      ran: true,
      reason: null,
      ref: "24.1.1",
      claims: [
        {
          kind: "symbol",
          value: quote,
          status: "verified",
          reason: "Found the symbol.",
          checkable: true,
          path: "src/dates.py",
          line: 120,
        },
        {
          kind: "error",
          value: "ValueError: invalid format",
          status: "unverified",
          // Machine text carrying contributor-derived wording: rendered
          // outside any code span, so it must be neutralized too.
          reason: `Reported ${reason}`,
          checkable: true,
          path: null,
          line: null,
        },
      ],
      servedModel: "glm-5p3",
      costUsd: 0.01,
    },
    fixed: {
      ran: true,
      reason: null,
      verified: true,
      commit: "2623269dab4de9d47750b1a8af5ae44240e13cf6",
      releaseTag: "26.10.0",
      servedModel: "glm-5p3",
      // The provider reported no cost for this call.
      costUsd: null,
    },
    duplicate: {
      ran: false,
      reason: "no corpus",
      verified: false,
      duplicateOf: null,
      servedModel: null,
      costUsd: null,
    },
  };
}

const OPTIONS = { repoUrl: "https://github.com/psf/black", ref: "24.1.1" };

describe("renderCardMarkdown", () => {
  it("starts with the hidden marker and ends with the footer", () => {
    const markdown = renderCardMarkdown(
      buildEvidenceCard(input("parse_date", "the error")),
      OPTIONS,
    );
    expect(EVIDENCE_CARD_MARKER).toBe("<!-- signalkiln:evidence-card v1 -->");
    expect(markdown.startsWith(`${EVIDENCE_CARD_MARKER}\n`)).toBe(true);
    expect(
      markdown
        .trimEnd()
        .endsWith(
          "SignalKiln reports evidence only. It never closes, approves or merges anything.",
        ),
    ).toBe(true);
  });

  it("renders one table of checks with status words, evidence links, model and cost", () => {
    const markdown = renderCardMarkdown(
      buildEvidenceCard(input("parse_date", "the error")),
      OPTIONS,
    );
    expect(markdown).toContain("| Check | Status | Evidence | Model | Cost |");
    // The claims status cell carries its counts; the others stay plain.
    expect(markdown).toContain("| Claims | Verified (1 of 2 checked) |");
    expect(markdown).toContain("| Already fixed | Verified |");
    expect(markdown).toContain("| Duplicate | Unverified |");
    expect(markdown).toContain(
      "[`src/dates.py:120`](https://github.com/psf/black/blob/24.1.1/src/dates.py#L120)",
    );
    expect(markdown).toContain(
      "[`2623269`](https://github.com/psf/black/commit/2623269dab4de9d47750b1a8af5ae44240e13cf6)",
    );
    expect(markdown).toContain("`glm-5p3`");
    expect(markdown).toContain("no corpus");
    expect(markdown).toContain("Evidence card for issue #2863");
    expect(markdown).toContain("| no model | $0 |");
    expect(markdown).not.toContain("| none | cost not reported |");
  });

  it("renders costs as US dollars rounded to 4 decimals, and a null cost as cost not reported", () => {
    const markdown = renderCardMarkdown(
      buildEvidenceCard(input("parse_date", "the error")),
      OPTIONS,
    );
    expect(markdown).toContain("cost not reported");
    // The claims check reported a cost, so it shows the rounded dollar amount.
    expect(markdown).toContain("| $0.0100 |");
    // A four-decimal cost renders exactly as reported.
    const withFraction = renderCardMarkdown(
      buildEvidenceCard({
        ...input("parse_date", "the error"),
        claims: { ...input("parse_date", "the error").claims, costUsd: 0.0035 },
      }),
      OPTIONS,
    );
    expect(withFraction).toContain("| $0.0035 |");
  });

  it("links a verified version claim to the tag tree, never to blob/<tag>/<tag>", () => {
    const base = input("parse_date", "the error");
    const markdown = renderCardMarkdown(
      buildEvidenceCard({
        ...base,
        claims: {
          ...base.claims,
          claims: [
            {
              kind: "version",
              value: "26.10.0",
              status: "verified",
              reason: "Found the version tag 26.10.0.",
              checkable: true,
              path: "26.10.0",
              line: null,
            },
          ],
        },
      }),
      OPTIONS,
    );
    expect(markdown).toContain("[`26.10.0`](https://github.com/psf/black/tree/26.10.0)");
    expect(markdown).not.toContain("blob/26.10.0/26.10.0");
  });

  it("neutralizes @mentions, raw HTML and markdown links in quotes", () => {
    const markdown = renderCardMarkdown(
      buildEvidenceCard(input(HOSTILE_QUOTE, HOSTILE_QUOTE)),
      OPTIONS,
    );
    // Mentions are broken everywhere, so nobody can be notified through the card.
    expect(markdown).not.toMatch(/@[A-Za-z0-9_-]+/);
    expect(markdown).toContain("(at)maintainer");
    // In the quote, HTML and the link stay literal inside the code span.
    expect(markdown).toContain("<script>alert(1)</script>");
    expect(markdown).toContain("[docs](https://evil.example)");
    // In plain evidence text, the link is dead (shown as text with a broken
    // URL) and the HTML is escaped, so neither can render.
    expect(markdown).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(markdown).toContain("docs (https://");
    expect(markdown).toContain("evil.example)");
    // No live markdown link points at contributor-chosen URLs outside a code
    // span: the only occurrence of the link syntax sits inside the quote's
    // code span, where it renders as literal text.
    const outsideCodeSpans = markdown.replace(/`[^`]*`/g, "");
    expect(outsideCodeSpans).not.toContain("](https://evil.example)");
  });

  it("keeps backticks inside a quote inside the code span", () => {
    const markdown = renderCardMarkdown(
      buildEvidenceCard(input("parse`_date", "the error")),
      OPTIONS,
    );
    // The delimiter run is longer than any run inside the quote.
    expect(markdown).toContain("``parse`_date``");
  });

  it("caps every quote at 200 characters", () => {
    const quote = "x".repeat(600);
    expect(quote.length).toBeGreaterThan(MAX_QUOTE_CHARACTERS);
    const markdown = renderCardMarkdown(buildEvidenceCard(input(quote, "the error")), OPTIONS);
    const rendered = markdown.match(/`x+\.{3}`/);
    expect(rendered).not.toBeNull();
    // The quote content (everything between the delimiters) is capped.
    expect((rendered?.[0]?.length ?? 0) - 2).toBe(MAX_QUOTE_CHARACTERS);
  });

  it("renders links as plain text when no repository URL is known", () => {
    const markdown = renderCardMarkdown(buildEvidenceCard(input("parse_date", "the error")), {
      repoUrl: "",
      ref: "24.1.1",
    });
    expect(markdown).not.toContain("](https://");
    expect(markdown).toContain("`src/dates.py:120`");
    expect(markdown).toContain("`2623269`");
  });
});
