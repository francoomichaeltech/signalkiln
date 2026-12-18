import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Status from "./Status.tsx";

describe("Status", () => {
  it("renders the dot and the word for every status", () => {
    const verified = renderToStaticMarkup(createElement(Status, { status: "verified" }));
    expect(verified).toContain("Verified");
    expect(verified).toContain('aria-hidden="true"');
    expect(verified).toContain('data-status="verified"');

    const failed = renderToStaticMarkup(createElement(Status, { status: "failed" }));
    expect(failed).toContain("Failed");
    expect(failed).toContain('data-status="failed"');

    const unverified = renderToStaticMarkup(createElement(Status, { status: "unverified" }));
    expect(unverified).toContain("Unverified");
    expect(unverified).toContain('data-status="unverified"');
  });
});
