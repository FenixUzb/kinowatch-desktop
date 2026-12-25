import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Info,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api, imgURL, isNavigationAbort, type DiscoverItem } from "../api";
import { useApp } from "../store";
import { useRoute, pushRoute, dismiss } from "../router";
import { extractPosterSwatch, applyPalette, applyPresetAccent } from "../lib/artworkColors";
import { filterContentItems, usePrefs, type HomeTabKey } from "../lib/prefs";
import { prefetchItem, readCachedFeed, writeCachedFeed } from "../lib/ramCache";
import { Ratings } from "../components/Ratings";
import { TitleDetail } from "../components/TitleDetail";
import { QuickPlayer } from "../components/QuickPlayer";
import { CatalogError } from "../components/catalog";
import { KinopubLogin } from "../components/KinopubLogin";

interface ShelfSpec {
  key: string;
  title: string;
  loader: () => Promise<DiscoverItem[]>;
  allowAnime?: boolean;
  allowCartoons?: boolean;
  isContinue?: boolean;
}

const HAS_KIND_SWITCH: Partial<Record<HomeTabKey, [string, string]>> = {
  tab_cartoons: ["Мультфильмы", "Мультсериалы"],
  tab_4k: ["Фильмы 4K", "Сериалы 4K"],
  tab_docs: ["Док. фильмы", "Док. сериалы"],
  tab_anime: ["Аниме-фильмы", "Аниме-сериалы"],
};

function buildShelves(tab: HomeTabKey, serialsMode: boolean, rowLimit: number): { hero: ShelfSpec; shelves: ShelfSpec[] } {
  const limit = (arr: DiscoverItem[]) => arr.slice(0, rowLimit);
  const itemsLoader = (q: Parameters<typeof api.discoverItems>[0]) => async () =>
    limit((await api.discoverItems({ ...q, page: 1 })).items || []);
  const topLoader = (kind: "hot" | "fresh" | "popular", type: string) => async () =>
    limit((await api.discoverTop(kind, type, 1)).items || []);

  // Only some series are in 4K, so one page rarely fills a shelf.
  const uhdSerials = (load: (page: number) => Promise<{ items: DiscoverItem[] }>) => async () => {
    const pages = await Promise.all([1, 2, 3].map(load));
    const seen = new Set<string>();
    return limit(
      pages
        .flatMap((p) => p.items || [])
        .filter((it) => (it.quality || 0) >= 2160 && !seen.has(it.id) && !!seen.add(it.id)),
    );
  };

  const continueMovies: ShelfSpec = {
    key: "continue_movies",
    title: "Продолжить просмотр",
    isContinue: true,
    allowAnime: true,
    allowCartoons: true,
    loader: async () => {
      const [wm, ws, hist] = await Promise.all([
        api.discoverWatching(false, "movies", 1).catch(() => ({ items: [] as DiscoverItem[] })),
        api.discoverWatching(true, "serials", 1).catch(() => ({ items: [] as DiscoverItem[] })),
        api.discoverHistory(1).catch(() => ({ items: [] as DiscoverItem[] })),
      ]);
      const seen = new Set<string>();
      const merged: DiscoverItem[] = [];
      for (const list of [hist.items || [], wm.items || [], ws.items || []]) {
        for (const it of list) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            merged.push(it);
          }
        }
      }
      return merged.slice(0, 14);
    },
  };

  if (tab === "tab_serials") {
    return {
      hero: { key: "hero_serials", title: "Сейчас в тренде", loader: topLoader("hot", "serial") },
      shelves: [
        continueMovies,
        { key: "fresh_serials", title: "Новые сериалы", loader: topLoader("fresh", "serial") },
        { key: "popular_serials", title: "Популярные сериалы", loader: topLoader("popular", "serial") },
        { key: "best_kw_serials", title: "Лучшие KINO.WATCH", loader: itemsLoader({ type: "serial", sort: "rating-" }) },
        { key: "best_kp_serials", title: "Лучшие по КиноПоиску", loader: itemsLoader({ type: "serial", kpFrom: 7.5, sort: "rating-" }) },
        { key: "best_imdb_serials", title: "Лучшие по IMDb", loader: itemsLoader({ type: "serial", imdbFrom: 7.5, sort: "rating-" }) },
      ],
    };
  }

  if (tab === "tab_cartoons") {
    const t = serialsMode ? "serial" : "movie";
    const lbl = serialsMode ? "мультсериалы" : "мультфильмы";
    return {
      hero: {
        key: `hero_cartoons_${t}`,
        title: "Сейчас в тренде",
        allowCartoons: true,
        loader: itemsLoader({ type: t, genre: "23", sort: "views-" }),
      },
      shelves: [
        { key: `fresh_cartoons_${t}`, title: `Новые ${lbl}`, allowCartoons: true, loader: itemsLoader({ type: t, genre: "23", sort: "created-" }) },
        { key: `popular_cartoons_${t}`, title: `Популярные ${lbl}`, allowCartoons: true, loader: itemsLoader({ type: t, genre: "23", sort: "views-" }) },
        { key: `best_cartoons_${t}`, title: `Лучшие ${lbl}`, allowCartoons: true, loader: itemsLoader({ type: t, genre: "23", sort: "rating-" }) },
      ],
    };
  }

  if (tab === "tab_anime") {
    const t = serialsMode ? "serial" : "movie";
    const lbl = serialsMode ? "аниме-сериалы" : "аниме-фильмы";
    return {
      hero: {
        key: `hero_anime_${t}`,
        title: "Сейчас в тренде",
        allowAnime: true,
        allowCartoons: true,
        loader: itemsLoader({ type: t, genre: "25", sort: "views-" }),
      },
      shelves: [
        { key: `fresh_anime_${t}`, title: `Новые ${lbl}`, allowAnime: true, allowCartoons: true, loader: itemsLoader({ type: t, genre: "25", sort: "created-" }) },
        { key: `best_anime_${t}`, title: `Лучшие ${lbl}`, allowAnime: true, allowCartoons: true, loader: itemsLoader({ type: t, genre: "25", sort: "rating-" }) },
      ],
    };
  }

  if (tab === "tab_4k") {
    // The catalog's "4k" type holds films only; series carry their resolution.
    if (serialsMode) {
      return {
        hero: { key: "hero_4k_serial", title: "4K в тренде", loader: uhdSerials((page) => api.discoverTop("hot", "serial", page)) },
        shelves: [
          { key: "fresh_4k_serial", title: "Новое в 4K", loader: uhdSerials((page) => api.discoverItems({ type: "serial", sort: "created-", page })) },
          { key: "popular_4k_serial", title: "Популярное в 4K", loader: uhdSerials((page) => api.discoverItems({ type: "serial", sort: "views-", page })) },
          { key: "best_4k_serial", title: "Лучшее в 4K", loader: uhdSerials((page) => api.discoverItems({ type: "serial", sort: "rating-", page })) },
        ],
      };
    }
    const t = "4k";
    return {
      hero: { key: `hero_4k_${t}`, title: "4K в тренде", loader: topLoader("hot", t) },
      shelves: [
        { key: `fresh_4k_${t}`, title: "Новое в 4K", loader: itemsLoader({ type: "4k", sort: "created-" }) },
        { key: `popular_4k_${t}`, title: "Популярное в 4K", loader: itemsLoader({ type: "4k", sort: "views-" }) },
        { key: `best_4k_${t}`, title: "Лучшее в 4K", loader: itemsLoader({ type: "4k", sort: "rating-" }) },
      ],
    };
  }

  if (tab === "tab_docs") {
    const t = serialsMode ? "docuserial" : "documovie";
    const lbl = serialsMode ? "документальные сериалы" : "документальные фильмы";
    return {
      hero: { key: `hero_docs_${t}`, title: "Сейчас в тренде", loader: topLoader("hot", t) },
      shelves: [
        { key: `fresh_docs_${t}`, title: `Новые ${lbl}`, loader: topLoader("fresh", t) },
        { key: `popular_docs_${t}`, title: `Популярные ${lbl}`, loader: topLoader("popular", t) },
        { key: `best_docs_${t}`, title: `Лучшие ${lbl}`, loader: itemsLoader({ type: t, sort: "rating-" }) },
      ],
    };
  }

  if (tab === "tab_shows") {
    return {
      hero: { key: "hero_shows", title: "Сейчас в тренде", loader: topLoader("hot", "tvshow") },
      shelves: [
        { key: "fresh_shows", title: "Новые ТВ шоу", loader: topLoader("fresh", "tvshow") },
        { key: "popular_shows", title: "Популярные ТВ шоу", loader: topLoader("popular", "tvshow") },
        { key: "best_shows", title: "Лучшие ТВ шоу", loader: itemsLoader({ type: "tvshow", sort: "rating-" }) },
      ],
    };
  }

  if (tab === "tab_concerts") {
    return {
      hero: { key: "hero_concerts", title: "Сейчас в тренде", loader: topLoader("hot", "concert") },
      shelves: [
        { key: "fresh_concerts", title: "Новые концерты", loader: topLoader("fresh", "concert") },
        { key: "popular_concerts", title: "Популярные концерты", loader: topLoader("popular", "concert") },
        { key: "best_concerts", title: "Лучшие концерты", loader: itemsLoader({ type: "concert", sort: "rating-" }) },
      ],
    };
  }

  // Default: tab_movies (Главная / Фильмы)
  return {
    hero: { key: "hero_movies", title: "Сейчас в тренде", loader: topLoader("hot", "movie") },
    shelves: [
      continueMovies,
      { key: "fresh_movies", title: "Новые фильмы", loader: topLoader("fresh", "movie") },
      { key: "popular_movies", title: "Популярные фильмы", loader: topLoader("popular", "movie") },
      { key: "movies_4k", title: "Фильмы 4K", loader: itemsLoader({ type: "4k", sort: "updated-" }) },
      { key: "best_kw_movies", title: "Лучшие KINO.WATCH", loader: itemsLoader({ type: "movie", sort: "rating-" }) },
      { key: "best_kp_movies", title: "Лучшие по КиноПоиску", loader: itemsLoader({ type: "movie", kpFrom: 7.5, sort: "rating-" }) },
      { key: "best_imdb_movies", title: "Лучшие по IMDb", loader: itemsLoader({ type: "movie", imdbFrom: 7.5, sort: "rating-" }) },
    ],
  };
}

export function HomePage({
  activeTab,
  onOpenSettings,
}: {
  activeTab: HomeTabKey;
  onOpenSettings: () => void;
}) {
  const { kpauth } = useApp();
  const route = useRoute();
  const [prefs] = usePrefs();
  const [serialsMode, setSerialsMode] = useState(false);

  const spec = useMemo(() => buildShelves(activeTab, serialsMode, prefs.homeRowItems), [activeTab, serialsMode, prefs.homeRowItems]);

  const [heroItems, setHeroItems] = useState<DiscoverItem[]>(() => {
    const cached = readCachedFeed<DiscoverItem>(`home:${spec.hero.key}`);
    return cached?.items || [];
  });
  const [heroIdx, setHeroIdx] = useState(0);
  const [shelfData, setShelfData] = useState<Record<string, DiscoverItem[]>>({});
  const [loadingHero, setLoadingHero] = useState(false);
  const [heroError, setHeroError] = useState(false);

  // Trailer preview state inside Hero
  const [trailerUrl, setTrailerUrl] = useState("");
  const [trailerMuted, setTrailerMuted] = useState(true);
  const [trailerLoading, setTrailerLoading] = useState(false);

  // Quick-play overlay directly from Hero or Continue Watching
  const [quickPlay, setQuickPlay] = useState<{ item: DiscoverItem; season?: number; episode?: number } | null>(null);

  const filteredHero = useMemo(
    () => filterContentItems(heroItems, prefs, { allowAnime: spec.hero.allowAnime, allowCartoons: spec.hero.allowCartoons }),
    [heroItems, prefs, spec.hero],
  );
  const activeHero = filteredHero[heroIdx] || filteredHero[0] || null;

  // Which tab the hero answers are for: a slow answer for a tab the user has
  // already left must not replace the current one.
  const heroKeyRef = useRef("");

  // Load Hero + all shelves with 0 ms RAM cache hydration
  const loadAll = useCallback(
    async (force = false) => {
      if (!kpauth.loggedIn) return;
      setHeroError(false);

      const hKey = `home:${spec.hero.key}`;
      const switched = heroKeyRef.current !== hKey;
      heroKeyRef.current = hKey;
      const isCurrent = () => heroKeyRef.current === hKey;
      const cachedH = force ? null : readCachedFeed<DiscoverItem>(hKey);
      if (cachedH?.items.length) {
        setHeroItems(cachedH.items);
        setLoadingHero(false);
      } else {
        if (switched) setHeroItems([]);
        setLoadingHero(true);
      }

      // Hydrate shelves from RAM immediately
      const initial: Record<string, DiscoverItem[]> = {};
      for (const sh of spec.shelves) {
        const c = force ? null : readCachedFeed<DiscoverItem>(`home:${sh.key}`);
        if (c?.items) initial[sh.key] = c.items;
      }
      if (Object.keys(initial).length) setShelfData((prev) => ({ ...prev, ...initial }));

      // Fetch hero
      spec.hero
        .loader()
        .then((items) => {
          writeCachedFeed(hKey, { items, hasMore: false, page: 1, scrollY: 0, at: Date.now() });
          if (!isCurrent()) return;
          setHeroItems(items);
          setHeroIdx(0);
        })
        .catch((e) => {
          if (isCurrent() && !isNavigationAbort(e) && !cachedH?.items.length) setHeroError(true);
        })
        .finally(() => {
          if (isCurrent()) setLoadingHero(false);
        });

      // Fetch shelves concurrently
      for (const sh of spec.shelves) {
        const sKey = `home:${sh.key}`;
        if (!force && !sh.isContinue && readCachedFeed<DiscoverItem>(sKey)?.items.length) continue;
        sh.loader()
          .then((items) => {
            setShelfData((prev) => ({ ...prev, [sh.key]: items }));
            writeCachedFeed(sKey, { items, hasMore: false, page: 1, scrollY: 0, at: Date.now() });
          })
          .catch(() => {
            /* keep quiet if individual shelf fails */
          });
      }
    },
    [kpauth.loggedIn, spec],
  );

  useEffect(() => {
    setHeroIdx(0);
    setTrailerUrl("");
    void loadAll(false);
  }, [loadAll]);

  // Adaptive ArtworkColors extraction from the active poster
  useEffect(() => {
    const poster = activeHero?.widePoster || activeHero?.poster;
    window.dispatchEvent(new CustomEvent("kw:ambient-poster", { detail: poster ? imgURL(poster) : "" }));
    if (prefs.accentColor !== "adaptive") {
      applyPresetAccent(prefs.accentColor);
      return;
    }
    if (!poster) return;
    let alive = true;
    void extractPosterSwatch(imgURL(poster)).then((swatch) => {
      if (alive) applyPalette(swatch.accent, swatch.ambient);
    });
    return () => {
      alive = false;
    };
  }, [activeHero?.id, activeHero?.poster, activeHero?.widePoster, prefs.accentColor]);

  // Optional automatic trailer playback in Hero (home_autotrailers)
  useEffect(() => {
    setTrailerUrl("");
    if (!prefs.homeAutoTrailers || !activeHero?.id) return;
    const id = activeHero.id;
    const timer = window.setTimeout(() => {
      api
        .discoverTrailer(id, activeHero.trailerId || "")
        .then((res) => {
          if (res.playUrl) {
            setTrailerUrl(res.playUrl);
          }
        })
        .catch(() => {});
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [activeHero?.id, activeHero?.trailerId, prefs.homeAutoTrailers]);

  const startManualTrailer = async () => {
    if (!activeHero) return;
    setTrailerLoading(true);
    try {
      const res = await api.discoverTrailer(activeHero.id, activeHero.trailerId || "");
      if (res.playUrl) {
        setTrailerUrl(res.playUrl);
        setTrailerMuted(false);
      }
    } catch {
      /* ignore */
    } finally {
      setTrailerLoading(false);
    }
  };

  const openDetail = (it: DiscoverItem) => {
    pushRoute({ page: "home", itemId: it.id });
  };

  if (!kpauth.loggedIn) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <KinopubLogin />
      </div>
    );
  }

  const switchLabels = HAS_KIND_SWITCH[activeTab];

  return (
    <div className="space-y-8 pb-12">
      {/* KindSwitch pill for Cartoons / 4K / Docs / Anime tabs */}
      {switchLabels && (
        <div className="flex items-center gap-2">
          <div className="kw-panel inline-flex rounded-full p-1">
            {switchLabels.map((lbl, idx) => {
              const active = (idx === 1) === serialsMode;
              return (
                <button
                  key={lbl}
                  type="button"
                  onClick={() => setSerialsMode(idx === 1)}
                  className={clsx(
                    "rounded-full px-4 py-1.5 text-sm font-medium transition-all",
                    active ? "kw-pill-active" : "text-slate-400 hover:text-slate-100",
                  )}
                >
                  {lbl}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Hero */}
      {heroError ? (
        <CatalogError onRetry={() => void loadAll(true)} onOpenSettings={onOpenSettings} />
      ) : (
        <section className="space-y-4">
          {prefs.homeCoversOpen && (
            <div className="relative overflow-hidden rounded-[24px] border border-white/12 bg-ink-900 shadow-card">
              <div className="relative h-[340px] w-full sm:h-[390px] lg:h-[430px] 2xl:h-[480px]">
                {activeHero ? (
                  <>
                    {/* Ambient backdrop image */}
                    <img
                      src={imgURL(activeHero.widePoster || activeHero.poster)}
                      alt={activeHero.title}
                      className="h-full w-full object-cover object-center opacity-65 transition-opacity duration-500"
                    />
                    {/* Optional inline trailer video */}
                    {trailerUrl && (
                      <video
                        key={trailerUrl}
                        src={trailerUrl}
                        autoPlay
                        muted={trailerMuted}
                        playsInline
                        loop
                        onError={() => setTrailerUrl("")}
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                    )}
                    {/* Cinema vignettes */}
                    <div className="absolute inset-0 bg-linear-to-r from-[#06080C] via-[#06080C]/75 to-transparent" />
                    <div className="absolute inset-0 bg-linear-to-t from-[#06080C] via-transparent to-[#06080C]/30" />

                    {/* Content overlay */}
                    <div className="absolute inset-0 flex items-end justify-between p-6 sm:p-8 lg:p-10">
                      <div className="max-w-2xl space-y-3">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-300">
                          <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 uppercase tracking-wider text-pure backdrop-blur-md">
                            {spec.hero.title}
                          </span>
                          {activeHero.year > 0 && <span className="kw-num">{activeHero.year}</span>}
                          {activeHero.quality && activeHero.quality >= 2160 && (
                            <span className="rounded-md border border-sky-400/35 bg-sky-500/20 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                              4K UHD
                            </span>
                          )}
                          {activeHero.genres?.slice(0, 3).map((g) => (
                            <span key={g} className="text-slate-400">
                              · {g}
                            </span>
                          ))}
                        </div>

                        <h1 className="text-2xl font-bold tracking-tight text-pure sm:text-4xl drop-shadow-sm">
                          {activeHero.title}
                        </h1>
                        {activeHero.originalTitle && (
                          <p className="text-sm text-slate-400">{activeHero.originalTitle}</p>
                        )}

                        <div className="flex items-center gap-3">
                          <Ratings item={activeHero} />
                        </div>

                        {activeHero.plot && (
                          <p className="line-clamp-2 max-w-xl text-sm leading-relaxed text-slate-300">
                            {activeHero.plot}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-2.5 pt-2">
                          <button
                            type="button"
                            onClick={() => setQuickPlay({ item: activeHero, season: activeHero.season, episode: activeHero.episode })}
                            className="btn-primary px-6 py-2.5 text-sm"
                          >
                            <Play className="h-4 w-4 fill-current" />
                            Смотреть
                          </button>
                          <button
                            type="button"
                            onClick={() => openDetail(activeHero)}
                            className="kw-pill"
                          >
                            <Info className="h-4 w-4" />
                            Подробнее
                          </button>
                          {!trailerUrl ? (
                            <button
                              type="button"
                              disabled={trailerLoading}
                              onClick={() => void startManualTrailer()}
                              className="kw-pill"
                            >
                              <Film className="h-4 w-4" />
                              {trailerLoading ? "Загрузка…" : "Трейлер"}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setTrailerMuted((m) => !m)}
                              className="kw-pill"
                              title={trailerMuted ? "Включить звук трейлера" : "Выключить звук"}
                            >
                              {trailerMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                              {trailerMuted ? "Звук" : "Без звука"}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Poster preview on wide screens */}
                      <div className="hidden lg:block shrink-0">
                        <img
                          src={imgURL(activeHero.poster)}
                          alt={activeHero.title}
                          className="h-64 w-44 rounded-[16px] border border-white/15 object-cover shadow-2xl transition-transform duration-300 hover:scale-[1.03] cursor-pointer 2xl:h-72 2xl:w-48"
                          onClick={() => openDetail(activeHero)}
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="flex h-full items-center justify-center">
                    {loadingHero ? (
                      <div className="flex items-center gap-2 text-slate-400">
                        <RefreshCw className="h-5 w-5 animate-spin" />
                        <span>Загрузка витрины…</span>
                      </div>
                    ) : (
                      <span className="text-sm text-slate-500">Нет данных для отображения</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Continue watching (swapped ahead of the trending preview rail) */}
      {spec.shelves
        .filter((sh) => sh.isContinue)
        .map((sh) => {
          const items = shelfData[sh.key] || [];
          if (!items.length) return null;
          return (
            <ShelfStrip
              key={sh.key}
              title={sh.title}
              items={items}
              isContinue
              onHover={(it) => prefetchItem(it.id)}
              onClick={(it) =>
                setQuickPlay({ item: it, season: it.season || undefined, episode: it.episode || undefined })
              }
              onInfoClick={(it) => openDetail(it)}
            />
          );
        })}

      {/* Hero selector rail */}
      {!heroError && filteredHero.length > 0 && (
        <ShelfStrip
          title={prefs.homeCoversOpen ? "В тренде — выберите для предпросмотра" : spec.hero.title}
          items={filteredHero}
          activeId={prefs.homeCoversOpen ? activeHero?.id : undefined}
          onHover={(it, idx) => {
            setHeroIdx(idx);
            prefetchItem(it.id);
          }}
          onClick={(it) => openDetail(it)}
        />
      )}

      {/* Remaining shelves */}
      {spec.shelves
        .filter((sh) => !sh.isContinue)
        .map((sh) => {
          const raw = shelfData[sh.key] || [];
          const items = filterContentItems(raw, prefs, { allowAnime: sh.allowAnime, allowCartoons: sh.allowCartoons });
          if (!items.length) return null;
          return (
            <ShelfStrip
              key={sh.key}
              title={sh.title}
              items={items}
              onHover={(it) => prefetchItem(it.id)}
              onClick={(it) => openDetail(it)}
              onInfoClick={(it) => openDetail(it)}
            />
          );
        })}

      {/* Title detail modal when "#/home/i/<id>" is active */}
      {route.itemId && (
        <TitleDetail
          id={route.itemId}
          onClose={() => dismiss({ page: "home" })}
          onPick={(it) => pushRoute({ page: "home", itemId: it.id })}
        />
      )}

      {/* Direct player launch from Hero / Continue Watching */}
      {quickPlay && (
        <QuickPlayer
          item={quickPlay.item}
          season={quickPlay.season}
          episode={quickPlay.episode}
          onClose={() => {
            setQuickPlay(null);
            void loadAll(true);
          }}
        />
      )}
    </div>
  );
}

function ShelfStrip({
  title,
  items,
  activeId,
  isContinue,
  onHover,
  onClick,
  onInfoClick,
}: {
  title: string;
  items: DiscoverItem[];
  activeId?: string;
  isContinue?: boolean;
  onHover?: (it: DiscoverItem, idx: number) => void;
  onClick: (it: DiscoverItem) => void;
  onInfoClick?: (it: DiscoverItem) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const scrollBy = (dir: number) => {
    const el = railRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(420, el.clientWidth * 0.72), behavior: "smooth" });
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-[17px] font-semibold tracking-tight text-slate-100">{title}</h2>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => scrollBy(-1)}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/6 text-slate-300 transition hover:bg-white/15 hover:text-pure"
            title="Влево"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => scrollBy(1)}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/6 text-slate-300 transition hover:bg-white/15 hover:text-pure"
            title="Вправо"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        ref={railRef}
        className="-mx-2 -mt-2 flex gap-3.5 overflow-x-auto px-2 pb-2 pt-2 scroll-smooth"
        style={{ scrollbarWidth: "none" }}
      >
        {items.map((it, idx) => {
          const isActive = activeId === it.id;
          const badge =
            it.season && it.episode
              ? `S${it.season}E${it.episode}`
              : it.subtitle || (it.quality && it.quality >= 2160 ? "4K" : "");
          return (
            <div
              key={`${it.id}-${idx}`}
              onMouseEnter={() => onHover?.(it, idx)}
              className="group relative w-[148px] shrink-0 sm:w-[162px] 2xl:w-[176px]"
            >
              <button
                type="button"
                onClick={() => onClick(it)}
                className={clsx(
                  "block w-full text-left rounded-[16px] transition-all duration-200 focus:outline-hidden",
                  isActive
                    ? "ring-2 ring-gold-400 scale-[1.03]"
                    : "hover:scale-[1.03] focus:ring-2 focus:ring-gold-400/80",
                )}
              >
                <div className="relative overflow-hidden rounded-[14px] border border-white/10 bg-ink-800 shadow-card">
                  <img
                    src={imgURL(it.poster)}
                    alt={it.title}
                    loading="lazy"
                    decoding="async"
                    className="aspect-2/3 w-full object-cover transition duration-300 group-hover:brightness-110"
                  />
                  {/* Hover play badge for Continue Watching */}
                  {isContinue && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition group-hover:opacity-100">
                      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-gold-400 text-ink-950 shadow-glow">
                        <Play className="h-5 w-5 fill-current ml-0.5" />
                      </span>
                    </div>
                  )}
                  {badge && (
                    <span
                      className={clsx(
                        "kw-num absolute bottom-2 left-2 rounded-lg px-2 py-0.5 text-[11px] font-semibold backdrop-blur-md border",
                        badge === "4K"
                          ? "border-sky-400/40 bg-sky-500/25 text-sky-100"
                          : "border-white/10 bg-black/75 text-pure",
                      )}
                    >
                      {badge}
                    </span>
                  )}
                  {(it.newCount || 0) > 0 && (
                    <span className="kw-num absolute top-2 right-2 rounded-full bg-ember-500 px-2 py-0.5 text-[10px] font-bold text-pure shadow-sm">
                      +{it.newCount}
                    </span>
                  )}
                </div>
                <p className="mt-2 truncate text-[13px] font-medium text-slate-100 group-hover:text-pure">
                  {it.title}
                </p>
                <div className="mt-0.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="kw-num">{it.year || ""}</span>
                  {(it.kinopoiskRating > 0 || it.imdbRating > 0) && (
                    <span className="kw-num text-gold-300">
                      {it.kinopoiskRating > 0 ? `КП ${it.kinopoiskRating.toFixed(1)}` : `IMDb ${it.imdbRating.toFixed(1)}`}
                    </span>
                  )}
                </div>
              </button>
              {isContinue && onInfoClick && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onInfoClick(it);
                  }}
                  title="Открыть карточку"
                  className="absolute top-2 left-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-slate-200 opacity-0 backdrop-blur-md border border-white/15 transition group-hover:opacity-100 hover:bg-black/90 hover:text-pure"
                >
                  <Info className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
