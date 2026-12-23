import { useEffect, useRef, useState } from "react";
import { Film, Loader2, Search, Star, Tv, X } from "lucide-react";
import { api, isNavigationAbort, type DiscoverItem } from "../api";
import { useApp } from "../store";
import { useI18n } from "../i18n";
import { PosterImage } from "./ui";

// Global command-palette search overlay triggered via Ctrl+K / "/" or the
// sidebar search button from anywhere in the app.
export function QuickSearch({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (item: DiscoverItem) => void;
}) {
  const { kpauth } = useApp();
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState("");
  const [items, setItems] = useState<DiscoverItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setItems([]);
      setError("");
      setActiveIdx(0);
      return;
    }
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!open || !kpauth.loggedIn) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setItems([]);
      setError("");
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError("");
    const timer = window.setTimeout(() => {
      api
        .discoverSearch(trimmed, 1)
        .then((res) => {
          if (!alive) return;
          setItems((res.items || []).slice(0, 12));
          setActiveIdx(0);
        })
        .catch((e) => {
          if (!alive || isNavigationAbort(e)) return;
          setError(e.message || t("Search failed"));
          setItems([]);
        })
        .finally(() => alive && setLoading(false));
    }, 260);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, kpauth.loggedIn, query, t]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (items.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = items[activeIdx];
      if (chosen) {
        onClose();
        onPick(chosen);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-4 pt-[12vh] backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-white/10 bg-ink-850 shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-white/6 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-gold-400" />
          <input
            ref={inputRef}
            type="text"
            className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 outline-hidden"
            placeholder={
              kpauth.loggedIn
                ? t("Quick search films, series, anime…")
                : t("Sign in to kino.watch to search")
            }
            disabled={!kpauth.loggedIn}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {loading && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-gold-400" />}
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="rounded-md p-1 text-slate-500 hover:bg-white/6 hover:text-slate-200"
              title={t("Clear")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="hidden rounded-md border border-white/10 bg-white/4 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 sm:inline">
            ESC
          </kbd>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2">
          {!kpauth.loggedIn ? (
            <p className="px-3 py-8 text-center text-xs text-slate-500">
              {t("Sign in to kino.watch to browse the catalog")}
            </p>
          ) : error ? (
            <p className="px-3 py-6 text-center text-xs text-ember-400">{error}</p>
          ) : query.trim().length < 2 ? (
            <p className="px-3 py-6 text-center text-xs text-slate-500">
              {t("Type at least 2 characters — use ↑↓ and Enter to open.")}
            </p>
          ) : !loading && items.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-slate-500">{t("Nothing found.")}</p>
          ) : (
            <div className="space-y-1">
              {items.map((it, idx) => {
                const score = it.kinopoiskRating || it.imdbRating || it.rating;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      onClose();
                      onPick(it);
                    }}
                    className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition ${
                      idx === activeIdx
                        ? "bg-gold-500/[0.14] text-slate-100"
                        : "text-slate-300 hover:bg-white/5"
                    }`}
                  >
                    <PosterImage
                      url={it.poster}
                      alt={it.title}
                      className="h-12 w-8 shrink-0 rounded-md border border-white/8"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-100">{it.title}</p>
                      <p className="truncate text-xs text-slate-500">
                        {[it.originalTitle, it.year > 0 ? String(it.year) : ""].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-xs text-slate-400">
                      {score > 0 && (
                        <span className="inline-flex items-center gap-1 font-medium tabular-nums text-gold-300">
                          <Star className="h-3 w-3 fill-current" /> {score.toFixed(1)}
                        </span>
                      )}
                      {it.isSerial ? (
                        <Tv className="h-3.5 w-3.5 text-violet-400" />
                      ) : (
                        <Film className="h-3.5 w-3.5 text-sky-400" />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
