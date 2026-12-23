// Theme handling. The choice is stored server-side in settings so every tab
// and device agrees, and cached in localStorage so it applies before React
// mounts without flashing the wrong theme on reload.

export const THEMES = ["auto", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

const KEY = "kinopub.theme";

export function normalizeTheme(v: unknown): Theme {
  return THEMES.includes(v as Theme) ? (v as Theme) : "auto";
}

// applyTheme stamps data-theme on <html>. "auto" removes the attribute so CSS
// follows prefers-color-scheme automatically.
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === "auto") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* ignore in private mode */
  }
}

// applyStoredTheme runs before the first React render using the cached choice.
export function applyStoredTheme() {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(KEY);
  } catch {
    /* ignore */
  }
  applyTheme(normalizeTheme(stored));
}
