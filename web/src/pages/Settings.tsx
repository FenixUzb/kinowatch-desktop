import { useEffect, useRef, useState } from "react";
import {
  ArrowUpCircle,
  Bell,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  Server,
  Smartphone,
  Stethoscope,
  Trash2,
  TriangleAlert,
  User as UserIcon,
  X,
} from "lucide-react";
import { api, type FFmpegStatus, type Settings } from "../api";
import { useApp } from "../store";
import { useI18n } from "../i18n";
import { pushRoute } from "../router";
import { bytes } from "../lib/format";
import { Field, Spinner } from "../components/ui";
import { DirPicker } from "../components/DirPicker";
import { InstallFFmpeg } from "../components/InstallFFmpeg";
import { LangSwitcher } from "../components/LangSwitcher";
import { QRCode } from "../components/QRCode";
import { ThemeSwitcher } from "../components/ThemeSwitcher";
import { InterfaceSettings } from "../components/InterfaceSettings";
import { ExtraServersSettings } from "../components/ExtraServersSettings";

type SaveState = "idle" | "saving" | "saved" | "error";

export function SettingsPage() {
  const { settings, ffmpeg, disk, network, autostart, setAutostart, setSettingsLocal, toast } = useApp();
  const { t } = useI18n();
  const [form, setForm] = useState<Settings>(settings);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [pickOutput, setPickOutput] = useState(false);
  const [pickWork, setPickWork] = useState(false);
  const [pickLib, setPickLib] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState("");

  // Settings persist automatically on every edit (debounced) — no Save button.
  // dirty gates the resync effect so an SSE echo can't clobber in-progress edits;
  // editSeq lets an in-flight save notice a newer edit landed while it was on the
  // wire and skip settling stale state; formRef feeds the latest value to both the
  // edit handler and the unmount flush.
  const dirty = useRef(false);
  const editSeq = useRef(0);
  const saveTimer = useRef<number | undefined>(undefined);
  const formRef = useRef(form);
  formRef.current = form;

  // Resync from the store only when there's no pending edit (B4), so an SSE
  // reconnect/blip — or the echo of our own save — can't overwrite what the user
  // is editing.
  useEffect(() => {
    if (!dirty.current) setForm(settings);
  }, [settings]);

  // Let the transient "Saved" tick fade back to idle so it doesn't linger.
  useEffect(() => {
    if (saveState !== "saved") return;
    const id = window.setTimeout(() => setSaveState("idle"), 1800);
    return () => window.clearTimeout(id);
  }, [saveState]);

  const persist = async (payload: Settings, seq: number) => {
    setSaveState("saving");
    try {
      const saved = await api.saveSettings(payload);
      // Only settle when this is still the latest edit; otherwise a newer save is
      // already queued and will publish the newer value.
      if (editSeq.current === seq) {
        dirty.current = false;
        setSettingsLocal(saved);
        setSaveState("saved");
      }
    } catch (e: any) {
      setSaveState("error");
      toast(e.message || t("Save failed"), "error");
    }
  };

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    const next = { ...formRef.current, [k]: v };
    setForm(next);
    dirty.current = true;
    setSaveState("saving");
    const seq = ++editSeq.current;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void persist(next, seq), 600);
  };

  // Boolean toggles save right away so switches like Wi-Fi access update live
  // without waiting for the text-input debounce.
  const setNow = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    const next = { ...formRef.current, [k]: v };
    setForm(next);
    dirty.current = true;
    const seq = ++editSeq.current;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    void persist(next, seq);
  };

  const toggleAutostart = async () => {
    if (!setAutostart || !autostart) return;
    setAutostartBusy(true);
    try {
      await setAutostart(!autostart.enabled);
    } finally {
      setAutostartBusy(false);
    }
  };

  const copyLanUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      toast(t("Address copied"), "success");
      window.setTimeout(() => setCopiedUrl((cur) => (cur === url ? "" : cur)), 1800);
    } catch {
      toast(t("Could not copy address"), "error");
    }
  };

  // Flush a still-pending edit if the user leaves the page before the debounce
  // fires, so nothing is silently dropped.
  useEffect(() => {
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      if (dirty.current) void api.saveSettings(formRef.current).catch((e) => toast(e.message || t("Save failed"), "error"));
    };
  }, []);

  const libDirs = form.libraryDirs || [];

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">{t("Settings")}</h1>
          <p className="mt-1 text-sm text-slate-400">{t("Changes are saved automatically.")}</p>
        </div>
        <SaveStatus state={saveState} />
      </header>

      <AccountLink />

      <InterfaceCard />

      <InterfaceSettings />

      <ExtraServersSettings
        servers={form.extraServers || []}
        onChange={(next) => setNow("extraServers", next)}
      />

      <div className="card space-y-4 p-5">
        <Field label={t("Default output folder")}>
          <button className="input flex items-center gap-2 text-left" onClick={() => setPickOutput(true)} type="button">
            <FolderOpen className="h-4 w-4 shrink-0 text-gold-400" />
            <span className="truncate font-mono text-xs">{form.outputPath || t("Choose…")}</span>
          </button>
          {disk && disk.totalBytes > 0 && (
            <p
              className={`mt-1.5 flex items-center gap-1.5 text-xs ${
                disk.freeBytes < 2 * 1024 ** 3
                  ? "text-ember-400"
                  : disk.freeBytes < 10 * 1024 ** 3
                    ? "text-gold-300"
                    : "text-slate-500"
              }`}
            >
              <HardDrive className="h-3.5 w-3.5 shrink-0" />
              <span>
                {t("Free space: {free} of {total}", {
                  free: bytes(disk.freeBytes),
                  total: bytes(disk.totalBytes),
                })}
                {disk.freeBytes < 2 * 1024 ** 3 ? ` — ${t("low disk space")}` : ""}
              </span>
            </p>
          )}
        </Field>

        <Field
          label={t("Work folder (optional)")}
          hint={
            (form.ramBuffer ?? true)
              ? `Сейчас включён RAM-буфер (${Math.max(1, Math.round((form.ramBufferLimitMb ?? 2048) / 1024))} ГБ) — сегменты собираются в ОЗУ без записи на SSD. Рабочая папка используется только как страховочный буфер, если файл превысит лимит ОЗУ.`
              : t(
                  "Intermediate files (.ts, .tmp, segments) live here while a download runs; finished files move atomically into the output folder. Keeps media servers and TVs from scanning partial downloads.",
                )
          }
        >
          <div className="flex items-center gap-2">
            <button className="input flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => setPickWork(true)} type="button">
              <FolderOpen className="h-4 w-4 shrink-0 text-gold-400" />
              <span className="truncate font-mono text-xs">{form.workDir || t("Empty = next to the final file")}</span>
            </button>
            {form.workDir && (
              <button
                type="button"
                className="btn-ghost shrink-0 px-3 py-2.5"
                title={t("Clear")}
                onClick={() => set("workDir", "")}
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("Default quality")}>
            <select className="input" value={form.quality} onChange={(e) => set("quality", e.target.value)}>
              <option value="">{t("Auto (highest)")}</option>
              <option value="2160p">2160p · 4K</option>
              <option value="1080p">1080p</option>
              <option value="720p">720p</option>
              <option value="480p">480p</option>
              <option value="360p">360p</option>
            </select>
          </Field>
          <Field label={t("Container")}>
            <select className="input" value={form.container} onChange={(e) => set("container", e.target.value)}>
              <option value="mkv">MKV</option>
              <option value="mp4">MP4</option>
            </select>
          </Field>
          <Field label={t("Proxy")}>
            <input className="input" placeholder="socks5://127.0.0.1:1080" value={form.proxy} onChange={(e) => set("proxy", e.target.value)} />
          </Field>
          <Field
            label={t("Check followed series every (min)")}
            hint={t("How often kino.watch is asked whether a followed series has new episodes. 15 minutes to 24 hours.")}
          >
            <input
              type="number"
              min={15}
              max={1440}
              className="input"
              value={form.watchIntervalMinutes || 180}
              onChange={(e) =>
                set("watchIntervalMinutes", e.target.value === "" ? 180 : Math.max(0, Number(e.target.value)))
              }
            />
          </Field>
        </div>
      </div>

      <div className="card space-y-4 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Cpu className="h-4 w-4 text-gold-400" /> {t("SSD protection & file naming")}
        </h2>
        <div className="divide-y divide-white/6">
          <div className="pb-4">
            <ToggleRow
              label={t("RAM buffer while downloading")}
              hint={t(
                "Downloads segments in RAM so each episode writes to disk only once instead of 3 times. Spills to disk automatically once the limit is reached. Online playback already stays in RAM.",
              )}
              checked={form.ramBuffer ?? true}
              onChange={(v) => setNow("ramBuffer", v)}
            />
            {(form.ramBuffer ?? true) && (
              <div className="mt-3 sm:max-w-xs">
                <Field
                  label={t("RAM buffer limit (MB)")}
                  hint={t("256–16384 MB for all downloads together. 2048 MB (2 GB) is enough for 1080p episodes; increase for 4K movies.")}
                >
                  <input
                    type="number"
                    min={256}
                    max={16384}
                    step={256}
                    className="input"
                    value={form.ramBufferLimitMb ?? 2048}
                    onChange={(e) =>
                      set("ramBufferLimitMb", e.target.value === "" ? 2048 : Math.max(0, Number(e.target.value)))
                    }
                  />
                </Field>
              </div>
            )}
          </div>
          <div className="py-4">
            <ToggleRow
              label={t("TV-friendly file naming")}
              hint={t(
                "Saves clean folders and names for TVs & DLNA: “Title (Year) [1080p].mkv” and “Season 01/S01E01 - Episode [1080p].mkv” without internal IDs.",
              )}
              checked={form.cleanNaming ?? true}
              onChange={(v) => setNow("cleanNaming", v)}
            />
          </div>
          <div className="pt-4">
            <ToggleRow
              label={t("Save external subtitles (.srt)")}
              hint={t(
                "Exports downloaded subtitles as standalone .srt files next to the video so Smart TVs can pick them up automatically.",
              )}
              checked={form.externalSubtitles ?? false}
              onChange={(v) => setNow("externalSubtitles", v)}
            />
          </div>
        </div>
      </div>

      <div className="card space-y-4 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Bell className="h-4 w-4 text-gold-400" /> {t("Notifications & autostart")}
        </h2>
        <div className="divide-y divide-white/6">
          <div className={autostart?.supported ? "pb-4" : ""}>
            <ToggleRow
              label={t("Desktop notifications")}
              hint={t("Show a native notification when a download finishes or a followed series gets new episodes.")}
              checked={form.desktopNotifications ?? true}
              onChange={(v) => setNow("desktopNotifications", v)}
            />
          </div>
          {autostart?.supported && setAutostart && (
            <div className="pt-4">
              <ToggleRow
                label={t("Start with Windows")}
                hint={t("Launch quietly in the system tray at sign-in so followed series are checked automatically.")}
                checked={autostart.enabled}
                disabled={autostartBusy}
                onChange={() => void toggleAutostart()}
              />
            </div>
          )}
        </div>
      </div>

      <div className="card space-y-4 p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Smartphone className="h-4 w-4 text-gold-400" /> {t("Phone control (Wi-Fi)")}
        </h2>
        <ToggleRow
          label={t("Allow access from phone on local Wi-Fi")}
          hint={t(
            "Open this interface from your phone or tablet on the same Wi-Fi to browse catalog, queue downloads to this PC, or watch on mobile.",
          )}
          checked={form.allowLan ?? false}
          onChange={(v) => setNow("allowLan", v)}
        />
        {(form.allowLan ?? false) && (
          <div className="rounded-xl border border-white/8 bg-ink-900/40 p-4">
            {network?.allowLan && network.urls.length > 0 ? (
              <div className="flex flex-col items-start gap-4 sm:flex-row">
                <QRCode value={network.urls[0]} size={144} />
                <div className="min-w-0 flex-1 space-y-3">
                  <div>
                    <p className="text-xs font-medium text-slate-400">{t("Open on your phone")}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <code className="rounded-lg border border-white/8 bg-white/5 px-2.5 py-1.5 font-mono text-xs text-gold-300">
                        {network.urls[0]}
                      </code>
                      <button
                        type="button"
                        className="btn-ghost px-2.5 py-1.5 text-xs"
                        onClick={() => void copyLanUrl(network.urls[0])}
                      >
                        {copiedUrl === network.urls[0] ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {t("Copy")}
                      </button>
                    </div>
                    {network.urls.length > 1 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-slate-500">
                        <span>{t("Other addresses:")}</span>
                        {network.urls.slice(1).map((u) => (
                          <button
                            key={u}
                            type="button"
                            className="font-mono underline decoration-dotted hover:text-slate-300"
                            onClick={() => void copyLanUrl(u)}
                          >
                            {u}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed text-slate-400">
                    <li>{t("Connect your phone to the same Wi-Fi network as this PC.")}</li>
                    <li>{t("Point your phone's camera at the QR code (or type the address in the browser).")}</li>
                    <li>{t("Browse and tap Download — files will save straight to your PC folder.")}</li>
                  </ol>
                  <p className="text-[11px] text-slate-500">
                    {t(
                      "Tip: if Windows Firewall asks for permission, allow Private networks. Only devices on your home Wi-Fi can connect.",
                    )}
                  </p>
                </div>
              </div>
            ) : (
              <p className="flex items-center gap-2 text-xs text-slate-400">
                <Spinner className="h-3.5 w-3.5" />
                {network?.allowLan
                  ? t("No local Wi-Fi network address detected.")
                  : t("Starting local Wi-Fi access…")}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="card space-y-3 p-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-200">{t("Extra library folders")}</h2>
            <p className="text-xs text-slate-500">{t("Scanned in addition to the output folder.")}</p>
          </div>
          <button className="btn-ghost px-3 py-2" onClick={() => setPickLib(true)}>
            <FolderPlus className="h-4 w-4" /> {t("Add")}
          </button>
        </div>
        {libDirs.length === 0 ? (
          <p className="text-sm text-slate-500">{t("None added.")}</p>
        ) : (
          <div className="space-y-1.5">
            {libDirs.map((d) => (
              <div key={d} className="flex items-center gap-2 rounded-lg border border-white/6 bg-ink-900/40 px-3 py-2">
                <FolderOpen className="h-4 w-4 shrink-0 text-gold-400/80" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-300">{d}</span>
                <button
                  className="rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-ember-400"
                  onClick={() => set("libraryDirs", libDirs.filter((x) => x !== d))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <DoctorLink />

      <FFmpegInfo ffmpeg={ffmpeg} />

      <UpdateCard />

      <DirPicker open={pickOutput} initial={form.outputPath} onClose={() => setPickOutput(false)} onSelect={(p) => set("outputPath", p)} />
      <DirPicker open={pickWork} initial={form.workDir || form.outputPath} onClose={() => setPickWork(false)} onSelect={(p) => set("workDir", p)} />
      <DirPicker
        open={pickLib}
        initial={form.outputPath}
        onClose={() => setPickLib(false)}
        onSelect={(p) => set("libraryDirs", [...new Set([...libDirs, p])])}
      />
    </div>
  );
}

// AccountLink keeps the kino.watch account discoverable from Settings now that
// sign-in itself lives on the Profile page — one destination per concern, but
// still one click away from wherever the user looked first.
function AccountLink() {
  const { kpauth, kpUser } = useApp();
  const { t } = useI18n();
  const subtitle = !kpauth.loggedIn
    ? t("Not signed in")
    : kpUser?.username
      ? kpUser.username
      : t("Signed in");

  return (
    <button
      type="button"
      onClick={() => pushRoute({ page: "profile" })}
      className="card flex w-full items-center gap-3 p-5 text-left transition hover:bg-white/4"
    >
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-ink-800 ring-2 ring-slate-600/60">
        <UserIcon className="h-[18px] w-[18px] text-slate-300" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-slate-200">{t("kino.watch account")}</span>
        <span className="block truncate text-xs text-slate-500">{subtitle}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
    </button>
  );
}

// DoctorLink is the only entry point to the Doctor now that it no longer owns a
// nav-rail slot: it's maintenance you run occasionally, not a place you live in,
// and it acts on exactly the folders configured right above it.
function DoctorLink() {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => pushRoute({ page: "doctor" })}
      className="card flex w-full items-center gap-3 p-5 text-left transition hover:bg-white/4"
    >
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gold-500/10 text-gold-400">
        <Stethoscope className="h-[18px] w-[18px]" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-slate-200">{t("Check downloads")}</span>
        <span className="block truncate text-xs text-slate-500">
          {t("Find missing or broken files and clean up leftovers.")}
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
    </button>
  );
}

// InterfaceCard holds the app-wide look-and-feel preferences. The language
// switch used to live in the top header — it's a set-once preference, not
// something worth a permanent slot in the chrome, so it belongs here. It's kept
// in localStorage rather than the server settings, hence no save indicator.
function InterfaceCard() {
  const { t } = useI18n();
  return (
    <div className="card divide-y divide-white/6 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-200">{t("Appearance")}</h2>
          <p className="text-xs text-slate-500">
            {t("Follows system theme or stays pinned across devices.")}
          </p>
        </div>
        <ThemeSwitcher labeled />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-200">{t("Interface language")}</h2>
          <p className="text-xs text-slate-500">{t("Applies to this browser.")}</p>
        </div>
        <LangSwitcher />
      </div>
    </div>
  );
}

// SaveStatus is the small live indicator that replaces the old Save button:
// it shows the auto-save is in flight, just landed, or failed. Idle shows
// nothing so the header stays quiet once everything is persisted.
function SaveStatus({ state }: { state: SaveState }) {
  const { t } = useI18n();
  if (state === "saving") {
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-slate-400">
        <Spinner className="h-3.5 w-3.5" /> {t("Saving…")}
      </span>
    );
  }
  if (state === "saved") {
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-emerald-400">
        <Check className="h-3.5 w-3.5" /> {t("Saved")}
      </span>
    );
  }
  if (state === "error") {
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-ember-400">
        <TriangleAlert className="h-3.5 w-3.5" /> {t("Save failed")}
      </span>
    );
  }
  return null;
}

function UpdateCard() {
  const { update, refreshUpdate, version, toast } = useApp();
  const { t } = useI18n();
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);

  const check = async () => {
    setChecking(true);
    await refreshUpdate(true);
    setChecking(false);
  };

  const apply = async () => {
    setApplying(true);
    try {
      const r = await api.applyUpdate();
      toast(
        t("Updating to {v} — the app will restart and this tab will reconnect.", { v: r.version }),
        "success",
      );
      // The server re-execs on the same port; the SSE connection reconnects
      // automatically, so we keep the spinner until that happens.
    } catch (e: any) {
      toast(e.message || t("Update failed"), "error");
      setApplying(false);
    }
  };

  return (
    <div className="card p-5">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-200">
        <ArrowUpCircle className="h-4 w-4 text-gold-400" /> {t("Software update")}
      </h2>
      <div className="space-y-3 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="text-slate-400">{t("Current version")}</span>
          <span className="font-mono text-xs text-slate-300">{version || "—"}</span>
        </div>

        {update?.updateAvailable && (
          <div className="space-y-3 rounded-lg border border-gold-500/25 bg-gold-500/6 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-gold-200">
                {t("New version {v} available", { v: update.latest || "" })}
              </span>
              {update.releaseUrl && (
                <a
                  href={update.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-slate-400 underline hover:text-slate-200"
                >
                  {t("Release notes")}
                </a>
              )}
            </div>
            <button className="btn-primary" onClick={apply} disabled={applying}>
              {applying ? <Spinner className="h-4 w-4" /> : <ArrowUpCircle className="h-4 w-4" />}
              {applying ? t("Updating…") : t("Update & restart")}
            </button>
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 flex-1 truncate text-xs text-slate-500">
            {update?.updateAvailable
              ? ""
              : update?.note
                ? update.note
                : t("You're on the latest version.")}
          </span>
          <button className="btn-ghost shrink-0 px-3 py-1.5 text-xs" onClick={check} disabled={checking}>
            {checking ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}{" "}
            {t("Check for updates")}
          </button>
        </div>
      </div>
    </div>
  );
}

function FFmpegInfo({ ffmpeg }: { ffmpeg: FFmpegStatus }) {
  const { t } = useI18n();
  return (
    <div className="card p-5">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-200">
        <Server className="h-4 w-4 text-gold-400" /> {t("System")}
      </h2>
      <div className="space-y-2 text-sm">
        <Row label="ffmpeg" ok={ffmpeg.ffmpegFound} detail={ffmpeg.ffmpegFound ? ffmpeg.ffmpegVersion || ffmpeg.ffmpegPath : t("not found on PATH")} />
        <Row label="ffprobe" ok={ffmpeg.ffprobeFound} detail={ffmpeg.ffprobeFound ? ffmpeg.ffprobePath || "" : t("not found on PATH")} />
      </div>
      <InstallFFmpeg className="mt-3" />
    </div>
  );
}

function Row({ label, ok, detail }: { label: string; ok: boolean; detail?: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className={`h-2 w-2 rounded-full ${ok ? "bg-emerald-400" : "bg-ember-500"}`} />
      <span className="w-16 font-medium text-slate-300">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-500">{detail}</span>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-slate-200">{label}</p>
        {hint && <p className="mt-0.5 text-xs leading-relaxed text-slate-500">{hint}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500/60 disabled:cursor-not-allowed disabled:opacity-50 ${
          checked
            ? "border-gold-500/60 bg-gold-500"
            : "border-white/15 bg-white/10"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-pure shadow transition ${
            checked ? "translate-x-5" : "translate-x-1"
          }`}
        />
      </button>
    </div>
  );
}
