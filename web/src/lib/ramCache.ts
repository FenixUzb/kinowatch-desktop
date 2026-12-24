import { api, type DiscoverDetail, type StreamInfo } from "../api";

// Frontend in-RAM caches (never written to disk):
// - itemCache: title details prefetched on poster hover or revisited within 2 min
// - streamCache: next-episode stream manifest prefetched ~28s before credits
// - feedCache: tab lists + scroll position for instant 0 ms tab switching (SWR)

const ITEM_TTL_MS = 5 * 60_000;
const ITEM_MAX = 120;

const STREAM_TTL_MS = 60_000;
const STREAM_MAX = 12;

const FEED_TTL_MS = 10 * 60_000;
export const FEED_SWR_MS = 45_000;
const FEED_MAX = 48;

interface Timed<T> {
  value: T;
  at: number;
}

const itemCache = new Map<string, Timed<DiscoverDetail>>();
const itemInFlight = new Map<string, Promise<DiscoverDetail>>();

const streamCache = new Map<string, Timed<StreamInfo>>();
const streamInFlight = new Map<string, Promise<StreamInfo>>();

export interface CachedFeed<T = unknown> {
  items: T[];
  hasMore: boolean;
  page: number;
  scrollY: number;
  at: number;
}

const feedCache = new Map<string, CachedFeed>();

function trimLRU<V>(map: Map<string, V>, max: number) {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function streamKey(id: string, season?: number, episode?: number): string {
  return `${id}:${season ?? 0}:${episode ?? 0}`;
}

export function getCachedItem(id: string): Promise<DiscoverDetail> {
  const hit = itemCache.get(id);
  if (hit && Date.now() - hit.at < ITEM_TTL_MS) {
    // Bump LRU position.
    itemCache.delete(id);
    itemCache.set(id, hit);
    return Promise.resolve(hit.value);
  }
  const inflight = itemInFlight.get(id);
  if (inflight) return inflight;

  const p = api
    .discoverItem(id)
    .then((detail) => {
      itemCache.set(id, { value: detail, at: Date.now() });
      trimLRU(itemCache, ITEM_MAX);
      return detail;
    })
    .finally(() => {
      itemInFlight.delete(id);
    });
  itemInFlight.set(id, p);
  return p;
}

export function prefetchItem(id: string) {
  if (!id) return;
  const hit = itemCache.get(id);
  if (hit && Date.now() - hit.at < ITEM_TTL_MS) return;
  if (itemInFlight.has(id)) return;
  void getCachedItem(id).catch(() => {});
}

// Consumes a hover-prefetched item at 0 ms (avoiding even a localhost hop), or
// falls back to api.discoverItem (which is still RAM-cached in the Go backend).
export function consumePrefetchedOrFetchItem(id: string): Promise<DiscoverDetail> {
  const hit = itemCache.get(id);
  if (hit) {
    itemCache.delete(id);
    if (Date.now() - hit.at < ITEM_TTL_MS) {
      return Promise.resolve(hit.value);
    }
  }
  const inflight = itemInFlight.get(id);
  if (inflight) {
    return inflight.then((res) => {
      itemCache.delete(id);
      return res;
    });
  }
  return api.discoverItem(id);
}

export function invalidateItemCache(id?: string) {
  if (id) {
    itemCache.delete(id);
  } else {
    itemCache.clear();
  }
}

export function consumeOrFetchStream(
  id: string,
  season?: number,
  episode?: number,
): Promise<StreamInfo> {
  const key = streamKey(id, season, episode);
  const hit = streamCache.get(key);
  if (hit) {
    streamCache.delete(key); // consume once so resumeTime stays fresh on later opens
    if (Date.now() - hit.at < STREAM_TTL_MS) {
      return Promise.resolve(hit.value);
    }
  }
  const inflight = streamInFlight.get(key);
  if (inflight) {
    return inflight.then((res) => {
      streamCache.delete(key);
      return res;
    });
  }
  return api.stream(id, season, episode);
}

export function prefetchStream(id: string, season?: number, episode?: number) {
  if (!id) return;
  const key = streamKey(id, season, episode);
  const hit = streamCache.get(key);
  if (hit && Date.now() - hit.at < STREAM_TTL_MS) return;
  if (streamInFlight.has(key)) return;
  const p = api
    .stream(id, season, episode)
    .then((info) => {
      streamCache.set(key, { value: info, at: Date.now() });
      trimLRU(streamCache, STREAM_MAX);
      return info;
    })
    .finally(() => {
      streamInFlight.delete(key);
    });
  streamInFlight.set(key, p);
  void p.catch(() => {});
}

// With a season or episode given, only that stream is dropped: the next
// episode's prefetched one stays.
export function invalidateStreamCache(id?: string, season?: number, episode?: number) {
  if (!id) {
    streamCache.clear();
    return;
  }
  if (season != null || episode != null) {
    streamCache.delete(streamKey(id, season, episode));
    return;
  }
  const prefix = `${id}:`;
  for (const k of streamCache.keys()) {
    if (k.startsWith(prefix)) streamCache.delete(k);
  }
}

export function readCachedFeed<T>(key: string): CachedFeed<T> | null {
  const hit = feedCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > FEED_TTL_MS) {
    feedCache.delete(key);
    return null;
  }
  feedCache.delete(key);
  feedCache.set(key, hit);
  return hit as CachedFeed<T>;
}

export function writeCachedFeed<T>(key: string, entry: CachedFeed<T>) {
  feedCache.set(key, entry);
  trimLRU(feedCache, FEED_MAX);
}

export function invalidateFeedCache(prefix?: string) {
  if (!prefix) {
    feedCache.clear();
    return;
  }
  for (const k of feedCache.keys()) {
    if (k.startsWith(prefix)) feedCache.delete(k);
  }
}

export function clearAllRAMCaches() {
  itemCache.clear();
  itemInFlight.clear();
  streamCache.clear();
  streamInFlight.clear();
  feedCache.clear();
}
