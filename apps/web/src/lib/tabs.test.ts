import { describe, expect, it } from "vitest";
import { nextTabIndex } from "./tabs.ts";

describe("tabs move with arrow keys", () => {
  it("moves right and left with wraparound", () => {
    expect(nextTabIndex(0, "ArrowRight", 3)).toBe(1);
    expect(nextTabIndex(1, "ArrowRight", 3)).toBe(2);
    expect(nextTabIndex(2, "ArrowRight", 3)).toBe(0);
    expect(nextTabIndex(0, "ArrowLeft", 3)).toBe(2);
    expect(nextTabIndex(2, "ArrowLeft", 3)).toBe(1);
  });

  it("jumps to the ends with Home and End and ignores other keys", () => {
    expect(nextTabIndex(1, "Home", 3)).toBe(0);
    expect(nextTabIndex(1, "End", 3)).toBe(2);
    expect(nextTabIndex(1, "Enter", 3)).toBe(1);
    expect(nextTabIndex(1, "ArrowDown", 3)).toBe(1);
  });

  it("handles an empty tab list without moving", () => {
    expect(nextTabIndex(0, "ArrowRight", 0)).toBe(0);
  });
});
