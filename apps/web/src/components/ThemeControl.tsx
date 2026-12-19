"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  resolveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
  themePreferenceOf,
  toggledPreference,
} from "@/lib/theme";
import styles from "./ThemeControl.module.css";

const OPTIONS: ReadonlyArray<{ readonly value: ThemePreference; readonly label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function ThemeIcon({ value }: { readonly value: ThemePreference }) {
  if (value === "light") {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M12.6 3.4l-1 1M4.4 11.6l-1 1"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (value === "dark") {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M13.5 9.6A5.8 5.8 0 016.4 2.5a5.8 5.8 0 107.1 7.1z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="2"
        y="3"
        width="12"
        height="8"
        rx="1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path d="M5.5 13.5h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/*
 * One theme preference shared by the desktop segmented control and the mobile
 * cycle button, which are both mounted (one is hidden by the header styles at
 * any width). The store lives at module scope so both controls always show
 * the same mode; System follows prefers-color-scheme and reacts to changes,
 * Light and Dark pin the choice, and the choice is stored in localStorage.
 * The inline boot script applies the stored theme before paint.
 */
let currentPreference: ThemePreference = "system";
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ThemePreference {
  return currentPreference;
}

function getServerSnapshot(): ThemePreference {
  return "system";
}

function setPreference(value: ThemePreference, persist: boolean): void {
  currentPreference = value;
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, value);
    } catch {
      // Storage can be blocked; the choice still applies for this page view.
    }
  }
  for (const listener of listeners) {
    listener();
  }
}

function useThemePreference(): ThemePreference {
  const preference = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    try {
      setPreference(themePreferenceOf(window.localStorage.getItem(THEME_STORAGE_KEY)), false);
    } catch {
      setPreference("system", false);
    }
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(preference, media.matches);
    };
    apply();
    if (preference !== "system") {
      return;
    }
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preference]);

  return preference;
}

/** Tracks the device colour scheme live, so the mobile icon follows it. */
function usePrefersDark(): boolean {
  const [prefersDark, setPrefersDark] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setPrefersDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return prefersDark;
}

/** The desktop three-way theme control. Hidden on mobile by the header. */
export default function ThemeControl() {
  const preference = useThemePreference();
  return (
    <fieldset className={styles.group} aria-label="Theme">
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          className={styles.option}
          aria-pressed={preference === option.value}
          aria-label={`Theme: ${option.label}`}
          title={option.label}
          onClick={() => setPreference(option.value, true)}
        >
          <ThemeIcon value={option.value} />
        </button>
      ))}
    </fieldset>
  );
}

/**
 * The compact theme button for the mobile header: a two-state toggle that
 * shows the theme currently applied (sun for light, moon for dark) and stores
 * the explicit opposite theme when tapped. With no stored preference it
 * follows the device, including live changes to the device setting.
 */
export function MobileThemeControl({ className }: { readonly className?: string | undefined }) {
  const preference = useThemePreference();
  const prefersDark = usePrefersDark();
  const applied = resolveTheme(preference, prefersDark);
  const next = toggledPreference(preference, prefersDark);
  return (
    <button
      type="button"
      className={className}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      onClick={() => setPreference(next, true)}
    >
      <ThemeIcon value={applied} />
    </button>
  );
}
