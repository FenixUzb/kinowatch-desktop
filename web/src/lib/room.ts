import { useSyncExternalStore } from "react";
import { uid } from "./uid";

// Watching together (internal/gui/room.go). This keeps the connection to the
// room and what it plays; the player asks where it should be and tells what the
// viewer did.

export interface RoomNow {
  id: string;
  season: number;
  episode: number;
  title: string;
  type: string;
  paused: boolean;
  position: number;
  rate: number;
}

export interface RoomState extends RoomNow {
  rev: number;
  openRev: number;
  by: string;
  members: string[];
}

export interface RoomSnapshot {
  joined: boolean;
  host: string; // "" = this server, otherwise a paired device
  hostName: string;
  online: boolean;
  error: string;
  state: RoomState | null;
}

export interface OpenPlayer {
  id: string;
  season: number;
  episode: number;
  change?: (season: number, episode: number) => void;
  close: () => void;
}

const OUT: RoomSnapshot = { joined: false, host: "", hostName: "", online: false, error: "", state: null };

export const SAME_SECOND = 1.2;

export class RoomClient {
  private snap = OUT;
  private at = 0; // when state.position was true
  private abort: AbortController | null = null;
  private sending = false;
  private queued: RoomNow | null = null;
  private readonly listeners = new Set<() => void>();
  readonly member = uid();
  player: OpenPlayer | null = null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get = () => this.snap;

  private set(patch: Partial<RoomSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  private url(extra: Record<string, string> = {}) {
    const q = new URLSearchParams({ member: this.member, name: deviceLabel(), ...extra });
    if (this.snap.host) q.set("host", this.snap.host);
    return `/api/room?${q}`;
  }

  join(host: string, hostName: string) {
    this.leave();
    this.abort = new AbortController();
    this.set({ joined: true, host, hostName, online: true, error: "" });
    void this.listen(this.abort.signal);
  }

  leave() {
    if (!this.snap.joined) return;
    this.abort?.abort();
    this.abort = null;
    this.sending = false;
    this.queued = null;
    void fetch(this.url(), { method: "DELETE", keepalive: true }).catch(() => {});
    this.snap = OUT;
    this.set({});
  }

  private async listen(signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        const since = String(this.snap.state?.rev ?? -1);
        const res = await fetch(this.url({ since, wait: "20" }), { signal });
        const body = await res.json();
        if (signal.aborted) return;
        if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
        this.take(body);
      } catch (e: any) {
        if (signal.aborted) return;
        this.set({ online: false, error: e instanceof TypeError ? "Нет связи" : e?.message || "Нет связи" });
        await new Promise((r) => window.setTimeout(r, 3000));
      }
    }
  }

  private take(next: RoomState) {
    const cur = this.snap.state;
    if (this.sending && next.by === this.member) return; // older than what was just done here
    if (cur && next.rev < cur.rev) {
      // An answer overtaken by a newer one — unless the server has restarted.
      if (next.rev > 0) return;
    }
    this.at = performance.now();
    this.set({ online: true, error: "", state: next });
  }

  // where the room is right now
  position(): number {
    const s = this.snap.state;
    if (!s) return 0;
    return s.paused ? s.position : s.position + ((performance.now() - this.at) / 1000) * (s.rate || 1);
  }

  plays(id: string, season = 0, episode = 0): boolean {
    const s = this.snap.state;
    return this.snap.joined && !!s && s.id === id && s.season === season && s.episode === episode;
  }

  // tell the room what the viewer did, unless that is what it already does
  report(now: RoomNow) {
    if (!this.snap.joined) return;
    const s = this.snap.state;
    if (
      s && this.plays(now.id, now.season, now.episode) && s.paused === now.paused && Math.abs(s.rate - now.rate) < 0.01 &&
      Math.abs(this.position() - now.position) < SAME_SECOND
    ) {
      return;
    }
    // Known at once here, so that the next event is not reported again.
    this.at = performance.now();
    this.set({ state: { rev: s?.rev ?? 0, openRev: s?.openRev ?? 0, members: s?.members ?? [], ...now, by: this.member } });
    this.queued = now;
    if (!this.sending) void this.send(this.abort!.signal);
  }

  // One at a time and in order; of several quick actions only the last matters.
  private async send(signal: AbortSignal) {
    this.sending = true;
    let answer: RoomState | null = null;
    while (this.queued && !signal.aborted) {
      const body = JSON.stringify(this.queued);
      this.queued = null;
      try {
        const res = await fetch(this.url(), { method: "POST", signal, headers: { "Content-Type": "application/json" }, body });
        answer = res.ok ? await res.json() : null;
      } catch {
        answer = null;
      }
    }
    if (signal.aborted) return;
    this.sending = false;
    if (answer) this.take(answer);
  }
}

function deviceLabel(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /iphone|android.*mobile/i.test(ua) ? "Телефон" : /ipad|android/i.test(ua) ? "Планшет" : "Компьютер";
}

export const room = new RoomClient();

export function useRoom(): RoomSnapshot {
  return useSyncExternalStore(room.subscribe, room.get);
}
