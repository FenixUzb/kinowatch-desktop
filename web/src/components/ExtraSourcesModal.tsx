import { useEffect, useState } from "react";
import {
  Copy,
  ExternalLink,
  Globe,
  HardDrive,
  Loader2,
  MonitorPlay,
  Play,
  Plug,
  RefreshCw,
  Server,
  Settings as SettingsIcon,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  api,
  type ExtraServerType,
  type ExtraStream,
  type ResolveSourcesResponse,
  type StreamSubtitle,
} from "../api";
import { useApp } from "../store";
import { pushRoute } from "../router";
import { Modal } from "./ui";

export interface ExtraSourceTarget {
  title: string;
  originalTitle?: string;
  year?: number;
  imdbId?: string;
  kinopoiskId?: number;
  poster?: string;
  isSerial?: boolean;
  season?: number;
  episode?: number;
  missing?: boolean;
  seasons?: { number: number; episodes: { episode: number; title?: string }[] }[];
}

export interface ExtraPlaySelection {
  url: string;
  streamType: "hls" | "direct";
  title: string;
  poster?: string;
  season?: number;
  episode?: number;
  subtitles?: StreamSubtitle[];
}

export function ExtraSourcesModal({
  target,
  onClose,
  onPlayStream,
}: {
  target: ExtraSourceTarget;
  onClose: () => void;
  onPlayStream: (sel: ExtraPlaySelection) => void;
}) {
  const { toast } = useApp();
  const [season, setSeason] = useState<number>(target.season || (target.isSerial ? 1 : 0));
  const [episode, setEpisode] = useState<number>(target.episode || (target.isSerial ? 1 : 0));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState<ResolveSourcesResponse | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [openingExtId, setOpeningExtId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    api
      .resolveSources({
        title: target.title,
        originalTitle: target.originalTitle,
        year: target.year,
        imdbId: target.imdbId,
        kinopoiskId: target.kinopoiskId,
        isSerial: target.isSerial,
        season: target.isSerial ? Math.max(1, season) : 0,
        episode: target.isSerial ? Math.max(1, episode) : 0,
      })
      .then((res) => {
        if (!alive) return;
        setData(res);
      })
      .catch((e: any) => {
        if (!alive) return;
        setError(e?.message || "Не удалось опросить дополнительные серверы");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [
    target.title,
    target.originalTitle,
    target.year,
    target.imdbId,
    target.kinopoiskId,
    target.isSerial,
    season,
    episode,
    reloadSeq,
  ]);

  const seasonObj = target.seasons?.find((s) => s.number === season);

  const openSettings = () => {
    onClose();
    pushRoute({ page: "settings" });
  };

  const launchInApp = (stream: ExtraStream, serverName: string) => {
    if (!stream.playUrl) return;
    const epTag = target.isSerial ? ` S${Math.max(1, season)}E${Math.max(1, episode)}` : "";
    onPlayStream({
      url: stream.playUrl,
      streamType: stream.streamType === "hls" ? "hls" : "direct",
      title: `${target.title}${epTag} · ${serverName}`,
      poster: target.poster,
      season: target.isSerial ? Math.max(1, season) : undefined,
      episode: target.isSerial ? Math.max(1, episode) : undefined,
      subtitles: stream.subtitles,
    });
  };

  const launchExternal = async (stream: ExtraStream) => {
    if (!stream.playUrl) return;
    setOpeningExtId(stream.id);
    try {
      const r = await api.openExternalPlayer(stream.playUrl, target.title, "auto");
      toast(`Открыто во внешнем плеере (${r.player})`, "success");
    } catch (e: any) {
      toast(e?.message || "Внешний плеер не найден", "error");
    } finally {
      setOpeningExtId(null);
    }
  };

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast("Ссылка скопирована", "success");
    } catch {
      toast("Не удалось скопировать ссылку", "error");
    }
  };

  const typeIcon = (typ: ExtraServerType) => {
    if (typ === "jellyfin") return <HardDrive className="h-4 w-4 text-sky-400" />;
    if (typ === "web") return <Globe className="h-4 w-4 text-emerald-400" />;
    return <Plug className="h-4 w-4 text-gold-400" />;
  };

  return (
    <Modal open onClose={onClose} title={`Доп. серверы — ${target.title}`} bare>
      <div className="relative flex max-h-[calc(100vh-4rem)] flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-white/8 px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Server className="h-4 w-4 shrink-0 text-gold-400" />
              <span className="truncate">{target.title}</span>
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              {target.year ? <span>{target.year}</span> : null}
              {target.missing ? (
                <span className="rounded-full border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200">
                  Нет в каталоге kino.watch
                </span>
              ) : null}
              {target.imdbId ? (
                <span className="font-mono text-[11px] text-slate-500">IMDb: {target.imdbId}</span>
              ) : null}
              {target.kinopoiskId ? (
                <span className="font-mono text-[11px] text-slate-500">КП: {target.kinopoiskId}</span>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setReloadSeq((n) => n + 1)}
              className="rounded-full p-2 text-slate-400 hover:bg-white/8 hover:text-pure"
              title="Обновить"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-2 text-slate-400 hover:bg-white/8 hover:text-pure"
              title="Закрыть"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {target.isSerial && (
          <div className="flex flex-wrap items-center gap-3 border-b border-white/6 bg-ink-900/40 px-5 py-3 text-xs">
            <span className="font-medium text-slate-400">Серия для поиска:</span>
            {target.seasons && target.seasons.length > 0 ? (
              <>
                <select
                  className="input w-auto py-1.5 text-xs"
                  value={season}
                  onChange={(e) => {
                    const nextSeason = Number(e.target.value);
                    setSeason(nextSeason);
                    const firstEp = target.seasons?.find((s) => s.number === nextSeason)?.episodes[0]?.episode || 1;
                    setEpisode(firstEp);
                  }}
                >
                  {target.seasons.map((s) => (
                    <option key={s.number} value={s.number}>
                      Сезон {s.number}
                    </option>
                  ))}
                </select>
                <select
                  className="input w-auto py-1.5 text-xs"
                  value={episode}
                  onChange={(e) => setEpisode(Number(e.target.value))}
                >
                  {(seasonObj?.episodes || [{ episode: 1 }]).map((ep) => (
                    <option key={ep.episode} value={ep.episode}>
                      Серия {ep.episode}
                      {ep.title ? ` — ${ep.title}` : ""}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label className="flex items-center gap-1.5 text-slate-300">
                  Сезон
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={season}
                    onChange={(e) => setSeason(Math.max(1, Number(e.target.value) || 1))}
                    className="input w-16 py-1 text-center text-xs"
                  />
                </label>
                <label className="flex items-center gap-1.5 text-slate-300">
                  Серия
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={episode}
                    onChange={(e) => setEpisode(Math.max(1, Number(e.target.value) || 1))}
                    className="input w-16 py-1 text-center text-xs"
                  />
                </label>
              </>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2.5 py-12 text-sm text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin text-gold-400" />
              Опрос дополнительных серверов…
            </div>
          ) : error ? (
            <div className="rounded-xl border border-ember-500/30 bg-ember-500/10 p-4 text-sm text-ember-300">
              {error}
            </div>
          ) : !data || data.enabledCount === 0 ? (
            <div className="space-y-3 rounded-2xl border border-white/8 bg-white/[0.03] p-5 text-center">
              <Server className="mx-auto h-8 w-8 text-slate-500" />
              <p className="text-sm font-medium text-slate-200">
                {data?.configuredCount
                  ? "Все дополнительные серверы сейчас выключены"
                  : "Дополнительные серверы ещё не добавлены"}
              </p>
              <p className="text-xs text-slate-400">
                Добавьте Stremio-аддон, свой сервер Jellyfin или веб-шаблон URL в настройках — потоки
                будут открываться прямо во встроенном плеере.
              </p>
              <button type="button" className="btn-primary mx-auto text-xs" onClick={openSettings}>
                <SettingsIcon className="h-3.5 w-3.5" /> Настроить доп. серверы
              </button>
            </div>
          ) : (
            data.results.map((res) => (
              <div
                key={res.serverId}
                className="space-y-2.5 rounded-2xl border border-white/8 bg-ink-900/45 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                    {typeIcon(res.serverType)}
                    <span>{res.serverName}</span>
                  </div>
                  <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] uppercase text-slate-400">
                    {res.serverType === "web"
                      ? "Веб"
                      : res.serverType === "jellyfin"
                        ? "Jellyfin"
                        : "Stremio"}
                  </span>
                </div>

                {!res.ok ? (
                  <p className="flex items-center gap-1.5 text-xs text-amber-300/90">
                    <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
                    <span>{res.error || "Нет ответа от сервера"}</span>
                  </p>
                ) : res.webUrl ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={res.webUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-primary px-3.5 py-1.5 text-xs"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Открыть в браузере
                    </a>
                    <button
                      type="button"
                      onClick={() => void copyLink(res.webUrl!)}
                      className="btn-ghost px-3 py-1.5 text-xs"
                    >
                      <Copy className="h-3.5 w-3.5" /> Копировать ссылку
                    </button>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-500">
                      {res.webUrl}
                    </span>
                  </div>
                ) : !res.streams || res.streams.length === 0 ? (
                  <p className="text-xs text-slate-500">Потоки для этого тайтла не найдены.</p>
                ) : (
                  <div className="space-y-2">
                    {res.streams.map((st) => (
                      <div
                        key={st.id}
                        className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-white/7 bg-white/[0.03] px-3 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {st.title}
                            </span>
                            {st.playUrl && (
                              <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] font-medium uppercase text-slate-300">
                                {st.streamType === "hls" ? "HLS" : "Прямой"}
                              </span>
                            )}
                            {st.subtitles && st.subtitles.length > 0 && (
                              <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300">
                                Субтитры: {st.subtitles.length}
                              </span>
                            )}
                          </div>
                          {st.details && (
                            <p className="mt-0.5 truncate text-[11px] text-slate-400">{st.details}</p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {st.playUrl ? (
                            <>
                              <button
                                type="button"
                                onClick={() => launchInApp(st, res.serverName)}
                                className="inline-flex items-center gap-1.5 rounded-full bg-pure px-3.5 py-1.5 text-xs font-bold text-ink-950 transition hover:bg-white/90"
                              >
                                <Play className="h-3 w-3 fill-current" /> Смотреть
                              </button>
                              <button
                                type="button"
                                disabled={openingExtId === st.id}
                                onClick={() => void launchExternal(st)}
                                title="Открыть во внешнем плеере (mpv / VLC / MPC-HC)"
                                className="rounded-full border border-white/12 bg-white/5 p-1.5 text-slate-300 transition hover:bg-white/12 hover:text-pure"
                              >
                                {openingExtId === st.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <MonitorPlay className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </>
                          ) : st.externalUrl ? (
                            <a
                              href={st.externalUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="btn-ghost px-3 py-1.5 text-xs"
                            >
                              <ExternalLink className="h-3.5 w-3.5" /> Открыть
                            </a>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/8 bg-ink-900/50 px-5 py-3 text-xs">
          <button type="button" onClick={openSettings} className="btn-ghost px-3 py-1.5 text-xs">
            <SettingsIcon className="h-3.5 w-3.5" /> Настроить серверы
          </button>
          <button type="button" onClick={onClose} className="btn-ghost px-3 py-1.5 text-xs">
            Закрыть
          </button>
        </div>
      </div>
    </Modal>
  );
}
