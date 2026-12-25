import { useEffect, useState } from "react";
import {
  Bookmark,
  Clapperboard,
  Download,
  Eye,
  Film,
  Globe,
  History,
  Layers,
  MonitorPlay,
  Music,
  Smile,
  Sparkles,
  Tv,
  type LucideIcon,
} from "lucide-react";
import type { DiscoverItem } from "../api";
import { applyPresetAccent } from "./artworkColors";

// Interface preferences, kept in this browser.

export type HeaderStyle = "translucent" | "solid";
export type UIScale = "compact" | "standard" | "large";
export type SidebarMode = "expanded" | "compact" | "hidden";
export type LevelerMode = "off" | "light" | "strong";
export type StatsMode = "bar" | "always" | "off";

export type HomeTabKey =
  | "tab_movies"
  | "tab_serials"
  | "tab_watching"
  | "tab_cartoons"
  | "tab_4k"
  | "tab_docs"
  | "tab_anime"
  | "tab_shows"
  | "tab_concerts"
  | "tab_collections"
  | "tab_bookmarks"
  | "tab_history"
  | "tab_library";

export interface HomeTabDef {
  key: HomeTabKey;
  label: string;
  icon: LucideIcon;
  defaultOn: boolean;
  isHomeShelf: boolean; // renders inside HomeActivity shelves vs dedicated page
}

export const ALL_HOME_TABS: HomeTabDef[] = [
  { key: "tab_movies", label: "Фильмы", icon: Film, defaultOn: true, isHomeShelf: true },
  { key: "tab_serials", label: "Сериалы", icon: Clapperboard, defaultOn: true, isHomeShelf: true },
  { key: "tab_history", label: "История", icon: History, defaultOn: true, isHomeShelf: false },
  { key: "tab_cartoons", label: "Мультфильмы", icon: Smile, defaultOn: true, isHomeShelf: true },
  { key: "tab_4k", label: "4K", icon: MonitorPlay, defaultOn: true, isHomeShelf: true },
  { key: "tab_docs", label: "Документальные", icon: Globe, defaultOn: false, isHomeShelf: true },
  { key: "tab_anime", label: "Аниме", icon: Sparkles, defaultOn: false, isHomeShelf: true },
  { key: "tab_shows", label: "ТВ шоу", icon: Tv, defaultOn: false, isHomeShelf: true },
  { key: "tab_concerts", label: "Концерты", icon: Music, defaultOn: false, isHomeShelf: true },
  { key: "tab_collections", label: "Подборки", icon: Layers, defaultOn: true, isHomeShelf: false },
  { key: "tab_bookmarks", label: "Закладки", icon: Bookmark, defaultOn: false, isHomeShelf: false },
  { key: "tab_watching", label: "Я смотрю", icon: Eye, defaultOn: false, isHomeShelf: false },
  { key: "tab_library", label: "Загрузки", icon: Download, defaultOn: false, isHomeShelf: false },
];

export type PrefetchMode = "auto" | "always" | "off";

export interface Prefs {
  accentColor: string; // "adaptive" or hex preset
  headerStyle: HeaderStyle;
  uiScale: UIScale;
  sidebarMode: SidebarMode;
  posterColumns: 5 | 6;
  homeCoversOpen: boolean;
  homeAutoTrailers: boolean;
  homeRowItems: 10 | 20;
  enabledTabs: HomeTabKey[];
  historyInHeader: boolean; // "История" has taken the place of "Я смотрю" once
  // Content filters (ContentPrefs + CountryRule)
  hideAnime: boolean;
  hideCartoons: boolean;
  hideIndian: boolean;
  hideRussian: boolean;
  hideErotic: boolean;
  incognito: boolean;
  // Player (Leveler + Skip + Stats)
  audioLeveler: LevelerMode;
  skipIntroAuto: boolean;
  statsMode: StatsMode;
  // Read the rest of the episode into RAM while watching (lib/prefetch.ts).
  prefetchMode: PrefetchMode;
  // CDN server primary + backup failover (auto-selected after Speedtest)
  cdnPrimaryId: string;
  cdnPrimaryLabel: string;
  cdnBackupId: string;
  cdnBackupLabel: string;
  cdnAutoFailover: boolean;
  speedtestDaily: boolean; // pick the fastest server on the first start of a day
  speedtestDay: string; // local date of the last automatic test
  // Profile
  avatar: string; // id from AVATAR_IDS, or "" for none
}

export const DEFAULT_PREFS: Prefs = {
  accentColor: "adaptive",
  headerStyle: "translucent",
  uiScale: "standard",
  sidebarMode: "expanded",
  posterColumns: 6,
  homeCoversOpen: true,
  homeAutoTrailers: false,
  homeRowItems: 20,
  enabledTabs: ALL_HOME_TABS.filter((t) => t.defaultOn).map((t) => t.key),
  historyInHeader: true,
  hideAnime: false,
  hideCartoons: false,
  hideIndian: false,
  hideRussian: false,
  hideErotic: false,
  incognito: false,
  audioLeveler: "off",
  skipIntroAuto: false,
  statsMode: "bar",
  prefetchMode: "auto",
  cdnPrimaryId: "",
  cdnPrimaryLabel: "",
  cdnBackupId: "",
  cdnBackupLabel: "",
  cdnAutoFailover: true,
  speedtestDaily: true,
  speedtestDay: "",
  avatar: "",
};

const STORAGE_KEY = "kw.prefs.v1";
// Where versions before 1.0 kept the same preferences.
const OLD_STORAGE_KEY = "kw.modPrefs.v1";
const listeners = new Set<() => void>();

// Header tabs saved before 1.3.0 have "Я смотрю" where "История" belongs now.
// Changed once: whoever puts it back in the settings keeps it.
function historyFirst(prefs: Partial<Prefs>): Partial<Prefs> {
  if (!prefs.enabledTabs) return prefs;
  // Tabs that no longer exist would block the arrows in the settings.
  const saved = { ...prefs, enabledTabs: prefs.enabledTabs.filter((key) => ALL_HOME_TABS.some((tab) => tab.key === key)) };
  if (saved.historyInHeader) return saved;
  const has = saved.enabledTabs.includes("tab_history");
  const enabledTabs = has
    ? saved.enabledTabs
    : saved.enabledTabs.map((key) => (key === "tab_watching" ? "tab_history" : key));
  return { ...saved, enabledTabs, historyInHeader: true };
}

export function readPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_PREFS, ...historyFirst(JSON.parse(raw) as Partial<Prefs>) };
    const old = JSON.parse(localStorage.getItem(OLD_STORAGE_KEY) || "{}");
    return {
      ...DEFAULT_PREFS,
      ...historyFirst(old),
      headerStyle: old.headerStyle === "classic" ? "solid" : "translucent",
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writePrefs(patch: Partial<Prefs>): Prefs {
  const next = { ...readPrefs(), ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  if (patch.accentColor !== undefined) {
    applyPresetAccent(next.accentColor);
  }
  if (patch.uiScale !== undefined) {
    applyUiScale(next.uiScale);
  }
  listeners.forEach((fn) => fn());
  return next;
}

export function applyUiScale(scale: UIScale) {
  const pct = scale === "compact" ? "92%" : scale === "large" ? "108%" : "100%";
  document.documentElement.style.fontSize = pct;
}

export function initAppearance() {
  const p = readPrefs();
  applyPresetAccent(p.accentColor);
  applyUiScale(p.uiScale);
}

export function usePrefs(): [Prefs, (patch: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  useEffect(() => {
    const onUpdate = () => setPrefs(readPrefs());
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);
  return [prefs, (patch) => setPrefs(writePrefs(patch))];
}

// Content filters.
// Anime = genre 25, Cartoons = genre 23, India = country 38, Russia/USSR = countries 2, 3.
export function filterContentItems(
  items: DiscoverItem[],
  prefs: Prefs,
  opts: { allowAnime?: boolean; allowCartoons?: boolean } = {},
): DiscoverItem[] {
  return items.filter((it) => {
    const gids = it.genreIds || [];
    const gnames = (it.genres || []).map((g) => g.toLowerCase());
    const cids = it.countryIds || [];

    if (prefs.hideAnime && !opts.allowAnime) {
      if (gids.includes(25) || gnames.some((g) => g.includes("аниме"))) return false;
    }
    if (prefs.hideCartoons && !opts.allowCartoons && !opts.allowAnime) {
      if (gids.includes(23) || gnames.some((g) => g.includes("мультфильм"))) return false;
    }
    if (prefs.hideIndian && cids.includes(38)) return false;
    if (prefs.hideRussian && (cids.includes(2) || cids.includes(3))) return false;
    if (prefs.hideErotic && gnames.some((g) => g.includes("эротик"))) return false;
    return true;
  });
}
