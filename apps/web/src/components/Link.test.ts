import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SiteLink, { isExternalHref } from "./Link.tsx";

describe("isExternalHref", () => {
  it("recognizes absolute URLs and nothing else", () => {
    expect(isExternalHref("https://github.com/francoomichaeltech/signalkiln")).toBe(true);
    expect(isExternalHref("http://example.com")).toBe(true);
    expect(isExternalHref("/demo")).toBe(false);
    expect(isExternalHref("/docs#workflows")).toBe(false);
    expect(isExternalHref("#overview")).toBe(false);
    expect(isExternalHref("demo/4")).toBe(false);
  });
});

describe("SiteLink", () => {
  it("opens external hrefs in a new tab with rel and a hidden note", () => {
    const markup = renderToStaticMarkup(
      createElement(
        SiteLink,
        { href: "https://github.com/francoomichaeltech/signalkiln" },
        "GitHub",
      ),
    );
    expect(markup).toContain('target="_blank"');
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain("(opens in a new tab)");
    expect(markup).toContain("GitHub");
  });

  it("keeps internal hrefs in the same tab", () => {
    const markup = renderToStaticMarkup(createElement(SiteLink, { href: "/demo" }, "Demo"));
    expect(markup).toContain('href="/demo"');
    expect(markup).not.toContain("target=");
    expect(markup).not.toContain("(opens in a new tab)");
  });
});
