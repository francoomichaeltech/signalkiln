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

  it("scales to the requested height", () => {
    const markup = renderToStaticMarkup(createElement(Mark, { height: 20 }));
    expect(markup).toContain('height="20"');
    expect(markup).toContain('width="20"');
  });
});
