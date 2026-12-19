import { describe, expect, it } from "vitest";
import {
  nextThemePreference,
  resolveTheme,
  THEME_BOOT_SCRIPT,
  themePreferenceOf,
} from "./theme.ts";

describe("resolveTheme", () => {
  it("follows the platform scheme for the system preference", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("pins light and dark regardless of the platform scheme", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", true)).toBe("dark");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("themePreferenceOf", () => {
  it("accepts the three known values and rejects everything else", () => {
    expect(themePreferenceOf("system")).toBe("system");
    expect(themePreferenceOf("light")).toBe("light");
    expect(themePreferenceOf("dark")).toBe("dark");
    expect(themePreferenceOf("banana")).toBe("system");
    expect(themePreferenceOf(null)).toBe("system");
  });
});

describe("nextThemePreference", () => {
  it("cycles System, Light, Dark and back to System", () => {
    expect(nextThemePreference("system")).toBe("light");
    expect(nextThemePreference("light")).toBe("dark");
    expect(nextThemePreference("dark")).toBe("system");
  });
});

describe("THEME_BOOT_SCRIPT", () => {
  it("sets data-theme on the document element without needing anything else", () => {
    expect(THEME_BOOT_SCRIPT).toContain("document.documentElement.dataset.theme");
    expect(THEME_BOOT_SCRIPT).toContain("prefers-color-scheme: dark");
  });
});
