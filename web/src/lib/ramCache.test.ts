import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAllRAMCaches,
  consumeOrFetchStream,
  getCachedItem,
  invalidateItemCache,
  prefetchItem,
  prefetchStream,
  readCachedFeed,
  writeCachedFeed,
} from "./ramCache";

const mocks = vi.hoisted(() => ({
  discoverItem: vi.fn(),
  stream: vi.fn(),
}));

vi.mock("../api", () => ({
  api: {
    discoverItem: mocks.discoverItem,
    stream: mocks.stream,
  },
}));

beforeEach(() => {
  clearAllRAMCaches();
  mocks.discoverItem.mockReset();
  mocks.stream.mockReset();
});

describe("ramCache", () => {
  it("deduplicates hover prefetch and serves item detail from RAM on click", async () => {
    mocks.discoverItem.mockResolvedValue({ id: "42", title: "Bebop" });
    prefetchItem("42");
    const first = await getCachedItem("42");
    const second = await getCachedItem("42");
    expect(first.title).toBe("Bebop");
    expect(second.title).toBe("Bebop");
    expect(mocks.discoverItem).toHaveBeenCalledTimes(1);

    invalidateItemCache("42");
    await getCachedItem("42");
    expect(mocks.discoverItem).toHaveBeenCalledTimes(2);
  });

  it("prefetches next episode stream and consumes it once without extra fetch", async () => {
    mocks.stream.mockResolvedValue({ playUrl: "/ep2.m3u8", manifestUrl: "m", title: "Ep 2" });
    prefetchStream("77", 1, 2);
    const info = await consumeOrFetchStream("77", 1, 2);
    expect(info.playUrl).toBe("/ep2.m3u8");
    expect(mocks.stream).toHaveBeenCalledTimes(1);

    // Consumed once -> subsequent call fetches fresh resumeTime.
    await consumeOrFetchStream("77", 1, 2);
    expect(mocks.stream).toHaveBeenCalledTimes(2);
  });

  it("stores and restores tab feeds with scroll position", () => {
    writeCachedFeed("tops:fresh:all", {
      items: [{ id: "1" }],
      hasMore: true,
      page: 2,
      scrollY: 480,
      at: Date.now(),
    });
    const hit = readCachedFeed<{ id: string }>("tops:fresh:all");
    expect(hit?.items).toEqual([{ id: "1" }]);
    expect(hit?.scrollY).toBe(480);
  });
});
