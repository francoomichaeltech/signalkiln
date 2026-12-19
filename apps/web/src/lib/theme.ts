// Theme resolution: System follows the platform, Light and Dark pin it. Pure
// so the resolution rule is testable, with the storage key and the boot
// script as constants.

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "signalkiln-theme";

/** Resolves a preference against the platform scheme. Pure. */
export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === "light") {
    return "light";
  }
  if (preference === "dark") {
    return "dark";
  }
  return prefersDark ? "dark" : "light";
}

/** Accepts only stored values that are real preferences. Pure. */
export function themePreferenceOf(stored: string | null): ThemePreference {
  if (stored === "light" || stored === "dark" || stored === "system") {
    return stored;
  }
  return "system";
}

/** The explicit preference that shows the other theme than the one applied. Pure. */
export function toggledTheme(applied: ResolvedTheme): ThemePreference {
  return applied === "dark" ? "light" : "dark";
}

/**
 * The preference stored after tapping a two-state toggle: the opposite of the
 * theme currently applied for this preference and device setting. Pure.
 */
export function toggledPreference(
  preference: ThemePreference,
  prefersDark: boolean,
): ThemePreference {
  return toggledTheme(resolveTheme(preference, prefersDark));
}

/**
 * The inline script that sets data-theme on <html> before first paint, so no
 * page ever flashes the wrong theme. Pure string constant.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var s=localStorage.getItem("${THEME_STORAGE_KEY}");var p=s==="light"||s==="dark"?s:"system";var d=p==="dark"||(p==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light";}catch(e){document.documentElement.dataset.theme="light";}})();`;
