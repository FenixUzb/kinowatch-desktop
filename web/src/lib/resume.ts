import type { DiscoverSeason } from "../api";

export interface EpisodeRef {
  season: number;
  episode: number;
}

// episodeToContinue picks the episode a series should open at: the furthest one
// the account has started, or the one after it when it was watched to the end.
// Specials (season 0) only count when there is nothing else.
export function episodeToContinue(seasons: DiscoverSeason[] | undefined): EpisodeRef | null {
  const all = (seasons || []).flatMap((s) => s.episodes);
  const regular = all.filter((e) => e.season > 0);
  const list = regular.length ? regular : all;
  if (!list.length) return null;
  let last = -1;
  list.forEach((e, i) => {
    if (e.watched || (e.watchedTime || 0) > 0) last = i;
  });
  if (last < 0) return ref(list[0]);
  if (!list[last].watched) return ref(list[last]);
  // Finished the newest episode: replay it rather than start the series over.
  return ref(list[last + 1] || list[last]);
}

function ref(e: EpisodeRef): EpisodeRef {
  return { season: e.season, episode: e.episode };
}
