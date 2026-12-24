import { useEffect, useState } from "react";
import clsx from "clsx";
import {
  ArrowDown,
  ArrowUp,
  EyeOff,
  Gauge,
  Moon,
  Palette,
  RefreshCw,
  Server,
  Shield,
  Sparkles,
  Trash2,
  UserCircle2,
} from "lucide-react";
import { api, type DeviceInfoSnapshot, type RAMStats, type SpeedtestResult } from "../api";
import { ACCENT_PRESETS } from "../lib/artworkColors";
import {
  ALL_HOME_TABS,
  usePrefs,
  type HomeTabKey,
  type LevelerMode,
  type SidebarMode,
  type StatsMode,
  type UIScale,
} from "../lib/prefs";
import { matchSpeedCodeForLocation, pickFastestServer, serverPrefs, SPEED_LOCS } from "../lib/speedtest";
import { clearAllRAMCaches } from "../lib/ramCache";
import { bytes } from "../lib/format";
import { useApp } from "../store";
import { Avatar, AVATAR_IDS } from "./Avatar";

export function InterfaceSettings() {
  const { toast, kpauth } = useApp();
  const [prefs, setPrefs] = usePrefs();
  const [ram, setRam] = useState<RAMStats | null>(null);
  const [devInfo, setDevInfo] = useState<DeviceInfoSnapshot | null>(null);
  const [speedResults, setSpeedResults] = useState<Record<string, SpeedtestResult>>({});
  const [speedBusy, setSpeedBusy] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);

  const loadTelemetry = async () => {
    api.ramStats().then(setRam).catch(() => {});
    if (kpauth.loggedIn) {
      api
        .deviceInfo()
        .then((info) => {
          setDevInfo(info);
          const locs = info.locations || [];
          const active = locs.find((l) => l.selected);
          if (active) {
            const patch: Partial<typeof prefs> = {};
            if (prefs.cdnPrimaryId !== active.id || prefs.cdnPrimaryLabel !== active.label) {
              patch.cdnPrimaryId = active.id;
              patch.cdnPrimaryLabel = active.label;
            }
            if (!prefs.cdnBackupId && locs.length > 1) {
              const fallback = locs.find((l) => l.id !== active.id);
              if (fallback) {
                patch.cdnBackupId = fallback.id;
                patch.cdnBackupLabel = fallback.label;
              }
            }
            if (Object.keys(patch).length) setPrefs(patch);
          }
        })
        .catch(() => {});
    }
  };

  useEffect(() => {
    void loadTelemetry();
  }, [kpauth.loggedIn]);

  const toggleTab = (key: HomeTabKey) => {
    const has = prefs.enabledTabs.includes(key);
    let next = has ? prefs.enabledTabs.filter((k) => k !== key) : [...prefs.enabledTabs, key];
    if (next.length === 0) next = ["tab_movies"];
    setPrefs({ enabledTabs: next });
  };

  const moveTab = (key: HomeTabKey, delta: -1 | 1) => {
    const idx = prefs.enabledTabs.indexOf(key);
    if (idx < 0) return;
    const swap = idx + delta;
    if (swap < 0 || swap >= prefs.enabledTabs.length) return;
    const next = [...prefs.enabledTabs];
    [next[idx], next[swap]] = [next[swap], next[idx]];
    setPrefs({ enabledTabs: next });
  };

  const runSpeedtest = async () => {
    setSpeedBusy(true);
    setSpeedResults({});
    try {
      const out = await pickFastestServer({
        signedIn: kpauth.loggedIn,
        onResult: (code, res) => setSpeedResults((prev) => ({ ...prev, [code]: res })),
      });
      if (out.primary) {
        setPrefs(serverPrefs(out));
        void loadTelemetry();
        toast(
          `Выбран лучший сервер: ${out.primary.label} (${out.mbps.toFixed(1)} Мбит/с)` +
            (out.backup ? ` · Резервный: ${out.backup.label}` : ""),
          "success",
        );
      } else if (out.fastest) {
        toast(`Тест завершён · Лучший узел: ${out.fastest} (${out.mbps.toFixed(1)} Мбит/с)`, "info");
      } else {
        toast("Ни один CDN-сервер не ответил на тест скорости", "error");
      }
    } catch (e: any) {
      toast(e?.message || "Ошибка теста скорости", "error");
    } finally {
      setSpeedBusy(false);
    }
  };

  const pickServer = async (locId: string) => {
    try {
      await api.setDeviceServer(locId);
      const locs = devInfo?.locations || [];
      const chosen = locs.find((l) => l.id === locId);
      const patch: Partial<typeof prefs> = {
        cdnPrimaryId: locId,
        cdnPrimaryLabel: chosen?.label || "",
        // A server picked by hand stays until the person turns the daily test back on.
        speedtestDaily: false,
      };
      // Keep backup distinct from primary automatically.
      if (prefs.cdnBackupId === locId) {
        const alt = locs.find((l) => l.id !== locId);
        patch.cdnBackupId = alt?.id || "";
        patch.cdnBackupLabel = alt?.label || "";
      }
      setPrefs(patch);
      toast(
        `Основной сервер видео: ${chosen?.label || locId}` + (prefs.speedtestDaily ? " · Ежедневный автовыбор выключен" : ""),
        "success",
      );
      void loadTelemetry();
    } catch (e: any) {
      toast(e?.message || "Не удалось сменить сервер", "error");
    }
  };

  const pickBackupServer = (locId: string) => {
    if (!locId) {
      setPrefs({ cdnBackupId: "", cdnBackupLabel: "" });
      toast("Резервный сервер отключён", "info");
      return;
    }
    const chosen = devInfo?.locations?.find((l) => l.id === locId);
    setPrefs({ cdnBackupId: locId, cdnBackupLabel: chosen?.label || "" });
    toast(`Резервный сервер: ${chosen?.label || locId}`, "info");
  };

  const clearRAM = async () => {
    clearAllRAMCaches();
    try {
      await api.clearRAMCache();
      toast("RAM-кэш очищен (клиент + сервер)", "info");
      void loadTelemetry();
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="space-y-5">
      {/* 1. Appearance */}
      <section className="card p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Palette className="h-5 w-5 text-gold-400" />
          <div>
            <h2 className="text-base font-semibold text-slate-100">Внешний вид</h2>
            <p className="text-xs text-slate-400">Акцент интерфейса, стиль шапки, масштаб, обложки и автотрейлеры</p>
          </div>
        </div>

        {/* Accent color presets */}
        <div>
          <p className="label">Цвет акцента</p>
          <div className="flex flex-wrap gap-2">
            {ACCENT_PRESETS.map((p) => {
              const active = prefs.accentColor === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPrefs({ accentColor: p.id })}
                  className={clsx(
                    "flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition",
                    active
                      ? "border-gold-400 bg-white/[0.14] text-pure shadow-glow"
                      : "border-white/10 bg-white/4 text-slate-300 hover:bg-white/9",
                  )}
                >
                  <span
                    className="h-3.5 w-3.5 rounded-full border border-white/25"
                    style={{
                      background:
                        p.id === "adaptive"
                          ? "conic-gradient(#60a5fa, #2dd4bf, #fbbf24, #f472b6, #a78bfa, #60a5fa)"
                          : p.hex,
                    }}
                  />
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Header style + Sidebar + UI Scale + Home rows + Grid columns */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-4">
          <div>
            <p className="label">Боковая панель</p>
            <div className="flex gap-1.5">
              {(
                [
                  ["expanded", "Открыта"],
                  ["compact", "Иконки"],
                  ["hidden", "Скрыта"],
                ] as [SidebarMode, string][]
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setPrefs({ sidebarMode: val })}
                  className={clsx("kw-pill flex-1 px-2 py-1.5 text-xs", prefs.sidebarMode === val && "kw-pill-active")}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="label">Стиль шапки</p>
            <div className="flex gap-1.5">
              {(["translucent", "solid"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setPrefs({ headerStyle: st })}
                  className={clsx("kw-pill flex-1 py-1.5 text-xs", prefs.headerStyle === st && "kw-pill-active")}
                >
                  {st === "translucent" ? "Прозрачная" : "Сплошная"}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="label">Размер интерфейса</p>
            <div className="flex gap-1.5">
              {(
                [
                  ["compact", "Компакт"],
                  ["standard", "Стандарт"],
                  ["large", "Крупный"],
                ] as [UIScale, string][]
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setPrefs({ uiScale: val })}
                  className={clsx("kw-pill flex-1 px-2 py-1.5 text-xs", prefs.uiScale === val && "kw-pill-active")}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="label">Элементов в полке</p>
            <div className="flex gap-1.5">
              {([10, 20] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setPrefs({ homeRowItems: n })}
                  className={clsx("kw-pill flex-1 py-1.5 text-xs", prefs.homeRowItems === n && "kw-pill-active")}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="label">Постеров в ряду</p>
            <div className="flex gap-1.5">
              {([5, 6] as const).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setPrefs({ posterColumns: n })}
                  className={clsx("kw-pill flex-1 py-1.5 text-xs", prefs.posterColumns === n && "kw-pill-active")}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Home toggles */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <ToggleRow
            label="Раскрывать обложки в Hero-кадр"
            hint="На стартовом экране выбранная карточка раскрывается в широкоформатный бэкдроп"
            checked={prefs.homeCoversOpen}
            onChange={(v) => setPrefs({ homeCoversOpen: v })}
          />
          <ToggleRow
            label="Автоматические трейлеры"
            hint="Запускать трейлер выбранного фильма в Hero-зоне автоматически"
            checked={prefs.homeAutoTrailers}
            onChange={(v) => setPrefs({ homeAutoTrailers: v })}
          />
        </div>

        {/* Customizable Header Tabs */}
        <div className="pt-2 border-t border-white/8">
          <p className="label">Вкладки верхней шапки (состав и порядок)</p>
          <div className="flex flex-wrap gap-2">
            {ALL_HOME_TABS.map((tab) => {
              const enabled = prefs.enabledTabs.includes(tab.key);
              const pos = prefs.enabledTabs.indexOf(tab.key);
              return (
                <div
                  key={tab.key}
                  className={clsx(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition",
                    enabled
                      ? "border-gold-400/50 bg-gold-400/15 text-pure"
                      : "border-white/10 bg-white/3 text-slate-400",
                  )}
                >
                  <button type="button" onClick={() => toggleTab(tab.key)} className="flex items-center gap-1.5">
                    <tab.icon className="h-3.5 w-3.5 opacity-85" />
                    <span>{tab.label}</span>
                  </button>
                  {enabled && (
                    <span className="ml-1 inline-flex items-center gap-0.5 border-l border-white/15 pl-1">
                      <button
                        type="button"
                        disabled={pos <= 0}
                        onClick={() => moveTab(tab.key, -1)}
                        className="p-0.5 text-slate-300 hover:text-pure disabled:opacity-30"
                        title="Левее"
                      >
                        <ArrowUp className="h-3 w-3 -rotate-90" />
                      </button>
                      <button
                        type="button"
                        disabled={pos >= prefs.enabledTabs.length - 1}
                        onClick={() => moveTab(tab.key, 1)}
                        className="p-0.5 text-slate-300 hover:text-pure disabled:opacity-30"
                        title="Правее"
                      >
                        <ArrowDown className="h-3 w-3 -rotate-90" />
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 2. Player (volume leveler, intro skipping, stats) */}
      <section className="card p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Moon className="h-5 w-5 text-gold-400" />
          <div>
            <h2 className="text-base font-semibold text-slate-100">Плеер</h2>
            <p className="text-xs text-slate-400">Ровная громкость (ночной режим), пропуск заставок по 4 базам и статистика</p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <p className="label">Выравнивание громкости</p>
            <div className="flex gap-1.5">
              {(
                [
                  ["off", "Выкл."],
                  ["light", "Слабая"],
                  ["strong", "Сильная"],
                ] as [LevelerMode, string][]
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setPrefs({ audioLeveler: val })}
                  className={clsx("kw-pill flex-1 py-1.5 text-xs", prefs.audioLeveler === val && "kw-pill-active")}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="label">Статистика на экране</p>
            <div className="flex gap-1.5">
              {(
                [
                  ["bar", "С панелью"],
                  ["always", "Всегда"],
                  ["off", "Выкл."],
                ] as [StatsMode, string][]
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setPrefs({ statsMode: val })}
                  className={clsx("kw-pill flex-1 py-1.5 text-xs", prefs.statsMode === val && "kw-pill-active")}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <p className="text-sm font-medium">Догружать серию в память целиком</p>
          <p className="text-xs opacity-60">
            Чтобы досмотреть, если пропадёт интернет. «Авто» начинает после минуты просмотра и только если серия
            помещается в лимит RAM из настроек загрузок.
          </p>
          <div className="flex gap-1">
            {(
              [
                ["auto", "Авто"],
                ["always", "Всегда"],
                ["off", "Выкл"],
              ] as const
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                aria-pressed={prefs.prefetchMode === val}
                onClick={() => setPrefs({ prefetchMode: val })}
                className={clsx("kw-pill flex-1 py-1.5 text-xs", prefs.prefetchMode === val && "kw-pill-active")}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <ToggleRow
          label="Автоматически пропускать заставку и титры"
          hint="Данные из 4 баз (kw.xlnt.ovh, IntroDB, SkipDB, TheIntroDB). Без настройки в плеере появляется кнопка."
          checked={prefs.skipIntroAuto}
          onChange={(v) => setPrefs({ skipIntroAuto: v })}
        />
      </section>

      {/* 3. Content Filters & Incognito */}
      <section className="card p-5 space-y-3">
        <div className="flex items-center gap-2.5">
          <Shield className="h-5 w-5 text-gold-400" />
          <div>
            <h2 className="text-base font-semibold text-slate-100">Контент-фильтры и Инкогнито</h2>
            <p className="text-xs text-slate-400">Скрытое не показывается в подборках; «Продолжить просмотр» не меняется</p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <ToggleRow
            label="Режим инкогнито"
            hint="Не отправлять в аккаунт, что и докуда вы смотрите. Прежняя история сохраняется"
            icon={<EyeOff className="h-4 w-4 text-amber-300" />}
            checked={prefs.incognito}
            onChange={(v) => setPrefs({ incognito: v })}
          />
          <ToggleRow
            label="Скрывать аниме"
            hint="Скрывать жанр Аниме (кроме вкладки Аниме)"
            checked={prefs.hideAnime}
            onChange={(v) => setPrefs({ hideAnime: v })}
          />
          <ToggleRow
            label="Скрывать мультфильмы"
            hint="Скрывать мультфильмы и мультсериалы на главной"
            checked={prefs.hideCartoons}
            onChange={(v) => setPrefs({ hideCartoons: v })}
          />
          <ToggleRow
            label="Скрывать индийский контент"
            hint="Фильтр по стране производства (Индия)"
            checked={prefs.hideIndian}
            onChange={(v) => setPrefs({ hideIndian: v })}
          />
          <ToggleRow
            label="Скрывать российский / СССР контент"
            hint="Фильтр по стране производства (Россия / СССР)"
            checked={prefs.hideRussian}
            onChange={(v) => setPrefs({ hideRussian: v })}
          />
          <ToggleRow
            label="Скрывать эротику (18+)"
            hint="Фильтр по жанру Эротика"
            checked={prefs.hideErotic}
            onChange={(v) => setPrefs({ hideErotic: v })}
          />
        </div>
      </section>

      {/* 4. Avatar */}
      <section className="card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <UserCircle2 className="h-5 w-5 text-gold-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">Аватар профиля</h2>
              <p className="text-xs text-slate-400">Отображается в верхней шапке и боковом меню</p>
            </div>
          </div>
          <button type="button" onClick={() => setAvatarOpen((v) => !v)} className="kw-pill text-xs py-1.5">
            {avatarOpen ? "Свернуть" : "Выбрать аватар"}
          </button>
        </div>
        {avatarOpen && (
          <div className="grid grid-cols-6 gap-2 pt-2 sm:grid-cols-10">
            <button
              type="button"
              onClick={() => setPrefs({ avatar: "" })}
              className={clsx(
                "flex aspect-square items-center justify-center rounded-xl border text-[10px] text-slate-300",
                prefs.avatar === "" ? "border-gold-400 bg-gold-400/20" : "border-white/10 bg-white/4",
              )}
            >
              Авто
            </button>
            {AVATAR_IDS.map((id) => (
              <button
                key={id}
                aria-label={`Аватар ${id}`}
                type="button"
                onClick={() => setPrefs({ avatar: id })}
                className={clsx(
                  "overflow-hidden rounded-xl border p-0.5 transition hover:scale-105",
                  prefs.avatar === id ? "border-gold-400 ring-2 ring-gold-400/50" : "border-white/10",
                )}
              >
                <Avatar id={id} className="aspect-square w-full rounded-lg" />
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 5. RAM Cache Live Telemetry + API Mirrors + CDN Speedtest */}
      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-5 w-5 text-gold-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">RAM-кэш, зеркала API и тест скорости CDN</h2>
              <p className="text-xs text-slate-400">
                Постеры и ответы API хранятся в ОЗУ (0 записей на диск) · Активное зеркало:{" "}
                <span className="font-mono text-gold-300">{ram?.activeMirror || "—"}</span>
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => void loadTelemetry()} className="kw-pill text-xs py-1.5">
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => void clearRAM()} className="kw-pill text-xs py-1.5 text-ember-300">
              <Trash2 className="h-3.5 w-3.5" />
              Очистить RAM-кэш
            </button>
          </div>
        </div>

        {ram && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-white/8 bg-white/3 p-3">
              <div className="flex justify-between text-xs text-slate-300">
                <span>RAM-кэш постеров ({ram.imgEntries} шт.)</span>
                <span className="kw-num text-gold-300">
                  {bytes(ram.imgUsedBytes)} / {bytes(ram.imgMaxBytes)}
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gold-400 transition-all"
                  style={{ width: `${Math.min(100, (ram.imgUsedBytes / Math.max(1, ram.imgMaxBytes)) * 100)}%` }}
                />
              </div>
            </div>

            <div className="rounded-xl border border-white/8 bg-white/3 p-3">
              <div className="flex justify-between text-xs text-slate-300">
                <span>RAM-кэш API JSON ({ram.apiEntries} шт.)</span>
                <span className="kw-num text-emerald-300">
                  {bytes(ram.apiUsedBytes)} / {bytes(ram.apiMaxBytes)}
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-emerald-400 transition-all"
                  style={{ width: `${Math.min(100, (ram.apiUsedBytes / Math.max(1, ram.apiMaxBytes)) * 100)}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {/* CDN Server Switcher + Speedtest */}
        <div className="space-y-3 border-t border-white/8 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
              <Gauge className="h-4 w-4 text-gold-400" />
              Тест скорости серверов CDN
            </div>
            <button type="button" disabled={speedBusy} onClick={() => void runSpeedtest()} className="btn-primary py-1.5 text-xs">
              {speedBusy ? "Тестируем…" : "Запустить Speedtest"}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {SPEED_LOCS.map((loc) => {
              const r = speedResults[loc.code];
              const devPrimary = devInfo?.locations?.find((l) => l.selected);
              const devBackup = devInfo?.locations?.find((l) => l.id === prefs.cdnBackupId);
              const isBest = devPrimary && matchSpeedCodeForLocation(devPrimary) === loc.code;
              const isBackup = devBackup && !isBest && matchSpeedCodeForLocation(devBackup) === loc.code;
              return (
                <div
                  key={loc.code}
                  className={clsx(
                    "rounded-xl border p-2.5 text-xs transition",
                    isBest
                      ? "border-emerald-400/45 bg-emerald-500/8"
                      : isBackup
                        ? "border-sky-400/35 bg-sky-500/[0.07]"
                        : "border-white/8 bg-white/3",
                  )}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate font-medium text-slate-200">{loc.label}</span>
                  </div>
                  {isBest && (
                    <span className="mt-1 inline-block rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                      ★ Основной
                    </span>
                  )}
                  {isBackup && (
                    <span className="mt-1 inline-block rounded-md bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                      🛡 Резервный
                    </span>
                  )}
                  {r ? (
                    r.ok ? (
                      <div className="mt-1 space-y-0.5">
                        <div className="kw-num text-sm font-bold text-emerald-300">{(r.mbps || 0).toFixed(1)} Мбит/с</div>
                        <div className="kw-num text-[11px] text-slate-400">пинг {r.ttfbMs} мс</div>
                      </div>
                    ) : (
                      <div className="mt-1 text-ember-300">Недоступен</div>
                    )
                  ) : (
                    <div className="mt-1 text-slate-500">{speedBusy ? "…" : "Не проверялся"}</div>
                  )}
                </div>
              );
            })}
          </div>

          <ToggleRow
            label="Выбирать лучший сервер автоматически раз в день"
            hint="При первом за день запуске, на экране загрузки. Занимает до 20 секунд, можно пропустить. Во время скачивания тест не запускается."
            checked={prefs.speedtestDaily}
            onChange={(v) => setPrefs({ speedtestDaily: v })}
          />

          {devInfo && devInfo.locations?.length > 0 && (
            <div className="space-y-3 pt-1">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <p className="label flex items-center gap-1.5">
                    <Server className="h-3.5 w-3.5 text-emerald-400" /> Основной сервер отдачи видео
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {devInfo.locations.map((loc) => (
                      <button
                        key={loc.id}
                        type="button"
                        onClick={() => void pickServer(loc.id)}
                        className={clsx("kw-pill py-1.5 text-xs", loc.selected && "kw-pill-active")}
                      >
                        {loc.label}
                      </button>
                    ))}
                  </div>
                </div>

                {devInfo.locations.length > 1 && (
                  <div>
                    <p className="label flex items-center gap-1.5">
                      <Shield className="h-3.5 w-3.5 text-sky-400" /> Резервный сервер (Failover)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {devInfo.locations
                        .filter((loc) => !loc.selected)
                        .map((loc) => (
                          <button
                            key={loc.id}
                            type="button"
                            onClick={() => pickBackupServer(loc.id)}
                            className={clsx(
                              "kw-pill py-1.5 text-xs",
                              prefs.cdnBackupId === loc.id && "border-sky-400/60 bg-sky-500/20 text-sky-100",
                            )}
                          >
                            {loc.label}
                          </button>
                        ))}
                      <button
                        type="button"
                        onClick={() => pickBackupServer("")}
                        className={clsx("kw-pill py-1.5 text-xs", !prefs.cdnBackupId && "kw-pill-active")}
                      >
                        Выкл
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {devInfo.locations.length > 1 && (
                <ToggleRow
                  label="Автопереход на резервный сервер при сбое CDN"
                  hint="После теста скорости лучший сервер ставится основным, а второй по скорости — резервным. При 403/обрыве плеер сам переключится на резервный."
                  checked={prefs.cdnAutoFailover}
                  onChange={(v) => setPrefs({ cdnAutoFailover: v })}
                />
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  icon,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  icon?: React.ReactNode;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex items-center justify-between gap-3 rounded-[14px] border border-white/8 bg-white/3 px-3.5 py-2.5 text-left transition hover:bg-white/6"
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-sm font-medium text-slate-100">
          {icon}
          <span>{label}</span>
        </div>
        <p className="text-[11px] text-slate-400">{hint}</p>
      </div>
      <span
        className={clsx(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition",
          checked ? "bg-gold-400" : "bg-white/15",
        )}
      >
        <span
          className={clsx(
            "h-3.5 w-3.5 rounded-full bg-pure shadow-sm transition-transform",
            checked ? "translate-x-4 ml-0.5" : "translate-x-1",
          )}
        />
      </span>
    </button>
  );
}
