import { useEffect, useState } from "react";
import { Play, RefreshCw, Tv } from "lucide-react";
import { api, imgURL, type TVChannelItem } from "../api";
import { useApp } from "../store";
import { KinopubLogin } from "../components/KinopubLogin";
import { Player } from "../components/Player";
import { EmptyState } from "../components/ui";

export function TVPage() {
  const { kpauth } = useApp();
  const [channels, setChannels] = useState<TVChannelItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState<TVChannelItem | null>(null);

  const load = async () => {
    if (!kpauth.loggedIn) return;
    setLoading(true);
    setError("");
    try {
      const res = await api.discoverTV();
      setChannels(res.items || []);
    } catch (e: any) {
      setError(e?.message || "Не удалось загрузить каналы ТВ");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [kpauth.loggedIn]);

  if (!kpauth.loggedIn) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <KinopubLogin />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">Спорт-ТВ и каналы</h1>
          <p className="text-sm text-slate-400">Прямые трансляции Kino.Watch через локальный HLS-прокси</p>
        </div>
        <button type="button" onClick={() => void load()} className="kw-pill">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          Обновить
        </button>
      </div>

      {error && (
        <div className="card border-ember-400/30 p-4 text-sm text-ember-300">{error}</div>
      )}

      {!loading && channels.length === 0 && !error ? (
        <EmptyState
          icon={<Tv className="h-6 w-6" />}
          title="Нет доступных каналов"
          hint="Каналы ТВ зависят от вашей подписки и доступности потока на kino.watch."
        />
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {channels.map((ch) => (
            <button
              key={ch.id || ch.name}
              type="button"
              disabled={!ch.playUrl}
              onClick={() => setPlaying(ch)}
              className="card group flex flex-col items-center gap-3 p-4 text-center transition hover:scale-[1.02] hover:border-gold-400/50 disabled:opacity-40"
            >
              <div className="relative flex h-20 w-full items-center justify-center overflow-hidden rounded-xl bg-white/4 p-2">
                {ch.logo ? (
                  <img src={imgURL(ch.logo)} alt={ch.name} className="max-h-16 max-w-full object-contain" />
                ) : (
                  <Tv className="h-8 w-8 text-slate-500" />
                )}
                <span className="absolute right-2 bottom-2 flex h-8 w-8 items-center justify-center rounded-full bg-gold-400 text-ink-950 opacity-0 shadow-glow transition group-hover:opacity-100">
                  <Play className="h-4 w-4 fill-current ml-0.5" />
                </span>
              </div>
              <div className="w-full min-w-0">
                <p className="truncate text-sm font-semibold text-slate-100">{ch.name}</p>
                {ch.current && <p className="mt-0.5 truncate text-xs text-slate-400">{ch.current}</p>}
              </div>
            </button>
          ))}
        </div>
      )}

      {playing?.playUrl && (
        <Player
          id={`tv-${playing.id}`}
          title={playing.name}
          directPlayUrl={playing.playUrl}
          onClose={() => setPlaying(null)}
        />
      )}
    </div>
  );
}
