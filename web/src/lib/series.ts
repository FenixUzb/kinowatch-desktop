import type { SeriesItem } from "../api";

/** The next part of the series that can be watched, in the order of release. */
export function nextPart(items: SeriesItem[]): SeriesItem | null {
  const at = items.findIndex((it) => it.current);
  return at < 0 ? null : items.slice(at + 1).find((it) => !it.missing) || null;
}
