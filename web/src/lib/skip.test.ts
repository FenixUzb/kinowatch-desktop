import { describe, expect, it } from "vitest";
import { skipIntroMode, type SkipIntroState } from "./skip";

const base: SkipIntroState = {
  current: 4,
  duration: 1420,
  isSeries: true,
  lookupDone: true,
  intro: null,
  skippedByGuess: false,
};
const intro = { start: 240, end: 330, source: "db" };

describe("skipIntroMode", () => {
  it("offers a known intro only while it plays", () => {
    expect(skipIntroMode({ ...base, intro })).toBeNull();
    expect(skipIntroMode({ ...base, intro, current: 240 })).toBe("database");
    expect(skipIntroMode({ ...base, intro, current: 329.5 })).toBeNull();
    expect(skipIntroMode({ ...base, intro, current: 250, skippedByGuess: true })).toBe("database");
  });

  it("guesses only once the database has nothing", () => {
    expect(skipIntroMode({ ...base, lookupDone: false })).toBeNull();
    expect(skipIntroMode(base)).toBe("guess");
    expect(skipIntroMode({ ...base, current: 361 })).toBeNull();
    expect(skipIntroMode({ ...base, skippedByGuess: true })).toBeNull();
    expect(skipIntroMode({ ...base, isSeries: false })).toBeNull();
    expect(skipIntroMode({ ...base, duration: 200 })).toBeNull();
  });
});
