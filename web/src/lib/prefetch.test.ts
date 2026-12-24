import { describe, expect, it } from "vitest";
import { wantsPrefetch, type PrefetchDecision } from "./prefetch";

const base: PrefetchDecision = { mode: "auto", forced: null, playedSec: 90, estimateBytes: 3e9, limitBytes: 6e9 };

describe("wantsPrefetch", () => {
  it("in auto waits a minute and only takes what fits", () => {
    expect(wantsPrefetch(base)).toBe(true);
    expect(wantsPrefetch({ ...base, playedSec: 30 })).toBe(false);
    expect(wantsPrefetch({ ...base, estimateBytes: 17e9 })).toBe(false);
    expect(wantsPrefetch({ ...base, limitBytes: 0 })).toBe(true);
  });

  it("follows the mode and the per-episode switch", () => {
    expect(wantsPrefetch({ ...base, mode: "always", playedSec: 0, estimateBytes: 17e9 })).toBe(true);
    expect(wantsPrefetch({ ...base, mode: "off" })).toBe(false);
    expect(wantsPrefetch({ ...base, mode: "off", forced: true })).toBe(true);
    expect(wantsPrefetch({ ...base, mode: "always", forced: false })).toBe(false);
  });
});
