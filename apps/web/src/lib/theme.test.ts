import { describe, expect, it } from "vitest";
import {
  resolveTheme,
  THEME_BOOT_SCRIPT,
  themePreferenceOf,
  toggledPreference,
  toggledTheme,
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

  it("follows the device when nothing is stored", () => {
    expect(resolveTheme(themePreferenceOf(null), true)).toBe("dark");
    expect(resolveTheme(themePreferenceOf(null), false)).toBe("light");
    expect(resolveTheme(themePreferenceOf(""), true)).toBe("dark");
    expect(resolveTheme(themePreferenceOf(""), false)).toBe("light");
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

describe("toggledTheme", () => {
  it("switches from light to dark and from dark to light", () => {
    expect(toggledTheme("light")).toBe("dark");
    expect(toggledTheme("dark")).toBe("light");
  });
});

describe("toggledPreference", () => {
  it("switches explicit preferences to the other theme", () => {
    expect(toggledPreference("light", false)).toBe("dark");
    expect(toggledPreference("light", true)).toBe("dark");
    expect(toggledPreference("dark", false)).toBe("light");
    expect(toggledPreference("dark", true)).toBe("light");
  });

  it("uses the resolved device theme when the stored preference is system", () => {
    expect(toggledPreference("system", false)).toBe("dark");
    expect(toggledPreference("system", true)).toBe("light");
  });
});

describe("THEME_BOOT_SCRIPT", () => {
  it("sets data-theme on the document element without needing anything else", () => {
    expect(THEME_BOOT_SCRIPT).toContain("document.documentElement.dataset.theme");
    expect(THEME_BOOT_SCRIPT).toContain("prefers-color-scheme: dark");
  });
});
