import { api, type DeviceInfoSnapshot, type SpeedtestResult } from "../api";
import { readPrefs, writePrefs, type Prefs } from "./prefs";

type Location = DeviceInfoSnapshot["locations"][number];

export const SPEED_LOCS = [
  { code: "ams", label: "Амстердам (NL)", match: ["nl", "ams", "нидер", "амст", "golland", "nether"] },
  { code: "fra", label: "Франкфурт (DE)", match: ["de", "fra", "герм", "франк", "germany"] },
  { code: "msk", label: "Москва (RU)", match: ["ru", "msk", "росс", "моск", "russia"] },
  { code: "usa", label: "США (US)", match: ["us", "usa", "сша", "амер", "united states"] },
];

export function matchSpeedCodeForLocation(loc: Location): string {
  const hay = `${loc.location || ""} ${loc.label || ""}`.toLowerCase();
  return SPEED_LOCS.find((def) => def.match.some((tok) => hay.includes(tok)))?.code || "";
}

export interface FastestServer {
  /** Server now set for the account's device; absent when none could be matched. */
  primary?: Location;
  backup?: Location;
  /** Name and speed of the fastest probe, "" when none answered. */
  fastest: string;
  mbps: number;
}

// pickFastestServer measures every location, then makes the fastest one the
// device's server and names the next as its backup. Aborting changes nothing;
// after timeLimitMs it decides by the locations measured so far.
export async function pickFastestServer(opts: {
  signedIn: boolean;
  onResult?: (code: string, res: SpeedtestResult, done: number) => void;
  signal?: AbortSignal;
  timeLimitMs?: number;
}): Promise<FastestServer> {
  const none: FastestServer = { fastest: "", mbps: 0 };
  const until = Date.now() + (opts.timeLimitMs ?? Infinity);
  const measured: { code: string; label: string; mbps: number; ping: number }[] = [];
  for (const [i, loc] of SPEED_LOCS.entries()) {
    if (Date.now() >= until) break;
    // One location failing to answer must not spoil the others.
    const res = await api
      .speedtestProbe(loc.code)
      .catch((e): SpeedtestResult => ({ loc: loc.code, ok: false, error: String(e?.message || e) }) as SpeedtestResult);
    if (opts.signal?.aborted) return none;
    opts.onResult?.(loc.code, res, i + 1);
    if (res.ok && (res.mbps || 0) > 0) {
      measured.push({ code: loc.code, label: loc.label, mbps: res.mbps || 0, ping: res.ttfbMs || 9999 });
    }
  }
  if (!measured.length) return none;
  measured.sort((a, b) => (Math.abs(b.mbps - a.mbps) > 3 ? b.mbps - a.mbps : a.ping - b.ping));
  const out: FastestServer = { fastest: measured[0].label, mbps: measured[0].mbps };
  if (!opts.signedIn) return out;

  const locations = (await api.deviceInfo()).locations || [];
  if (opts.signal?.aborted) return none;
  const ranked = measured.flatMap((m) => {
    const loc = locations.find((l) => matchSpeedCodeForLocation(l) === m.code);
    return loc ? [{ loc, mbps: m.mbps }] : [];
  });
  if (!ranked.length) return out;
  const primary = ranked[0].loc;
  if (!primary.selected) await api.setDeviceServer(primary.id);
  return {
    fastest: primary.label,
    mbps: ranked[0].mbps,
    primary,
    backup: ranked[1]?.loc || locations.find((l) => l.id !== primary.id),
  };
}

export function serverPrefs(s: FastestServer): Partial<Prefs> {
  return {
    cdnPrimaryId: s.primary?.id || "",
    cdnPrimaryLabel: s.primary?.label || "",
    cdnBackupId: s.backup?.id || "",
    cdnBackupLabel: s.backup?.label || "",
  };
}

// loadsNetwork tells whether a job downloads now or is about to; a paused one
// may sit in the queue for days and must not hold up the test.
export const loadsNetwork = (status: string) => ["queued", "resolving", "running"].includes(status);

// dailyTestDue: once per calendar day, on this computer only (a phone on Wi-Fi
// would measure its own link), and never while downloads share the connection.
export function dailyTestDue(o: { signedIn: boolean; downloading: boolean; host?: string }): boolean {
  const p = readPrefs();
  const local = ["127.0.0.1", "localhost"].includes(o.host ?? window.location.hostname);
  return p.speedtestDaily && p.speedtestDay !== today() && o.signedIn && !o.downloading && local;
}

// runDailyTest reports progress from 0 to 1. The day is marked first, so a
// network where nothing answers does not hold up every start.
export async function runDailyTest(signal: AbortSignal, onProgress: (share: number) => void): Promise<FastestServer> {
  writePrefs({ speedtestDay: today() });
  const out = await pickFastestServer({
    signedIn: true,
    signal,
    timeLimitMs: 15_000,
    onResult: (_code, _res, done) => onProgress(done / SPEED_LOCS.length),
  });
  if (out.primary && !signal.aborted) writePrefs(serverPrefs(out));
  return out;
}

function today(): string {
  return new Date().toDateString();
}
