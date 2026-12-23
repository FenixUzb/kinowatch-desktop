import clsx from "clsx";
import { Monitor, Moon, Sun } from "lucide-react";
import { useApp } from "../store";
import { useI18n } from "../i18n";
import { THEMES, normalizeTheme, type Theme } from "../theme";

const ICONS: Record<Theme, typeof Sun> = { auto: Monitor, light: Sun, dark: Moon };
const LABELS: Record<Theme, string> = {
  auto: "Auto",
  light: "Day",
  dark: "Night",
};
const TITLES: Record<Theme, string> = {
  auto: "Follow the system",
  light: "Day",
  dark: "Night",
};

export function ThemeSwitcher({
  compact = false,
  labeled = false,
}: {
  compact?: boolean;
  labeled?: boolean;
}) {
  const { settings, saveTheme } = useApp();
  const { t } = useI18n();
  const current = normalizeTheme(settings.theme);

  if (compact) {
    const next = THEMES[(THEMES.indexOf(current) + 1) % THEMES.length];
    const Icon = ICONS[current];
    return (
      <button
        type="button"
        onClick={() => void saveTheme(next)}
        title={`${t("Theme")}: ${t(TITLES[current])}`}
        aria-label={`${t("Theme")}: ${t(TITLES[current])}`}
        className="grid h-7 w-7 place-items-center rounded-lg border border-white/8 bg-white/3 text-slate-400 transition hover:bg-white/8 hover:text-slate-200"
      >
        <Icon className="h-3.5 w-3.5" />
      </button>
    );
  }

  return (
    <div className="inline-flex items-center rounded-full border border-white/8 bg-white/3 p-0.5">
      {THEMES.map((id) => {
        const Icon = ICONS[id];
        const active = current === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => void saveTheme(id)}
            title={t(TITLES[id])}
            aria-label={t(TITLES[id])}
            aria-pressed={active}
            className={clsx(
              "inline-flex items-center gap-1.5 rounded-full transition",
              labeled ? "px-2.5 py-1 text-xs font-medium" : "p-1.5",
              active ? "bg-gold-500 text-ink-950 font-semibold" : "text-slate-400 hover:text-slate-200",
            )}
          >
            <Icon className="h-3.5 w-3.5" />
            {labeled && <span>{t(LABELS[id])}</span>}
          </button>
        );
      })}
    </div>
  );
}
