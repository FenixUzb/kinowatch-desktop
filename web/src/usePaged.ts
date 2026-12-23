import { useEffect, useRef, useState } from "react";
import { isNavigationAbort } from "./api";
import { FEED_SWR_MS, readCachedFeed, writeCachedFeed } from "./lib/ramCache";

// Every catalog-shaped list in the app — the catalog grid, collections, watch
// history, a bookmark folder — loads the same way: fetch page 1 when the source
// changes, append the next page when the user scrolls near the bottom, and tell
// the caller whether the *first* load failed (error panel) or a later append did
// (a toast, since results are already on screen). usePaged owns that loop once so
// the pages stay about layout.

/** A page of results, as every list endpoint returns it. */
export interface PagedResult<T> {
  items: T[];
  /** Page the server actually served; defaults to the one we asked for. */
  page?: number;
  hasMore: boolean;
}

export interface Paged<T> {
  items: T[];
  loading: boolean;
  /** Last request failed. Only meaningful for a first load — see above. */
  error: boolean;
  hasMore: boolean;
  /** Attach to an empty element after the list to drive infinite scroll. */
  sentinelRef: React.RefObject<HTMLDivElement | null>;
  /** Append the next page. What the sentinel calls; safe to call by hand. */
  loadMore: () => void;
  /** Re-fetch from page 1 (the retry button). */
  reload: () => void;
}

export function usePaged<T>({
  enabled,
  sourceKey,
  cacheKey,
  load,
  onAppendError,
}: {
  /** False parks the list empty — e.g. logged out, or another mode is showing. */
  enabled: boolean;
  /** Any change resets to page 1. Encode every input `load` closes over. */
  sourceKey: string;
  /** Optional RAM-cache namespace for instant 0 ms tab switches (SWR). */
  cacheKey?: string;
  load: (page: number) => Promise<PagedResult<T>>;
  onAppendError?: (message: string) => void;
}): Paged<T> {
  const fullCacheKey = cacheKey ? `${cacheKey}:${sourceKey}` : "";
  const initialHit = enabled && fullCacheKey ? readCachedFeed<T>(fullCacheKey) : null;

  const [items, setItems] = useState<T[]>(() => initialHit?.items ?? []);
  const [hasMore, setHasMore] = useState(() => initialHit?.hasMore ?? false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const pageRef = useRef(initialHit?.page ?? 1);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;

  // Sequence number of the newest request. Switching source (or scrolling on)
  // while a fetch is in flight would otherwise let the stale response land on
  // top of the fresh list; anything but the newest seq is dropped.
  const seqRef = useRef(0);

  // Rebuilt every render so it always closes over the current props; callers
  // reach it only through refs, so no dependency arrays to keep in sync.
  const loadRef = useRef<(reset: boolean, background?: boolean) => void>(() => {});
  loadRef.current = async (reset: boolean, background = false) => {
    const next = reset ? 1 : pageRef.current + 1;
    const seq = ++seqRef.current;
    if (!background) setLoading(true);
    if (reset) setError(false);
    try {
      const r = await load(next);
      if (seq !== seqRef.current) return;
      const merged = reset ? r.items : [...itemsRef.current, ...r.items];
      const nextPage = r.page || next;
      setItems(merged);
      setHasMore(r.hasMore);
      pageRef.current = nextPage;
      if (fullCacheKey) {
        writeCachedFeed(fullCacheKey, {
          items: merged,
          hasMore: r.hasMore,
          page: nextPage,
          scrollY: typeof window !== "undefined" ? window.scrollY : 0,
          at: Date.now(),
        });
      }
    } catch (e: any) {
      if (seq !== seqRef.current) return;
      // Leaving the page cancels its in-flight loads. That is not a failed load:
      // flipping to the error panel would flash a retry prompt on the way out.
      if (isNavigationAbort(e)) return;
      if (!background) setError(true);
      // A failed first load is rendered as a panel by the caller; a failed
      // append keeps what's on screen, so it only earns a toast.
      if (!reset && !background) onAppendError?.(e?.message || "");
    } finally {
      if (seq === seqRef.current && !background) setLoading(false);
    }
  };

  const moreRef = useRef<(manual?: boolean) => void>(() => {});
  moreRef.current = (manual = false) => {
    // A failed append parks auto-paging: the sentinel is usually still in view
    // after a failure, and re-firing on every loading flip turned one
    // unreachable upstream into an unbounded request loop with an error toast
    // per iteration. A deliberate loadMore (retry) or a source change resumes.
    if (error && !manual) return;
    if (hasMore && !loading) {
      if (error) setError(false);
      loadRef.current(false);
    }
  };

  // Reset + load whenever the data source changes. When a RAM-cached snapshot
  // exists for this tab+source, paint it at 0 ms (no skeleton) and silently
  // revalidate in the background if stale.
  useEffect(() => {
    seqRef.current++;
    setError(false);
    if (!enabled) {
      pageRef.current = 1;
      setItems([]);
      setHasMore(false);
      return;
    }
    const hit = fullCacheKey ? readCachedFeed<T>(fullCacheKey) : null;
    if (hit && hit.items.length > 0) {
      setItems(hit.items);
      setHasMore(hit.hasMore);
      pageRef.current = hit.page;
      setLoading(false);
      if (hit.scrollY > 0 && typeof window !== "undefined") {
        window.requestAnimationFrame(() => window.scrollTo(0, hit.scrollY));
      }
      // Background refresh only when stale and still on page 1 so we never jump
      // a deeply scrolled list out from under the user.
      if (hit.page === 1 && Date.now() - hit.at > FEED_SWR_MS) {
        loadRef.current(true, true);
      }
      return;
    }
    pageRef.current = 1;
    setItems([]);
    setHasMore(false);
    loadRef.current(true);
  }, [enabled, sourceKey, fullCacheKey]);

  // Persist current scroll position into RAM when leaving the tab or source.
  useEffect(() => {
    if (!enabled || !fullCacheKey) return;
    return () => {
      if (itemsRef.current.length > 0) {
        const prev = readCachedFeed<T>(fullCacheKey);
        writeCachedFeed(fullCacheKey, {
          items: itemsRef.current,
          hasMore: hasMoreRef.current,
          page: pageRef.current,
          scrollY: typeof window !== "undefined" ? window.scrollY : 0,
          at: prev?.at ?? Date.now(),
        });
      }
    };
  }, [enabled, fullCacheKey]);

  // Infinite scroll. An IntersectionObserver only fires on an off→on-screen
  // transition, and a short page (wide collection cards, a folder with four
  // titles) can leave the sentinel permanently in view — it would never re-fire
  // and paging would stall. Re-observing after every append re-checks the
  // current intersection, so paging continues until the sentinel scrolls off.
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const ob = new IntersectionObserver((es) => es[0]?.isIntersecting && moreRef.current(), {
      rootMargin: "400px",
    });
    ob.observe(el);
    return () => ob.disconnect();
  }, [hasMore, loading, items.length]);

  return {
    items,
    loading,
    error,
    hasMore,
    sentinelRef,
    loadMore: () => moreRef.current(true),
    reload: () => loadRef.current(true),
  };
}
