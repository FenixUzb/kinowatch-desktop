import { afterEach, describe, expect, it, vi } from "vitest";
import { Anime4K, tooSlow } from "./anime4k";

afterEach(() => vi.unstubAllGlobals());

describe("anime4k", () => {
  it("forgives a hiccup but not a card that lags all the time", () => {
    expect(tooSlow(5, 67)).toBe(false);
    expect(tooSlow(20, 52)).toBe(true);
  });

  it("leaves the work to the simple filter where there is no WebGPU", async () => {
    const video = Object.assign(document.createElement("video"), { requestVideoFrameCallback: () => 1 });
    const canvas = document.createElement("canvas");
    const fail = vi.fn();
    vi.stubGlobal("navigator", {});
    expect(await Anime4K.start(video, canvas, fail, () => false)).toBeNull();
    vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => null } });
    expect(await Anime4K.start(video, canvas, fail, () => false)).toBeNull();
    expect(fail).not.toHaveBeenCalled();
  });
});
