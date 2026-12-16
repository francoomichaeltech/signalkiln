import { describe, expect, it } from "vitest";
import { splitWindowByMonth } from "./monthWindows.ts";

describe("splitWindowByMonth", () => {
  it("returns a single window when the range stays inside one month", () => {
    expect(splitWindowByMonth("2024-01-05", "2024-01-31")).toEqual([
      { since: "2024-01-05", until: "2024-01-31" },
    ]);
  });

  it("returns one window when since and until are the same day", () => {
    expect(splitWindowByMonth("2024-01-15", "2024-01-15")).toEqual([
      { since: "2024-01-15", until: "2024-01-15" },
    ]);
  });

  it("splits a range across months into contiguous windows", () => {
    expect(splitWindowByMonth("2024-01-15", "2024-03-02")).toEqual([
      { since: "2024-01-15", until: "2024-01-31" },
      { since: "2024-02-01", until: "2024-02-29" },
      { since: "2024-03-01", until: "2024-03-02" },
    ]);
  });

  it("handles a full year range", () => {
    const windows = splitWindowByMonth("2024-01-01", "2024-12-31");
    expect(windows).toHaveLength(12);
    expect(windows[0]).toEqual({ since: "2024-01-01", until: "2024-01-31" });
    expect(windows[11]).toEqual({ since: "2024-12-01", until: "2024-12-31" });
  });

  it("throws when the window start is after the window end", () => {
    expect(() => splitWindowByMonth("2024-02-01", "2024-01-01")).toThrow(/after the window end/);
  });

  it("throws on a date that is not a calendar date", () => {
    expect(() => splitWindowByMonth("2024-02-31", "2024-03-01")).toThrow(/not a calendar date/);
  });
});
