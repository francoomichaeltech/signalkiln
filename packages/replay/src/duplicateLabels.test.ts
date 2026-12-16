import { describe, expect, it } from "vitest";
import { duplicateLabelFor, isDuplicateIssue } from "./duplicateLabels.ts";

const DUPLICATE_LABEL_BY_REPO: ReadonlyArray<[string, string]> = [
  ["psf/black", "R: duplicate"],
  ["pypa/pip", "resolution: duplicate"],
  ["python-poetry/poetry", "status/duplicate"],
  ["prettier/prettier", "type:duplicate"],
  ["vitejs/vite", "duplicate"],
];

describe("duplicateLabelFor", () => {
  it("returns the configured duplicate label for each supported repository", () => {
    for (const [repo, label] of DUPLICATE_LABEL_BY_REPO) {
      expect(duplicateLabelFor(repo)).toBe(label);
    }
  });

  it("returns undefined for a repository without a configured label", () => {
    expect(duplicateLabelFor("facebook/react")).toBeUndefined();
  });
});

describe("isDuplicateIssue", () => {
  it("is true when the label matches the repository's duplicate label", () => {
    for (const [repo, label] of DUPLICATE_LABEL_BY_REPO) {
      expect(isDuplicateIssue({ repo, stateReason: null, labels: [label] })).toBe(true);
    }
  });

  it("is true when stateReason is DUPLICATE, even without any duplicate label", () => {
    expect(
      isDuplicateIssue({ repo: "psf/black", stateReason: "DUPLICATE", labels: ["type-bug"] }),
    ).toBe(true);
    expect(isDuplicateIssue({ repo: "facebook/react", stateReason: "DUPLICATE", labels: [] })).toBe(
      true,
    );
  });

  it("is false when neither stateReason nor the labels indicate a duplicate", () => {
    expect(
      isDuplicateIssue({
        repo: "prettier/prettier",
        stateReason: "NOT_PLANNED",
        labels: ["type:invalid"],
      }),
    ).toBe(false);
    expect(
      isDuplicateIssue({ repo: "facebook/react", stateReason: "COMPLETED", labels: ["bug"] }),
    ).toBe(false);
  });

  it("requires an exact label match, not a substring match", () => {
    // "type:invalid" does not match "type:duplicate" for prettier/prettier,
    // and a bare "duplicate" label only counts for vitejs/vite.
    expect(isDuplicateIssue({ repo: "psf/black", stateReason: null, labels: ["duplicate"] })).toBe(
      false,
    );
    expect(
      isDuplicateIssue({
        repo: "python-poetry/poetry",
        stateReason: null,
        labels: ["type:duplicate"],
      }),
    ).toBe(false);
  });
});
