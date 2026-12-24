import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { api, type PickedItem } from "../api";
import { filterContentItems, usePrefs } from "../lib/prefs";
import { Modal, PosterImage } from "./ui";

const TIMES = [
  ["episode", "Одна серия"],
  ["short", "До полутора часов"],
  ["evening", "Около двух часов"],
  ["long", "Весь вечер"],
] as const;
const MOODS = [
  ["fun", "Посмеяться"],
  ["tense", "Пощекотать нервы"],
  ["deep", "Подумать"],
  ["escape", "Приключения"],
  ["family", "Всей семьёй"],
  ["any", "Всё равно"],
] as const;

// "What to watch": two answers, three titles.
export function PickDialog({ onClose, onPick }: { onClose: () => void; onPick: (id: string) => void }) {
  const [prefs] = usePrefs();
  const [time, setTime] = useState("");
  const [mood, setMood] = useState("");
  const [items, setItems] = useState<PickedItem[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const rest = useRef<PickedItem[]>([]);
  const offered = useRef<string[]>([]);
  const asked = useRef(0);

  const more = async (t: string, m: string, fresh: boolean) => {
    const mine = ++asked.current;
    setError("");
    if (fresh) {
      rest.current = [];
      offered.current = [];
      setItems(null);
    }
    if (rest.current.length < 3) {
      setLoading(true);
      try {
        const res = await api.pick(t, m, [...offered.current]);
        if (mine !== asked.current) return;
        offered.current.push(...res.items.map((i) => i.id));
        rest.current.push(...(filterContentItems(res.items, prefs) as PickedItem[]));
      } catch (e: any) {
        if (mine === asked.current) setError(e?.message || "Не удалось подобрать");
        return;
      } finally {
        if (mine === asked.current) setLoading(false);
      }
    }
    const next = rest.current.splice(0, 3);
    setItems(next);
  };

  const choose = (t: string, m: string) => {
    setTime(t);
    setMood(m);
    if (t && m) void more(t, m, true);
  };

  const row = (title: string, options: readonly (readonly [string, string])[], value: string, set: (v: string) => void) => (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-slate-200">{title}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={value === key}
            onClick={() => set(key)}
            className={`rounded-full px-3.5 py-2 text-sm transition ${value === key ? "bg-gold-400 font-semibold text-ink-900" : "bg-white/8 text-slate-200 hover:bg-white/14"}`}
          >
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );

  return (
    <Modal open wide onClose={onClose} title="Что посмотреть?">
      <div className="space-y-5">
        {row("Сколько есть времени?", TIMES, time, (v) => choose(v, mood))}
        {row("Какое настроение?", MOODS, mood, (v) => choose(time, v))}
        {loading && (
          <p role="status" className="flex items-center gap-2 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> Подбираю…
          </p>
        )}
        {error && <p role="alert" className="text-sm text-amber-200">{error}</p>}
        {!loading && !error && items && (
          <>
            {items.length === 0 ? (
              <p className="text-sm text-slate-400">Больше ничего подходящего. Попробуйте другой ответ.</p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-3">
                {items.map((it) => (
                  <li key={it.id}>
                    <button type="button" onClick={() => onPick(it.id)} className="flex h-full w-full gap-3 rounded-xl bg-white/4 p-2.5 text-left transition hover:bg-white/10 sm:flex-col">
                      <PosterImage url={it.poster} alt="" className="aspect-[2/3] w-20 shrink-0 rounded-lg object-cover sm:w-full" />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-slate-100">{it.title}</span>
                        <span className="mt-0.5 block text-xs text-slate-400">
                          {[it.year, it.durationMin ? `${it.durationMin} мин` : "", it.kinopoiskRating ? `КП ${it.kinopoiskRating.toFixed(1)}` : ""].filter(Boolean).join(" · ")}
                        </span>
                        <span className="mt-1.5 line-clamp-3 block text-xs text-slate-400">{it.plot}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="btn-ghost" onClick={() => void more(time, mood, items.length === 0)}>
              Ещё три
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
