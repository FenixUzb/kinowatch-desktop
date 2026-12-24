import type { SkipSegment } from "../api";

export const FALLBACK_INTRO_WINDOW = 360;

export interface SkipIntroState {
  current: number;
  duration: number;
  isSeries: boolean;
  // The skip database has answered for this episode (or cannot be asked).
  lookupDone: boolean;
  intro: SkipSegment | null;
  skippedByGuess: boolean;
}

// What the "skip intro" control should do right now: jump to the end of the
// intro the database knows, jump a fixed number of seconds because nothing is
// known about this episode, or not be offered at all.
export function skipIntroMode(s: SkipIntroState): "database" | "guess" | null {
  if (s.intro) {
    return s.current >= s.intro.start && s.current < s.intro.end - 1 ? "database" : null;
  }
  if (!s.lookupDone || !s.isSeries || s.skippedByGuess) return null;
  return s.duration > 300 && s.current <= FALLBACK_INTRO_WINDOW ? "guess" : null;
}
