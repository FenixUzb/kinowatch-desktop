import { useCallback, useEffect, useRef, type RefObject } from "react";
import { room, useRoom, type RoomSnapshot } from "./room";

const CHECK_MS = 1000;
const JUMP_EVERY_MS = 10_000; // a slow connection must not turn into endless jumps

interface Options {
  enabled: boolean;
  video: RefObject<HTMLVideoElement | null>;
  // the episode that is really loaded, null while another one opens
  loaded: RefObject<{ id: string; season?: number; episode?: number } | null>;
  id: string;
  season?: number;
  episode?: number;
  title: string;
  type?: string;
  rate: number;
  setRate: (rate: number) => void;
  holding: boolean; // the temporary 2x
  change?: (season: number, episode: number) => void;
  close: () => void;
}

// useRoomPlayer keeps this player at the room's second and tells the room what
// the viewer does here. start() begins playback the room's way; false = there is
// no room.
export function useRoomPlayer(o: Options): { snap: RoomSnapshot; start: (resumeAt: number) => boolean } {
  const snap = useRoom();
  const ref = useRef(o);
  ref.current = o;
  const on = o.enabled && snap.joined;
  const lastJump = useRef(0);

  const isLoaded = () => {
    const { loaded, id, season, episode } = ref.current;
    const k = loaded.current;
    return !!k && k.id === id && k.season === season && k.episode === episode;
  };

  const tell = useCallback(() => {
    const { video, id, season, episode, title, type, rate, enabled } = ref.current;
    const v = video.current;
    if (!v || !enabled || v.ended || !isLoaded()) return;
    room.report({ id, season: season || 0, episode: episode || 0, title, type: type || "", paused: v.paused, position: v.currentTime, rate });
  }, []);

  const follow = useCallback((now: boolean) => {
    const { video, id, season, episode, rate, setRate, holding } = ref.current;
    const v = video.current;
    const s = room.get().state;
    if (!v || !s || !isLoaded() || v.ended || !room.plays(id, season || 0, episode || 0)) return;
    if (s.rate !== rate) setRate(s.rate);
    const drift = room.position() - v.currentTime;
    if (s.paused) {
      if (!v.paused) v.pause();
      if (Math.abs(drift) > 0.4) v.currentTime = room.position();
      return;
    }
    if (v.paused) void v.play().catch(() => {});
    if (holding) return;
    if (Math.abs(drift) > 1.5) {
      if (!now && Date.now() - lastJump.current < JUMP_EVERY_MS) return;
      lastJump.current = Date.now();
      v.currentTime = room.position();
    }
    // A small difference is caught up without a visible jump.
    v.playbackRate = s.rate * (Math.abs(drift) > 1.5 || Math.abs(drift) < 0.2 ? 1 : drift > 0 ? 1.05 : 0.95);
  }, []);

  const start = useCallback((resumeAt: number) => {
    if (!ref.current.enabled || !room.get().joined) return false;
    const { id, season, episode, video, title, type, rate } = ref.current;
    if (room.plays(id, season || 0, episode || 0)) follow(true);
    else {
      room.report({ id, season: season || 0, episode: episode || 0, title, type: type || "", paused: false, position: resumeAt, rate });
      if (video.current && resumeAt > 0) video.current.currentTime = resumeAt;
      void video.current?.play().catch(() => {});
    }
    return true;
  }, [follow]);

  // What RoomHost needs to switch this player to another episode or title.
  useEffect(() => {
    if (!o.enabled) return;
    const player = {
      id: o.id,
      season: o.season || 0,
      episode: o.episode || 0,
      change: (s: number, e: number) => ref.current.change?.(s, e),
      close: () => ref.current.close(),
    };
    room.player = player;
    return () => {
      if (room.player === player) room.player = null;
    };
  }, [o.enabled, o.id, o.season, o.episode]);

  useEffect(() => {
    const v = o.video.current;
    if (!on || !v) return;
    // "seeking", not "seeked": by the end of a slow seek the others are ahead,
    // and reporting then would pull them back.
    const events = ["play", "pause", "seeking"];
    events.forEach((e) => v.addEventListener(e, tell));
    const timer = window.setInterval(() => follow(false), CHECK_MS);
    return () => {
      events.forEach((e) => v.removeEventListener(e, tell));
      window.clearInterval(timer);
      v.playbackRate = ref.current.rate;
    };
  }, [on, o.video, tell, follow]);

  const { state } = snap;
  useEffect(() => {
    if (!on || !state) return;
    if (!state.id) tell(); // the room has just been opened from this player
    else if (state.by !== room.member) follow(true);
  }, [on, state, tell, follow]);

  useEffect(() => {
    if (on && !o.holding) tell();
  }, [on, o.rate, o.holding, tell]);

  return { snap, start };
}
