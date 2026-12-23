import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  api,
  isNavigationAbort,
  type AutostartStatus,
  type DiskUsage,
  type FFmpegStatus,
  type JobView,
  type KPStatus,
  type KPUser,
  type NetworkInfo,
  type Settings,
  type Snapshot,
  type UpdateStatus,
  type WatchView,
} from "./api";
import { translate } from "./i18n";
import { clearAllRAMCaches } from "./lib/ramCache";
import { applyTheme, normalizeTheme, type Theme } from "./theme";

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  message: string;
}

interface AppContextValue {
  connected: boolean;
  /**
   * True once the first snapshot has landed. Before that the store still holds
   * its zero values (no ffmpeg, no jobs, no settings) — which read as real
   * facts, so anything that would alarm the user about them has to wait.
   */
  ready: boolean;
  version: string;
  jobs: JobView[];
  watches: WatchView[];
  kpauth: KPStatus;
  kpUser: KPUser | null;
  kpUserError: boolean;
  ffmpeg: FFmpegStatus;
  settings: Settings;
  settingsLoaded: boolean;
  disk?: DiskUsage | null;
  network?: NetworkInfo;
  autostart?: AutostartStatus;
  setAutostart?: (enabled: boolean) => Promise<void>;
  update: UpdateStatus | null;
  refreshUpdate: (force?: boolean) => Promise<void>;
  ffmpegInstall: { supported: boolean; source?: string };
  setSettingsLocal: (s: Settings) => void;
  saveTheme: (theme: Theme) => Promise<void>;
  setKpAuthLocal: (a: KPStatus) => void;
  refresh: () => void;
  toasts: Toast[];
  toast: (message: string, kind?: Toast["kind"]) => void;
  dismissToast: (id: number) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const emptyKpAuth: KPStatus = { loggedIn: false, pending: false };
const emptyFFmpeg: FFmpegStatus = { ffmpegFound: false, ffprobeFound: false };
const emptyNetwork: NetworkInfo = { allowLan: false, urls: [] };
const emptyAutostart: AutostartStatus = { supported: false, enabled: false };
const emptySettings: Settings = {
  outputPath: "",
  workDir: "",
  quality: "1080p",
  container: "mkv",
  proxy: "",
  verbosity: "normal",
  theme: "auto",
  watchIntervalMinutes: 180,
  ramBuffer: true,
  ramBufferLimitMb: 2048,
  cleanNaming: true,
  externalSubtitles: false,
  desktopNotifications: true,
  allowLan: false,
  libraryDirs: null,
};

function sortJobs(jobs: JobView[]): JobView[] {
  return [...jobs].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState("");
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [watches, setWatches] = useState<WatchView[]>([]);
  const [kpauth, setKpAuth] = useState<KPStatus>(emptyKpAuth);
  const [kpUser, setKpUser] = useState<KPUser | null>(null);
  const [kpUserError, setKpUserError] = useState(false);
  const [ffmpeg, setFFmpeg] = useState<FFmpegStatus>(emptyFFmpeg);
  const [settings, setSettings] = useState<Settings>(emptySettings);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [disk, setDisk] = useState<DiskUsage | null>(null);
  const [network, setNetwork] = useState<NetworkInfo>(emptyNetwork);
  const [autostart, setAutostartState] = useState<AutostartStatus>(emptyAutostart);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [ffmpegInstall, setFfmpegInstall] = useState<{ supported: boolean; source?: string }>({
    supported: false,
  });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const settingsRef = useRef<Settings>(settings);
  settingsRef.current = settings;
  // The version this tab first loaded with. After a self-update the server
  // re-execs and the SSE reconnects with a snapshot carrying the NEW version,
  // while the tab still runs the old JS/CSS bundle — a mismatch. When we see the
  // version change, reload once so the fresh bundle is served (see applySnapshot).
  const loadedVersion = useRef<string>("");

  const refreshUpdate = (force = false): Promise<void> =>
    api
      .checkUpdate(force)
      .then((u) => setUpdate(u))
      .catch(() => {});

  const toast = (message: string, kind: Toast["kind"] = "info") => {
    // A request cancelled because the user left the page is not a failure worth
    // announcing — and the page that made it is already gone, so the toast would
    // land on an unrelated screen. Every `toast(e.message || fallback)` call site
    // funnels through here, so recognising the sentinel once covers them all.
    if (isNavigationAbort(message)) return;
    const id = ++toastSeq.current;
    setToasts((t) => [...t, { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((t) => t.filter((x) => x.id !== id));
    }, kind === "error" ? 6500 : 4000);
  };
  const dismissToast = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));

  const applySnapshot = (snap: Snapshot) => {
    // Reload the tab when the backend version changes under us (self-update
    // restart): the first snapshot records the baseline, any later change forces
    // a fresh load so we never run the old bundle against the new server. The
    // hash route is preserved, so the user stays on the same page.
    if (snap.version) {
      if (!loadedVersion.current) {
        loadedVersion.current = snap.version;
      } else if (snap.version !== loadedVersion.current) {
        window.location.reload();
        return;
      }
    }
    setVersion(snap.version);
    setJobs(sortJobs(snap.jobs || []));
    setWatches(snap.watches || []);
    setKpAuth(snap.kpauth || emptyKpAuth);
    setFFmpeg(snap.ffmpeg || emptyFFmpeg);
    const nextSettings = { ...emptySettings, ...(snap.settings || {}) };
    setSettings(nextSettings);
    applyTheme(normalizeTheme(nextSettings.theme));
    setDisk(snap.disk ?? null);
    setNetwork(snap.network ?? emptyNetwork);
    setAutostartState(snap.autostart ?? emptyAutostart);
    setSettingsLoaded(true);
    setReady(true);
  };

  const refresh = () => {
    api.state().then(applySnapshot).catch(() => {});
  };

  useEffect(() => {
    let es: EventSource | null = null;
    let stopped = false;
    let retry: number | undefined;

    const connect = () => {
      if (stopped) return;
      es = new EventSource("/api/events");
      es.onopen = () => {
        setConnected(true);
        // Re-check on every (re)connect. After a self-update restart this runs
        // against the fresh process (empty cache), so the banner clears.
        refreshUpdate();
        api
          .deps()
          .then((d) => setFfmpegInstall({ supported: d.installSupported, source: d.source }))
          .catch(() => {});
      };
      es.onerror = () => {
        setConnected(false);
        es?.close();
        retry = window.setTimeout(connect, 1500);
      };
      es.onmessage = (ev) => {
        if (!ev.data) return;
        let parsed: { type: string; data: unknown };
        try {
          parsed = JSON.parse(ev.data);
        } catch {
          return;
        }
        switch (parsed.type) {
          case "snapshot":
            applySnapshot(parsed.data as Snapshot);
            break;
          case "job": {
            const job = parsed.data as JobView;
            setJobs((cur) => {
              const idx = cur.findIndex((j) => j.id === job.id);
              if (idx === -1) return sortJobs([...cur, job]);
              const next = cur.slice();
              next[idx] = job;
              return next;
            });
            break;
          }
          case "job_removed": {
            const data = parsed.data as { id: string; purgeFailed?: boolean };
            setJobs((cur) => cur.filter((j) => j.id !== data.id));
            // The server deletes partial data best-effort; a file held open by
            // an antivirus/indexer survives the purge, and silence here would
            // leave gigabytes stranded with nothing ever mentioning them.
            if (data.purgeFailed) {
              toast(translate("Some partial download files could not be deleted — check the download folder"), "error");
            }
            break;
          }
          case "kpauth":
            setKpAuth(parsed.data as KPStatus);
            break;
          case "ffmpeg":
            setFFmpeg(parsed.data as FFmpegStatus);
            break;
          case "settings": {
            const next = { ...emptySettings, ...(parsed.data as Settings) };
            setSettings(next);
            applyTheme(normalizeTheme(next.theme));
            break;
          }
          case "watches":
            setWatches((parsed.data as WatchView[]) || []);
            break;
          case "disk":
            setDisk(parsed.data as DiskUsage);
            break;
          case "network":
            setNetwork(parsed.data as NetworkInfo);
            break;
          case "autostart":
            setAutostartState(parsed.data as AutostartStatus);
            break;
        }
      };
    };

    connect();
    return () => {
      stopped = true;
      if (retry) window.clearTimeout(retry);
      es?.close();
    };
  }, []);

  // Load the account profile (username + subscription) whenever sign-in state
  // flips to logged-in; clear it on logout. Fed by the SSE kpauth updates.
  //
  // If the kino.watch host is unreachable (e.g. VPN off) the fetch fails: surface
  // that as an explicit error state rather than leaving kpUser null, which the
  // UI would otherwise mistake for "no subscription". Keep retrying so the card
  // self-heals once connectivity returns.
  useEffect(() => {
    if (!kpauth.loggedIn) {
      clearAllRAMCaches();
      setKpUser(null);
      setKpUserError(false);
      return;
    }
    let alive = true;
    let timer: number | undefined;
    const load = () => {
      api
        .kpUser()
        .then((u) => {
          if (!alive) return;
          setKpUser(u);
          setKpUserError(false);
        })
        .catch((e) => {
          if (!alive) return;
          // A page switch aborts in-flight reads; that says nothing about
          // kino.watch being reachable, and flagging it painted an amber
          // "Can't reach kino.watch" over a healthy session after every
          // navigation. Just try again shortly.
          if (!isNavigationAbort(e)) setKpUserError(true);
          timer = window.setTimeout(load, isNavigationAbort(e) ? 1000 : 15000);
        });
    };
    load();
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [kpauth.loggedIn]);

  const saveTheme = async (theme: Theme) => {
    const next = { ...settingsRef.current, theme };
    setSettings(next);
    applyTheme(theme);
    try {
      const saved = await api.saveSettings(next);
      setSettings({ ...emptySettings, ...saved });
    } catch (e: any) {
      toast(e.message || translate("Save failed"), "error");
    }
  };

  const setAutostart = async (enabled: boolean) => {
    try {
      const st = await api.setAutostart(enabled);
      setAutostartState(st);
    } catch (e: any) {
      toast(e.message || translate("Save failed"), "error");
    }
  };

  const value = useMemo<AppContextValue>(
    () => ({
      connected,
      ready,
      version,
      jobs,
      watches,
      kpauth,
      kpUser,
      kpUserError,
      ffmpeg,
      settings,
      settingsLoaded,
      disk,
      network,
      autostart,
      setAutostart,
      update,
      refreshUpdate,
      ffmpegInstall,
      setSettingsLocal: setSettings,
      saveTheme,
      setKpAuthLocal: setKpAuth,
      refresh,
      toasts,
      toast,
      dismissToast,
    }),
    [connected, ready, version, jobs, watches, kpauth, kpUser, kpUserError, ffmpeg, settings, settingsLoaded, disk, network, autostart, update, ffmpegInstall, toasts],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
