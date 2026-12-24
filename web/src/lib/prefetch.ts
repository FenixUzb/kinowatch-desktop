import type { PrefetchMode } from "./prefs";

// Auto waits this long, so that flipping through episodes downloads nothing.
export const PREFETCH_AFTER_SEC = 60;

export interface PrefetchDecision {
  mode: PrefetchMode;
  forced: boolean | null; // the switch in the player's menu, for this episode
  playedSec: number;
  estimateBytes: number; // size of the whole episode, 0 when unknown
  limitBytes: number; // RAM set aside for it, 0 when unknown
}

export function wantsPrefetch(d: PrefetchDecision): boolean {
  if (d.forced !== null) return d.forced;
  if (d.mode !== "auto") return d.mode === "always";
  if (d.playedSec < PREFETCH_AFTER_SEC) return false;
  return !d.limitBytes || d.estimateBytes <= d.limitBytes;
}
