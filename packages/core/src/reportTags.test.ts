import { describe, expect, it } from "vitest";
import { resolveFallbackReportedTag } from "./reportTags.ts";

const tags = [
  { name: "v1.0.0", createdAt: "2022-01-01T00:00:00Z" },
  { name: "v2.0.0", createdAt: "2023-01-01T00:00:00Z" },
];

describe("resolveFallbackReportedTag", () => {
  it("picks one tag found in report text", () => {
    const resolved = resolveFallbackReportedTag(
      "Running v2.0.0 failed",
      tags,
      "2024-01-01T00:00:00Z",
    );
    expect(resolved).toMatchObject({
      tag: "v2.0.0",
      source: "version v2.0.0 found in the report text",
      assumed: false,
    });
  });

  it("picks the newest of several tags found in report text by tag date", () => {
    const resolved = resolveFallbackReportedTag(
      "Both v1.0.0 and v2.0.0 fail",
      tags,
      "2024-01-01T00:00:00Z",
    );
    expect(resolved).toMatchObject({
      tag: "v2.0.0",
      source: "several versions in the report; searched from the newest, v2.0.0",
      assumed: false,
    });
  });

  it("assumes the release before the latest release before the report time", () => {
    const resolved = resolveFallbackReportedTag(
      "The formatter crashes",
      [...tags, { name: "v3.0.0", createdAt: "2024-01-01T00:00:00Z" }],
      "2024-06-01T00:00:00Z",
    );
    expect(resolved).toMatchObject({
      tag: "v2.0.0",
      assumed: true,
      kind: "latest-release",
      source:
        "no version in the report; searched from v2.0.0, the release before the latest (v3.0.0)",
    });
  });
});
