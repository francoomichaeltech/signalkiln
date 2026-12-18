import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Mark from "./Mark.tsx";

describe("Mark", () => {
  it("renders as an inline SVG with solid fill and no gradient", () => {
    const markup = renderToStaticMarkup(createElement(Mark, {}));
    expect(markup).toContain("<svg");
    expect(markup).toContain('fill="currentColor"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).not.toContain("gradient");
    expect(markup).not.toContain("url(#");
  });

  it("defaults to 22px tall and scales width with the proportions", () => {
    const defaultMarkup = renderToStaticMarkup(createElement(Mark, {}));
    expect(defaultMarkup).toContain('height="22"');
    expect(defaultMarkup).toContain('width="23.22"');
    const scaled = renderToStaticMarkup(createElement(Mark, { height: 26 }));
    expect(scaled).toContain('height="26"');
    expect(scaled).toContain('width="27.44"');
  });
});
