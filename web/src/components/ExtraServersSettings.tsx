import { useState } from "react";
import clsx from "clsx";
import {
  CheckCircle2,
  Globe,
  HardDrive,
  Loader2,
  Pencil,
  Plug,
  Plus,
  Server,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { api, type ExtraServer, type ExtraServerType, type TestSourceResponse } from "../api";
import { useI18n } from "../i18n";

const TYPE_META: Record<
  ExtraServerType,
  { label: string; badge: string; placeholder: string; hint: string }
> = {
  stremio: {
    label: "Stremio-аддон",
    badge: "Stremio",
    placeholder: "https://addon.example.com/manifest.json",
    hint: "Адрес аддона (с /manifest.json или без). Прямые HTTP/HLS потоки запускаются в родном плеере по IMDb ID.",
  },
  jellyfin: {
    label: "Jellyfin / Emby",
    badge: "Jellyfin",
    placeholder: "http://192.168.1.10:8096",
    hint: "Домашний или удалённый медиасервер. API-ключ создаётся в панели администратора Jellyfin → Ключи API.",
  },
  web: {
    label: "Веб-шаблон URL",
    badge: "Веб",
    placeholder: "https://www.kinopoisk.ru/film/{kp}/",
    hint: "Шаблон внешней страницы. Подстановки: {kp}, {imdb}, {imdb_num}, {title}, {original}, {year}, {season}, {episode}.",
  },
};

const WEB_PRESETS: { name: string; url: string }[] = [
  { name: "КиноПоиск", url: "https://www.kinopoisk.ru/film/{kp}/" },
  { name: "IMDb", url: "https://www.imdb.com/title/{imdb}/" },
];

function blankDraft(): ExtraServer {
  return {
    id: "",
    name: "",
    type: "stremio",
    url: "",
    apiKey: "",
    enabled: true,
  };
}

export function ExtraServersSettings({
  servers,
  onChange,
}: {
  servers: ExtraServer[];
  onChange: (next: ExtraServer[]) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<ExtraServer | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestSourceResponse>>({});
  const [draftTesting, setDraftTesting] = useState(false);
  const [draftTest, setDraftTest] = useState<TestSourceResponse | null>(null);
  const [draftError, setDraftError] = useState("");

  const startAdd = () => {
    setEditing(blankDraft());
    setEditingIndex(null);
    setDraftTest(null);
    setDraftError("");
  };

  const startEdit = (srv: ExtraServer, idx: number) => {
    setEditing({ ...srv });
    setEditingIndex(idx);
    setDraftTest(null);
    setDraftError("");
  };

  const cancelEdit = () => {
    setEditing(null);
    setEditingIndex(null);
    setDraftTest(null);
    setDraftError("");
  };

  const toggleEnabled = (idx: number) => {
    const next = servers.map((s, i) => (i === idx ? { ...s, enabled: !s.enabled } : s));
    onChange(next);
  };

  const removeServer = (idx: number) => {
    const next = servers.filter((_, i) => i !== idx);
    onChange(next);
  };

  const runTest = async (srv: ExtraServer, key: string) => {
    setTestingId(key);
    try {
      const res = await api.testSource(srv);
      setTestResults((cur) => ({ ...cur, [key]: res }));
    } catch (e: any) {
      setTestResults((cur) => ({ ...cur, [key]: { ok: false, error: e?.message || "Ошибка проверки" } }));
    } finally {
      setTestingId(null);
    }
  };

  const testDraft = async () => {
    if (!editing) return;
    setDraftTesting(true);
    setDraftTest(null);
    setDraftError("");
    try {
      const res = await api.testSource(editing);
      setDraftTest(res);
      if (res.ok && res.name && !editing.name.trim()) {
        setEditing((cur) => (cur ? { ...cur, name: res.name || cur.name } : cur));
      }
    } catch (e: any) {
      setDraftTest({ ok: false, error: e?.message || "Ошибка проверки" });
    } finally {
      setDraftTesting(false);
    }
  };

  const saveDraft = () => {
    if (!editing) return;
    const rawUrl = editing.url.trim();
    if (!/^https?:\/\/.+/i.test(rawUrl)) {
      setDraftError("Адрес должен начинаться с http:// или https://");
      return;
    }
    const id =
      editing.id.trim() ||
      `srv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    let fallbackName = rawUrl;
    try {
      fallbackName = new URL(rawUrl.replace(/\{[a-z_]+\}/g, "1")).hostname;
    } catch {
      /* keep raw */
    }
    const item: ExtraServer = {
      id,
      name: editing.name.trim() || fallbackName,
      type: editing.type,
      url: editing.type === "web" ? rawUrl : rawUrl.replace(/\/+$/, ""),
      apiKey: editing.type === "jellyfin" ? (editing.apiKey || "").trim() : undefined,
      enabled: editing.enabled,
    };
    const next =
      editingIndex != null
        ? servers.map((s, i) => (i === editingIndex ? item : s))
        : [...servers, item];
    onChange(next);
    cancelEdit();
  };

  const typeIcon = (type: ExtraServerType) => {
    if (type === "jellyfin") return <HardDrive className="h-4 w-4 text-sky-400" />;
    if (type === "web") return <Globe className="h-4 w-4 text-emerald-400" />;
    return <Plug className="h-4 w-4 text-gold-400" />;
  };

  return (
    <div id="extra-servers" className="card space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Server className="h-4 w-4 text-gold-400" /> {t("Extra servers")}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            {t(
              "Add Stremio addons, your Jellyfin server, or web URL templates. Direct streams play inside the built-in player for any title and for missing series parts.",
            )}
          </p>
        </div>
        {!editing && (
          <button type="button" className="btn-ghost shrink-0 px-3 py-2 text-xs" onClick={startAdd}>
            <Plus className="h-3.5 w-3.5" /> {t("Add server")}
          </button>
        )}
      </div>

      {servers.length === 0 && !editing && (
        <p className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-3 text-xs text-slate-500">
          {t("No extra servers configured yet.")}
        </p>
      )}

      {servers.length > 0 && (
        <div className="space-y-2">
          {servers.map((srv, idx) => {
            const res = testResults[srv.id];
            const busy = testingId === srv.id;
            return (
              <div
                key={srv.id}
                className={clsx(
                  "rounded-xl border px-3.5 py-3 transition",
                  srv.enabled
                    ? "border-white/10 bg-ink-900/45"
                    : "border-white/5 bg-ink-900/20 opacity-65",
                )}
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-white/5">
                    {typeIcon(srv.type)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-slate-100">{srv.name}</span>
                      <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        {TYPE_META[srv.type]?.badge || srv.type}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">{srv.url}</p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runTest(srv, srv.id)}
                      className="btn-ghost px-2.5 py-1.5 text-xs"
                      title="Проверить подключение"
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Тест"}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(srv, idx)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-white/6 hover:text-slate-100"
                      title="Изменить"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeServer(idx)}
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-white/6 hover:text-ember-400"
                      title="Удалить"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={srv.enabled}
                      aria-label={srv.name}
                      onClick={() => toggleEnabled(idx)}
                      className={clsx(
                        "relative ml-1 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition",
                        srv.enabled ? "border-gold-500/60 bg-gold-500" : "border-white/15 bg-white/10",
                      )}
                    >
                      <span
                        className={clsx(
                          "inline-block h-3.5 w-3.5 transform rounded-full bg-pure shadow transition",
                          srv.enabled ? "translate-x-4" : "translate-x-0.5",
                        )}
                      />
                    </button>
                  </div>
                </div>
                {res && (
                  <p
                    className={clsx(
                      "mt-2 flex items-center gap-1.5 text-xs",
                      res.ok ? "text-emerald-300" : "text-ember-400",
                    )}
                  >
                    {res.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">
                      {res.ok
                        ? [res.name, res.details].filter(Boolean).join(" · ") || "Подключение успешно"
                        : res.error || "Ошибка подключения"}
                    </span>
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <div className="space-y-3.5 rounded-xl border border-gold-500/30 bg-ink-900/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-gold-300">
              {editingIndex != null ? "Редактировать сервер" : "Новый сервер"}
            </span>
            <button
              type="button"
              onClick={cancelEdit}
              className="rounded-lg p-1 text-slate-400 hover:bg-white/8 hover:text-pure"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {(["stremio", "jellyfin", "web"] as ExtraServerType[]).map((typ) => (
              <button
                key={typ}
                type="button"
                onClick={() => {
                  setEditing((cur) => (cur ? { ...cur, type: typ } : cur));
                  setDraftTest(null);
                  setDraftError("");
                }}
                className={clsx(
                  "inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition",
                  editing.type === typ
                    ? "border-gold-400/60 bg-gold-500/18 text-gold-200"
                    : "border-white/10 bg-white/4 text-slate-300 hover:bg-white/8",
                )}
              >
                {typeIcon(typ)}
                {TYPE_META[typ].label}
              </button>
            ))}
          </div>

          <p className="text-xs leading-relaxed text-slate-400">{TYPE_META[editing.type].hint}</p>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-400">Название</span>
              <input
                className="input"
                placeholder={editing.type === "jellyfin" ? "Домашний Jellyfin" : "Мой сервер"}
                value={editing.name}
                onChange={(e) => setEditing((cur) => (cur ? { ...cur, name: e.target.value } : cur))}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-400">
                {editing.type === "web" ? "Шаблон URL" : "Адрес сервера"}
              </span>
              <input
                className="input font-mono text-xs"
                placeholder={TYPE_META[editing.type].placeholder}
                value={editing.url}
                onChange={(e) => {
                  setEditing((cur) => (cur ? { ...cur, url: e.target.value } : cur));
                  setDraftError("");
                }}
              />
            </label>
          </div>

          {editing.type === "jellyfin" && (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-400">API-ключ Jellyfin</span>
              <input
                type="password"
                className="input font-mono text-xs"
                placeholder="Вставьте ключ из настроек Jellyfin"
                value={editing.apiKey || ""}
                onChange={(e) => setEditing((cur) => (cur ? { ...cur, apiKey: e.target.value } : cur))}
              />
            </label>
          )}

          {editing.type === "web" && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
              <span>Быстрые примеры:</span>
              {WEB_PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() =>
                    setEditing((cur) => (cur ? { ...cur, name: cur.name || p.name, url: p.url } : cur))
                  }
                  className="rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-slate-200 hover:border-gold-400/40 hover:text-gold-200"
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}

          {draftError && <p className="text-xs text-ember-400">{draftError}</p>}

          {draftTest && (
            <p
              className={clsx(
                "flex items-center gap-1.5 text-xs",
                draftTest.ok ? "text-emerald-300" : "text-ember-400",
              )}
            >
              {draftTest.ok ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="break-all">
                {draftTest.ok
                  ? [draftTest.name, draftTest.details].filter(Boolean).join(" · ") || "Проверка пройдена"
                  : draftTest.error || "Ошибка проверки"}
              </span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button type="button" className="btn-primary px-4 py-2 text-xs" onClick={saveDraft}>
              Сохранить
            </button>
            <button
              type="button"
              className="btn-ghost px-3 py-2 text-xs"
              disabled={draftTesting || !editing.url.trim()}
              onClick={() => void testDraft()}
            >
              {draftTesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Проверить подключение
            </button>
            <button type="button" className="btn-ghost ml-auto px-3 py-2 text-xs" onClick={cancelEdit}>
              Отмена
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
