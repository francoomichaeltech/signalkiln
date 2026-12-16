import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.ts";

const VALID = [
  "--repo",
  "vitejs/vite",
  "--since",
  "2024-01-01",
  "--until",
  "2024-03-31",
  "--out",
  "out.jsonl",
];

describe("parseArgs", () => {
  it("parses all options in --name value form", () => {
    expect(parseArgs(VALID)).toEqual({
      repo: "vitejs/vite",
      since: "2024-01-01",
      until: "2024-03-31",
      out: "out.jsonl",
    });
  });

  it("skips the -- separator that pnpm forwards to the script", () => {
    expect(parseArgs(["--", ...VALID])).toEqual({
      repo: "vitejs/vite",
      since: "2024-01-01",
      until: "2024-03-31",
      out: "out.jsonl",
    });
  });

  it("parses options in --name=value form", () => {
    expect(
      parseArgs([
        "--repo=pypa/pip",
        "--since=2024-01-01",
        "--until=2024-01-31",
        "--out=issues.jsonl",
      ]),
    ).toEqual({ repo: "pypa/pip", since: "2024-01-01", until: "2024-01-31", out: "issues.jsonl" });
  });

  it("rejects a missing required option", () => {
    expect(() => parseArgs(VALID.slice(2))).toThrow(/Missing required option --repo/);
  });

  it("rejects an option without a value", () => {
    expect(() => parseArgs([...VALID.slice(0, 6), "--out"])).toThrow(/--out needs a value/);
  });

  it("rejects a duplicate option", () => {
    expect(() => parseArgs([...VALID, "--repo", "psf/black"])).toThrow(/more than once/);
  });

  it("rejects an unexpected positional argument", () => {
    expect(() => parseArgs(["export", ...VALID])).toThrow(/Unexpected argument "export"/);
  });

  it("rejects a repo that is not OWNER/NAME", () => {
    expect(() => parseArgs(["--repo", "vitejs", ...VALID.slice(2)])).toThrow(
      /must look like OWNER\/NAME/,
    );
  });

  it("rejects a malformed date", () => {
    expect(() =>
      parseArgs(["--repo", "vitejs/vite", "--since", "2024-1-1", ...VALID.slice(4)]),
    ).toThrow(/--since must be a calendar date/);
    expect(() =>
      parseArgs([
        "--repo",
        "vitejs/vite",
        "--since",
        "2024-01-01",
        "--until",
        "2024-02-31",
        "--out",
        "o",
      ]),
    ).toThrow(/--until must be a calendar date/);
  });

  it("rejects a since date after the until date", () => {
    expect(() =>
      parseArgs([
        "--repo",
        "vitejs/vite",
        "--since",
        "2024-02-01",
        "--until",
        "2024-01-01",
        "--out",
        "o",
      ]),
    ).toThrow(/is after --until/);
  });
});
