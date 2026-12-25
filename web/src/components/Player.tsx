import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Hls from "hls.js";
import {
  Activity,
  Camera,
  Check,
  Download,
  ExternalLink,
  EyeOff,
  FastForward,
  HardDrive,
  HelpCircle,
  ListVideo,
  Loader2,
  Maximize,
  Minimize,
  PictureInPicture2,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
  Sparkles,
  Users,
} from "lucide-react";
import {
  PlayerIconBack,
  PlayerIconEpisodes,
  PlayerIconMoon,
  PlayerIconMore,
  PlayerIconNext,
  PlayerIconPause,
  PlayerIconPlay,
  PlayerIconPrev,
  PlayerIconSeek15,
  PlayerIconSkipKey,
  PlayerIconSpeaker,
  PlayerIconSubBadge,
  PlayerIconZoom,
} from "./PlayerIcons";
import { api, imgURL, isNavigationAbort, type DiscoverItem, type PrefetchStatus, SkipSegment, type StreamSubtitle } from "../api";
import { nextPart } from "../lib/series";
import { skipIntroMode } from "../lib/skip";
import { wantsPrefetch } from "../lib/prefetch";
import { previewLevelUrl, SeekFrames } from "../lib/seekFrames";
import { Anime4K } from "../lib/anime4k";
import { Enhancer, ENHANCE_LABELS, type EnhanceMode } from "../lib/enhance";
import { useRoomPlayer } from "../lib/useRoomPlayer";
import { room } from "../lib/room";
import { DevicesDialog } from "./DevicesDialog";
import { consumeOrFetchStream, invalidateFeedCache, invalidateStreamCache, prefetchStream } from "../lib/ramCache";
import { readPrefs, usePrefs, type LevelerMode, type StatsMode } from "../lib/prefs";
import { useI18n } from "../i18n";

interface AudioOpt {
  id: number;
  name: string;
  lang: string;
}

interface SubOpt {
  key: string;
  source: "ext" | "hls";
  index: number;
  lang: string;
  label: string;
  url?: string;
}

export interface PlayerEpisode {
  season: number;
  episode: number;
  title: string;
}

type SubSize = "sm" | "md" | "lg";
type ZoomMode = "contain" | "cover" | "wide20" | "cinema" | "fill";
type PlayerSkipSeg = SkipSegment & { kind: "intro" | "credits" };

function prefetchNote(p: PrefetchStatus): string {
  if (p.complete) return "Серия в памяти до конца";
  const ahead = `${fmtTime(p.aheadSec)} впереди в памяти`;
  return p.capped ? `${ahead} (лимит памяти)` : ahead;
}

interface LevelOpt {
  id: number;
  label: string;
  width: number;
  height: number;
  bitrate: number;
  codec: string;
}

const ZOOM_MODES: { id: ZoomMode; label: string; hint: string }[] = [
  { id: "contain", label: "Оптимальный", hint: "Исходные пропорции без обрезки" },
  { id: "cover", label: "Заполнить 21:9", hint: "Во весь экран, убирает чёрные полосы" },
  { id: "wide20", label: "Умеренный 2.00:1", hint: "Мягко расширяет 16:9 сериалы на 21:9" },
  { id: "cinema", label: "Кроп 2.39:1", hint: "Срезает вшитые полосы 16:9 → 21:9" },
  { id: "fill", label: "Растянуть", hint: "Точно по границам экрана" },
];

const ENHANCE_CYCLE: EnhanceMode[] = ["off", "film", "anime"];

const LEVELER_CYCLE: LevelerMode[] = ["off", "light", "strong"];
const LEVELER_LABELS: Record<LevelerMode, string> = {
  off: "Выкл",
  light: "Слабая",
  strong: "Сильная",
};

interface TitlePrefs {
  audio?: string;
  quality?: string;
  subtitle?: string; // "off" or normalized sub identity
  zoom?: ZoomMode;
  zoomPct?: number;
  enhance?: EnhanceMode;
}

// Persisted player preferences in localStorage.
const AUDIO_PREF_KEY = "kp.player.audioPref";
const TITLE_PREFS_KEY = "kp.player.titlePrefs";
const VOLUME_PREF_KEY = "kp.player.volume";
const BOOST_PREF_KEY = "kp.player.boost";
const INTRO_SEC_KEY = "kp.player.introSec";
const RATE_PREF_KEY = "kp.player.rate";
const SUB_SIZE_KEY = "kp.player.subSize";
const PROGRESS_CACHE_KEY = "kp.player.progress";

const SKIP_SECONDS = 15;
const INTRO_DURATIONS = [60, 85, 90] as const;
const VOLUME_STEP = 0.05;
const HIDE_DELAY = 2600;
const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
// How often (in playback seconds) to report progress to kino.watch while playing.
const MARK_INTERVAL = 15;

interface CachedProgress {
  time: number;
  duration: number;
  at: number;
}

const LOCAL_RESUME_FRESH_MS = 10 * 60_000;

function progressCacheKey(id: string, season?: number, episode?: number): string {
  return `${id}:${season ?? 0}:${episode ?? 0}`;
}

function readCachedProgress(id: string, season?: number, episode?: number): CachedProgress | null {
  try {
    const raw = localStorage.getItem(PROGRESS_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, CachedProgress>;
    const entry = map[progressCacheKey(id, season, episode)];
    if (!entry || typeof entry.time !== "number" || !isFinite(entry.time)) return null;
    return entry;
  } catch {
    return null;
  }
}

function writeCachedProgress(id: string, time: number, duration: number, season?: number, episode?: number) {
  try {
    const raw = localStorage.getItem(PROGRESS_CACHE_KEY);
    const map: Record<string, CachedProgress> = raw ? JSON.parse(raw) : {};
    const k = progressCacheKey(id, season, episode);
    if (time <= 0) {
      delete map[k];
    } else {
      map[k] = { time: Math.floor(time), duration: Math.floor(duration || 0), at: Date.now() };
      const keys = Object.keys(map);
      if (keys.length > 100) {
        keys.sort((a, b) => (map[a]?.at || 0) - (map[b]?.at || 0));
        for (const old of keys.slice(0, keys.length - 100)) delete map[old];
      }
    }
    localStorage.setItem(PROGRESS_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore in private mode */
  }
}

function readTitlePrefs(id: string): TitlePrefs {
  try {
    const raw = localStorage.getItem(TITLE_PREFS_KEY);
    if (!raw) return {};
    const map = JSON.parse(raw) as Record<string, TitlePrefs>;
    return map[id] || {};
  } catch {
    return {};
  }
}

function writeTitlePrefs(id: string, patch: Partial<TitlePrefs>) {
  try {
    const raw = localStorage.getItem(TITLE_PREFS_KEY);
    const map: Record<string, TitlePrefs> = raw ? JSON.parse(raw) : {};
    map[id] = { ...(map[id] || {}), ...patch };
    const keys = Object.keys(map);
    if (keys.length > 150) {
      for (const old of keys.slice(0, keys.length - 150)) delete map[old];
    }
    localStorage.setItem(TITLE_PREFS_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function readSavedVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_PREF_KEY);
    if (raw == null) return 1;
    const v = Number(raw);
    if (isFinite(v) && v >= 0 && v <= 2) return v;
  } catch {
    /* ignore */
  }
  return 1;
}

function readSavedBoost(): boolean {
  try {
    return localStorage.getItem(BOOST_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function readSavedIntroSec(): number {
  try {
    const raw = Number(localStorage.getItem(INTRO_SEC_KEY));
    if ((INTRO_DURATIONS as readonly number[]).includes(raw)) return raw;
  } catch {
    /* ignore */
  }
  return 85;
}

function readSavedRate(): number {
  try {
    const raw = localStorage.getItem(RATE_PREF_KEY);
    if (raw == null) return 1;
    const r = Number(raw);
    if (isFinite(r) && r >= PLAYBACK_RATES[0] && r <= 2) return r;
  } catch {
    /* ignore */
  }
  return 1;
}

function readSavedSubSize(): SubSize {
  try {
    const raw = localStorage.getItem(SUB_SIZE_KEY);
    if (raw === "sm" || raw === "md" || raw === "lg") return raw;
  } catch {
    /* ignore */
  }
  return "md";
}

function audioKey(name: string): string {
  return name.replace(/^\s*\d+\.\s*/, "").trim().toLowerCase();
}

function formatSubLabel(lang: string, label: string): string {
  const cleanLabel = (label || "").trim();
  const code = (lang || cleanLabel).trim().toLowerCase();
  const names: Record<string, string> = {
    ru: "Русский",
    rus: "Русский",
    russian: "Русский",
    en: "English",
    eng: "English",
    english: "English",
    ja: "Японский",
    jpn: "Японский",
    uk: "Украинский",
    ukr: "Украинский",
    de: "Deutsch",
    deu: "Deutsch",
    fr: "Français",
    fra: "Français",
    es: "Español",
    spa: "Español",
  };
  if (cleanLabel && !names[cleanLabel.toLowerCase()]) {
    return cleanLabel;
  }
  return names[code] || cleanLabel || lang || "Subtitles";
}

function subPrefId(s: Pick<SubOpt, "lang" | "label">): string {
  return `${(s.lang || "").toLowerCase()}:${s.label.toLowerCase()}`;
}

// codecSupported reports whether the browser can decode a level's video codec.
// kino.watch's mixed-playlist 4K master lists each rung twice (HEVC + H.264);
// Chromium without hardware HEVC returns false for hvc1, so we keep the
// universally-playable H.264 variant.
function codecSupported(videoCodec?: string): boolean {
  if (!videoCodec) return true;
  try {
    const MS = (window as any).MediaSource;
    if (MS && typeof MS.isTypeSupported === "function") {
      return MS.isTypeSupported(`video/mp4; codecs="${videoCodec}"`);
    }
  } catch {
    /* fall through */
  }
  return true;
}

// levelLabel names a quality tier from dimensions, keyed off width because
// widescreen content reduces height (1080p film is 1920×800, not ×1080).
function levelLabel(width: number, height: number): string {
  const w = width || 0;
  const h = height || 0;
  if (w >= 3800 || h >= 2000) return "2160p";
  if (w >= 2300 || h >= 1300) return "1440p";
  if (w >= 1800 || h >= 1000) return "1080p";
  if (w >= 1200 || h >= 700) return "720p";
  if (w >= 700 || h >= 460) return "480p";
  if (w >= 480 || h >= 340) return "360p";
  return h ? `${h}p` : `${Math.round(w)}w`;
}

function fmtTime(s: number): string {
  if (!isFinite(s) || s < 0) s = 0;
  const t = Math.floor(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return (h > 0 ? `${h}:` : "") + `${mm}:${String(sec).padStart(2, "0")}`;
}

function fmtSpeedWord(r: number): string {
  if (Math.abs(r - Math.round(r)) < 0.01) return `${Math.round(r)}×`;
  return `${String(Math.round(r * 100) / 100).replace(".", ",")}×`;
}

function mediaKindLabel(kind?: string): string {
  switch (kind) {
    case "serial":
      return "Сериал";
    case "tvshow":
      return "ТВ-шоу";
    case "docuserial":
      return "Документальный сериал";
    case "3D":
      return "3D";
    case "movie":
      return "Фильм";
    case "documovie":
      return "Документальный фильм";
    case "concert":
      return "Концерт";
    case "4k":
      return "4K";
    default:
      return "";
  }
}

function shortVideoLabel(label?: string): string {
  if (!label) return "Авто";
  if (label === "2160p" || /4k/i.test(label)) return "4K";
  return label;
}

function shortAudioLabel(name?: string): string {
  if (!name) return "Аудио";
  let s = name.replace(/^\s*\d+\.\s*/, "").trim();
  // Strip verbose generic prefixes ("Многоголосый. ", "Профессиональный. ", etc.)
  const dotIdx = s.indexOf(". ");
  if (dotIdx > 0 && dotIdx < 24 && s.length - dotIdx > 3) {
    const head = s.slice(0, dotIdx).toLowerCase();
    if (/многоголос|двухголос|одноголос|профессион|любитель|закадров|дублир|полный/.test(head)) {
      s = s.slice(dotIdx + 2).trim();
    }
  }
  s = s.replace(/\s*\((RUS|ENG|UKR|RU|EN|UK|JA|JPN|DE|DEU)\)\s*$/i, "").trim();
  return s || "Аудио";
}

function subBadgeCode(sub: SubOpt | undefined): string | null {
  if (!sub) return null;
  if (/forced/i.test(sub.label)) return "FORCED";
  const lang = (sub.lang || "").toLowerCase().split("-")[0];
  const map: Record<string, string> = {
    ru: "RUS",
    rus: "RUS",
    en: "ENG",
    eng: "ENG",
    uk: "UKR",
    ukr: "UKR",
    de: "DEU",
    deu: "DEU",
    ja: "JPN",
    jpn: "JPN",
    fr: "FRA",
    fra: "FRA",
    es: "SPA",
    spa: "SPA",
  };
  if (map[lang]) return map[lang];
  if (lang && lang.length <= 4) return lang.toUpperCase();
  const m = sub.label.match(/^([A-Za-zА-Яа-я]{2,4})\b/);
  return m ? m[1].toUpperCase() : "CC";
}

function formatAspectRatio(w: number, h: number): string {
  if (!w || !h) return "";
  const ar = w / h;
  if (ar >= 2.25 && ar <= 2.48) return `21:9 (${ar.toFixed(2)}:1)`;
  if (ar >= 2.05 && ar < 2.25) return `21:9 (${ar.toFixed(2)}:1)`;
  if (ar >= 1.92 && ar < 2.05) return "2.00:1";
  if (ar >= 1.72 && ar <= 1.83) return "16:9";
  if (ar >= 1.55 && ar <= 1.65) return "16:10";
  if (ar >= 1.28 && ar <= 1.38) return "4:3";
  return `${ar.toFixed(2)}:1`;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/<\/?(?:i|b|u|c(?:\.[^>]*)?|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?|ruby|rt)>/gi, "")
    .replace(/<\d{2}:\d{2}:\d{2}\.\d{3}>/g, "")
    .trim();
}

function formatEndsAt(remainingSec: number, playbackRate: number): string {
  if (!isFinite(remainingSec) || remainingSec <= 0) return "";
  const rateSafe = playbackRate > 0 ? playbackRate : 1;
  const end = new Date(Date.now() + (remainingSec / rateSafe) * 1000);
  return `Закончится в ${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
}

// Player streams a catalog title in-app via hls.js (fed by the backend HLS
// proxy). It uses a fully custom control overlay inside one fullscreen-able
// wrapper, so every control — seek, skip, episode nav, quality, audio,
// subtitles, speed, PiP, fullscreen — stays available in fullscreen.
export function Player({
  id,
  season,
  episode,
  title,
  mediaType,
  year,
  poster,
  episodes,
  localPath,
  localInfo,
  directPlayUrl,
  directStreamType,
  directSubtitles,
  onChangeEpisode,
  onNextTitle,
  onClose,
}: {
  id: string;
  season?: number;
  episode?: number;
  title?: string;
  mediaType?: string;
  year?: number;
  poster?: string;
  episodes?: PlayerEpisode[];
  localPath?: string;
  localInfo?: string;
  directPlayUrl?: string;
  directStreamType?: "hls" | "direct";
  directSubtitles?: StreamSubtitle[];
  onChangeEpisode?: (season: number, episode: number) => void;
  onNextTitle?: (item: DiscoverItem) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const [prefs, setPrefs] = usePrefs();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const seekWrapRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const streamUrlRef = useRef<string>(directPlayUrl || "");
  const hideTimer = useRef<number | undefined>(undefined);
  const volOsdTimer = useRef<number | undefined>(undefined);
  const actionOsdTimer = useRef<number | undefined>(undefined);
  const clickTimer = useRef<number | undefined>(undefined);
  const holdTimer = useRef<number | undefined>(undefined);
  const holdActiveRef = useRef(false);
  const holdTriggeredRef = useRef(false);
  const scrubbingRef = useRef(false);
  const hoverSeekRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const compNodeRef = useRef<DynamicsCompressorNode | null>(null);
  const makeupNodeRef = useRef<GainNode | null>(null);
  const limiterNodeRef = useRef<DynamicsCompressorNode | null>(null);
  const volumeRef = useRef<number>(1);
  const boostEnabledRef = useRef<boolean>(false);

  // Player state: skip segments, Zoom (21:9 aware), Stats OSD, CDN 403 retry, Clock
  const [skipSegs, setSkipSegs] = useState<PlayerSkipSeg[]>([]);
  const [skipSources, setSkipSources] = useState<string[]>([]);
  const autoSkippedRef = useRef<Set<string>>(new Set());
  const [skipNoteVisible, setSkipNoteVisible] = useState(false);
  const skipNoteTimer = useRef<number | undefined>(undefined);
  const [zoomMode, setZoomMode] = useState<ZoomMode>(() => readTitlePrefs(id).zoom || "contain");
  const [customZoomPct, setCustomZoomPct] = useState<number>(() => {
    const saved = readTitlePrefs(id).zoomPct;
    return saved && saved >= 100 && saved <= 145 ? saved : 100;
  });
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [viewportDims, setViewportDims] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1920,
    h: typeof window !== "undefined" ? window.innerHeight : 1080,
  }));
  const [activeCueLines, setActiveCueLines] = useState<string[]>([]);
  const [cdnRetrying, setCdnRetrying] = useState(false);
  const [cdnRetryMsg, setCdnRetryMsg] = useState("Обновление CDN-ссылки (403)…");
  const [playerClock, setPlayerClock] = useState(() => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  });
  const [osdStats, setOsdStats] = useState<{
    res: string;
    bitrateMbps: string;
    bufAhead: string;
    dropped: string;
    codec: string;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0); // "Повторить" loads again
  const [audioTracks, setAudioTracks] = useState<AudioOpt[]>([]);
  const [activeAudio, setActiveAudio] = useState(-1);
  const [levels, setLevels] = useState<LevelOpt[]>([]);
  const [activeLevel, setActiveLevel] = useState(-1);
  const [playingLevelIdx, setPlayingLevelIdx] = useState(-1);
  const playingLevelIdxRef = useRef(-1);
  playingLevelIdxRef.current = playingLevelIdx;
  const [extSubs, setExtSubs] = useState<StreamSubtitle[]>([]);
  const [hlsSubs, setHlsSubs] = useState<{ id: number; lang: string; name: string }[]>([]);
  const [activeSubKey, setActiveSubKey] = useState<string>("");
  const [openMenu, setOpenMenu] = useState<null | "zoom" | "speed" | "quality" | "audio" | "subs" | "more">(null);
  const openMenuRef = useRef<null | "zoom" | "speed" | "quality" | "audio" | "subs" | "more">(null);
  openMenuRef.current = openMenu;
  const [showTotalTime, setShowTotalTime] = useState(false);
  const [subSize, setSubSize] = useState<SubSize>(() => readSavedSubSize());
  const [heading, setHeading] = useState(title || "");

  const [paused, setPaused] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [seekHover, setSeekHover] = useState<{ time: number; pct: number } | null>(null);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);
  const [boostEnabled, setBoostEnabled] = useState(() => readSavedBoost());
  boostEnabledRef.current = boostEnabled;
  const [volume, setVolume] = useState(() => {
    const saved = readSavedVolume();
    return readSavedBoost() ? saved : Math.min(1, saved);
  });
  volumeRef.current = volume;
  const [introSec, setIntroSec] = useState(() => readSavedIntroSec());
  const introSecRef = useRef(introSec);
  introSecRef.current = introSec;
  const [epDrawerOpen, setEpDrawerOpen] = useState(false);
  const [epDrawerSeason, setEpDrawerSeason] = useState<number>(season ?? 1);
  const [rate, setRate] = useState(() => readSavedRate());
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const [boost2x, setBoost2x] = useState(false);
  const [volOsd, setVolOsd] = useState<number | null>(null);
  const [actionOsd, setActionOsd] = useState<string | null>(null);
  const [isFs, setIsFs] = useState(() => Boolean((window as any).__kwFullscreenState));
  const isFsRef = useRef(isFs);
  isFsRef.current = isFs;
  const enteredNativeFsRef = useRef(false);
  const [isPip, setIsPip] = useState(false);
  const [chrome, setChrome] = useState(true); // controls visible
  const [introSkipped, setIntroSkipped] = useState(false);
  const [skipLookupDone, setSkipLookupDone] = useState(false);
  const [prefetch, setPrefetch] = useState<PrefetchStatus | null>(null);
  const [prefetchForced, setPrefetchForced] = useState<boolean | null>(null);
  const prefetchRef = useRef<PrefetchStatus | null>(null);
  prefetchRef.current = prefetch;
  const prefetchForcedRef = useRef(prefetchForced);
  prefetchForcedRef.current = prefetchForced;
  const pinnedLevelRef = useRef(false);
  const ramLimitRef = useRef(0);
  const [nextCanceled, setNextCanceled] = useState(false);
  // Episodes left to play before stopping, this one included; 0 = no limit.
  // Lives as long as the player, not one episode.
  const [stopAfter, setStopAfter] = useState(0);
  const stopAfterRef = useRef(stopAfter);
  stopAfterRef.current = stopAfter;
  const stopReachedRef = useRef(false); // the limit is used up once it stops
  const nextCanceledRef = useRef(false);
  nextCanceledRef.current = nextCanceled;
  const prefetchedNextRef = useRef<string>("");
  const [showHelp, setShowHelp] = useState(false);
  const [openingLocal, setOpeningLocal] = useState(false);
  const [dlState, setDlState] = useState<"idle" | "starting" | "queued">("idle");
  const [dlMeta, setDlMeta] = useState<{ outputPath: string; ramBuffer: boolean; ramLimitMb: number } | null>(null);
  const downloadCurrentRef = useRef<() => void>(() => {});
  const [shotBusy, setShotBusy] = useState(false);
  const [shutterFlash, setShutterFlash] = useState(false);
  const shutterTimer = useRef<number | undefined>(undefined);
  const captureFrameRef = useRef<() => void>(() => {});

  // Resume: saved position (seconds) for this episode and whether to ask before
  // playing. resumeRef mirrors resumeAt for use inside the load effect's hls
  // callbacks (which capture a stale render).
  const [resumeAt, setResumeAt] = useState(0);
  const [askResume, setAskResume] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [enhance, setEnhance] = useState<EnhanceMode>("off");
  const enhanceRef = useRef<HTMLCanvasElement>(null);
  const framesRef = useRef<SeekFrames | null>(null);
  const [, setFrameCount] = useState(0);
  const resumeRef = useRef(0);

  // Unified subtitle list (external API VTT tracks + embedded HLS subtitle tracks).
  const subTracks = useMemo<SubOpt[]>(() => {
    const out: SubOpt[] = [];
    extSubs.forEach((s, i) => {
      out.push({
        key: `ext:${i}`,
        source: "ext",
        index: i,
        lang: s.lang || "",
        label: formatSubLabel(s.lang, s.label),
        url: s.url,
      });
    });
    hlsSubs.forEach((s) => {
      out.push({
        key: `hls:${s.id}`,
        source: "hls",
        index: s.id,
        lang: s.lang || "",
        label: formatSubLabel(s.lang, s.name),
      });
    });
    return out;
  }, [extSubs, hlsSubs]);
  const subTracksRef = useRef(subTracks);
  subTracksRef.current = subTracks;
  const activeSubRef = useRef(activeSubKey);
  activeSubRef.current = activeSubKey;
  const subSeededRef = useRef(false);

  const pipSupported =
    typeof document !== "undefined" && Boolean((document as any).pictureInPictureEnabled);

  // Keep playback priority across buffering gaps, but release it on pause,
  // failure or close. Serialize release after an in-flight heartbeat so an old
  // response cannot resurrect a closed player. The server also expires leases.
  const wantsPlayback = !error && (loading || (!paused && !askResume));
  useEffect(() => {
    if (!wantsPlayback) return;
    const lease = crypto.randomUUID();
    let pending: Promise<unknown> | null = null;
    const refresh = () => {
      if (pending) return;
      pending = api.playbackLease(lease, true).catch(() => {}).finally(() => { pending = null; });
    };
    refresh();
    const timer = window.setInterval(refresh, 10_000);
    return () => {
      window.clearInterval(timer);
      void (pending || Promise.resolve()).then(() => api.playbackLease(lease, false)).catch(() => {});
    };
  }, [wantsPlayback]);

  // Progress reporting. markRef is reassigned every render so it always sees the
  // current id/season/episode; lastMark throttles to MARK_INTERVAL playback secs.
  // In Incognito mode or live TV (directPlayUrl), progress is never sent!
  const markRef = useRef<(force: boolean, keepalive?: boolean, video?: HTMLVideoElement) => void>(() => {});
  const lastMark = useRef(-1);
  const playbackKey = useRef<{ id: string; season?: number; episode?: number } | null>(null);
  // On close React has already cleared videoRef, so the cleanup passes its own.
  markRef.current = (force: boolean, keepalive = false, video?: HTMLVideoElement) => {
    if (directPlayUrl || prefsRef.current.incognito) return;
    const v = video || videoRef.current;
    const key = playbackKey.current;
    if (!v || !key) return;
    const time = Math.floor(v.currentTime);
    if (time <= 0) return;
    const dur = isFinite(v.duration) ? v.duration : 0;
    if (!force && lastMark.current >= 0 && Math.abs(time - lastMark.current) < MARK_INTERVAL) return;
    lastMark.current = time;
    invalidateStreamCache(key.id, key.season ?? 0, key.episode ?? 0);
    invalidateFeedCache("history:");
    invalidateFeedCache("watching:");
    writeCachedProgress(key.id, time, dur, key.season, key.episode);
    if (keepalive && typeof fetch === "function") {
      try {
        void fetch("/api/discover/marktime", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: key.id,
            time: Math.max(0, time),
            season: key.season ?? 0,
            episode: key.episode ?? 0,
          }),
          keepalive: true,
        }).catch(() => {});
        return;
      } catch {
        /* fall through to regular api.markTime */
      }
    }
    void api.markTime(key.id, time, key.season, key.episode).catch(() => {});
  };

  // Flush playback position if the user closes or switches away from the tab.
  useEffect(() => {
    const onHide = () => markRef.current(true, true);
    const onVis = () => {
      if (document.visibilityState === "hidden") markRef.current(true, true);
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // Episode navigation (serials).
  const hasList = !!episodes && episodes.length > 1;
  const idx =
    episodes && season != null && episode != null
      ? episodes.findIndex((e) => e.season === season && e.episode === episode)
      : -1;
  const prevEp = idx > 0 ? episodes![idx - 1] : null;
  const nextEp = idx >= 0 && episodes && idx < episodes.length - 1 ? episodes[idx + 1] : null;
  const nextRef = useRef<PlayerEpisode | null>(null);
  nextRef.current = nextEp;
  const onChangeRef = useRef(onChangeEpisode);
  onChangeRef.current = onChangeEpisode;

  // ---- chrome (controls) auto-hide ------------------------------------------
  const showChrome = useCallback(() => {
    setChrome(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      const v = videoRef.current;
      if (v && !v.paused && !scrubbingRef.current && !hoverSeekRef.current && !openMenuRef.current) setChrome(false);
    }, HIDE_DELAY);
  }, []);

  const showVolumeOsd = useCallback((vol: number, isMuted: boolean) => {
    setActionOsd(null);
    setVolOsd(isMuted ? 0 : Math.round(vol * 100));
    window.clearTimeout(volOsdTimer.current);
    volOsdTimer.current = window.setTimeout(() => setVolOsd(null), 1100);
  }, []);

  const showActionOsd = useCallback((text: string) => {
    setVolOsd(null);
    setActionOsd(text);
    window.clearTimeout(actionOsdTimer.current);
    actionOsdTimer.current = window.setTimeout(() => setActionOsd(null), 1000);
  }, []);

  // Ensure Web Audio DSP graph (LevelerDsp Night Mode + Volume Boost Gain) is wired lazily.
  const ensureAudioGraph = useCallback((): boolean => {
    const v = videoRef.current;
    if (!v) return false;
    try {
      const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AC) return false;
      if (!audioCtxRef.current) {
        const ctx: AudioContext = new AC();
        const src = ctx.createMediaElementSource(v);
        const comp = ctx.createDynamicsCompressor();
        const makeup = ctx.createGain();
        const limiter = ctx.createDynamicsCompressor();
        const volGain = ctx.createGain();
        // Ceiling peak limiter (-1 dB, 20:1)
        limiter.threshold.value = -1;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.05;
        src.connect(comp);
        comp.connect(makeup);
        makeup.connect(limiter);
        limiter.connect(volGain);
        volGain.connect(ctx.destination);
        audioCtxRef.current = ctx;
        compNodeRef.current = comp;
        makeupNodeRef.current = makeup;
        limiterNodeRef.current = limiter;
        gainNodeRef.current = volGain;
      }
      if (audioCtxRef.current.state === "suspended") {
        void audioCtxRef.current.resume().catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }, []);

  const applyLevelerParams = useCallback(
    (mode: LevelerMode) => {
      if (mode === "off" && !audioCtxRef.current) return;
      if (mode !== "off" && !ensureAudioGraph()) return;
      const comp = compNodeRef.current;
      const makeup = makeupNodeRef.current;
      const limiter = limiterNodeRef.current;
      if (!comp || !makeup || !limiter) return;
      if (mode === "light") {
        comp.threshold.value = -32;
        comp.knee.value = 8;
        comp.ratio.value = 2.5;
        comp.attack.value = 0.02;
        comp.release.value = 0.3;
        makeup.gain.value = 1.585; // +4 dB
        limiter.threshold.value = -1;
      } else if (mode === "strong") {
        comp.threshold.value = -36;
        comp.knee.value = 8;
        comp.ratio.value = 4.0;
        comp.attack.value = 0.01;
        comp.release.value = 0.3;
        makeup.gain.value = 2.512; // +8 dB
        limiter.threshold.value = -1;
      } else {
        comp.threshold.value = 0;
        comp.knee.value = 0;
        comp.ratio.value = 1;
        makeup.gain.value = 1.0;
        limiter.threshold.value = 0;
      }
    },
    [ensureAudioGraph],
  );

  // Sync Web Audio LevelerDsp whenever prefs.audioLeveler changes.
  useEffect(() => {
    applyLevelerParams(prefs.audioLeveler);
  }, [prefs.audioLeveler, applyLevelerParams]);

  // Ensure Web Audio GainNode is wired lazily when volume exceeds 100%.
  const applyGain = useCallback(
    (vol: number) => {
      const v = videoRef.current;
      if (!v) return;
      if (vol <= 1) {
        v.volume = Math.max(0, vol);
        if (gainNodeRef.current) gainNodeRef.current.gain.value = 1;
        return;
      }
      v.volume = 1;
      if (ensureAudioGraph() && gainNodeRef.current) {
        gainNodeRef.current.gain.value = vol;
      }
    },
    [ensureAudioGraph],
  );

  const cycleLeveler = useCallback(() => {
    const cur = prefsRef.current.audioLeveler;
    const next = LEVELER_CYCLE[(LEVELER_CYCLE.indexOf(cur) + 1) % LEVELER_CYCLE.length];
    setPrefs({ audioLeveler: next });
    applyLevelerParams(next);
    showActionOsd(`Ночной режим (DSP): ${LEVELER_LABELS[next]}`);
    showChrome();
  }, [setPrefs, applyLevelerParams, showActionOsd, showChrome]);

  const pickZoomMode = useCallback(
    (mode: ZoomMode, announce = true) => {
      setZoomMode(mode);
      writeTitlePrefs(id, { zoom: mode });
      if (announce) {
        const lbl = ZOOM_MODES.find((z) => z.id === mode)?.label || "Оптимальный";
        showActionOsd(`Масштаб: ${lbl}`);
      }
      showChrome();
    },
    [id, showActionOsd, showChrome],
  );

  const pickCustomZoomPct = useCallback(
    (pct: number) => {
      const clamped = Math.max(100, Math.min(145, Math.round(pct)));
      setCustomZoomPct(clamped);
      writeTitlePrefs(id, { zoomPct: clamped });
      showChrome();
    },
    [id, showChrome],
  );

  const cycleZoom = useCallback(() => {
    setZoomMode((cur) => {
      const idxZ = ZOOM_MODES.findIndex((z) => z.id === cur);
      const next = ZOOM_MODES[(idxZ + 1) % ZOOM_MODES.length];
      writeTitlePrefs(id, { zoom: next.id });
      showActionOsd(`Масштаб: ${next.label}`);
      return next.id;
    });
    showChrome();
  }, [id, showActionOsd, showChrome]);

  const cycleStatsMode = useCallback(() => {
    const order: StatsMode[] = ["bar", "always", "off"];
    const cur = prefsRef.current.statsMode;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    setPrefs({ statsMode: next });
    const lbl = next === "always" ? "Всегда" : next === "bar" ? "С панелью" : "Выкл";
    showActionOsd(`Статистика OSD: ${lbl}`);
    showChrome();
  }, [setPrefs, showActionOsd, showChrome]);

  const openExternal = useCallback(async () => {
    const u = streamUrlRef.current;
    if (!u || typeof api.openExternalPlayer !== "function") return;
    videoRef.current?.pause();
    try {
      const res = await api.openExternalPlayer(u, heading || title || "KinoWatch");
      showActionOsd(`Открыто во внешнем плеере (${res.player || "OK"})`);
    } catch (e: any) {
      showActionOsd(e?.message || "Внешний плеер не найден (mpv/VLC)");
    }
  }, [heading, title, showActionOsd]);

  // Live clock + Player Stats OSD telemetry sampler (1 Hz while visible).
  const statsVisible =
    prefs.statsMode === "always" || (prefs.statsMode === "bar" && chrome);
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setPlayerClock(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
      if (!statsVisible) return;
      const v = videoRef.current;
      const h = hlsRef.current;
      if (!v) return;
      const w = v.videoWidth || 0;
      const hgt = v.videoHeight || 0;
      // Match the actual rendered frame dimensions against HLS levels first so
      // ABR transitions never pair a buffered 4K frame with a 480p bitrate.
      const matchedByDims =
        h && w > 0 && hgt > 0 && Array.isArray(h.levels)
          ? h.levels.find((l) => l.width === w && l.height === hgt) ||
            h.levels.find((l) => l.width > 0 && Math.abs(l.width - w) <= 16 && Math.abs(l.height - hgt) <= 16) ||
            null
          : null;
      const lvl =
        matchedByDims ||
        (h && playingLevelIdxRef.current >= 0 ? h.levels?.[playingLevelIdxRef.current] : null) ||
        (h && h.currentLevel >= 0 ? h.levels?.[h.currentLevel] : null);
      const br = lvl?.bitrate ? `${(lvl.bitrate / 1_000_000).toFixed(1)} Мбит/с` : "—";
      const codec = (lvl as any)?.videoCodec || "";
      let ahead = 0;
      try {
        for (let i = 0; i < v.buffered.length; i++) {
          if (v.currentTime >= v.buffered.start(i) - 0.5 && v.currentTime <= v.buffered.end(i)) {
            ahead = Math.max(0, v.buffered.end(i) - v.currentTime);
            break;
          }
        }
      } catch {
        /* ignore */
      }
      const q = typeof (v as any).getVideoPlaybackQuality === "function" ? (v as any).getVideoPlaybackQuality() : null;
      const dropped = q ? `${q.droppedVideoFrames}/${q.totalVideoFrames}` : "0";
      setOsdStats({
        res: w && hgt ? `${w}×${hgt}` : "—",
        bitrateMbps: br,
        bufAhead: `${ahead.toFixed(0)}с (RAM)`,
        dropped,
        codec: codec ? codec.split(".")[0].toUpperCase() : "HLS",
      });
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [statsVisible]);

  const setVolumeLevel = useCallback(
    (rawVal: number, announce = true) => {
      const v = videoRef.current;
      if (!v) return;
      const maxVol = boostEnabledRef.current ? 2 : 1;
      const next = Math.max(0, Math.min(maxVol, Math.round(rawVal * 100) / 100));
      v.muted = next === 0;
      applyGain(next);
      setVolume(next);
      volumeRef.current = next;
      setMuted(next === 0);
      try {
        localStorage.setItem(VOLUME_PREF_KEY, String(next));
      } catch {
        /* ignore */
      }
      if (announce) showVolumeOsd(next, next === 0);
      showChrome();
    },
    [applyGain, showChrome, showVolumeOsd],
  );

  const adjustVolume = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      const base = v.muted ? 0 : volumeRef.current;
      setVolumeLevel(base + delta, true);
    },
    [setVolumeLevel],
  );

  const toggleBoost = useCallback(() => {
    const next = !boostEnabledRef.current;
    setBoostEnabled(next);
    boostEnabledRef.current = next;
    try {
      localStorage.setItem(BOOST_PREF_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
    if (!next && volumeRef.current > 1) {
      setVolumeLevel(1, false);
    }
    showActionOsd(next ? tRef.current("Volume boost: up to 200%") : tRef.current("Volume boost: off"));
    showChrome();
  }, [setVolumeLevel, showActionOsd, showChrome]);

  const pickIntroSec = useCallback((sec: number) => {
    setIntroSec(sec);
    introSecRef.current = sec;
    try {
      localStorage.setItem(INTRO_SEC_KEY, String(sec));
    } catch {
      /* ignore */
    }
    showActionOsd(`${tRef.current("Intro")}: +${sec}с`);
  }, [showActionOsd]);

  const cycleIntroSec = useCallback(() => {
    const i = INTRO_DURATIONS.indexOf(introSecRef.current as any);
    const next = INTRO_DURATIONS[(i + 1) % INTRO_DURATIONS.length];
    pickIntroSec(next);
  }, [pickIntroSec]);

  const applyRate = useCallback(
    (nextRate: number, announce = true) => {
      const clamped = Math.max(0.25, Math.min(2, nextRate));
      const v = videoRef.current;
      if (v) v.playbackRate = clamped;
      setRate(clamped);
      rateRef.current = clamped;
      try {
        localStorage.setItem(RATE_PREF_KEY, String(clamped));
      } catch {
        /* ignore */
      }
      if (announce) showActionOsd(fmtSpeedWord(clamped));
      showChrome();
    },
    [showActionOsd, showChrome],
  );

  const startHold2x = useCallback(() => {
    const v = videoRef.current;
    if (!v || v.paused) return;
    window.clearTimeout(holdTimer.current);
    holdTriggeredRef.current = false;
    holdTimer.current = window.setTimeout(() => {
      const vid = videoRef.current;
      if (!vid || vid.paused) return;
      holdActiveRef.current = true;
      holdTriggeredRef.current = true;
      vid.playbackRate = 2;
      setBoost2x(true);
    }, 300);
  }, []);

  const stopHold2x = useCallback((): boolean => {
    window.clearTimeout(holdTimer.current);
    const wasBoost = holdActiveRef.current;
    if (wasBoost) {
      holdActiveRef.current = false;
      setBoost2x(false);
      const v = videoRef.current;
      if (v) v.playbackRate = rateRef.current;
    }
    return wasBoost;
  }, []);

  // End scrubbing cleanly even if the pointer is released outside the seek bar.
  const isScrubbing = scrubTime !== null;
  useEffect(() => {
    if (!isScrubbing) return;
    const finish = () => {
      scrubbingRef.current = false;
      setScrubTime(null);
      showChrome();
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("mouseup", finish);
    window.addEventListener("touchend", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("mouseup", finish);
      window.removeEventListener("touchend", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [isScrubbing, showChrome]);

  // Mouse wheel over the player adjusts volume smoothly without scrolling the page.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      for (let n = e.target as HTMLElement | null; n && n !== el; n = n.parentElement) {
        if (n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY)) return;
      }
      e.preventDefault();
      adjustVolume(e.deltaY < 0 ? VOLUME_STEP : -VOLUME_STEP);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [adjustVolume]);

  // Apply persisted volume & playback rate once on mount.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const savedBoost = readSavedBoost();
    const savedVol = savedBoost ? readSavedVolume() : Math.min(1, readSavedVolume());
    applyGain(savedVol);
    v.muted = savedVol === 0;
    setVolume(savedVol);
    volumeRef.current = savedVol;
    setMuted(savedVol === 0);
    const savedRate = readSavedRate();
    v.playbackRate = savedRate;
    setRate(savedRate);
    return () => {
      window.clearTimeout(volOsdTimer.current);
      window.clearTimeout(actionOsdTimer.current);
      window.clearTimeout(clickTimer.current);
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(skipNoteTimer.current);
      window.clearTimeout(shutterTimer.current);
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        gainNodeRef.current = null;
        compNodeRef.current = null;
        makeupNodeRef.current = null;
        limiterNodeRef.current = null;
      }
    };
  }, [applyGain]);

  // Keep the screen awake while actively playing video (Screen Wake Lock API).
  useEffect(() => {
    const active = !paused && !error && !askResume;
    if (!active) return;
    const wl = (navigator as any)?.wakeLock;
    if (!wl || typeof wl.request !== "function") return;
    let sentinel: any = null;
    let stopped = false;

    const acquire = () => {
      if (stopped || document.visibilityState === "hidden") return;
      void wl
        .request("screen")
        .then((s: any) => {
          if (stopped) {
            void s?.release?.().catch(() => {});
          } else {
            sentinel = s;
          }
        })
        .catch(() => {});
    };
    const onVis = () => {
      if (document.visibilityState === "visible") acquire();
    };
    acquire();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVis);
      void sentinel?.release?.().catch(() => {});
    };
  }, [paused, error, askResume]);

  // Expose title, poster and transport controls to OS media keys & Windows HUD.
  useEffect(() => {
    const ms = (navigator as any)?.mediaSession;
    if (!ms) return;
    try {
      const MM = (window as any).MediaMetadata;
      if (MM) {
        ms.metadata = new MM({
          title: heading || title || "kino.watch",
          artist: season != null && episode != null ? `S${season}E${episode}` : "kino.watch",
          artwork: poster ? [{ src: imgURL(poster) }] : [],
        });
      }
      ms.playbackState = paused ? "paused" : "playing";
      ms.setActionHandler("play", () => void videoRef.current?.play().catch(() => {}));
      ms.setActionHandler("pause", () => videoRef.current?.pause());
      ms.setActionHandler("seekbackward", () => {
        const v = videoRef.current;
        if (v) v.currentTime = Math.max(0, v.currentTime - SKIP_SECONDS);
      });
      ms.setActionHandler("seekforward", () => {
        const v = videoRef.current;
        if (v) v.currentTime = Math.min(v.duration || 1e9, v.currentTime + SKIP_SECONDS);
      });
      ms.setActionHandler("seekto", (d: { seekTime?: number }) => {
        const v = videoRef.current;
        if (v && typeof d?.seekTime === "number") v.currentTime = d.seekTime;
      });
      ms.setActionHandler("previoustrack", prevEp ? () => onChangeRef.current?.(prevEp.season, prevEp.episode) : null);
      ms.setActionHandler("nexttrack", nextEp ? () => onChangeRef.current?.(nextEp.season, nextEp.episode) : null);
    } catch {
      /* ignore unsupported MediaSession actions */
    }
    return () => {
      for (const act of ["play", "pause", "seekbackward", "seekforward", "seekto", "previoustrack", "nexttrack"]) {
        try {
          ms.setActionHandler(act, null);
        } catch {
          /* ignore */
        }
      }
    };
  }, [heading, title, poster, season, episode, paused, prevEp, nextEp]);

  // Seed subtitle preference once tracks arrive for this episode.
  useEffect(() => {
    if (subSeededRef.current || subTracks.length === 0) return;
    subSeededRef.current = true;
    const pref = readTitlePrefs(id).subtitle;
    if (!pref || pref === "off") return;
    const match = subTracks.find(
      (s) => subPrefId(s) === pref || (s.lang && s.lang.toLowerCase() === pref),
    );
    if (match) setActiveSubKey(match.key);
  }, [id, subTracks]);

  // Apply active subtitle track to <video>.textTracks and hls.js, and mirror
  // active cues into our lifted GPU subtitle overlay (immune to 21:9 zoom & bar overlap).
  useEffect(() => {
    const v = videoRef.current;
    const hls = hlsRef.current;
    const chosen = subTracks.find((s) => s.key === activeSubKey) || null;
    setActiveCueLines([]);

    if (hls) {
      if (chosen && chosen.source === "hls") {
        hls.subtitleTrack = chosen.index;
        hls.subtitleDisplay = true;
      } else {
        hls.subtitleTrack = -1;
        hls.subtitleDisplay = false;
      }
    }
    let activeTrack: TextTrack | null = null;
    if (v && v.textTracks) {
      const tracks = v.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        const tr = tracks[i];
        if (!tr) continue;
        const shouldShow =
          (chosen?.source === "ext" && chosen.index === i) ||
          (chosen?.source === "hls" && tr.mode === "showing");
        if (chosen?.source === "ext") {
          tr.mode = chosen.index === i ? "showing" : "disabled";
        } else if (!chosen) {
          tr.mode = "disabled";
        }
        if (shouldShow) activeTrack = tr;
      }
    }
    if (!chosen || !v || !v.textTracks) return;

    const syncCues = () => {
      const lines: string[] = [];
      const tracks = v.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        const tr = tracks[i];
        if (!tr || tr.mode !== "showing") continue;
        const cues = tr.activeCues;
        if (!cues) continue;
        for (let c = 0; c < cues.length; c++) {
          const text = cleanCueText(String((cues[c] as any)?.text || ""));
          if (text) lines.push(text);
        }
      }
      setActiveCueLines(lines);
    };
    syncCues();
    if (activeTrack && typeof activeTrack.addEventListener === "function") {
      activeTrack.addEventListener("cuechange", syncCues);
    }
    v.addEventListener("timeupdate", syncCues);
    return () => {
      if (activeTrack && typeof activeTrack.removeEventListener === "function") {
        activeTrack.removeEventListener("cuechange", syncCues);
      }
      v.removeEventListener("timeupdate", syncCues);
    };
  }, [activeSubKey, subTracks]);

  const selectSub = useCallback(
    (key: string, announce = false) => {
      setActiveSubKey(key);
      const chosen = subTracksRef.current.find((s) => s.key === key) || null;
      writeTitlePrefs(id, { subtitle: chosen ? subPrefId(chosen) : "off" });
      if (announce) {
        showActionOsd(
          chosen
            ? `${tRef.current("Subtitles")}: ${chosen.label}`
            : `${tRef.current("Subtitles")}: ${tRef.current("Off")}`,
        );
      }
    },
    [id, showActionOsd],
  );

  const toggleSubtitles = useCallback(() => {
    const list = subTracksRef.current;
    if (list.length === 0) {
      showActionOsd(tRef.current("No subtitles"));
      return;
    }
    if (activeSubRef.current) {
      selectSub("", true);
      return;
    }
    const pref = readTitlePrefs(id).subtitle;
    const preferred =
      (pref && pref !== "off"
        ? list.find((s) => subPrefId(s) === pref || s.lang.toLowerCase() === pref)
        : null) ||
      list.find((s) => /^ru/i.test(s.lang) || /рус/i.test(s.label)) ||
      list[0];
    if (preferred) selectSub(preferred.key, true);
  }, [id, selectSub, showActionOsd]);

  const pickSubSize = (sz: SubSize) => {
    setSubSize(sz);
    try {
      localStorage.setItem(SUB_SIZE_KEY, sz);
    } catch {
      /* ignore */
    }
  };

  // ---- viewport dimensions observer (for 21:9 Ultrawide aspect calculations) ----
  useEffect(() => {
    const el = wrapRef.current;
    const measure = () => {
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          setViewportDims({ w: Math.round(r.width), h: Math.round(r.height) });
          return;
        }
      }
      setViewportDims({ w: window.innerWidth || 1920, h: window.innerHeight || 1080 });
    };
    measure();
    window.addEventListener("resize", measure);
    let ro: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, []);

  // ---- fullscreen & PiP state (native WebView2 Win32 + browser fallback) ----
  useEffect(() => {
    const nativeIsFs = (window as any).__kwIsFullscreen;
    if (typeof nativeIsFs === "function") {
      void nativeIsFs()
        .then((s: boolean) => setIsFs(!!s))
        .catch(() => {});
    }
    const onFs = () => {
      const active = document.fullscreenElement === wrapRef.current || Boolean((window as any).__kwFullscreenState);
      setIsFs(active);
    };
    const onNativeFs = (e: Event) => {
      const detail = (e as CustomEvent<{ fullscreen?: boolean }>).detail;
      if (detail && typeof detail.fullscreen === "boolean") {
        setIsFs(detail.fullscreen);
      }
    };
    document.addEventListener("fullscreenchange", onFs);
    window.addEventListener("kw:fullscreen", onNativeFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      window.removeEventListener("kw:fullscreen", onNativeFs);
      if (enteredNativeFsRef.current && typeof (window as any).__kwSetFullscreen === "function") {
        enteredNativeFsRef.current = false;
        void (window as any).__kwSetFullscreen(false).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onEnter = () => setIsPip(true);
    const onLeave = () => setIsPip(false);
    v.addEventListener("enterpictureinpicture", onEnter);
    v.addEventListener("leavepictureinpicture", onLeave);
    return () => {
      v.removeEventListener("enterpictureinpicture", onEnter);
      v.removeEventListener("leavepictureinpicture", onLeave);
    };
  }, []);

  const exitFs = useCallback(() => {
    const nativeSet = (window as any).__kwSetFullscreen;
    if (typeof nativeSet === "function") {
      enteredNativeFsRef.current = false;
      void nativeSet(false)
        .then((res: boolean) => {
          const active = !!res;
          (window as any).__kwFullscreenState = active;
          setIsFs(active);
          window.dispatchEvent(new CustomEvent("kw:fullscreen", { detail: { fullscreen: active } }));
        })
        .catch(() => {});
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  }, []);

  const toggleFs = useCallback(() => {
    const nativeSet = (window as any).__kwSetFullscreen;
    if (typeof nativeSet === "function") {
      const next = !isFsRef.current;
      void nativeSet(next)
        .then((res: boolean) => {
          const active = !!res;
          enteredNativeFsRef.current = active;
          (window as any).__kwFullscreenState = active;
          setIsFs(active);
          window.dispatchEvent(new CustomEvent("kw:fullscreen", { detail: { fullscreen: active } }));
        })
        .catch(() => {});
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void wrapRef.current?.requestFullscreen().catch(() => {});
    }
  }, []);

  const togglePip = useCallback(() => {
    const v = videoRef.current as any;
    const doc = document as any;
    if (!v || !doc.pictureInPictureEnabled) return;
    if (doc.pictureInPictureElement) {
      void doc.exitPictureInPicture?.().catch(() => {});
    } else {
      void v.requestPictureInPicture?.().catch(() => {});
    }
  }, []);

  const skip = useCallback(
    (delta: number, label?: string) => {
      const v = videoRef.current;
      if (!v) return;
      const dur = isFinite(v.duration) ? v.duration : Number.MAX_SAFE_INTEGER;
      v.currentTime = Math.max(0, Math.min(dur, v.currentTime + delta));
      setCurrent(v.currentTime);
      showActionOsd(label || (delta > 0 ? `+${delta}с` : `${delta}с`));
      showChrome();
    },
    [showActionOsd, showChrome],
  );

  const activeDbSkipSeg = useMemo(() => {
    if (!skipSegs.length) return null;
    return (
      skipSegs.find(
        (s) => s.kind === "intro" && current >= s.start && current < s.end - 1,
      ) || null
    );
  }, [skipSegs, current]);

  const activeDbOutroSeg = useMemo(() => {
    if (!skipSegs.length) return null;
    return (
      skipSegs.find(
        (s) => s.kind === "credits" && current >= s.start && current < s.end,
      ) || null
    );
  }, [skipSegs, current]);

  // Auto-skip intro when user enabled prefs.skipIntroAuto (shows a note for 3 s)
  useEffect(() => {
    if (!prefs.skipIntroAuto || !activeDbSkipSeg || askResume || error) return;
    const key = `${activeDbSkipSeg.kind}:${activeDbSkipSeg.start}`;
    if (autoSkippedRef.current.has(key)) return;
    autoSkippedRef.current.add(key);
    const v = videoRef.current;
    if (v) {
      v.currentTime = activeDbSkipSeg.end;
      setCurrent(activeDbSkipSeg.end);
      setIntroSkipped(true);
      setSkipNoteVisible(true);
      window.clearTimeout(skipNoteTimer.current);
      skipNoteTimer.current = window.setTimeout(() => setSkipNoteVisible(false), 3000);
    }
  }, [prefs.skipIntroAuto, activeDbSkipSeg, askResume, error]);

  const skipIntro = useCallback(() => {
    if (activeDbSkipSeg) {
      const v = videoRef.current;
      if (v) {
        v.currentTime = activeDbSkipSeg.end;
        setCurrent(activeDbSkipSeg.end);
        setIntroSkipped(true);
        showActionOsd(`Заставка пропущена (${activeDbSkipSeg.source || "база"})`);
        showChrome();
      }
      return;
    }
    // The database knows where the intro is and it is not playing now: a blind
    // jump would cut real content.
    const known = skipSegs.find((s) => s.kind === "intro");
    if (known) {
      showActionOsd(`${tRef.current("Intro")}: ${fmtTime(known.start)}–${fmtTime(known.end)}`);
      return;
    }
    if (!skipLookupDone) return; // where the intro is may still arrive
    const sec = introSecRef.current;
    setIntroSkipped(true);
    skip(sec, `+${sec}с · ${tRef.current("Intro")}`);
  }, [activeDbSkipSeg, skipSegs, skipLookupDone, skip, showActionOsd, showChrome]);

  // ---- keyboard shortcuts (layout-independent via e.code) -------------------
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inSelectOrInput =
        target && (target.tagName === "SELECT" || (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "range"));

      if (devicesOpen) return; // the dialog has the keyboard
      if (e.key === "Escape") {
        if (showHelp) {
          setShowHelp(false);
          return;
        }
        if (epDrawerOpen) {
          setEpDrawerOpen(false);
          return;
        }
        if (openMenu) {
          setOpenMenu(null);
          return;
        }
        if (isFsRef.current || document.fullscreenElement) {
          e.preventDefault();
          exitFs();
          return;
        }
        closeRef.current();
        return;
      }
      if (inSelectOrInput || e.ctrlKey || e.metaKey || e.altKey) return;

      const v = videoRef.current;
      // "?" works on both EN (Shift+/) and RU (Shift+7) keyboards.
      if (e.key === "?" || (e.shiftKey && e.code === "Slash")) {
        e.preventDefault();
        setShowHelp((open) => !open);
        return;
      }

      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (!e.repeat) startHold2x();
        return;
      }

      // Digit 0-9: jump to 0%..90% of video duration.
      if (/^Digit[0-9]$/.test(e.code)) {
        const d = Number(e.code.slice(5));
        if (v && isFinite(v.duration) && v.duration > 0) {
          e.preventDefault();
          const sec = (d / 10) * v.duration;
          v.currentTime = sec;
          setCurrent(sec);
          showActionOsd(`${d * 10}% · ${fmtTime(sec)}`);
          showChrome();
        }
        return;
      }

      switch (e.code) {
        case "KeyK":
          e.preventDefault();
          if (v) (v.paused ? void v.play().catch(() => {}) : v.pause());
          showChrome();
          break;
        case "ArrowRight":
          e.preventDefault();
          skip(SKIP_SECONDS);
          break;
        case "ArrowLeft":
          e.preventDefault();
          skip(-SKIP_SECONDS);
          break;
        case "ArrowUp":
          e.preventDefault();
          adjustVolume(VOLUME_STEP);
          break;
        case "ArrowDown":
          e.preventDefault();
          adjustVolume(-VOLUME_STEP);
          break;
        case "KeyS":
          e.preventDefault();
          if (e.shiftKey) {
            captureFrameRef.current();
          } else {
            skipIntro();
          }
          break;
        case "KeyC":
          e.preventDefault();
          toggleSubtitles();
          showChrome();
          break;
        case "KeyF":
          e.preventDefault();
          toggleFs();
          break;
        case "KeyP":
          if (pipSupported) {
            e.preventDefault();
            togglePip();
          }
          break;
        case "KeyM":
          if (v) {
            v.muted = !v.muted;
            showVolumeOsd(volumeRef.current, v.muted);
          }
          break;
        case "KeyB":
          e.preventDefault();
          toggleBoost();
          break;
        case "KeyN":
          e.preventDefault();
          cycleLeveler();
          break;
        case "KeyZ":
          e.preventDefault();
          cycleZoom();
          break;
        case "KeyI":
          e.preventDefault();
          cycleStatsMode();
          break;
        case "KeyD":
          if (!directPlayUrl) {
            e.preventDefault();
            downloadCurrentRef.current();
          }
          break;
        case "KeyE":
          if (hasList) {
            e.preventDefault();
            setEpDrawerSeason(season ?? episodes?.[0]?.season ?? 1);
            setEpDrawerOpen((open) => !open);
          }
          break;
        case "BracketRight":
        case "Period":
          if (e.code === "Period" && !e.shiftKey) break;
          e.preventDefault();
          {
            const idxRate = PLAYBACK_RATES.findIndex((r) => r >= rateRef.current);
            const next = PLAYBACK_RATES[Math.min(PLAYBACK_RATES.length - 1, (idxRate < 0 ? 2 : idxRate) + 1)];
            applyRate(next);
          }
          break;
        case "BracketLeft":
        case "Comma":
          if (e.code === "Comma" && !e.shiftKey) break;
          e.preventDefault();
          {
            const idxRate = PLAYBACK_RATES.findIndex((r) => r >= rateRef.current);
            const prev = PLAYBACK_RATES[Math.max(0, (idxRate < 0 ? 2 : idxRate) - 1)];
            applyRate(prev);
          }
          break;
        case "Backspace":
          e.preventDefault();
          applyRate(1);
          break;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.key === " ") {
        const wasBoost = stopHold2x();
        if (!wasBoost) {
          // Space plays and pauses whatever was clicked last; only a field that
          // takes typing keeps it. Enter still presses a focused button.
          const target = e.target as HTMLElement | null;
          if (target && (target.tagName === "SELECT" || (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "range"))) {
            return;
          }
          e.preventDefault();
          const v = videoRef.current;
          if (v) (v.paused ? void v.play().catch(() => {}) : v.pause());
          showChrome();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    onClose,
    showHelp,
    epDrawerOpen,
    openMenu,
    hasList,
    season,
    episodes,
    showChrome,
    adjustVolume,
    toggleBoost,
    cycleLeveler,
    cycleZoom,
    cycleStatsMode,
    showVolumeOsd,
    showActionOsd,
    skip,
    skipIntro,
    toggleSubtitles,
    toggleFs,
    exitFs,
    togglePip,
    pipSupported,
    applyRate,
    startHold2x,
    stopHold2x,
  ]);

  // ---- <video> element events ----------------------------------------------
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const updateBuffered = () => {
      try {
        const b = v.buffered;
        if (!b || b.length === 0) {
          setBuffered(0);
          return;
        }
        const curT = v.currentTime || 0;
        for (let i = 0; i < b.length; i++) {
          if (curT >= b.start(i) - 0.5 && curT <= b.end(i)) {
            setBuffered(b.end(i));
            return;
          }
        }
        setBuffered(b.end(b.length - 1));
      } catch {
        /* ignore */
      }
    };
    const onPlay = () => {
      setPaused(false);
      if (!holdActiveRef.current) v.playbackRate = rateRef.current;
    };
    const onPause = () => {
      setPaused(true);
      stopHold2x();
      markRef.current(true);
    };
    const onTime = () => {
      setCurrent(v.currentTime);
      updateBuffered();
      markRef.current(false);
    };
    const onDur = () => {
      setDuration(isFinite(v.duration) ? v.duration : 0);
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        setVideoDims({ w: v.videoWidth, h: v.videoHeight });
      }
    };
    const onVideoResize = () => {
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        setVideoDims({ w: v.videoWidth, h: v.videoHeight });
      }
    };
    const onVol = () => {
      setMuted(v.muted);
      if (volumeRef.current <= 1) {
        setVolume(v.volume);
        volumeRef.current = v.volume;
      }
    };
    const onEnded = () => {
      stopHold2x();
      markRef.current(true);
      if (playbackKey.current) {
        writeCachedProgress(playbackKey.current.id, 0, 0, playbackKey.current.season, playbackKey.current.episode);
      }
      const n = nextRef.current;
      if (stopAfterRef.current === 1) stopReachedRef.current = true;
      if (n && !nextCanceledRef.current && stopAfterRef.current !== 1) {
        if (stopAfterRef.current > 1) setStopAfter(stopAfterRef.current - 1);
        onChangeRef.current?.(n.season, n.episode);
      } else setPaused(true);
    };
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("progress", updateBuffered);
    v.addEventListener("durationchange", onDur);
    v.addEventListener("loadedmetadata", onDur);
    v.addEventListener("resize", onVideoResize);
    v.addEventListener("volumechange", onVol);
    v.addEventListener("ended", onEnded);
    return () => {
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("progress", updateBuffered);
      v.removeEventListener("durationchange", onDur);
      v.removeEventListener("loadedmetadata", onDur);
      v.removeEventListener("resize", onVideoResize);
      v.removeEventListener("volumechange", onVol);
      v.removeEventListener("ended", onEnded);
    };
  }, [stopHold2x]);

  // ---- watching together ----------------------------------------------------
  const { snap: together, start: startInRoom } = useRoomPlayer({
    enabled: !directPlayUrl,
    video: videoRef,
    loaded: playbackKey,
    id,
    season,
    episode,
    title: title || heading,
    type: mediaType,
    rate,
    setRate,
    holding: boost2x,
    change: onChangeEpisode,
    close: onClose,
  });
  const roomStartRef = useRef(startInRoom);
  roomStartRef.current = startInRoom;
  const inRoom = together.joined && !directPlayUrl;
  const inRoomRef = useRef(inRoom);
  inRoomRef.current = inRoom;
  useEffect(() => {
    if (inRoom) setAskResume(false); // the room knows where to go on
  }, [inRoom]);
  const closeRef = useRef(onClose);
  closeRef.current = () => {
    if (inRoomRef.current) room.leave();
    onClose();
  };

  // ---- sharper picture ------------------------------------------------------
  useEffect(() => {
    const video = videoRef.current;
    const canvas = enhanceRef.current;
    if (enhance === "off" || !video || !canvas) return;
    const fail = (reason: string) => {
      setEnhance("off"); // not saved: another time it may keep up
      showActionOsd(reason);
    };
    let gone = false;
    let running: { destroy(): void } | null = null;
    const simple = () => {
      if (gone) return;
      try {
        running = new Enhancer(video, canvas, enhance, fail);
      } catch (e: any) {
        fail(e?.message || "Видеокарта не поддерживает улучшение");
      }
    };
    if (enhance === "anime") {
      Anime4K.start(video, canvas, fail, () => gone).then((a) => {
        if (gone) a?.destroy();
        else if (a) running = a;
        else simple();
      }, simple);
    } else simple();
    return () => {
      gone = true;
      running?.destroy();
    };
  }, [enhance, showActionOsd]);

  const cycleEnhance = () => {
    const next = ENHANCE_CYCLE[(ENHANCE_CYCLE.indexOf(enhance) + 1) % ENHANCE_CYCLE.length];
    setEnhance(next);
    writeTitlePrefs(id, { enhance: next });
  };

  // ---- load the episode (fresh hls per episode) -----------------------------
  useEffect(() => {
    let alive = true;
    let retries = 0;
    let cdnRefreshes = 0;
    let lastFaultAt = 0;
    let cdnTimer: number | undefined;
    let hls: Hls | null = null;
    const video = videoRef.current;
    if (!video) return;

    setLoading(true);
    setCdnRetrying(false);
    setSkipSegs([]);
    setSkipSources([]);
    setSkipLookupDone(false);
    setSkipNoteVisible(false);
    autoSkippedRef.current = new Set();
    const savedPrefs = readTitlePrefs(id);
    setZoomMode(savedPrefs.zoom || "contain");
    setCustomZoomPct(savedPrefs.zoomPct && savedPrefs.zoomPct >= 100 && savedPrefs.zoomPct <= 145 ? savedPrefs.zoomPct : 100);
    setVideoDims({ w: 0, h: 0 });
    setActiveCueLines([]);
    setCurrent(0);
    setDuration(0);
    setBuffered(0);
    setSeekHover(null);
    setScrubTime(null);
    scrubbingRef.current = false;
    hoverSeekRef.current = false;
    setPaused(true);
    setError(null);
    if (stopReachedRef.current) {
      stopReachedRef.current = false;
      setStopAfter(0);
    }
    setResumeAt(0);
    setActiveAudio(-1);
    setActiveLevel(-1);
    setEpDrawerSeason(season ?? 1);
    setAudioTracks([]);
    setLevels([]);
    setPlayingLevelIdx(-1);
    setExtSubs([]);
    setHlsSubs([]);
    setActiveSubKey("");
    setOpenMenu(null);
    subSeededRef.current = false;
    setIntroSkipped(false);
    setNextCanceled(false);
    setDlState("idle");
    prefetchedNextRef.current = "";
    setAskResume(false);
    setEnhance(directPlayUrl ? "off" : savedPrefs.enhance || "off");
    lastMark.current = -1;
    resumeRef.current = 0;

    // Start playback, unless there's a saved position worth resuming — then ask
    // first (the <video> has no autoPlay, so it stays paused until the choice).
    const maybeStart = () => {
      playbackKey.current = { id, season, episode };
      if (roomStartRef.current(resumeRef.current > 10 ? resumeRef.current : 0)) return;
      if (!directPlayUrl && resumeRef.current > 10) setAskResume(true);
      else void video.play().catch(() => {});
    };

    const applyRememberedAudio = (tracks: AudioOpt[], cur: number, select: (i: number) => void) => {
      const titlePref = readTitlePrefs(id).audio || null;
      let globalPref: string | null = null;
      try {
        globalPref = localStorage.getItem(AUDIO_PREF_KEY);
      } catch {
        /* playback works without storage */
      }
      const pref = titlePref || globalPref;
      const match = pref ? tracks.find((tk) => audioKey(tk.name) === pref) : undefined;
      if (match && match.id !== cur) select(match.id);
      else setActiveAudio(cur);
    };
    const readAudio = (h: Hls) => {
      const tracks = h.audioTracks.map((a, i) => ({ id: i, name: a.name, lang: (a as any).lang || "" }));
      setAudioTracks(tracks);
      applyRememberedAudio(tracks, h.audioTrack, (i) => {
        h.audioTrack = i;
        setActiveAudio(i);
      });
    };
    const readHlsSubs = (h: Hls) => {
      const raw = (h as any).subtitleTracks as Array<{ name?: string; lang?: string }> | undefined;
      if (!Array.isArray(raw) || raw.length === 0) {
        setHlsSubs([]);
        return;
      }
      setHlsSubs(raw.map((st, i) => ({ id: i, lang: st.lang || "", name: st.name || st.lang || `Track ${i + 1}` })));
    };

    let cleanupDirect: (() => void) | null = null;
    const startDirectVideo = (src: string, seekAfterLoad = 0, allowHlsFallback = false) => {
      if (!alive) return;
      streamUrlRef.current = src;
      if (hls) {
        hls.destroy();
        hls = null;
        hlsRef.current = null;
      }
      cleanupDirect?.();
      const onMeta = () => {
        if (!alive) return;
        setLoading(false);
        setCdnRetrying(false);
        if (seekAfterLoad > 0) {
          try {
            video.currentTime = seekAfterLoad;
          } catch {
            /* ignore */
          }
          void video.play().catch(() => {});
        } else {
          maybeStart();
        }
      };
      const onErr = () => {
        if (!alive) return;
        if (allowHlsFallback && Hls.isSupported()) {
          cleanupDirect?.();
          cleanupDirect = null;
          startHls(src, seekAfterLoad, false);
          return;
        }
        setLoading(false);
        setError(tRef.current("Playback error — try reopening."));
      };
      video.addEventListener("loadedmetadata", onMeta, { once: true });
      video.addEventListener("error", onErr, { once: true });
      cleanupDirect = () => {
        video.removeEventListener("loadedmetadata", onMeta);
        video.removeEventListener("error", onErr);
      };
      video.src = src;
      video.load();
    };

    const startHls = (src: string, seekAfterLoad = 0, allowDirectFallback = false) => {
      if (!alive) return;
      streamUrlRef.current = src;
      cleanupDirect?.();
      cleanupDirect = null;
      if (hls) {
        hls.destroy();
        hls = null;
      }
      if (Hls.isSupported()) {
        // Generous in-RAM playback buffer tuned for high-RAM desktop + 4K playback (zero SSD writes).
        hls = new Hls({
          enableWorker: true,
          maxBufferLength: 120,
          maxMaxBufferLength: 240,
          backBufferLength: 90,
          maxBufferSize: 512 * 1024 * 1024,
          capLevelToPlayerSize: false,
          abrEwmaDefaultEstimate: 50_000_000,
          abrBandWidthFactor: 0.95,
          abrBandWidthUpFactor: 0.85,
        });
        hlsRef.current = hls;
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!alive || !hls) return;
          retries = 0;
          setLoading(false);
          setCdnRetrying(false);
          readAudio(hls);
          readHlsSubs(hls);
          // Drop HEVC twins when AVC/H.264 is present so browsers without
          // hardware HEVC never stall on Auto.
          const isAVC = (c?: string) => /avc1|h264/i.test(c || "");
          if (hls.levels.some((l) => isAVC((l as any).videoCodec))) {
            for (let i = hls.levels.length - 1; i >= 0; i--) {
              if (!isAVC((hls.levels[i] as any).videoCodec)) {
                try {
                  hls.removeLevel(i);
                } catch {
                  /* ignore */
                }
              }
            }
          }
          const seen = new Map<string, LevelOpt & { px: number }>();
          hls.levels.forEach((l, i) => {
            if (!codecSupported((l as any).videoCodec)) return;
            const label = levelLabel(l.width, l.height);
            const rawCodec = String((l as any).videoCodec || "");
            const codec = /hvc1|hev1|hevc/i.test(rawCodec)
              ? "HEVC"
              : /avc1|h264/i.test(rawCodec)
                ? "AVC"
                : rawCodec
                  ? rawCodec.split(".")[0].toUpperCase()
                  : "";
            const px = (l.width || 0) * (l.height || 0) || l.bitrate || 0;
            const prev = seen.get(label);
            if (!prev || (l.bitrate || 0) > prev.bitrate) {
              seen.set(label, {
                id: i,
                label,
                width: l.width || 0,
                height: l.height || 0,
                bitrate: l.bitrate || 0,
                codec,
                px,
              });
            }
          });
          const built: LevelOpt[] = [...seen.values()]
            .sort((a, b) => b.px - a.px)
            .map(({ id: lid, label, width, height, bitrate, codec }) => ({
              id: lid,
              label,
              width,
              height,
              bitrate,
              codec,
            }));
          setLevels(built);

          // Restore per-title remembered quality if available; otherwise Auto.
          const savedQual = readTitlePrefs(id).quality;
          const matchedLevel = savedQual ? built.find((lv) => lv.label === savedQual) : undefined;
          if (matchedLevel) {
            hls.currentLevel = matchedLevel.id;
            setActiveLevel(matchedLevel.id);
          } else {
            hls.currentLevel = -1;
            setActiveLevel(-1);
          }
          if (seekAfterLoad > 0) {
            try {
              video.currentTime = seekAfterLoad;
            } catch {
              /* ignore */
            }
            void video.play().catch(() => {});
          } else {
            maybeStart();
          }
        });
        // Retries come back only after a quiet minute, so that a fault which
        // lets single fragments through still ends.
        if ((Hls.Events as any).FRAG_BUFFERED) {
          hls.on((Hls.Events as any).FRAG_BUFFERED, () => {
            setCdnRetrying(false);
            if (Date.now() - lastFaultAt < 60_000) return;
            retries = 0;
            cdnRefreshes = 0;
          });
        }
        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => alive && hls && readAudio(hls));
        hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => alive && hls && setActiveAudio(hls.audioTrack));
        if ((Hls.Events as any).SUBTITLE_TRACKS_UPDATED) {
          hls.on((Hls.Events as any).SUBTITLE_TRACKS_UPDATED, () => alive && hls && readHlsSubs(hls));
        }
        hls.on(Hls.Events.LEVEL_SWITCHED, (_evt, data) => {
          if (!alive || !hls) return;
          const idxLvl = typeof (data as any)?.level === "number" ? (data as any).level : hls.currentLevel;
          setPlayingLevelIdx(idxLvl);
          setActiveLevel(hls.autoLevelEnabled || pinnedLevelRef.current ? -1 : hls.currentLevel);
        });
        if ((Hls.Events as any).FRAG_CHANGED) {
          hls.on((Hls.Events as any).FRAG_CHANGED, (_evt: any, data: any) => {
            if (!alive || !hls) return;
            const fragLvl = data?.frag?.level;
            if (typeof fragLvl === "number" && fragLvl >= 0) {
              setPlayingLevelIdx(fragLvl);
            }
          });
        }
        // Seconds of video that will play with no network at all.
        const inHand = () => {
          let end = video.currentTime;
          for (let i = 0; i < video.buffered.length; i++) {
            if (video.buffered.start(i) <= end + 0.5) end = Math.max(end, video.buffered.end(i));
          }
          return Math.max(end - video.currentTime, prefetchRef.current?.aheadSec || 0);
        };
        const retryLater = () => {
          window.clearTimeout(cdnTimer);
          cdnTimer = window.setTimeout(() => alive && hls?.startLoad(), 3000);
        };
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal || !hls) return;
          const httpCode = (data as any)?.response?.code || 0;
          lastFaultAt = Date.now();
          // A lost connection is no reason to drop what can still be watched.
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && httpCode !== 403 && inHand() > 15) {
            retryLater();
            return;
          }
          // CDN 403 / Network Auto-Recovery + Backup Server Failover:
          // Attempt 1 refreshes signed link on primary CDN; attempt 2 switches
          // the KinoPub device to the configured backup CDN server and resumes seamlessly.
          if (
            !directPlayUrl &&
            data.type === Hls.ErrorTypes.NETWORK_ERROR &&
            (httpCode === 403 || retries >= 3) &&
            cdnRefreshes < 2
          ) {
            cdnRefreshes++;
            const resumePos = video.currentTime || 0;
            const curPrefs = prefsRef.current;
            const shouldFailover =
              cdnRefreshes >= 2 &&
              curPrefs.cdnAutoFailover &&
              !!curPrefs.cdnBackupId &&
              curPrefs.cdnBackupId !== curPrefs.cdnPrimaryId &&
              typeof api.setDeviceServer === "function";

            setCdnRetryMsg(
              shouldFailover
                ? `Сбой основного CDN → переход на резервный (${curPrefs.cdnBackupLabel || "резерв"})…`
                : "Обновление CDN-ссылки (403)…",
            );
            setCdnRetrying(true);
            invalidateStreamCache(id);
            window.clearTimeout(cdnTimer);
            cdnTimer = window.setTimeout(() => {
              if (!alive) return;
              const prep = shouldFailover
                ? api
                    .setDeviceServer(curPrefs.cdnBackupId)
                    .then(() => {
                      setPrefs({
                        cdnPrimaryId: curPrefs.cdnBackupId,
                        cdnPrimaryLabel: curPrefs.cdnBackupLabel,
                        cdnBackupId: curPrefs.cdnPrimaryId,
                        cdnBackupLabel: curPrefs.cdnPrimaryLabel,
                      });
                    })
                    .catch(() => {})
                : Promise.resolve();
              void prep.then(() =>
                api
                  .stream(id, season, episode)
                  .then((fresh) => {
                    if (!alive) return;
                    if (shouldFailover) {
                      showActionOsd(`Подключён резервный сервер: ${curPrefs.cdnBackupLabel || "CDN"}`);
                    }
                    startHls(fresh.playUrl, resumePos, false);
                  })
                  .catch((e: any) => {
                    if (!alive) return;
                    if (e?.status && e.status < 500 && e.status !== 429) {
                      setCdnRetrying(false);
                      setError(e.message || tRef.current("Failed to load stream"));
                      return;
                    }
                    // No network at all: wait for it rather than give up.
                    cdnRefreshes--;
                    setCdnRetryMsg("Нет соединения — жду сеть…");
                    retryLater();
                  }),
              );
            }, shouldFailover ? 1200 : 2500);
            return;
          }
          if (
            directPlayUrl &&
            allowDirectFallback &&
            (data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR ||
              data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR)
          ) {
            startDirectVideo(src, seekAfterLoad, false);
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && retries < 3) {
            retries++;
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && retries < 3) {
            retries++;
            hls.recoverMediaError();
          } else if (alive) {
            setError(tRef.current("Playback error — try reopening."));
          }
        });
        hls.loadSource(src);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        startDirectVideo(src, seekAfterLoad, false);
      } else {
        setError(tRef.current("Your browser can’t play HLS video."));
      }
    };

    if (directPlayUrl) {
      setHeading(title || "Спорт-ТВ");
      setExtSubs(directSubtitles || []);
      if (directStreamType === "direct") {
        startDirectVideo(directPlayUrl, 0, true);
      } else {
        startHls(directPlayUrl, 0, true);
      }
    } else {
      consumeOrFetchStream(id, season, episode)
        .then((s) => {
          if (!alive) return;
          const streamTitle = (s.title || "").trim();
          const looksLikeEpisodeOnly = /^(?:серия|эпизод|episode|ep\.?)\s*#?\d+\b/i.test(streamTitle);
          setHeading(title && ((season != null && season > 0) || looksLikeEpisodeOnly) ? title : streamTitle || title || "");
          setExtSubs(s.subtitles || []);
          let rt = Math.max(0, Math.floor(s.resumeTime || 0));
          const cached = readCachedProgress(id, season, episode);
          if (cached && cached.time > 10) {
            const nearEnd = cached.duration > 0 && cached.time > cached.duration - 60;
            // An old one would override what was watched on another device.
            const fresh = Date.now() - (cached.at || 0) < LOCAL_RESUME_FRESH_MS;
            if (fresh && !nearEnd && (rt === 0 || cached.time > rt + 5)) {
              rt = cached.time;
            }
          }
          resumeRef.current = rt;
          setResumeAt(rt);
          startHls(s.playUrl, 0, false);

          // Query 4-database Skip Intro / Credits service in background
          if (typeof api.skipSegments === "function") {
            api
              .skipSegments({
                imdb: s.imdbId,
                season: season ?? 0,
                episode: episode ?? 0,
                duration: s.duration,
                mediaId: s.mediaId,
              })
              .then((res) => {
                if (!alive) return;
                const found: PlayerSkipSeg[] = [];
                if (res.intro && res.intro.end > res.intro.start) {
                  found.push({ ...res.intro, kind: "intro" });
                }
                if (res.credits && res.credits.end > res.credits.start) {
                  found.push({ ...res.credits, kind: "credits" });
                }
                setSkipSegs(found);
                setSkipSources(Object.keys(res.sources || {}));
                setSkipLookupDone(true);
              })
              .catch(() => alive && setSkipLookupDone(true));
          } else {
            setSkipLookupDone(true);
          }
        })
        .catch(
          (e) =>
            alive && !isNavigationAbort(e) && setError(e.message || tRef.current("Failed to load stream")),
        );
    }

    return () => {
      window.clearTimeout(cdnTimer);
      markRef.current(true, !videoRef.current, video); // still bound to the episode that actually played
      playbackKey.current = null;
      alive = false;
      cleanupDirect?.();
      cleanupDirect = null;
      framesRef.current?.destroy();
      framesRef.current = null;
      if (hls) hls.destroy();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [id, season, episode, title, directPlayUrl, directStreamType, directSubtitles, attempt]);

  useEffect(() => {
    showChrome();
    return () => window.clearTimeout(hideTimer.current);
  }, [showChrome]);

  // ---- control actions ------------------------------------------------------
  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
    showChrome();
  };

  const onVideoMouseDown = (e: React.MouseEvent<HTMLVideoElement>) => {
    if (e.button !== 0) return;
    startHold2x();
  };

  const onVideoMouseUp = () => {
    stopHold2x();
  };

  const onVideoClick = () => {
    if (openMenu) {
      setOpenMenu(null);
      return;
    }
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      return;
    }
    window.clearTimeout(clickTimer.current);
    clickTimer.current = window.setTimeout(() => {
      togglePlay();
    }, 200);
  };

  const onVideoDoubleClick = () => {
    window.clearTimeout(clickTimer.current);
    stopHold2x();
    toggleFs();
  };

  const seek = (val: number) => {
    const v = videoRef.current;
    if (v) v.currentTime = val;
    setCurrent(val);
  };

  const seekPositionFromClientX = (clientX: number): { time: number; pct: number } | null => {
    const el = seekWrapRef.current;
    if (!el || duration <= 0) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return { time: ratio * duration, pct: ratio * 100 };
  };

  const seekFrame = (time: number): HTMLCanvasElement | null => framesRef.current?.get(time) || null;
  const wantFrame = (time: number) => {
    if (directPlayUrl) return;
    if (!framesRef.current) {
      const src = previewLevelUrl(hlsRef.current?.levels as any);
      if (!src) return;
      framesRef.current = new SeekFrames(src, () => setFrameCount((n) => n + 1));
    }
    framesRef.current.request(time);
  };

  const onSeekHoverMove = (clientX: number) => {
    hoverSeekRef.current = true;
    const pos = seekPositionFromClientX(clientX);
    if (pos) {
      setSeekHover(pos);
      wantFrame(pos.time);
    }
    showChrome();
  };

  const onSeekHoverLeave = () => {
    hoverSeekRef.current = false;
    setSeekHover(null);
  };

  const startScrub = (clientX?: number) => {
    scrubbingRef.current = true;
    const pos = clientX != null ? seekPositionFromClientX(clientX) : null;
    setScrubTime(pos ? pos.time : current);
    showChrome();
  };

  const onSeekInput = (val: number) => {
    seek(val);
    if (scrubbingRef.current) {
      setScrubTime(val);
      wantFrame(val);
    } else if (hoverSeekRef.current) {
      setSeekHover({
        time: val,
        pct: duration > 0 ? Math.max(0, Math.min(100, (val / duration) * 100)) : 0,
      });
    }
    showChrome();
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (v) {
      v.muted = !v.muted;
      showVolumeOsd(volumeRef.current, v.muted);
    }
  };
  const setVol = (val: number) => setVolumeLevel(val, true);
  const goTo = (ep: PlayerEpisode | null) => ep && onChangeEpisode?.(ep.season, ep.episode);

  const startPlaybackAt = (seconds: number) => {
    setAskResume(false);
    const v = videoRef.current;
    if (!v) return;
    try {
      v.currentTime = seconds;
    } catch {
      /* metadata not ready yet — play from wherever we are */
    }
    void v.play().catch(() => {});
  };

  const pickAudio = (i: number) => {
    const name = audioTracks.find((a) => a.id === i)?.name;
    if (name) {
      const k = audioKey(name);
      writeTitlePrefs(id, { audio: k });
      try {
        localStorage.setItem(AUDIO_PREF_KEY, k);
      } catch {
        /* ignore */
      }
    }
    const hls = hlsRef.current;
    if (hls) {
      hls.audioTrack = i;
      setActiveAudio(i);
    }
  };
  const pickLevel = (i: number) => {
    const label = i < 0 ? "" : levels.find((l) => l.id === i)?.label || "";
    writeTitlePrefs(id, { quality: label });
    const hls = hlsRef.current;
    if (hls) {
      pinnedLevelRef.current = false;
      hls.currentLevel = i;
      setActiveLevel(i);
    }
  };

  // Read the rest of the episode into RAM, see internal/gui/prefetch.go.
  useEffect(() => {
    setPrefetch(null);
    setPrefetchForced(null);
    pinnedLevelRef.current = false;
    if (directPlayUrl || typeof api.prefetch !== "function") return;
    let alive = true;
    let running = false;
    let playedSec = 0;
    let busy = false;
    const tick = async () => {
      const hls = hlsRef.current;
      const v = videoRef.current;
      if (!hls || !v || busy) return;
      if (!v.paused) playedSec += 2;
      const level = hls.levels?.[hls.loadLevel] as any;
      const video: string = level?.uri || level?.url?.[0] || "";
      if (!video) return;
      // A guest's phone must not fill the memory of the computer it watches through.
      const guest = inRoomRef.current && !/^(localhost|127\.|\[::1\])/.test(window.location.hostname);
      const wanted = !guest && wantsPrefetch({
        mode: prefsRef.current.prefetchMode,
        forced: prefetchForcedRef.current,
        playedSec,
        estimateBytes: ((level.bitrate || 0) * (isFinite(v.duration) ? v.duration : 0)) / 8,
        limitBytes: (ramLimitRef.current || 0) * 1024 * 1024,
      });
      busy = true;
      try {
        if (wanted) {
          // Cached segments arrive instantly, which would talk Auto into a
          // quality that is not being cached: hold the one playing.
          if (hls.autoLevelEnabled) {
            pinnedLevelRef.current = true;
            hls.loadLevel = hls.loadLevel;
          }
          const audio: string = (hls.audioTracks?.[hls.audioTrack] as any)?.url || "";
          const status = await api.prefetch(audio ? [video, audio] : [video], v.currentTime);
          running = true;
          if (alive) setPrefetch(status);
        } else if (running) {
          running = false;
          if (pinnedLevelRef.current) {
            pinnedLevelRef.current = false;
            hls.loadLevel = -1;
          }
          await api.stopPrefetch();
          if (alive) setPrefetch(null);
        }
      } catch {
        /* playback does not depend on it */
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(() => void tick(), 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
      if (running) void api.stopPrefetch().catch(() => {});
    };
  }, [id, season, episode, directPlayUrl]);

  // Load target download folder & RAM-buffer status from app settings for the in-player Download button.
  useEffect(() => {
    if (directPlayUrl || typeof api.getSettings !== "function") return;
    let alive = true;
    api
      .getSettings()
      .then((s) => {
        if (!alive) return;
        setDlMeta({
          outputPath: s.outputPath || "",
          ramBuffer: s.ramBuffer !== false,
          ramLimitMb: s.ramBufferLimitMb || 6144,
        });
        ramLimitRef.current = s.ramBufferLimitMb || 6144;
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [directPlayUrl]);

  const openLocalFile = async () => {
    if (!localPath || openingLocal) return;
    setOpeningLocal(true);
    videoRef.current?.pause();
    try {
      await api.openPath(localPath);
      showActionOsd(t("Opened local file"));
    } catch (e: any) {
      setError(e.message || t("Could not open"));
    } finally {
      setOpeningLocal(false);
    }
  };

  const downloadCurrent = async () => {
    if (directPlayUrl || dlState === "starting" || typeof api.startJob !== "function") return;
    setDlState("starting");
    showChrome();
    try {
      const s = typeof api.getSettings === "function" ? await api.getSettings() : null;
      const outputPath = s?.outputPath || dlMeta?.outputPath || "";
      if (!outputPath) {
        setDlState("idle");
        showActionOsd("Укажите папку загрузок в Настройках");
        return;
      }
      const ramOn = s ? s.ramBuffer !== false : (dlMeta?.ramBuffer ?? true);
      const ramGb = Math.max(1, Math.round(((s?.ramBufferLimitMb || dlMeta?.ramLimitMb || 6144) as number) / 1024));
      setDlMeta({ outputPath, ramBuffer: ramOn, ramLimitMb: s?.ramBufferLimitMb || 6144 });

      const pickedQual =
        activeLevel >= 0 ? levels.find((l) => l.id === activeLevel)?.label || s?.quality || "" : s?.quality || "";
      const activeTrack = audioTracks.find((a) => a.id === activeAudio);
      const audioFilter = activeTrack && audioTracks.length > 1 ? shortAudioLabel(activeTrack.name) : "";
      const isEp = season != null && season > 0 && episode != null && episode > 0;
      const epKeyStr = isEp ? `S${season}E${episode}` : "";
      const seedTitles =
        episodes && episodes.length > 0
          ? Object.fromEntries(episodes.map((ep) => [`S${ep.season}E${ep.episode}`, ep.title]))
          : isEp
            ? { [epKeyStr]: subTitleText }
            : null;

      await api.startJob({
        url: `https://kino.watch/item/view/${id}`,
        outputPath,
        workDir: s?.workDir || "",
        quality: pickedQual,
        container: s?.container || "mkv",
        proxy: s?.proxy || "",
        seasons: isEp ? String(season) : "",
        episodes: isEp ? String(episode) : "",
        episodeKeys: isEp ? [epKeyStr] : undefined,
        audio: audioFilter,
        audioMenu: false,
        force: false,
        dryRun: false,
        ffmpegArgs: "",
        ffmpegPath: "",
        userAgent: "",
        verbosity: s?.verbosity || "normal",
        seedTitle: mainTitle,
        seedPoster: poster || "",
        seedTitles,
      });
      setDlState("queued");
      const modeLabel = ramOn ? `RAM ${ramGb} ГБ → диск` : "диск";
      showActionOsd(`Загрузка${isEp ? ` ${epKeyStr}` : ""} → ${outputPath} (${modeLabel})`);
    } catch (e: any) {
      const msg = String(e?.message || "");
      if (/already in the queue/i.test(msg)) {
        setDlState("queued");
        showActionOsd("Уже в очереди загрузки");
      } else {
        setDlState("idle");
        showActionOsd(msg || "Не удалось начать загрузку");
      }
    }
  };
  downloadCurrentRef.current = () => {
    void downloadCurrent();
  };

  const captureFrame = async () => {
    const v = videoRef.current;
    if (!v || shotBusy) return;
    const w = v.videoWidth || 0;
    const h = v.videoHeight || 0;
    if (w <= 0 || h <= 0) {
      showActionOsd("Кадр ещё не загружен");
      return;
    }
    setShotBusy(true);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D недоступен");
      ctx.drawImage(v, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/png");

      setShutterFlash(true);
      window.clearTimeout(shutterTimer.current);
      shutterTimer.current = window.setTimeout(() => setShutterFlash(false), 150);

      const safeTitle = (mainTitle || "KinoWatch").replace(/[<>:"/\\|?*]+/g, "_").trim() || "KinoWatch";
      const epTag =
        season != null && season > 0 && episode != null && episode > 0
          ? `_S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
          : "";
      const timeTag = fmtTime(v.currentTime || 0).replace(/:/g, "-");
      const filename = `${safeTitle}${epTag}_${timeTag}_${w}x${h}.png`;

      if (typeof api.saveScreenshot === "function") {
        const res = await api.saveScreenshot(dataUrl, filename);
        showActionOsd(`Снимок ${w}×${h} сохранён → Screenshots\\${res.filename}`);
      } else {
        const link = document.createElement("a");
        link.href = dataUrl;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        showActionOsd(`Снимок ${w}×${h} сохранён`);
      }
    } catch (e: any) {
      showActionOsd(e?.message || "Не удалось сделать снимок кадра");
    } finally {
      setShotBusy(false);
    }
  };
  captureFrameRef.current = () => {
    void captureFrame();
  };

  // Show "Next episode in N s" card during end credits (last 20s of an episode).
  const remainingSec = duration > 0 ? Math.max(0, duration - current) : Number.POSITIVE_INFINITY;
  // Prefetch next episode stream URL into RAM ~28s before the episode ends so
  // switching episodes starts instantaneously with zero API wait.
  useEffect(() => {
    if (!nextEp || error || askResume || duration <= 60 || current <= 20) return;
    if (remainingSec > 28) return;
    const key = `${id}:${nextEp.season}:${nextEp.episode}`;
    if (prefetchedNextRef.current === key) return;
    prefetchedNextRef.current = key;
    prefetchStream(id, nextEp.season, nextEp.episode);
  }, [id, nextEp, error, askResume, duration, current, remainingSec]);

  const showNextOverlay =
    !!nextEp &&
    !error &&
    !askResume &&
    !nextCanceled &&
    stopAfter !== 1 &&
    ((duration > 120 && current > 30 && remainingSec <= 20) || !!activeDbOutroSeg);

  // Nothing left in this title: offer the next part of the series. It never
  // starts by itself, unlike an episode.
  const [nextTitle, setNextTitle] = useState<DiscoverItem | null>(null);
  const canGoOn = !!onNextTitle && !nextEp && !localPath && !directPlayUrl && duration > 300;
  const nearEnd = canGoOn && remainingSec <= 300;
  useEffect(() => {
    if (!nearEnd) return;
    let alive = true;
    api
      .discoverSeries(id)
      .then((r) => alive && setNextTitle(nextPart(r.items || [])))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [nearEnd, id]);
  const showNextTitle =
    nearEnd && !!nextTitle && !error && !askResume && !nextCanceled && stopAfter !== 1 && remainingSec <= 30;

  // Floating Skip Intro pill, see lib/skip.ts.
  const skipMode = skipIntroMode({
    current,
    duration,
    isSeries: hasList,
    lookupDone: skipLookupDone,
    intro: skipSegs.find((s) => s.kind === "intro") || null,
    skippedByGuess: introSkipped,
  });
  const showFloatingSkipIntro = !error && !askResume && !showNextOverlay && !openMenu && skipMode !== null;

  // Smart 21:9 Ultrawide + standard aspect math:
  // - Native 21:9 (e.g. 3840x1600 = 2.40:1) fills 3440x1440 naturally in contain/cover without over-zooming.
  // - 16:9 letterboxed 2.39:1 films fill 3440x1440 pixel-perfectly in "cover" or "cinema".
  // - 16:9 serials can use "wide20" (2.00:1) on 21:9 to cut side bars without cropping heads.
  const screenAR = viewportDims.h > 0 ? viewportDims.w / viewportDims.h : 16 / 9;
  const videoAR = videoDims.h > 0 ? videoDims.w / videoDims.h : 0;
  const isUltrawideScreen = screenAR >= 2.05;
  const isNativeCinemaVideo = videoAR >= 2.05;

  const { videoFitClass, computedScale } = useMemo(() => {
    let fit = "object-contain";
    let baseScale = 1;
    if (zoomMode === "cover") {
      fit = "object-cover";
    } else if (zoomMode === "fill") {
      fit = "object-fill";
    } else if (zoomMode === "wide20") {
      fit = "object-contain";
      if (videoAR > 0 && videoAR < 1.95) {
        const target = Math.min(2.0, Math.max(screenAR, 2.0));
        baseScale = Math.min(1.18, Math.max(1.0, target / videoAR));
      } else if (!videoAR) {
        baseScale = 1.12;
      }
    } else if (zoomMode === "cinema") {
      if (isNativeCinemaVideo) {
        // Already native 21:9 (e.g. 3840x1600): fill cleanly without absurd +33% over-zoom.
        fit = "object-cover";
        baseScale = 1;
      } else if (videoAR > 0) {
        fit = "object-contain";
        baseScale = Math.min(1.36, Math.max(1.0, 2.39 / videoAR));
      } else {
        fit = "object-cover";
      }
    }
    const finalScale = baseScale * (customZoomPct / 100);
    return { videoFitClass: fit, computedScale: finalScale };
  }, [zoomMode, customZoomPct, videoAR, screenAR, isNativeCinemaVideo]);

  const videoTransformStyle =
    Math.abs(computedScale - 1) > 0.004
      ? { transform: `scale(${computedScale.toFixed(4)}) translateZ(0)` }
      : undefined;

  const subSizeOverlayClass =
    subSize === "sm"
      ? "text-[15px] sm:text-[18px]"
      : subSize === "lg"
        ? "text-[22px] sm:text-[30px]"
        : "text-[18px] sm:text-[23px]";

  // Split "Название / Original Title"
  const rawTitle = (heading || title || "").trim();
  const slashIdx = rawTitle.indexOf(" / ");
  const mainTitle = (slashIdx >= 0 ? rawTitle.slice(0, slashIdx) : rawTitle).trim() || t("Player");
  const origTitle = slashIdx >= 0 ? rawTitle.slice(slashIdx + 3).trim() : "";

  const isSerialPlay = season != null && season > 0;
  const kindLabel = mediaKindLabel(mediaType) || (isSerialPlay ? "Сериал" : "");
  const kickerText = isSerialPlay
    ? [kindLabel, `Сезон ${season}`].filter(Boolean).join(" · ")
    : [kindLabel, year && year > 0 ? String(year) : ""].filter(Boolean).join(" · ");

  const curEpObj = isSerialPlay && episodes ? episodes.find((e) => e.season === season && e.episode === episode) : undefined;
  const rawEpTitle = (curEpObj?.title || "").trim();
  const epNum = episode ?? 1;
  const redundantEpTitle =
    !rawEpTitle ||
    rawEpTitle === String(epNum) ||
    new RegExp(`^(?:серия|эпизод|episode|ep\\.?)\\s*#?0*${epNum}$`, "i").test(rawEpTitle) ||
    new RegExp(`^0*${epNum}\\s*(?:серия|эпизод)$`, "i").test(rawEpTitle);
  const subTitleText = isSerialPlay
    ? `Серия ${epNum}${!redundantEpTitle ? ` · ${rawEpTitle}` : ""}`
    : origTitle;

  const endsAtText = formatEndsAt(remainingSec, rate);

  // Active track chip labels matching PlayerChrome.labels() — always synced to actual rendered resolution.
  const currentAutoLabel = (() => {
    if (videoDims.w > 0 || videoDims.h > 0) {
      return shortVideoLabel(levelLabel(videoDims.w, videoDims.h));
    }
    const v = videoRef.current;
    if (v && (v.videoWidth > 0 || v.videoHeight > 0)) {
      return shortVideoLabel(levelLabel(v.videoWidth, v.videoHeight));
    }
    if (playingLevelIdx >= 0) {
      const hLvl = hlsRef.current?.levels?.[playingLevelIdx];
      if (hLvl) return shortVideoLabel(levelLabel(hLvl.width, hLvl.height));
      const matched = levels.find((l) => l.id === playingLevelIdx);
      if (matched) return shortVideoLabel(matched.label);
    }
    return "";
  })();

  const currentVideoChip = (() => {
    if (activeLevel >= 0) {
      const found = levels.find((l) => l.id === activeLevel);
      return shortVideoLabel(found?.label);
    }
    return currentAutoLabel || t("Auto");
  })();

  const currentAudioObj = audioTracks.find((a) => a.id === activeAudio) || audioTracks[0];
  const currentAudioChip = shortAudioLabel(currentAudioObj?.name);
  const currentSubObj = subTracks.find((s) => s.key === activeSubKey);
  const currentSubCode = subBadgeCode(currentSubObj);

  const toggleMenu = (menu: "zoom" | "speed" | "quality" | "audio" | "subs" | "more") => {
    setOpenMenu((cur) => (cur === menu ? null : menu));
    showChrome();
  };

  const handleClose = () => {
    if (enteredNativeFsRef.current) exitFs();
    closeRef.current();
  };

  return (
    <div className="m-0! fixed inset-0 z-100 bg-black" style={{ margin: 0 }}>
      <div
        ref={wrapRef}
        className="group relative h-full w-full overflow-hidden bg-black select-none"
        onMouseMove={showChrome}
        onMouseLeave={() => {
          stopHold2x();
          const v = videoRef.current;
          if (v && !v.paused && !scrubbingRef.current && !openMenuRef.current) setChrome(false);
        }}
        style={{ cursor: chrome || openMenu ? "default" : "none" }}
      >
        {/* Full-viewport cinema video surface (edge-to-edge, like activity_player.xml) */}
        <video
          ref={videoRef}
          className={`h-full w-full bg-black transition-transform duration-200 ${videoFitClass} sub-${subSize} ${
            activeSubKey ? "kw-custom-subs" : ""
          }`}
          style={videoTransformStyle}
          onMouseDown={onVideoMouseDown}
          onMouseUp={onVideoMouseUp}
          onClick={onVideoClick}
          onDoubleClick={onVideoDoubleClick}
        >
          {extSubs.map((s, i) => (
            <track
              key={`${i}:${s.url}`}
              kind="subtitles"
              src={s.url}
              srcLang={s.lang || "ru"}
              label={formatSubLabel(s.lang, s.label)}
            />
          ))}
        </video>

        {enhance !== "off" && (
          <canvas
            key={enhance}
            ref={enhanceRef}
            data-testid="enhance"
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 h-full w-full transition-transform duration-200 ${videoFitClass}`}
            style={videoTransformStyle}
          />
        )}

        {inRoom && (chrome || !together.online) && (
          <div role="status" className="kw-p-osd pointer-events-none absolute left-1/2 top-7 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full px-4 py-1.5 text-xs font-medium text-white">
            <Users className="h-3.5 w-3.5 text-[#7FBCFF]" />
            {together.online ? `Вместе · ${together.state?.members.length || 1}` : together.error || "Нет связи с комнатой"}
          </div>
        )}
        {devicesOpen && (
          <DevicesDialog
            source={{ id, season, episode, position: () => videoRef.current?.currentTime || 0, onSent: () => closeRef.current() }}
            onClose={() => setDevicesOpen(false)}
          />
        )}

        {/* Crisp shutter flash feedback when capturing a full-resolution frame */}
        {shutterFlash && (
          <div
            data-testid="screenshot-flash"
            className="pointer-events-none absolute inset-0 z-30 bg-white/35 transition-opacity duration-150"
          />
        )}

        {/* Lifted GPU Subtitle Overlay (PlayerChrome.lift()): rises cleanly above the bottom bar
            and stays inside viewport even during 21:9 zoom/crop */}
        {activeSubKey && activeCueLines.length > 0 && !error && (
          <div
            data-testid="subtitle-overlay"
            className={`pointer-events-none absolute inset-x-0 z-10 flex justify-center px-8 transition-[bottom] duration-200 ${
              chrome || openMenu ? "bottom-40 sm:bottom-44" : "bottom-7 sm:bottom-10"
            }`}
          >
            <div
              className={`max-w-[min(82vw,1100px)] rounded-xl bg-black/72 px-4 py-1.5 text-center font-medium leading-snug text-white shadow-[0_2px_16px_rgba(0,0,0,0.85)] backdrop-blur-[2px] ${subSizeOverlayClass}`}
            >
              {activeCueLines.map((line, i) => (
                <div key={i} className="whitespace-pre-line">
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}

        {(loading || cdnRetrying) && !error && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/30 text-pure">
            <Loader2 className="h-12 w-12 animate-spin text-[#7FBCFF]" />
            {cdnRetrying && (
              <span className="kw-p-osd rounded-full px-4 py-1.5 text-xs font-medium text-[#CBE4FF]">
                {cdnRetryMsg}
              </span>
            )}
          </div>
        )}

        {/* Floating Stats pill when controls are hidden and statsMode === "always" (PlayerChrome.floatView) */}
        {!chrome && prefs.statsMode === "always" && osdStats && !error && !askResume && (
          <div
            data-testid="player-stats-osd"
            className="pointer-events-none absolute right-10 top-7 z-20 rounded-[10px] bg-black/55 px-3 py-2.5 text-right text-[12px] leading-snug text-white/80 backdrop-blur-md"
          >
            <div className="font-medium text-white/95">
              {osdStats.res} · {osdStats.codec} · <span className="kw-num">{osdStats.bitrateMbps}</span>
            </div>
            <div className="mt-0.5 text-[11px] text-white/65 kw-num">
              Буфер {osdStats.bufAhead} · Дропы {osdStats.dropped}
              {prefs.audioLeveler !== "off" ? ` · DSP: ${LEVELER_LABELS[prefs.audioLeveler]}` : ""}
            </div>
          </div>
        )}

        {/* Center OSD capsules (app_video_center_bg.xml) */}
        {boost2x && (
          <div
            role="status"
            data-testid="boost-2x"
            className="kw-p-osd pointer-events-none absolute left-1/2 top-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-1 rounded-[14px] px-6 py-4 text-white shadow-2xl"
          >
            <FastForward className="h-6 w-6 text-[#7FBCFF]" />
            <span className="kw-num text-lg font-bold">2×</span>
          </div>
        )}

        {volOsd !== null && !boost2x && (
          <div
            role="status"
            aria-live="polite"
            className="kw-p-osd pointer-events-none absolute left-1/2 top-1/2 z-30 flex min-w-[140px] -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 rounded-[14px] px-5 py-4 text-white shadow-2xl"
          >
            {volOsd === 0 ? (
              <VolumeX className="h-7 w-7 text-white/80" />
            ) : (
              <Volume2 className={`h-7 w-7 ${volOsd > 100 ? "text-amber-300" : "text-[#7FBCFF]"}`} />
            )}
            <div className="h-[3px] w-24 overflow-hidden rounded-full bg-white/25">
              <div
                className={`h-full rounded-full transition-[width] duration-75 ${
                  volOsd > 100 ? "bg-amber-300" : "bg-white"
                }`}
                style={{ width: `${Math.min(100, (volOsd / (volOsd > 100 ? 200 : 100)) * 100)}%` }}
              />
            </div>
            <span className={`kw-num text-base font-semibold ${volOsd > 100 ? "text-amber-200" : "text-white"}`}>
              {volOsd}%
            </span>
          </div>
        )}

        {actionOsd && !boost2x && (
          <div
            role="status"
            aria-live="polite"
            data-testid="action-osd"
            className="kw-p-osd pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-[14px] px-5 py-3 text-[15px] font-semibold text-white shadow-2xl"
          >
            {actionOsd}
          </div>
        )}

        {error && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black/80 p-6 text-center">
            <p className="max-w-md text-sm text-ember-300">{error}</p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="kw-p-back w-auto gap-2 px-5 text-sm font-medium"
              >
                <span>Повторить</span>
              </button>
              <button type="button" onClick={handleClose} className="kw-p-back w-auto gap-2 px-5 text-sm font-medium">
                <PlayerIconBack className="h-4 w-4" />
                <span>Назад</span>
              </button>
            </div>
          </div>
        )}

        {/* Skip-intro pill: bright when the controls are hidden, dim when shown */}
        {showFloatingSkipIntro && (
          <button
            type="button"
            data-testid="skip-intro-floating"
            onClick={skipIntro}
            className={`absolute bottom-40 right-7 z-20 inline-flex h-[44px] items-center gap-2.5 rounded-full pl-[18px] pr-[22px] text-[15px] font-bold transition-colors sm:right-14 ${
              chrome || openMenu ? "kw-p-skip-dim" : "kw-p-skip-lit"
            }`}
          >
            <PlayerIconSkipKey className="h-[18px] w-[18px]" />
            <span>{skipMode === "database" ? t("Skip intro") : t("Skip intro (+{n}s)", { n: introSec })}</span>
          </button>
        )}

        {/* Note about an automatic skip, 3 s */}
        {skipNoteVisible && !showFloatingSkipIntro && (
          <div
            role="status"
            className={`kw-p-skip-dim pointer-events-none absolute right-7 z-20 inline-flex h-[40px] items-center gap-2.5 rounded-full pl-4 pr-[18px] text-[14px] font-medium transition-all sm:right-14 ${
              chrome || openMenu ? "bottom-40" : "bottom-10"
            }`}
          >
            <PlayerIconSkipKey className="h-4 w-4" />
            <span>Заставка пропущена</span>
          </div>
        )}

        {/* Episode drawer (works in fullscreen too) */}
        {epDrawerOpen && hasList && episodes && (
          <div
            data-testid="episode-drawer"
            className="kw-p-popover absolute inset-y-0 right-0 z-40 flex w-80 max-w-[85%] flex-col border-y-0 border-r-0 text-white"
          >
            <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
              <span className="flex items-center gap-2.5 text-sm font-semibold">
                <ListVideo className="h-4 w-4 text-[#7FBCFF]" /> {t("Episodes")}
              </span>
              <button type="button" className="kw-p-key h-9 w-9" onClick={() => setEpDrawerOpen(false)} title={t("Close")}>
                <X className="h-4 w-4" />
              </button>
            </div>
            {(() => {
              const seasonsList = Array.from(new Set(episodes.map((e) => e.season))).sort((a, b) => a - b);
              const curSea = seasonsList.includes(epDrawerSeason) ? epDrawerSeason : seasonsList[0];
              const seaEps = episodes.filter((e) => e.season === curSea);
              return (
                <>
                  {seasonsList.length > 1 && (
                    <div className="flex gap-1.5 overflow-x-auto border-b border-white/10 px-4 py-2.5">
                      {seasonsList.map((sNum) => (
                        <button
                          key={sNum}
                          type="button"
                          onClick={() => setEpDrawerSeason(sNum)}
                          className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                            curSea === sNum
                              ? "border border-[#7FBCFF] bg-[#183A66]/55 text-white"
                              : "bg-white/6 text-white/75 hover:bg-white/[0.14] hover:text-white"
                          }`}
                        >
                          {t("Season {n}", { n: sNum })}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-3">
                    {seaEps.map((ep) => {
                      const active = ep.season === season && ep.episode === episode;
                      return (
                        <button
                          key={`${ep.season}:${ep.episode}`}
                          type="button"
                          onClick={() => {
                            setEpDrawerOpen(false);
                            if (!active) goTo(ep);
                          }}
                          className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs transition ${
                            active
                              ? "border border-[#7FBCFF]/60 bg-[#183A66]/45 font-semibold text-white"
                              : "text-white/80 hover:bg-white/8 hover:text-white"
                          }`}
                        >
                          <span className="kw-num w-7 shrink-0 rounded-md bg-white/10 py-0.5 text-center text-[11px]">
                            {ep.episode}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {ep.title || t("Episode {n}", { n: ep.episode })}
                          </span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#7FBCFF]" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              );
            })()}
          </div>
        )}

        {/* Next Episode countdown card near end credits */}
        {showNextOverlay && nextEp && (
          <div
            data-testid="next-episode-overlay"
            className="kw-p-popover absolute bottom-40 right-7 z-20 w-80 rounded-2xl p-4 text-left text-white sm:right-14"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] text-white/70">
              <span>{t("Next episode in {n}s", { n: Math.max(1, Math.ceil(remainingSec)) })}</span>
              <span className="kw-num font-semibold text-[#7FBCFF]">
                S{nextEp.season}E{nextEp.episode}
              </span>
            </div>
            <p className="mt-1 truncate text-sm font-semibold text-white">
              {nextEp.title || t("Episode {n}", { n: nextEp.episode })}
            </p>
            <div className="mt-3.5 flex items-center gap-2">
              <button
                type="button"
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#7FBCFF] px-3.5 py-2 text-xs font-bold text-[#07101C] transition hover:brightness-110"
                onClick={() => goTo(nextEp)}
              >
                <Play className="h-3.5 w-3.5 fill-current" /> {t("Watch now")}
              </button>
              <button
                type="button"
                className="rounded-xl border border-white/15 bg-white/8 px-3.5 py-2 text-xs font-medium text-white/90 transition hover:bg-white/16"
                onClick={() => setNextCanceled(true)}
              >
                {t("Cancel")}
              </button>
            </div>
          </div>
        )}

        {showNextTitle && nextTitle && (
          <div
            data-testid="next-title-overlay"
            className="kw-p-popover absolute bottom-40 right-7 z-20 w-80 rounded-2xl p-4 text-left text-white sm:right-14"
          >
            <p className="text-[11px] text-white/70">{t("Next in the series")}</p>
            <p className="mt-1 truncate text-sm font-semibold text-white">
              {nextTitle.title}
              {nextTitle.year > 0 ? ` (${nextTitle.year})` : ""}
            </p>
            <div className="mt-3.5 flex items-center gap-2">
              <button
                type="button"
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#7FBCFF] px-3.5 py-2 text-xs font-bold text-[#07101C] transition hover:brightness-110"
                onClick={() => onNextTitle?.(nextTitle)}
              >
                <Play className="h-3.5 w-3.5 fill-current" /> {t("Watch now")}
              </button>
              <button
                type="button"
                className="rounded-xl border border-white/15 bg-white/8 px-3.5 py-2 text-xs font-medium text-white/90 transition hover:bg-white/16"
                onClick={() => setNextCanceled(true)}
              >
                {t("Cancel")}
              </button>
            </div>
          </div>
        )}

        {/* Keyboard shortcuts cheat-sheet overlay (?) */}
        {showHelp && (
          <div
            className="absolute inset-0 z-40 grid place-items-center bg-black/75 p-4 backdrop-blur-xs"
            onClick={() => setShowHelp(false)}
          >
            <div
              className="kw-p-popover w-full max-w-md rounded-2xl p-5 text-slate-200"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <h4 className="text-sm font-semibold text-white">{t("Keyboard shortcuts")}</h4>
                <button type="button" className="kw-p-key h-8 w-8" onClick={() => setShowHelp(false)}>
                  <X className="h-4 w-4" />
                </button>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
                {[
                  ["Space / K", t("Play / Pause")],
                  [t("Hold Space / Mouse"), t("Temporary 2× speed")],
                  ["← / →", t("Seek ±15s")],
                  ["S", t("Skip intro (+{n}s)", { n: introSec })],
                  ["0 – 9", t("Jump to 0%–90%")],
                  [t("Wheel / ↑ ↓"), t("Volume ±5%")],
                  ["B", t("Volume boost (up to 200%)")],
                  ["N", "Стабилизация громкости (Выкл / Слабая / Сильная)"],
                  ["Z", "Масштаб кадра (Вписать / Заполнить / 21:9)"],
                  ["I", "Статистика OSD (С панелью / Всегда / Выкл)"],
                  ["D", "Скачать в папку из настроек (через RAM)"],
                  ["Shift+S", "Снимок кадра PNG (полное разрешение)"],
                  ["M", t("Mute")],
                  ["[ / ] · Backspace", t("Playback speed · reset 1×")],
                  ["C", t("Toggle subtitles")],
                  ["E", t("Episodes list")],
                  ["F / F11 / " + t("Double click"), t("Fullscreen")],
                  ["P", t("Picture-in-Picture")],
                  ["?", t("Show this help")],
                ].map(([k, desc]) => (
                  <div key={k} className="contents">
                    <dt className="font-mono text-[#7FBCFF]">{k}</dt>
                    <dd className="text-slate-300">{desc}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3 text-xs">
                <span className="text-slate-400">{t("Intro skip duration")}</span>
                <div className="flex gap-1">
                  {INTRO_DURATIONS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => pickIntroSec(sec)}
                      className={`rounded-lg px-2.5 py-1 font-mono text-[11px] font-semibold transition ${
                        introSec === sec
                          ? "bg-[#7FBCFF] text-[#07101C]"
                          : "bg-white/10 text-slate-300 hover:bg-white/20"
                      }`}
                    >
                      +{sec}с
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Resume prompt: shown when the title has a saved position. */}
        {askResume && !error && (
          <div className="absolute inset-0 z-30 grid place-items-center bg-black/75 p-6 backdrop-blur-xs">
            <div className="kw-p-popover w-full max-w-sm rounded-2xl p-6 text-center">
              <p className="text-base font-semibold text-white">{t("Continue watching?")}</p>
              <p className="mt-1 text-sm text-slate-400">{t("You stopped at {time}", { time: fmtTime(resumeAt) })}</p>
              <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
                <button
                  type="button"
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-[#7FBCFF] px-5 py-2.5 text-sm font-bold text-[#07101C] transition hover:brightness-110"
                  onClick={() => startPlaybackAt(resumeRef.current)}
                >
                  <Play className="h-4 w-4 fill-current" /> {t("Continue from {time}", { time: fmtTime(resumeAt) })}
                </button>
                <button
                  type="button"
                  className="inline-flex items-center justify-center gap-2 rounded-full border border-white/15 bg-white/8 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/16"
                  onClick={() => startPlaybackAt(0)}
                >
                  <RotateCcw className="h-4 w-4" /> {t("Start over")}
                </button>
              </div>
              {localPath && (
                <button
                  type="button"
                  disabled={openingLocal}
                  onClick={() => void openLocalFile()}
                  className="mt-3 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#7FBCFF] transition hover:text-white"
                >
                  <HardDrive className="h-3.5 w-3.5" />
                  {t("Or open downloaded file from disk")}
                  {localInfo ? ` (${localInfo})` : ""}
                </button>
              )}
            </div>
          </div>
        )}

        {/* ── TOP CINEMA BAR (activity_player.xml: top_controls + kw_player_top) ── */}
        <div
          className={`kw-p-top-grad pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-6 px-7 pb-14 pt-6 transition-opacity duration-200 sm:px-14 sm:pt-8 ${
            chrome || openMenu ? "opacity-100" : "opacity-0"
          }`}
        >
          {/* Left: back button + kicker / Huge Uppercase Title / Subtitle */}
          <div className="pointer-events-auto flex min-w-0 flex-1 items-start gap-4">
            <button
              type="button"
              onClick={handleClose}
              title={t("Close")}
              aria-label={t("Close")}
              className="kw-p-back mt-0.5"
            >
              <PlayerIconBack className="h-5 w-5" />
            </button>

            <div className="min-w-0 flex-1 pt-0.5">
              {(kickerText || prefs.incognito || localPath) && (
                <div className="flex flex-wrap items-center gap-2.5">
                  {kickerText && (
                    <span className="text-[11px] font-bold uppercase tracking-[0.2em] text-white/90">
                      {kickerText}
                    </span>
                  )}
                  {prefs.incognito && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-200">
                      <EyeOff className="h-3 w-3" /> Инкогнито
                    </span>
                  )}
                  {localPath && (
                    <button
                      type="button"
                      disabled={openingLocal}
                      onClick={() => void openLocalFile()}
                      title={
                        localInfo
                          ? `${t("Open downloaded file from disk")} (${localInfo})`
                          : t("Open downloaded file from disk")
                      }
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#7FBCFF]/45 bg-[#183A66]/45 px-2.5 py-0.5 text-[11px] font-medium text-[#CBE4FF] transition hover:bg-[#183A66]/75"
                    >
                      <HardDrive className="h-3 w-3" />
                      {t("Play from disk")}
                    </button>
                  )}
                </div>
              )}

              <h3 className="kw-p-title-font mt-1.5 truncate text-3xl font-bold uppercase leading-none tracking-[0.015em] text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.65)] sm:text-[38px]">
                {mainTitle}
              </h3>

              {subTitleText && (
                <p className="mt-2 truncate text-[14px] leading-tight text-white/85 drop-shadow-sm">
                  {subTitleText}
                </p>
              )}
            </div>
          </div>

          {/* Right: stats | divider | clock + ends at */}
          <div className="pointer-events-auto flex shrink-0 items-center pt-1.5">
            {prefs.statsMode !== "off" && osdStats && !error && !askResume && (
              <>
                <button
                  type="button"
                  data-testid="player-stats-osd"
                  onClick={cycleStatsMode}
                  title="Нажмите, чтобы переключить режим статистики (С панелью / Всегда / Выкл)"
                  className="hidden rounded-lg px-2 py-1 text-right text-[12px] leading-[1.45] text-white/82 transition hover:bg-white/6 md:block"
                >
                  <div className="font-medium text-white/95">
                    {osdStats.res}
                    {videoAR > 0 ? ` (${formatAspectRatio(videoDims.w, videoDims.h)})` : ""} · {osdStats.codec} ·{" "}
                    <span className="kw-num">{osdStats.bitrateMbps}</span>
                  </div>
                  <div className="text-[11px] text-white/68 kw-num">
                    Буфер {osdStats.bufAhead} · Дропы {osdStats.dropped}
                    {prefs.audioLeveler !== "off" ? ` · DSP: ${LEVELER_LABELS[prefs.audioLeveler]}` : ""}
                    {prefetch?.active ? ` · ${prefetch.complete ? "серия в памяти" : `+${fmtTime(prefetch.aheadSec)} в памяти`}` : ""}
                    {skipSegs.length > 0 ? ` · SkipDB (${skipSources.join(",") || skipSegs.length})` : ""}
                  </div>
                </button>
                <div className="mx-4 hidden h-[38px] w-px bg-white/20 md:block" />
              </>
            )}

            <div className="flex flex-col items-center text-center">
              <span className="kw-num text-[21px] font-bold leading-none tracking-[0.03em] text-white">
                {playerClock}
              </span>
              {endsAtText && (
                <span className="kw-num mt-1.5 text-[11px] leading-none text-white/75">
                  {endsAtText}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* ── BOTTOM CINEMA BAR (exo_playback_control_view.xml + kw_player_bottom) ── */}
        <div
          className={`kw-p-bot-grad pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col px-7 pb-6 pt-16 transition-opacity duration-200 sm:px-14 ${
            chrome || openMenu ? "opacity-100 [&>*]:pointer-events-auto" : "opacity-0"
          }`}
        >
          {/* 1. Ultra-clean white cinema timeline (DefaultTimeBar) */}
          {(() => {
            const shownCurrent = scrubTime !== null ? scrubTime : current;
            const playedPct = duration > 0 ? Math.max(0, Math.min(100, (shownCurrent / duration) * 100)) : 0;
            const loadedTo = Math.max(buffered, prefetch ? current + prefetch.aheadSec : 0);
            const bufferedPct = duration > 0 ? Math.max(playedPct, Math.min(100, (loadedTo / duration) * 100)) : 0;
            const activeTip =
              scrubTime !== null && duration > 0
                ? { time: scrubTime, pct: playedPct }
                : seekHover && duration > 0
                  ? { time: seekHover.time, pct: seekHover.pct }
                  : null;
            const expanded = activeTip !== null;
            const frame = activeTip ? seekFrame(activeTip.time) : null;

            return (
              <div
                ref={seekWrapRef}
                className="relative flex h-[22px] w-full select-none items-center"
                onMouseMove={(e) => onSeekHoverMove(e.clientX)}
                onMouseLeave={onSeekHoverLeave}
              >
                {activeTip && (
                  <div
                    role="tooltip"
                    data-testid="seek-tooltip"
                    className="kw-p-osd kw-num pointer-events-none absolute bottom-full z-30 mb-2.5 -translate-x-1/2 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold text-white shadow-xl"
                    style={{ left: `clamp(${frame ? 124 : 30}px, ${activeTip.pct}%, calc(100% - ${frame ? 124 : 30}px))` }}
                  >
                    {frame && (
                      <span
                        data-testid="seek-frame"
                        className="-mx-1 mb-1 mt-0.5 block overflow-hidden rounded-md"
                        ref={(el) => {
                          if (el && el.firstChild !== frame) el.replaceChildren(frame);
                        }}
                      />
                    )}
                    <span className="block text-center">{fmtTime(activeTip.time)}</span>
                  </div>
                )}

                <div
                  className={`pointer-events-none relative w-full overflow-hidden rounded-full bg-white/20 transition-[height] duration-150 ${
                    expanded ? "h-[6px]" : "h-[3px]"
                  }`}
                >
                  {/* Buffered RAM progress */}
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-white/45"
                    style={{ width: `${bufferedPct}%` }}
                  />
                  {/* 4-DB Intro / Credits timeline markers */}
                  {duration > 0 &&
                    skipSegs.map((seg, i) => {
                      const left = Math.max(0, Math.min(100, (seg.start / duration) * 100));
                      const width = Math.max(0.6, Math.min(100 - left, ((seg.end - seg.start) / duration) * 100));
                      return (
                        <div
                          key={`${seg.kind}-${i}`}
                          className={`absolute inset-y-0 ${
                            seg.kind === "credits" ? "bg-[#7FBCFF]/80" : "bg-amber-300/85"
                          }`}
                          style={{ left: `${left}%`, width: `${width}%` }}
                        />
                      );
                    })}
                  {/* Hover preview fill */}
                  {seekHover && scrubTime === null && (
                    <div className="absolute inset-y-0 left-0 bg-white/25" style={{ width: `${seekHover.pct}%` }} />
                  )}
                  {/* Played white bar (#f2ffffff) */}
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-white/95"
                    style={{ width: `${playedPct}%` }}
                  />
                </div>

                {seekHover && scrubTime === null && (
                  <span
                    className="pointer-events-none absolute top-1/2 h-3.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/90"
                    style={{ left: `${seekHover.pct}%` }}
                  />
                )}

                {/* Pure white scrubber thumb (12px -> 16px on hover/drag) */}
                <span
                  className={`pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.65)] transition-all duration-100 ${
                    expanded ? "h-4 w-4 ring-4 ring-white/25" : "h-3 w-3"
                  }`}
                  style={{ left: `${playedPct}%` }}
                />

                <input
                  type="range"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  min={0}
                  max={duration || 0}
                  step="any"
                  value={Math.min(shownCurrent, duration || 0)}
                  onMouseDown={(e) => startScrub(e.clientX)}
                  onTouchStart={(e) => startScrub(e.touches[0]?.clientX)}
                  onChange={(e) => onSeekInput(Number(e.target.value))}
                  aria-label={t("Seek")}
                />
              </div>
            );
          })()}

          {/* 2. Edge Timecodes (exo_position left, kw_left -remaining right) */}
          <div className="mt-1.5 flex items-center justify-between text-[13px] font-medium text-white/90 kw-num">
            <span>{fmtTime(scrubTime !== null ? scrubTime : current)}</span>
            <button
              type="button"
              onClick={() => setShowTotalTime((v) => !v)}
              title="Нажмите, чтобы переключить оставшееся / общее время"
              className="text-white/90 transition hover:text-white"
            >
              {duration > 0
                ? showTotalTime
                  ? fmtTime(duration)
                  : `-${fmtTime(Math.max(0, duration - (scrubTime !== null ? scrubTime : current)))}`
                : ""}
            </button>
          </div>

          {/* 3. Authentic 3-Section Centered Control Row (kw_row + kw_middle dead-center) */}
          <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-center gap-3">
            {/* ── LEFT GROUP: Zoom (21:9 Studio) | Episodes | Speed | Moon DSP | Volume ── */}
            <div className="flex min-w-0 items-center justify-self-start">
              {/* Zoom / 21:9 Aspect Popover (Z cycles directly) */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => toggleMenu("zoom")}
                  title={`Масштаб: ${ZOOM_MODES.find((z) => z.id === zoomMode)?.label || "Оптимальный"} (Z)`}
                  aria-label="Масштаб и формат 21:9"
                  aria-expanded={openMenu === "zoom"}
                  className={`kw-p-key ${openMenu === "zoom" ? "kw-p-chip-open" : ""} ${
                    zoomMode !== "contain" || customZoomPct !== 100 ? "text-[#7FBCFF]" : ""
                  }`}
                >
                  <PlayerIconZoom />
                </button>
                {openMenu === "zoom" && (
                  <div className="kw-p-popover absolute bottom-full left-0 z-30 mb-3 w-72 rounded-2xl p-2.5 text-white">
                    <div className="flex items-center justify-between px-2 pb-1.5 pt-0.5">
                      <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                        Формат кадра · 21:9
                      </span>
                      {isUltrawideScreen && (
                        <span className="kw-num rounded-md bg-[#183A66]/70 px-1.5 py-0.5 text-[10px] font-semibold text-[#7FBCFF]">
                          Монитор {formatAspectRatio(viewportDims.w, viewportDims.h)}
                        </span>
                      )}
                    </div>
                    {videoDims.w > 0 && (
                      <div className="mx-1.5 mb-2 rounded-xl border border-white/10 bg-white/4 px-2.5 py-1.5 text-[11px] text-white/75">
                        <div className="flex items-center justify-between gap-2">
                          <span>Видео:</span>
                          <span className="kw-num font-semibold text-white">
                            {videoDims.w}×{videoDims.h} · {formatAspectRatio(videoDims.w, videoDims.h)}
                          </span>
                        </div>
                        {isUltrawideScreen && (
                          <div className="mt-1 text-[10.5px] text-[#8CC6FF]">
                            {isNativeCinemaVideo
                              ? "✓ Нативный 21:9 — идеально для вашего монитора"
                              : "16:9 на 21:9: выберите «Заполнить 21:9» для фильмов с полосами или «2.00:1» для сериалов"}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="space-y-0.5">
                      {ZOOM_MODES.map((z) => {
                        const active = zoomMode === z.id;
                        return (
                          <button
                            key={z.id}
                            type="button"
                            onClick={() => {
                              pickZoomMode(z.id);
                              setOpenMenu(null);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                              active
                                ? "bg-[#183A66]/55 font-semibold text-[#7FBCFF]"
                                : "text-white/85 hover:bg-white/8 hover:text-white"
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[13px] leading-tight">{z.label}</div>
                              <div className="mt-0.5 text-[10.5px] font-normal text-white/50">{z.hint}</div>
                            </div>
                            {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#7FBCFF]" />}
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-2 border-t border-white/10 px-2 pt-2.5">
                      <div className="mb-1.5 flex items-center justify-between text-[11px]">
                        <span className="text-white/60">Точный зум</span>
                        <div className="flex items-center gap-2">
                          <span className="kw-num font-semibold text-white">{customZoomPct}%</span>
                          {customZoomPct !== 100 && (
                            <button
                              type="button"
                              onClick={() => pickCustomZoomPct(100)}
                              className="rounded-sm bg-white/10 px-1.5 py-0.5 text-[10px] text-[#7FBCFF] hover:bg-white/20"
                            >
                              Сброс
                            </button>
                          )}
                        </div>
                      </div>
                      <input
                        type="range"
                        className="player-range w-full"
                        min={100}
                        max={145}
                        step={1}
                        value={customZoomPct}
                        onChange={(e) => pickCustomZoomPct(Number(e.target.value))}
                        style={{ ["--val" as any]: `${((customZoomPct - 100) / 45) * 100}%` }}
                        aria-label="Точный масштаб"
                      />
                    </div>
                  </div>
                )}
              </div>

              <span className="kw-p-sep" />

              {/* Episodes chip (serials) */}
              {hasList && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      setEpDrawerSeason(season ?? episodes?.[0]?.season ?? 1);
                      setEpDrawerOpen((v) => !v);
                    }}
                    title={`${t("Episodes list")} (E)`}
                    aria-label={t("Episodes list")}
                    className={`kw-p-chip ${epDrawerOpen ? "kw-p-chip-open text-[#7FBCFF]" : ""}`}
                  >
                    <PlayerIconEpisodes />
                    <span className="hidden lg:inline">Серии</span>
                  </button>
                  <span className="kw-p-sep" />
                </>
              )}

              {/* Playback speed */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => toggleMenu("speed")}
                  title={t("Playback speed")}
                  aria-label={t("Playback speed")}
                  aria-expanded={openMenu === "speed"}
                  className={`kw-p-chip kw-num min-w-[44px] ${
                    openMenu === "speed" ? "kw-p-chip-open" : ""
                  } ${rate !== 1 ? "text-[#7FBCFF]" : ""}`}
                >
                  {fmtSpeedWord(rate)}
                </button>
                {openMenu === "speed" && (
                  <div className="kw-p-popover absolute bottom-full left-0 z-30 mb-3 w-40 rounded-2xl p-2 text-white">
                    <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                      Скорость
                    </div>
                    <div className="space-y-0.5">
                      {PLAYBACK_RATES.map((r) => {
                        const active = Math.abs(rate - r) < 0.01;
                        return (
                          <button
                            key={r}
                            type="button"
                            onClick={() => {
                              applyRate(r);
                              setOpenMenu(null);
                            }}
                            className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] transition ${
                              active
                                ? "bg-[#183A66]/55 font-semibold text-[#7FBCFF]"
                                : "text-white/85 hover:bg-white/8 hover:text-white"
                            }`}
                          >
                            <span className="kw-num">{fmtSpeedWord(r)}</span>
                            {active && <Check className="h-3.5 w-3.5 text-[#7FBCFF]" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <span className="kw-p-sep" />

              {/* Night Mode Audio Leveler (Moon icon from PlayerIcons case 12) */}
              <button
                type="button"
                onClick={cycleLeveler}
                title={`Стабилизация громкости: ${LEVELER_LABELS[prefs.audioLeveler]} (N)`}
                className={`kw-p-key ${prefs.audioLeveler !== "off" ? "text-[#7FBCFF]" : ""}`}
              >
                <PlayerIconMoon mode={prefs.audioLeveler} />
              </button>

              <span className="kw-p-sep hidden lg:block" />

              {/* Clean Desktop Volume Control */}
              <div className="hidden items-center gap-1.5 lg:flex">
                <button
                  type="button"
                  onClick={toggleMute}
                  title={muted ? t("Unmute") : t("Mute")}
                  className="kw-p-key h-9 w-9"
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-[18px] w-[18px] text-white/65" />
                  ) : (
                    <Volume2 className={`h-[18px] w-[18px] ${volume > 1 ? "text-amber-300" : "text-white"}`} />
                  )}
                </button>
                <input
                  type="range"
                  className="player-range w-14 xl:w-16"
                  min={0}
                  max={boostEnabled ? 2 : 1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => setVol(Number(e.target.value))}
                  style={{ ["--val" as any]: `${((muted ? 0 : volume) / (boostEnabled ? 2 : 1)) * 100}%` }}
                  aria-label={t("Volume")}
                />
                <button
                  type="button"
                  onClick={toggleBoost}
                  title={`${t("Volume boost (up to 200%)")} (B)`}
                  aria-label={t("Volume boost (up to 200%)")}
                  aria-pressed={boostEnabled}
                  className={`kw-num rounded-md px-1.5 py-0.5 text-[10px] font-bold transition ${
                    boostEnabled
                      ? volume > 1
                        ? "bg-amber-400/25 text-amber-200 ring-1 ring-amber-300/50"
                        : "bg-[#183A66]/55 text-[#7FBCFF] ring-1 ring-[#7FBCFF]/50"
                      : "text-white/45 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {volume > 1 ? `${Math.round(volume * 100)}%` : "200%"}
                </button>
              </div>
            </div>

            {/* ── CENTER TRANSPORT GROUP (kw_middle — ALWAYS dead center) ── */}
            <div className="flex items-center justify-self-center">
              {hasList && (
                <button
                  type="button"
                  onClick={() => goTo(prevEp)}
                  disabled={!prevEp}
                  title={t("Previous episode")}
                  className="kw-p-key mr-2"
                >
                  <PlayerIconPrev />
                </button>
              )}

              <button
                type="button"
                onClick={() => skip(-SKIP_SECONDS)}
                title={t("Back {n}s", { n: SKIP_SECONDS })}
                className="kw-p-key"
              >
                <PlayerIconSeek15 />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                title={paused ? t("Play") : t("Pause")}
                aria-label={paused ? t("Play") : t("Pause")}
                className="kw-p-play mx-4"
              >
                {paused ? <PlayerIconPlay className="ml-0.5 h-6 w-6" /> : <PlayerIconPause className="h-6 w-6" />}
              </button>

              <button
                type="button"
                onClick={() => skip(SKIP_SECONDS)}
                title={t("Forward {n}s", { n: SKIP_SECONDS })}
                className="kw-p-key"
              >
                <PlayerIconSeek15 forward />
              </button>

              {hasList && (
                <button
                  type="button"
                  onClick={() => goTo(nextEp)}
                  disabled={!nextEp}
                  title={t("Next episode")}
                  className="kw-p-key ml-2"
                >
                  <PlayerIconNext />
                </button>
              )}
            </div>

            {/* ── RIGHT TRACK CHIPS GROUP (| kw_tracks: Video | Audio | CC | More · PiP · FS) ── */}
            <div className="flex min-w-0 items-center justify-self-end">
              {(levels.length > 0 || audioTracks.length > 0 || subTracks.length > 0) && (
                <span className="kw-p-sep hidden lg:block" />
              )}
              {/* Video quality (resolution, 21:9 badge, codec, bitrate) */}
              {levels.length > 0 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => toggleMenu("quality")}
                    title={t("Quality")}
                    aria-label={t("Quality")}
                    aria-expanded={openMenu === "quality"}
                    className={`kw-p-chip kw-num ${openMenu === "quality" ? "kw-p-chip-open" : ""}`}
                  >
                    <span>{currentVideoChip}</span>
                  </button>
                  {openMenu === "quality" && (
                    <div className="kw-p-popover absolute bottom-full right-0 z-30 mb-3 w-64 rounded-2xl p-2 text-white">
                      <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                        Видео
                      </div>
                      <div className="max-h-64 space-y-0.5 overflow-y-auto">
                        <button
                          type="button"
                          onClick={() => {
                            pickLevel(-1);
                            setOpenMenu(null);
                          }}
                          className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] transition ${
                            activeLevel < 0
                              ? "bg-[#183A66]/55 font-semibold text-[#7FBCFF]"
                              : "text-white/85 hover:bg-white/8 hover:text-white"
                          }`}
                        >
                          <span>
                            {t("Auto")}
                            {currentAutoLabel ? (
                              <span className="ml-1.5 text-[11px] font-normal text-white/55">
                                (сейчас {currentAutoLabel})
                              </span>
                            ) : null}
                          </span>
                          {activeLevel < 0 && <Check className="h-3.5 w-3.5 text-[#7FBCFF]" />}
                        </button>
                        {levels.map((l) => {
                          const active = activeLevel === l.id;
                          const ar = l.width > 0 && l.height > 0 ? l.width / l.height : 0;
                          const mbps = l.bitrate > 0 ? `${(l.bitrate / 1_000_000).toFixed(1)} Мбит/с` : "";
                          const meta = [
                            l.width > 0 && l.height > 0 ? `${l.width}×${l.height}` : "",
                            l.codec,
                            mbps,
                          ]
                            .filter(Boolean)
                            .join(" · ");
                          return (
                            <button
                              key={l.id}
                              type="button"
                              onClick={() => {
                                pickLevel(l.id);
                                setOpenMenu(null);
                              }}
                              className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                                active
                                  ? "bg-[#183A66]/55 font-semibold text-[#7FBCFF]"
                                  : "text-white/85 hover:bg-white/8 hover:text-white"
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 text-[13px] leading-tight">
                                  <span className="kw-num">{shortVideoLabel(l.label)}</span>
                                  {ar >= 2.05 && (
                                    <span className="kw-num rounded-sm bg-[#7FBCFF]/20 px-1.5 py-0.5 text-[9.5px] font-bold text-[#8CC6FF]">
                                      21:9
                                    </span>
                                  )}
                                </div>
                                {meta && <div className="kw-num mt-0.5 text-[10.5px] font-normal text-white/50">{meta}</div>}
                              </div>
                              {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#7FBCFF]" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Audio track */}
              {audioTracks.length > 0 && (
                <>
                  {levels.length > 0 && <span className="kw-p-sep" />}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleMenu("audio")}
                      title={currentAudioObj?.name || t("Audio track")}
                      aria-label={t("Audio track")}
                      aria-expanded={openMenu === "audio"}
                      className={`kw-p-chip max-w-[165px] ${openMenu === "audio" ? "kw-p-chip-open" : ""}`}
                    >
                      <PlayerIconSpeaker className="h-[19px] w-[19px] shrink-0" />
                      <span className="truncate">{currentAudioChip}</span>
                    </button>
                    {openMenu === "audio" && (
                      <div className="kw-p-popover absolute bottom-full right-0 z-30 mb-3 w-72 rounded-2xl p-2 text-white">
                        <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                          Аудиодорожки
                        </div>
                        <div className="max-h-64 space-y-0.5 overflow-y-auto">
                          {audioTracks.map((a) => {
                            const active = activeAudio === a.id;
                            return (
                              <button
                                key={a.id}
                                type="button"
                                onClick={() => {
                                  pickAudio(a.id);
                                  setOpenMenu(null);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] transition ${
                                  active
                                    ? "bg-[#183A66]/55 font-semibold text-[#7FBCFF]"
                                    : "text-white/85 hover:bg-white/8 hover:text-white"
                                }`}
                              >
                                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {a.lang && (
                                    <span className="font-mono text-[10px] uppercase text-white/45">{a.lang}</span>
                                  )}
                                  {active && <Check className="h-3.5 w-3.5 text-[#7FBCFF]" />}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Subtitles (framed CC / RUS / ENG badge) */}
              {subTracks.length > 0 && (
                <>
                  {(levels.length > 0 || audioTracks.length > 0) && <span className="kw-p-sep" />}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => toggleMenu("subs")}
                      title={`${t("Subtitles")} (C)`}
                      aria-label={t("Subtitles")}
                      aria-expanded={openMenu === "subs"}
                      className={`kw-p-chip px-2 ${openMenu === "subs" ? "kw-p-chip-open" : ""}`}
                    >
                      <PlayerIconSubBadge code={currentSubCode} active={!!activeSubKey} />
                    </button>
                    {openMenu === "subs" && (
                      <div className="kw-p-popover absolute bottom-full right-0 z-30 mb-3 w-60 rounded-2xl p-2 text-white">
                        <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                          {t("Subtitles")}
                        </div>
                        <div className="max-h-48 space-y-0.5 overflow-y-auto">
                          <button
                            type="button"
                            className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[13px] transition ${
                              !activeSubKey
                                ? "bg-[#183A66]/55 font-semibold text-[#7FBCFF]"
                                : "text-white/85 hover:bg-white/8"
                            }`}
                            onClick={() => {
                              selectSub("");
                              setOpenMenu(null);
                            }}
                          >
                            <span>{t("Off")}</span>
                            {!activeSubKey && <Check className="h-3.5 w-3.5 text-[#7FBCFF]" />}
                          </button>
                          {subTracks.map((s) => {
                            const active = activeSubKey === s.key;
                            return (
                              <button
                                key={s.key}
                                type="button"
                                className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] transition ${
                                  active
                                    ? "bg-[#183A66]/55 font-semibold text-[#7FBCFF]"
                                    : "text-white/85 hover:bg-white/8"
                                }`}
                                onClick={() => {
                                  selectSub(s.key);
                                  setOpenMenu(null);
                                }}
                              >
                                <span className="truncate">{s.label}</span>
                                <span className="flex shrink-0 items-center gap-1.5">
                                  {s.lang && (
                                    <span className="font-mono text-[10px] uppercase text-white/45">{s.lang}</span>
                                  )}
                                  {active && <Check className="h-3.5 w-3.5 text-[#7FBCFF]" />}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        <div className="mt-2 border-t border-white/10 pt-2">
                          <div className="px-2.5 pb-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                            {t("Subtitle size")}
                          </div>
                          <div className="grid grid-cols-3 gap-1">
                            {(
                              [
                                ["sm", t("Small")],
                                ["md", t("Medium")],
                                ["lg", t("Large")],
                              ] as const
                            ).map(([sz, lbl]) => (
                              <button
                                key={sz}
                                type="button"
                                onClick={() => pickSubSize(sz)}
                                className={`rounded-lg py-1.5 text-center text-[11px] font-semibold transition ${
                                  subSize === sz
                                    ? "bg-[#7FBCFF] text-[#07101C]"
                                    : "bg-white/8 text-white/80 hover:bg-white/16"
                                }`}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {(levels.length > 0 || audioTracks.length > 0 || subTracks.length > 0) && (
                <span className="kw-p-sep" />
              )}

              {/* Full-resolution PNG Frame Screenshot button (Shift+S) */}
              <button
                type="button"
                disabled={shotBusy || error !== null}
                onClick={() => void captureFrame()}
                title="Снимок кадра PNG в исходном разрешении (Shift+S)"
                aria-label="Снимок кадра"
                className="kw-p-key h-10 w-10"
              >
                {shotBusy ? (
                  <Loader2 className="h-[18px] w-[18px] animate-spin text-[#7FBCFF]" />
                ) : (
                  <Camera className="h-[18px] w-[18px]" />
                )}
              </button>

              {/* Quick Download to configured settings folder (via RAM -> disk) */}
              {!directPlayUrl && typeof api.startJob === "function" && (
                <button
                  type="button"
                  disabled={dlState === "starting"}
                  onClick={() => void downloadCurrent()}
                  title={
                    dlState === "queued"
                      ? `В очереди загрузки → ${dlMeta?.outputPath || "папка из настроек"}`
                      : `Скачать${season && episode ? ` S${season}E${episode}` : ""} в ${dlMeta?.outputPath || "папку из настроек"} (${
                          dlMeta?.ramBuffer !== false ? "через RAM → диск" : "на диск"
                        }) (D)`
                  }
                  aria-label="Скачать в папку из настроек"
                  className={`kw-p-key h-10 w-10 ${dlState === "queued" ? "text-[#7FBCFF]" : ""}`}
                >
                  {dlState === "starting" ? (
                    <Loader2 className="h-[18px] w-[18px] animate-spin text-[#7FBCFF]" />
                  ) : dlState === "queued" ? (
                    <Check className="h-[18px] w-[18px] text-[#7FBCFF]" />
                  ) : (
                    <Download className="h-[18px] w-[18px]" />
                  )}
                </button>
              )}

              {/* Desktop extras menu (Download, External player, OSD stats, shortcuts) + PiP + Fullscreen */}
              <div className="relative">
                <button
                  type="button"
                  className={`kw-p-key h-10 w-10 ${openMenu === "more" ? "kw-p-chip-open" : ""}`}
                  onClick={() => toggleMenu("more")}
                  title="Дополнительно (скачать, внешний плеер, OSD, клавиши)"
                  aria-label="Дополнительно"
                  aria-expanded={openMenu === "more"}
                >
                  <PlayerIconMore />
                </button>
                {openMenu === "more" && (
                  <div className="kw-p-popover absolute bottom-full right-0 z-30 mb-3 w-72 rounded-2xl p-2 text-white">
                    <div className="px-2.5 pb-1.5 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/45">
                      Инструменты плеера
                    </div>
                    <div className="space-y-0.5">
                      {!directPlayUrl && typeof api.startJob === "function" && (
                        <button
                          type="button"
                          disabled={dlState === "starting"}
                          onClick={() => {
                            setOpenMenu(null);
                            void downloadCurrent();
                          }}
                          className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            {dlState === "queued" ? (
                              <Check className="h-4 w-4 shrink-0 text-[#7FBCFF]" />
                            ) : (
                              <Download className="h-4 w-4 shrink-0 text-[#7FBCFF]" />
                            )}
                            <span className="min-w-0">
                              <span className="block truncate">
                                {dlState === "queued"
                                  ? "В очереди загрузки"
                                  : `Скачать${season && episode ? ` S${season}E${episode}` : ""}`}
                              </span>
                              {dlMeta?.outputPath && (
                                <span className="block truncate text-[10.5px] text-white/50">
                                  {dlMeta.ramBuffer ? "RAM → " : ""}
                                  {dlMeta.outputPath}
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="font-mono text-[11px] text-white/45">D</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={shotBusy || error !== null}
                        onClick={() => {
                          setOpenMenu(null);
                          void captureFrame();
                        }}
                        className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Camera className="h-4 w-4 shrink-0 text-[#7FBCFF]" />
                          <span className="min-w-0">
                            <span className="block truncate">Снимок кадра (PNG)</span>
                            <span className="block truncate text-[10.5px] text-white/50">
                              {videoDims.w > 0 ? `${videoDims.w}×${videoDims.h} → Screenshots` : "Исходное разрешение → Screenshots"}
                            </span>
                          </span>
                        </span>
                        <span className="font-mono text-[11px] text-white/45">⇧S</span>
                      </button>
                      {typeof api.openExternalPlayer === "function" && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            void openExternal();
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                        >
                          <ExternalLink className="h-4 w-4 text-[#7FBCFF]" />
                          <span>Открыть в mpv / VLC / MPC</span>
                        </button>
                      )}
                      {hasList && (
                        <button
                          type="button"
                          onClick={() => setStopAfter((n) => (n + 1) % 4)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                        >
                          <span className="truncate">Остановиться после серии</span>
                          <span className="shrink-0 text-[11px] font-semibold text-[#7FBCFF]">
                            {stopAfter === 0 ? "Нет" : stopAfter === 1 ? "Этой" : `Через ${stopAfter}`}
                          </span>
                        </button>
                      )}
                      {!directPlayUrl && typeof api.prefetch === "function" && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={!!prefetch?.active}
                          onClick={() => setPrefetchForced(!prefetch?.active)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <Download className="h-4 w-4 shrink-0 text-[#7FBCFF]" />
                            <span className="min-w-0">
                              <span className="block truncate">Догрузить серию в память</span>
                              <span className="block truncate text-[10.5px] text-white/50">
                                {prefetch?.active ? prefetchNote(prefetch) : "Досмотрите даже без интернета"}
                              </span>
                            </span>
                          </span>
                          <span className="text-[11px] font-semibold text-[#7FBCFF]">
                            {(prefetchForced ?? !!prefetch?.active) ? "Вкл" : "Выкл"}
                          </span>
                        </button>
                      )}
                      {!directPlayUrl && (
                        <button type="button" onClick={cycleEnhance} className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white">
                          <span className="flex min-w-0 items-center gap-2.5">
                            <Sparkles className="h-4 w-4 shrink-0 text-[#7FBCFF]" />
                            <span className="min-w-0">
                              <span className="block truncate">Улучшение картинки</span>
                              <span className="block truncate text-[10.5px] text-white/50">«Аниме» дорисовывает нейросеть Anime4K, на видеокарте</span>
                            </span>
                          </span>
                          <span className="shrink-0 text-[11px] font-semibold text-[#7FBCFF]">{ENHANCE_LABELS[enhance]}</span>
                        </button>
                      )}
                      {!directPlayUrl && typeof api.devices === "function" && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            setDevicesOpen(true);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                        >
                          <Users className="h-4 w-4 text-[#7FBCFF]" />
                          <span>На телевизор · Смотреть вместе</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          cycleStatsMode();
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                      >
                        <span className="flex items-center gap-2.5">
                          <Activity className="h-4 w-4 text-[#7FBCFF]" />
                          <span>Статистика OSD</span>
                        </span>
                        <span className="text-[11px] font-semibold text-[#7FBCFF]">
                          {prefs.statsMode === "always"
                            ? "Всегда"
                            : prefs.statsMode === "bar"
                              ? "С панелью"
                              : "Выкл"}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          setShowHelp(true);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] text-white/85 transition hover:bg-white/8 hover:text-white"
                      >
                        <span className="flex items-center gap-2.5">
                          <HelpCircle className="h-4 w-4 text-white/70" />
                          <span>{t("Keyboard shortcuts")}</span>
                        </span>
                        <span className="font-mono text-[11px] text-white/45">?</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {pipSupported && (
                <button
                  type="button"
                  className={`kw-p-key h-10 w-10 ${isPip ? "text-[#7FBCFF]" : ""}`}
                  onClick={togglePip}
                  title={`${t("Picture-in-Picture")} (P)`}
                  aria-label={t("Picture-in-Picture")}
                >
                  <PictureInPicture2 className="h-[18px] w-[18px]" />
                </button>
              )}
              <button
                type="button"
                className={`kw-p-key h-10 w-10 ${isFs ? "text-[#7FBCFF]" : ""}`}
                onClick={toggleFs}
                title={isFs ? `${t("Exit fullscreen")} (F / F11 / Esc)` : `${t("Fullscreen")} (F / F11)`}
                aria-label={isFs ? t("Exit fullscreen") : t("Fullscreen")}
              >
                {isFs ? <Minimize className="h-[18px] w-[18px]" /> : <Maximize className="h-[18px] w-[18px]" />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
