import { useEffect, useRef } from "react";
import { Check, Film } from "lucide-react";
import { imgURL, type DiscoverItem, type SeriesItem } from "../api";
import { useI18n } from "../i18n";
import { nextPart } from "../lib/series";

// SeriesRow lists the parts of one series by the year of release. Parts the
// catalog does not have stay in their place, greyed out.
export function SeriesRow({ items, onPick }: { items: SeriesItem[]; onPick: (item: DiscoverItem) => void }) {
  const { t } = useI18n();
  const row = useRef<HTMLDivElement>(null);
  const here = useRef<HTMLButtonElement>(null);
  const next = nextPart(items);

  // In a long series start at the open part, with the previous one in sight.
  useEffect(() => {
    if (row.current && here.current) row.current.scrollLeft = Math.max(0, here.current.offsetLeft - row.current.offsetLeft - 120);
  }, [items]);

  return (
    <div ref={row} className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2 pt-1">
      {items.map((it, i) => (
        <button
          key={it.id || `missing-${i}`}
          ref={it.current ? here : undefined}
          type="button"
          disabled={it.missing || it.current}
          aria-current={it.current || undefined}
          onClick={() => onPick(it)}
          className={`group w-24 shrink-0 text-left ${it.missing ? "opacity-45" : ""}`}
          title={it.originalTitle || it.title}
        >
          <div
            className={`relative h-36 w-24 overflow-hidden rounded-xl bg-white/5 ring-1 transition ${
              it.current ? "ring-2 ring-gold-400" : "ring-white/6 group-enabled:group-hover:ring-gold-500/40"
            }`}
          >
            {it.poster ? (
              <img src={imgURL(it.poster)} alt={it.title} loading="lazy" className="h-full w-full object-cover" />
            ) : (
              <span className="grid h-full place-items-center text-slate-500">
                <Film className="h-6 w-6" />
              </span>
            )}
            {it.watched && (
              <span
                className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-emerald-500 text-white"
                title={t("Watched")}
              >
                <Check className="h-3 w-3" />
              </span>
            )}
            {(it.current || it === next) && (
              <span className="absolute inset-x-0 bottom-0 bg-black/75 py-1 text-center text-[10px] font-semibold text-white">
                {it.current ? t("You are here") : t("Next part")}
              </span>
            )}
          </div>
          <p className="mt-1.5 truncate text-xs font-medium text-slate-300">{it.title}</p>
          <p className="truncate text-[11px] text-slate-500">
            {it.year}
            {it.missing ? ` · ${t("not in the catalog")}` : ""}
          </p>
        </button>
      ))}
    </div>
  );
}
