import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { api, type DiscoverDetail, type DiscoverItem } from "../api";
import { useApp } from "../store";
import { episodeToContinue, type EpisodeRef } from "../lib/resume";
import { Player } from "./Player";

const isSeries = (type?: string) => /serial|show/i.test(type || "");

// QuickPlayer starts a title straight from a shelf. A series needs its episode
// list first: it decides where to continue and gives the player its episode menu
// and the next episode.
export function QuickPlayer({
  item,
  season,
  episode,
  onClose,
}: {
  item: DiscoverItem;
  season?: number;
  episode?: number;
  onClose: () => void;
}) {
  const { toast } = useApp();
  const [nextTitle, setNextTitle] = useState<DiscoverItem | null>(null);
  const series = isSeries(item.type) || !!season;
  const [detail, setDetail] = useState<DiscoverDetail | null>(null);
  const [current, setCurrent] = useState<EpisodeRef | null>(season && episode ? { season, episode } : null);
  const ready = !series || !!current;

  useEffect(() => {
    if (!series) return;
    let alive = true;
    api
      .discoverItem(item.id)
      .then((d) => {
        if (!alive) return;
        setDetail(d);
        setCurrent((cur) => cur || episodeToContinue(d.seasons) || { season: 1, episode: 1 });
      })
      .catch((e: any) => {
        // A known episode plays without the list; otherwise there is nothing to open.
        if (!alive || (season && episode)) return;
        toast(e?.message || "Не удалось открыть сериал", "error");
        onClose();
      });
    return () => {
      alive = false;
    };
    // Opened once per title; the callbacks change identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);

  if (nextTitle) return <QuickPlayer key={nextTitle.id} item={nextTitle} onClose={onClose} />;
  if (!ready) {
    return (
      <div className="fixed inset-0 z-90 flex items-center justify-center bg-black/80" role="status" onClick={onClose}>
        <Loader2 className="h-10 w-10 animate-spin text-pure" />
      </div>
    );
  }
  return (
    <Player
      // Not keyed by episode: a remount would drop fullscreen.
      key={item.id}
      id={item.id}
      season={current?.season}
      episode={current?.episode}
      title={item.title}
      mediaType={item.type}
      year={item.year}
      poster={item.poster}
      episodes={(detail?.seasons || []).flatMap((s) =>
        s.episodes.map((e) => ({ season: e.season, episode: e.episode, title: e.title })),
      )}
      onChangeEpisode={(s, e) => setCurrent({ season: s, episode: e })}
      onNextTitle={setNextTitle}
      onClose={onClose}
    />
  );
}
