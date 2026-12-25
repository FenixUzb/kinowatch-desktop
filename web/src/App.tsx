import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import {
  ChevronLeft,
  ArrowUpCircle,
  Bookmark,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Film,
  Flame,
  FolderDown,
  History,
  Layers,
  LayoutGrid,
  Loader2,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Search,
  Settings as SettingsIcon,
  ShieldAlert,
  Stethoscope,
  Unplug,
  User as UserIcon,
  WifiOff,
  X,
  Sparkles,
  Users,
} from "lucide-react";
import { useApp } from "./store";
import { api, type KPStatus, type KPUser, type RAMStats } from "./api";
import { type Page, legacyPage, pushRoute, useRoute, goBack, parentOf } from "./router";
import { useI18n } from "./i18n";
import { ALL_HOME_TABS, usePrefs, type HomeTabKey } from "./lib/prefs";
import { bytes } from "./lib/format";
import { dailyTestDue, loadsNetwork, runDailyTest } from "./lib/speedtest";
import { HomePage } from "./pages/Home";
import { TVPage } from "./pages/TV";
import { TopsPage } from "./pages/Tops";
import { DiscoverPage } from "./pages/Discover";
import { CollectionsPage } from "./pages/Collections";
import { WatchingPage } from "./pages/Watching";
import { BookmarksPage } from "./pages/Bookmarks";
import { HistoryPage } from "./pages/History";
import { DownloadPage } from "./pages/Download";
import { LibraryPage } from "./pages/Library";
import { DoctorPage } from "./pages/Doctor";
import { SettingsPage } from "./pages/Settings";
import { ProfilePage } from "./pages/Profile";
import { Avatar } from "./components/Avatar";
import { AudioMenuModal } from "./components/AudioMenuModal";
import { QuickSearch } from "./components/QuickSearch";
import { PickDialog } from "./components/PickDialog";
import { DevicesDialog } from "./components/DevicesDialog";
import { RoomHost } from "./components/RoomHost";
import { Toasts } from "./components/Toasts";

// legacyPage moved into the router (pushRoute needs it to compare RENDERED
// pages before aborting in-flight requests); re-exported so existing imports
// keep working.
export { legacyPage } from "./router";

// Map non-home tabs from prefs.enabledTabs to their dedicated Page routes.
const TAB_TO_PAGE: Partial<Record<HomeTabKey, Page>> = {
  tab_watching: "watching",
  tab_collections: "collections",
  tab_bookmarks: "bookmarks",
  tab_history: "history",
  tab_library: "library",
};

const HOME_SHELF_TABS = ALL_HOME_TABS.filter((t) => t.isHomeShelf);

// OFFLINE_GRACE_MS is how long the SSE link may be down before we say so.
const OFFLINE_GRACE_MS = 3000;

// useSettled reports `value` only after it has held for delayMs — a flag that
// flickers on and off faster than that never reaches the UI.
export function useSettled(value: boolean, delayMs: number): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!value) {
      setSettled(false);
      return;
    }
    const id = window.setTimeout(() => setSettled(true), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return settled;
}

function useClock(): string {
  const fmt = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const [clock, setClock] = useState(fmt);
  useEffect(() => {
    const id = window.setInterval(() => setClock(fmt()), 15_000);
    return () => window.clearInterval(id);
  }, []);
  return clock;
}

export default function App() {
  const { connected, ready, version, jobs, kpauth, kpUser, kpUserError, ffmpeg, update, toast } = useApp();
  const { t } = useI18n();
  const [prefs, setPrefs] = usePrefs();
  const clock = useClock();

  const route = useRoute();
  const rawPage = route.page;
  const page: Page = legacyPage(rawPage, route.bookmarkId, route.collectionId);

  const [homeTab, setHomeTab] = useState<HomeTabKey>("tab_movies");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [ramStats, setRamStats] = useState<RAMStats | null>(null);
  const [hasNewWatching, setHasNewWatching] = useState(false);
  const [ambientPoster, setAmbientPoster] = useState("");

  useEffect(() => {
    const onAmbient = (e: Event) => {
      const url = (e as CustomEvent<string>).detail || "";
      setAmbientPoster(url);
    };
    window.addEventListener("kw:ambient-poster", onAmbient);
    return () => window.removeEventListener("kw:ambient-poster", onAmbient);
  }, []);

  // Global shortcuts: Ctrl+K / "/" for Quick Search, Ctrl+B toggles desktop sidebar, Esc closes mobile drawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drawerOpen) {
        setDrawerOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyK") {
        e.preventDefault();
        setQuickSearchOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyB") {
        e.preventDefault();
        setPrefs({ sidebarMode: prefs.sidebarMode === "hidden" ? "expanded" : "hidden" });
        return;
      }
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = e.target as HTMLElement | null;
        if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) {
          return;
        }
        if (document.querySelector("video")) return;
        e.preventDefault();
        setQuickSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen, prefs.sidebarMode, setPrefs]);

  // Refresh RAM stats on mount, when drawer opens, and every 30s while docked sidebar is visible.
  useEffect(() => {
    if (typeof api.ramStats !== "function") return;
    const pull = () => api.ramStats().then(setRamStats).catch(() => {});
    pull();
    if (!drawerOpen && prefs.sidebarMode === "hidden") return;
    const id = window.setInterval(pull, 30_000);
    return () => window.clearInterval(id);
  }, [drawerOpen, prefs.sidebarMode]);

  // Check for unseen episodes in "Я смотрю".
  useEffect(() => {
    if (!kpauth.loggedIn || typeof api.discoverWatching !== "function") return;
    api
      .discoverWatching(true, "serials", 1)
      .then((res) => {
        const anyNew = (res.items || []).some((it) => (it.newCount || 0) > 0);
        setHasNewWatching(anyNew);
      })
      .catch(() => {});
  }, [kpauth.loggedIn]);

  const navigate = (p: Page) => {
    setDrawerOpen(false);
    pushRoute({ page: p });
  };

  const activateHeaderTab = (key: HomeTabKey) => {
    setDrawerOpen(false);
    const mapped = TAB_TO_PAGE[key];
    if (mapped) {
      pushRoute({ page: mapped });
    } else {
      setHomeTab(key);
      if (page !== "home" || route.itemId) {
        pushRoute({ page: "home" });
      }
    }
  };

  const isTabActive = (key: HomeTabKey): boolean => {
    const mapped = TAB_TO_PAGE[key];
    if (mapped) return page === mapped;
    return page === "home" && homeTab === key;
  };

  const visibleHeaderTabs = useMemo(() => {
    const byKey = new Map(ALL_HOME_TABS.map((tab) => [tab.key, tab]));
    const out = prefs.enabledTabs.map((k) => byKey.get(k)).filter(Boolean) as typeof ALL_HOME_TABS;
    return out.length ? out : [ALL_HOME_TABS[0]];
  }, [prefs.enabledTabs]);

  const activeJobs = jobs.filter((j) => !["completed", "failed", "canceled"].includes(j.status)).length;
  const audioJob = jobs.find((j) => j.pendingAudio);
  const offline = useSettled(!connected, OFFLINE_GRACE_MS);
  const ffmpegMissing = ready && !ffmpeg.ffmpegFound;
  const healthy = ready && connected && ffmpeg.ffmpegFound;

  // Dismiss the boot splash once initial snapshot arrives
  // (or after a short fallback timeout if backend takes longer).
  useEffect(() => {
    const hide = (window as any).__kwHideSplash;
    if (typeof hide !== "function") return;
    if (ready) {
      const splash = document.getElementById("kw-boot-splash");
      if (splash && !splash.dataset.hiding && dailyTestDue({ signedIn: kpauth.loggedIn, downloading: jobs.some((j) => loadsNetwork(j.status)) })) {
        const stop = new AbortController();
        const progress = (window as any).__kwSplashProgress;
        const show = (share: number) => progress?.("Выбираем самый быстрый сервер видео…", share, () => {
          stop.abort();
          hide();
        });
        show(0);
        runDailyTest(stop.signal, show)
          .then((r) => {
            if (r.primary) toast(`Сервер видео: ${r.primary.label} (${r.mbps.toFixed(0)} Мбит/с)`, "success");
          })
          .catch(() => {})
          .finally(() => hide());
        return;
      }
      const id = window.setTimeout(() => hide(), 120);
      return () => window.clearTimeout(id);
    }
    const fallback = window.setTimeout(() => hide(), 2500);
    return () => window.clearTimeout(fallback);
  }, [ready]);

  const toggleIncognito = () => {
    const next = !prefs.incognito;
    setPrefs({ incognito: next });
    toast(
      next
        ? "Режим инкогнито включён — таймкоды и история не сохраняются"
        : "Режим инкогнито выключен",
      "info",
    );
  };

  const sidebarDocked = prefs.sidebarMode !== "hidden";
  const sidebarCompact = prefs.sidebarMode === "compact";

  const toggleDesktopSidebar = () => {
    setPrefs({ sidebarMode: prefs.sidebarMode === "hidden" ? "expanded" : "hidden" });
  };

  const toggleCompactSidebar = () => {
    setPrefs({ sidebarMode: prefs.sidebarMode === "compact" ? "expanded" : "compact" });
  };

  const renderSidebarBody = (compact: boolean, isOverlay: boolean) => (
    <>
      {/* Sidebar Header */}
      <div
        className={clsx(
          "flex items-center border-b border-white/8 pb-3",
          compact ? "flex-col gap-2" : "justify-between gap-2",
        )}
      >
        <button
          type="button"
          onClick={() => activateHeaderTab("tab_movies")}
          className="flex min-w-0 items-center gap-2.5 text-left transition hover:opacity-95"
          title="На главную KinoWatch"
        >
          <img
            src="/logo.svg"
            alt="KinoWatch"
            className="h-9 w-9 shrink-0 rounded-[10px] shadow-[0_4px_16px_rgba(96,165,250,0.28)]"
          />
          {!compact && (
            <div className="min-w-0">
              <div className="truncate text-[15px] font-bold leading-tight text-pure">KinoWatch</div>
              <div className="truncate text-[10px] font-medium uppercase tracking-wider text-gold-300/80">Desktop</div>
            </div>
          )}
        </button>

        {isOverlay ? (
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            title="Закрыть меню"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/6 text-slate-300 transition hover:bg-white/[0.14] hover:text-pure"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <div className={clsx("flex shrink-0 items-center gap-1", compact && "flex-col")}>
            <button
              type="button"
              onClick={toggleCompactSidebar}
              title={compact ? "Развернуть боковую панель" : "Свернуть в компактные иконки"}
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/5 text-slate-400 transition hover:bg-white/12 hover:text-pure"
            >
              {compact ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
            </button>
          </div>
        )}
      </div>

      {/* Profile Card */}
      <div className="pt-3">
        <ProfileCard
          kpauth={kpauth}
          kpUser={kpUser}
          kpUserError={kpUserError}
          avatar={prefs.avatar}
          active={page === "profile"}
          compact={compact}
          onClick={() => navigate("profile")}
        />
      </div>

      {/* Scrollable 3-Group Navigation */}
      <nav
        className="mt-2.5 flex-1 space-y-3.5 overflow-y-auto pr-0.5"
        style={{ scrollbarWidth: "thin" }}
      >
        {/* Group 1: Витрины Главной */}
        <div>
          {!compact && (
            <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Витрины и разделы
            </p>
          )}
          <div className="space-y-0.5">
            {HOME_SHELF_TABS.map((tab) => (
              <DrawerItem
                key={tab.key}
                label={tab.label}
                icon={<tab.icon className="h-4 w-4" />}
                active={page === "home" && homeTab === tab.key}
                compact={compact}
                onClick={() => activateHeaderTab(tab.key)}
              />
            ))}
          </div>
        </div>

        {/* Group 2: Каталог и Личное */}
        <div className="border-t border-white/8 pt-3">
          {!compact && (
            <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Каталог и личное
            </p>
          )}
          <div className="space-y-0.5">
            <DrawerItem
              label="Что посмотреть?"
              icon={<Sparkles className="h-4 w-4" />}
              active={false}
              compact={compact}
              onClick={() => setPickOpen(true)}
            />
            <DrawerItem
              label="Каталог и фильтры"
              icon={<LayoutGrid className="h-4 w-4" />}
              active={page === "discover"}
              compact={compact}
              onClick={() => navigate("discover")}
            />
            <DrawerItem
              label="Новинки и топы"
              icon={<Flame className="h-4 w-4" />}
              active={page === "tops"}
              compact={compact}
              onClick={() => navigate("tops")}
            />
            <DrawerItem
              label="Подборки"
              icon={<Layers className="h-4 w-4" />}
              active={page === "collections"}
              compact={compact}
              onClick={() => navigate("collections")}
            />
            <DrawerItem
              label="История просмотров"
              icon={<History className="h-4 w-4" />}
              active={page === "history"}
              compact={compact}
              onClick={() => navigate("history")}
            />
            <DrawerItem
              label="Закладки"
              icon={<Bookmark className="h-4 w-4" />}
              active={page === "bookmarks"}
              compact={compact}
              onClick={() => navigate("bookmarks")}
            />
            <DrawerItem
              label="Я смотрю"
              icon={<Eye className="h-4 w-4" />}
              active={page === "watching"}
              dot={hasNewWatching}
              compact={compact}
              onClick={() => navigate("watching")}
            />
          </div>
        </div>

        {/* Прямой эфир */}
        <div className="border-t border-white/8 pt-3">
          {!compact && (
            <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Прямой эфир
            </p>
          )}
          <div className="space-y-0.5">
            <DrawerItem
              label="Спорт-ТВ и каналы"
              icon={<Radio className="h-4 w-4" />}
              active={page === "tv"}
              compact={compact}
              onClick={() => navigate("tv")}
            />
          </div>
        </div>

        {/* Group 3: Офлайн и сервис */}
        <div className="border-t border-white/8 pt-3">
          {!compact && (
            <p className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Офлайн и сервис
            </p>
          )}
          <div className="space-y-0.5">
            <DrawerItem
              label="Офлайн-библиотека"
              icon={<FolderDown className="h-4 w-4" />}
              active={page === "library"}
              badge={activeJobs}
              compact={compact}
              onClick={() => navigate("library")}
            />
            <DrawerItem
              label="Скачать по ссылке"
              icon={<Download className="h-4 w-4" />}
              active={page === "download"}
              compact={compact}
              onClick={() => navigate("download")}
            />
            <DrawerItem
              label="Устройства и просмотр вместе"
              icon={<Users className="h-4 w-4" />}
              active={false}
              compact={compact}
              onClick={() => setDevicesOpen(true)}
            />
            <DrawerItem
              label="Настройки"
              icon={<SettingsIcon className="h-4 w-4" />}
              active={page === "settings"}
              compact={compact}
              onClick={() => navigate("settings")}
            />
            <DrawerItem
              label="Диагностика загрузок"
              icon={<Stethoscope className="h-4 w-4" />}
              active={page === "doctor"}
              compact={compact}
              onClick={() => navigate("doctor")}
            />
          </div>
        </div>
      </nav>

      {/* Footer: RAM Cache telemetry + System health */}
      <div className="mt-3 space-y-2 border-t border-white/8 pt-3">
        {ramStats && (
          <button
            type="button"
            onClick={() => navigate("settings")}
            title={`RAM-кэш: ${bytes(ramStats.imgUsedBytes + ramStats.apiUsedBytes)}`}
            className={clsx(
              "flex w-full items-center rounded-xl border border-white/8 bg-white/4 py-2 text-xs transition hover:bg-white/8",
              compact ? "justify-center px-1" : "justify-between px-3",
            )}
          >
            <span className="flex items-center gap-2 text-slate-300">
              <Cpu className="h-3.5 w-3.5 text-gold-400" />
              {!compact && "RAM-кэш"}
            </span>
            {!compact && (
              <span className="kw-num font-semibold text-gold-300">
                {bytes(ramStats.imgUsedBytes + ramStats.apiUsedBytes)}
              </span>
            )}
          </button>
        )}

        {!compact && offline && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 px-2.5 py-1.5 text-xs text-amber-200">
            <Unplug className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="flex-1">{t("Reconnecting to app…")}</span>
          </div>
        )}

        {!compact && ffmpegMissing && (
          <button
            type="button"
            onClick={() => navigate("settings")}
            className="flex w-full items-center gap-2 rounded-xl border border-ember-500/25 bg-ember-500/10 px-2.5 py-1.5 text-left text-xs text-ember-200 transition hover:bg-ember-500/20"
          >
            <Film className="h-4 w-4 shrink-0 text-ember-400" />
            <span className="flex-1 truncate">{t("ffmpeg missing")} · {t("Install in Settings")}</span>
          </button>
        )}

        {!compact && update?.updateAvailable && (
          <button
            type="button"
            onClick={() => navigate("settings")}
            className="flex w-full items-center gap-2 rounded-xl border border-gold-500/30 bg-gold-500/10 px-2.5 py-1.5 text-left text-xs text-gold-200 transition hover:bg-gold-500/20"
          >
            <ArrowUpCircle className="h-4 w-4 shrink-0 text-gold-400" />
            <span className="flex-1 truncate">{t("Update available")}: {update.latest}</span>
          </button>
        )}

        <div
          className={clsx(
            "flex items-center px-1 text-[11px] text-slate-500",
            compact ? "justify-center" : "justify-between",
          )}
        >
          <span className="flex items-center gap-1.5">
            {healthy && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_1px_rgba(52,211,153,0.6)]" />
            )}
            {!compact && <span>{version}</span>}
          </span>
          {!compact && (
            <span className="font-mono text-[10px] text-slate-600">
              {ramStats?.activeMirror || "kino.watch"}
            </span>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div className="relative flex min-h-screen w-full">
      {/* ── Ambient light behind the translucent sidebar & header ── */}
      <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        {ambientPoster && (
          <img
            src={ambientPoster}
            alt=""
            className="h-full w-full scale-125 object-cover opacity-[0.22] blur-[72px] saturate-150 transition-opacity duration-700"
          />
        )}
        <div
          className="absolute -left-24 -top-24 h-[520px] w-[520px] rounded-full opacity-55 blur-[110px]"
          style={{ background: "radial-gradient(circle, rgb(var(--kw-accent) / 0.36) 0%, transparent 70%)" }}
        />
        <div
          className="absolute -bottom-32 left-4 h-[420px] w-[420px] rounded-full opacity-45 blur-[105px]"
          style={{ background: "radial-gradient(circle, rgb(var(--kw-accent) / 0.28) 0%, transparent 72%)" }}
        />
        <div className="absolute inset-0 bg-[#06080C]/55" />
      </div>

      {/* ── Sidebar (lg+ screens: full, compact or hidden) ── */}
      {sidebarDocked && (
        <aside
          aria-label="Боковая навигация"
          className={clsx(
            "kw-sidebar sticky top-2.5 z-30 my-2.5 ml-2.5 hidden h-[calc(100vh-1.25rem)] shrink-0 flex-col rounded-[22px] transition-[width,padding] duration-200 lg:flex",
            sidebarCompact ? "w-[74px] px-2.5 py-3.5" : "w-[252px] xl:w-[268px] p-3.5",
          )}
        >
          {renderSidebarBody(sidebarCompact, false)}
        </aside>
      )}

      {/* ── Right column: header + page ─────────────────── */}
      <div className="flex min-w-0 flex-1 flex-col">
      {/* ── Header ───────────────────────────── */}
      <header
        className={clsx(
          "sticky top-0 z-30 border-b transition-colors",
          prefs.headerStyle === "translucent"
            ? "border-white/11 bg-[#0B101B]/52 backdrop-blur-2xl backdrop-saturate-150"
            : "border-white/8 bg-[#0B0E14]",
        )}
      >
        <div className="mx-auto flex h-16 max-w-[2360px] items-center gap-2.5 px-3 sm:px-5 2xl:px-8">
          {/* Mobile / narrow window overlay drawer button (< lg) */}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            title="Меню навигации"
            aria-label="Меню навигации"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/6 text-slate-200 transition hover:bg-white/[0.14] hover:text-pure lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>

          {/* Desktop sidebar show/hide button (lg+) */}
          <button
            type="button"
            onClick={toggleDesktopSidebar}
            title={sidebarDocked ? "Скрыть боковую панель (Ctrl+B)" : "Показать боковую панель (Ctrl+B)"}
            aria-label={sidebarDocked ? "Скрыть боковую панель" : "Показать боковую панель"}
            className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/6 text-slate-200 transition hover:bg-white/[0.14] hover:text-pure lg:flex"
          >
            {sidebarDocked ? <PanelLeftClose className="h-[18px] w-[18px]" /> : <PanelLeftOpen className="h-[18px] w-[18px]" />}
          </button>

          {/* Show Brand in Top Header on mobile/narrow screens OR when desktop sidebar is hidden */}
          <button
            type="button"
            onClick={() => activateHeaderTab("tab_movies")}
            className={clsx(
              "shrink-0 items-center gap-2.5 rounded-full pr-2 text-left transition hover:opacity-95",
              sidebarDocked ? "flex lg:hidden" : "flex",
            )}
            title="На главную KinoWatch"
          >
            <img
              src="/logo.svg"
              alt="KinoWatch"
              className="h-9 w-9 shrink-0 rounded-[10px] shadow-[0_4px_16px_rgba(96,165,250,0.28)]"
            />
            <div className="hidden sm:block leading-tight">
              <div className="text-[14px] font-bold tracking-tight text-pure">KinoWatch</div>
              <div className="text-[10px] font-medium uppercase tracking-wider text-gold-300/80">
                Desktop
              </div>
            </div>
          </button>

          {parentOf(route) && (
            <button
              type="button"
              onClick={goBack}
              title="Назад (Alt+←)"
              aria-label="Назад"
              className="flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-full border border-white/10 bg-white/6 px-2 text-[13px] font-medium text-slate-200 transition hover:bg-white/[0.14] hover:text-pure"
            >
              <ChevronLeft className="h-4 w-4" />
              <span className="hidden min-[1800px]:inline">Назад</span>
            </button>
          )}

          {/* Tabs */}
          <nav
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-1 py-1"
            style={{ scrollbarWidth: "none" }}
            // A mouse wheel only scrolls vertically; move the tab strip with it.
            onWheel={(e) => {
              e.currentTarget.scrollLeft += e.deltaY;
            }}
          >
            {visibleHeaderTabs.map((tab) => {
              const active = isTabActive(tab.key);
              const showBadgeDot = tab.key === "tab_watching" && hasNewWatching;
              const showJobsBadge = tab.key === "tab_library" && activeJobs > 0;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => activateHeaderTab(tab.key)}
                  className={clsx(
                    "relative inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-all lg:max-[1439px]:px-2.5",
                    active
                      ? "kw-pill-active"
                      : "border-transparent bg-white/4 text-slate-300 hover:border-white/[0.14] hover:bg-white/10 hover:text-pure",
                  )}
                >
                  <tab.icon className="h-4 w-4 shrink-0 lg:max-[1799px]:hidden" />
                  <span>{tab.label}</span>
                  {showBadgeDot && (
                    <span className="h-2 w-2 rounded-full bg-ember-500 shadow-[0_0_8px_rgba(244,63,94,0.8)]" />
                  )}
                  {showJobsBadge && (
                    <span className="kw-num inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-gold-400 px-1 text-[10px] font-bold text-ink-950">
                      {activeJobs}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Action Cluster: Search & Catalog | Quick Toggles & Offline | Profile, Settings & Clock */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setQuickSearchOpen(true)}
              title={`${t("Quick search")} (Ctrl+K)`}
              className="flex h-9 items-center gap-2 rounded-full border border-white/12 bg-white/6 px-3 text-xs text-slate-300 transition hover:border-gold-400/50 hover:bg-white/12 hover:text-pure"
            >
              <Search className="h-4 w-4 text-gold-300" />
              <span className="hidden min-[1800px]:inline">Поиск</span>
              <kbd className="hidden rounded-sm border border-white/15 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 min-[1800px]:inline">
                Ctrl+K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => navigate("discover")}
              title="Каталог и расширенные фильтры"
              className={clsx(
                "flex h-9 items-center justify-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition",
                page === "discover"
                  ? "kw-pill-active"
                  : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/12 hover:text-pure",
              )}
            >
              <LayoutGrid className="h-4 w-4" />
              <span className="hidden min-[1800px]:inline">Фильтры</span>
            </button>

            <span aria-hidden className="mx-0.5 hidden h-5 w-px bg-white/10 sm:block" />

            {/* Quick Incognito Toggle */}
            <button
              type="button"
              onClick={toggleIncognito}
              title={prefs.incognito ? "Инкогнито включён (нажмите чтобы выключить)" : "Включить режим инкогнито"}
              className={clsx(
                "flex h-9 items-center justify-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition",
                prefs.incognito
                  ? "border-amber-400/60 bg-amber-500/20 text-amber-200 shadow-[0_0_16px_rgba(251,191,36,0.22)]"
                  : "border-white/10 bg-white/5 text-slate-400 hover:bg-white/12 hover:text-slate-200",
              )}
            >
              <EyeOff className="h-4 w-4" />
              {prefs.incognito && <span className="hidden md:inline">Инкогнито</span>}
            </button>

            {/* Offline Library / Downloads button with badge */}
            <button
              type="button"
              onClick={() => navigate("library")}
              title="Офлайн-библиотека и загрузки"
              className={clsx(
                "relative flex h-9 w-9 items-center justify-center rounded-full border transition",
                page === "library" || page === "download"
                  ? "kw-pill-active"
                  : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/12 hover:text-pure",
              )}
            >
              <Download className="h-4 w-4" />
              {activeJobs > 0 && (
                <span className="kw-num absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-gold-400 px-1 text-[10px] font-bold text-ink-950 shadow-sm">
                  {activeJobs}
                </span>
              )}
            </button>

            {/* Profile Avatar Pill */}
            <button
              type="button"
              onClick={() => navigate("profile")}
              title={kpUser?.username ? `${kpUser.username} · Профиль` : "Профиль kino.watch"}
              className={clsx(
                "flex h-9 w-9 items-center justify-center overflow-hidden rounded-full border transition",
                page === "profile"
                  ? "border-gold-400 ring-2 ring-gold-400/50"
                  : !kpauth.loggedIn
                    ? "border-amber-400/50 bg-amber-400/10 text-amber-300"
                    : kpUser?.subscriptionActive
                      ? "border-emerald-400/60 bg-white/6"
                      : "border-white/20 bg-white/6",
              )}
            >
              {prefs.avatar ? (
                <Avatar id={prefs.avatar} className="h-full w-full" />
              ) : !kpauth.loggedIn ? (
                <ShieldAlert className="h-4 w-4" />
              ) : (
                <UserIcon className="h-4 w-4 text-slate-200" />
              )}
            </button>

            {/* Settings */}
            <button
              type="button"
              onClick={() => navigate("settings")}
              title="Настройки"
              className={clsx(
                "relative flex h-9 w-9 items-center justify-center rounded-full border transition",
                page === "settings"
                  ? "kw-pill-active"
                  : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/12 hover:text-pure",
              )}
            >
              <SettingsIcon className="h-4 w-4" />
              {update?.updateAvailable && (
                <span className="absolute right-0 top-0 h-2.5 w-2.5 rounded-full bg-gold-400 ring-2 ring-[#0B0E14]" />
              )}
            </button>

            {/* Clock */}
            <span aria-hidden className="mx-0.5 hidden h-5 w-px bg-white/10 md:block" />
            <span className="kw-num hidden pl-1 text-[15px] font-medium text-slate-300/90 md:inline">
              {clock}
            </span>
          </div>
        </div>
      </header>

      {/* ── Slide-out navigation (narrow windows, phones) ── */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex bg-black/62 animate-in fade-in duration-150 lg:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <aside className="kw-sidebar-overlay flex h-full w-[296px] max-w-[88vw] flex-col p-4">
            {renderSidebarBody(false, true)}
          </aside>
        </div>
      )}

      {/* ── Main Content Stage ───────────────────────────────────────────── */}
      <main className="mx-auto w-full max-w-[2360px] flex-1 px-4 py-5 sm:px-6 md:px-8 md:py-6 2xl:px-10">
        {page === "home" && (
          <HomePage activeTab={homeTab} onOpenSettings={() => navigate("settings")} />
        )}
        {page === "tv" && <TVPage />}
        {page === "tops" && (
          <TopsPage onSignIn={() => navigate("profile")} onOpenSettings={() => navigate("settings")} />
        )}
        {page === "discover" && (
          <DiscoverPage onSignIn={() => navigate("profile")} onOpenSettings={() => navigate("settings")} />
        )}
        {page === "collections" && (
          <CollectionsPage onSignIn={() => navigate("profile")} onOpenSettings={() => navigate("settings")} />
        )}
        {page === "watching" && (
          <WatchingPage onSignIn={() => navigate("profile")} onOpenSettings={() => navigate("settings")} />
        )}
        {page === "bookmarks" && (
          <BookmarksPage onSignIn={() => navigate("profile")} onOpenSettings={() => navigate("settings")} />
        )}
        {page === "history" && (
          <HistoryPage onSignIn={() => navigate("profile")} onOpenSettings={() => navigate("settings")} />
        )}
        {page === "download" && <DownloadPage onSignIn={() => navigate("profile")} />}
        {page === "library" && <LibraryPage onNew={() => navigate("download")} />}
        {page === "doctor" && <DoctorPage />}
        {page === "settings" && <SettingsPage />}
        {page === "profile" && <ProfilePage />}
      </main>

      {audioJob && <AudioMenuModal key={audioJob.id} job={audioJob} />}
      <QuickSearch
        open={quickSearchOpen}
        onClose={() => setQuickSearchOpen(false)}
        onPick={(it) => pushRoute({ page: "discover", itemId: it.id })}
      />
      {pickOpen && (
        <PickDialog
          onClose={() => setPickOpen(false)}
          onPick={(itemId) => {
            setPickOpen(false);
            pushRoute({ page: "discover", itemId });
          }}
        />
      )}
      {devicesOpen && <DevicesDialog onClose={() => setDevicesOpen(false)} />}
      <RoomHost />
      <Toasts />
      </div>
    </div>
  );
}

function DrawerItem({
  label,
  icon,
  active,
  badge = 0,
  dot = false,
  compact = false,
  onClick,
}: {
  label: string;
  icon?: React.ReactNode;
  active: boolean;
  badge?: number;
  dot?: boolean;
  compact?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={compact ? label : undefined}
      className={clsx(
        "relative flex w-full items-center rounded-xl py-2 text-left text-[13.5px] font-medium transition",
        compact ? "justify-center px-2" : "gap-3 px-3",
        active
          ? "bg-white/13 text-pure border border-gold-400/50 shadow-[0_0_18px_rgba(96,165,250,0.16)]"
          : "border border-transparent text-slate-300 hover:bg-white/6 hover:text-pure",
      )}
    >
      <span className="shrink-0 opacity-85">{icon}</span>
      {!compact && <span className="flex-1 truncate">{label}</span>}
      {dot && (
        <span
          className={clsx(
            "h-2 w-2 rounded-full bg-ember-500",
            compact && "absolute right-2 top-2",
          )}
        />
      )}
      {badge > 0 && (
        <span
          className={clsx(
            "kw-num inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-gold-400 px-1 text-[10px] font-bold text-ink-950",
            compact && "absolute right-1 top-1",
          )}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

function ProfileCard({
  kpauth,
  kpUser,
  kpUserError,
  avatar,
  active: isActive,
  compact = false,
  onClick,
}: {
  kpauth: KPStatus;
  kpUser: KPUser | null;
  kpUserError: boolean;
  avatar: string;
  active: boolean;
  compact?: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();

  if (!kpauth.loggedIn) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={compact ? t("Sign in") : undefined}
        className={clsx(
          "flex w-full items-center rounded-2xl border border-gold-500/30 bg-gold-500/10 text-gold-200 transition hover:bg-gold-500/18",
          compact ? "justify-center p-2" : "gap-2.5 p-2.5",
          isActive && "ring-1 ring-gold-400/50",
        )}
      >
        <ShieldAlert className="h-5 w-5 shrink-0" />
        {!compact && (
          <>
            <span className="min-w-0 flex-1 text-left">
              <span className="block text-sm font-semibold leading-tight">{t("Sign in")}</span>
              <span className="block text-[11px] font-medium leading-tight text-gold-300/75">{t("in Profile")}</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-gold-300/70" />
          </>
        )}
      </button>
    );
  }

  if (!kpUser) {
    const status = kpUserError ? t("Can't reach kino.watch") : t("Checking subscription…");
    return (
      <button
        type="button"
        onClick={onClick}
        title={compact ? status : undefined}
        className={clsx(
          "flex w-full items-center rounded-2xl border border-white/8 bg-white/4 p-2 text-left transition hover:bg-white/8",
          compact ? "justify-center" : "gap-2.5",
          isActive && "border-gold-400/40 bg-gold-400/10",
        )}
      >
        <div
          className={clsx(
            "grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-ink-800 ring-2",
            kpUserError ? "ring-amber-400/60" : "ring-slate-600/60",
          )}
        >
          {avatar ? (
            <Avatar id={avatar} className="h-full w-full" />
          ) : kpUserError ? (
            <WifiOff className="h-[18px] w-[18px] text-amber-300" />
          ) : (
            <Loader2 className="h-[18px] w-[18px] animate-spin text-slate-400" />
          )}
        </div>
        {!compact && (
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-slate-100">{t("Signed in")}</div>
            <div className={clsx("text-[11px] font-medium", kpUserError ? "text-amber-300" : "text-slate-400")}>
              {status}
            </div>
          </div>
        )}
      </button>
    );
  }

  const active = kpUser.subscriptionActive;
  const days = kpUser.subscriptionDays;
  const name = kpUser.username || t("Signed in");
  const ring = !active ? "ring-ember-500/60" : days <= 14 ? "ring-amber-400/70" : "ring-emerald-400/70";
  const subText = !active ? "text-ember-400" : days <= 14 ? "text-amber-300" : "text-emerald-400";

  return (
    <button
      type="button"
      onClick={onClick}
      title={compact ? `${name} · ${active ? t("{n} days left", { n: days }) : t("No subscription")}` : undefined}
      className={clsx(
        "flex w-full items-center rounded-2xl border border-white/8 bg-white/4 p-2 text-left transition hover:bg-white/8",
        compact ? "justify-center" : "gap-2.5",
        isActive && "border-gold-400/40 bg-gold-400/10",
      )}
    >
      <div className={clsx("grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-full bg-ink-800 ring-2", ring)}>
        {avatar ? (
          <Avatar id={avatar} className="h-full w-full" />
        ) : (
          <UserIcon className="h-[18px] w-[18px] text-slate-200" />
        )}
      </div>
      {!compact && (
        <>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-slate-100">{name}</div>
            <div className={clsx("text-[11px] font-medium", subText)}>
              {active ? t("{n} days left", { n: days }) : t("No subscription")}
            </div>
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
        </>
      )}
    </button>
  );
}
