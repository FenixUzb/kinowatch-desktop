import { useCallback, useEffect, useState } from "react";
import { Cast, Loader2, Monitor, Search, Tv, Users } from "lucide-react";
import { api, type DeviceView } from "../api";
import { room, useRoom } from "../lib/room";
import { Modal } from "./ui";

export interface CastSource {
  id: string;
  season?: number;
  episode?: number;
  position: () => number;
  onSent: () => void;
}

// The other KinoWatch devices at home: go on watching on the TV, or watch
// together. A device is added once, with the six digits it shows.
export function DevicesDialog({ source, onClose }: { source?: CastSource; onClose: () => void }) {
  const { joined, host, state } = useRoom();
  const [items, setItems] = useState<DeviceView[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState<string | null>(null); // its address
  const [code, setCode] = useState("");
  const [own, setOwn] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback((scan: boolean) => {
    setScanning(scan);
    return api
      .devices(scan)
      .then((r) => {
        setItems(r.items);
        if (scan && !r.items.some((d) => d.online)) setNote("Никого не нашлось. Включите доступ на втором устройстве и проверьте, что оно в той же сети.");
      })
      .catch((e) => setNote(e.message))
      .finally(() => setScanning(false));
  }, []);
  useEffect(() => void load(false), [load]);

  const run = async (key: string, job: () => Promise<unknown>) => {
    setBusy(key);
    setNote("");
    try {
      await job();
    } catch (e: any) {
      setNote(e?.message || "Не получилось");
    } finally {
      setBusy("");
    }
  };

  const pair = () =>
    run("pair", async () => {
      await api.pairDevice(adding || "", code);
      setAdding(null);
      setCode("");
      await load(false);
    });

  const button = "rounded-xl bg-white/8 px-3 py-2 text-xs font-medium text-slate-100 transition hover:bg-white/14 disabled:opacity-40";

  return (
    <Modal open onClose={onClose} title="Устройства дома">
      <div className="space-y-4 text-sm text-slate-300">
        {items === null && !note && <Loader2 className="h-5 w-5 animate-spin" />}
        <ul className="space-y-2">
          {(items || []).map((d) => (
            <li key={d.addr} className="flex flex-wrap items-center gap-2 rounded-xl border border-white/8 bg-white/4 p-3">
              {d.tv ? <Tv className="h-4 w-4 text-gold-400" /> : <Monitor className="h-4 w-4 text-gold-400" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-slate-100">{d.name}</span>
                <span className="block text-xs text-slate-500">{d.online ? d.addr : "не отвечает"}</span>
              </span>
              {!d.paired ? (
                <button type="button" className={button} onClick={() => setAdding(d.addr)}>
                  Подключить
                </button>
              ) : (
                <>
                  {d.tv && source && (
                    <button
                      type="button"
                      className={button}
                      disabled={!!busy}
                      onClick={() =>
                        run(d.addr, async () => {
                          await api.openOnDevice(d.addr, source.id, source.season || 0, source.episode || 0, source.position());
                          source.onSent();
                          onClose();
                        })
                      }
                    >
                      <Cast className="mr-1.5 inline h-3.5 w-3.5" />
                      Продолжить там
                    </button>
                  )}
                  {joined && host === d.addr ? (
                    <button type="button" className={button} onClick={() => room.leave()}>
                      Выйти
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={button}
                      onClick={() => {
                        room.join(d.addr, d.name);
                        onClose();
                      }}
                    >
                      <Users className="mr-1.5 inline h-3.5 w-3.5" />
                      Смотреть вместе
                    </button>
                  )}
                  <button type="button" className="px-1 text-xs text-slate-500 hover:text-slate-200" onClick={() => run("forget", async () => { await api.forgetDevice(d.addr); await load(false); })}>
                    Убрать
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>

        {adding !== null ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              void pair();
            }}
          >
            <p className="text-xs text-slate-400">
              Код показывает второе устройство: на телевизоре «Настройки → Телефон-пульт», на компьютере «Устройства → Показать код».
            </p>
            <div className="flex flex-wrap gap-2">
              <input className="input min-w-0 flex-1" placeholder="Адрес, например 192.168.1.20" aria-label="Адрес устройства" value={adding} onChange={(e) => setAdding(e.target.value)} />
              <input className="input w-28" inputMode="numeric" maxLength={6} placeholder="Код" aria-label="Код" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
              <button className="btn-primary" disabled={code.length !== 6 || !adding.trim() || busy === "pair"}>
                Подключить
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={scanning} onClick={() => void load(true)}>
              {scanning ? <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" /> : <Search className="mr-1.5 inline h-3.5 w-3.5" />}
              Найти в сети
            </button>
            <button type="button" className={button} onClick={() => setAdding("")}>
              Ввести адрес
            </button>
          </div>
        )}

        <div className="space-y-2 border-t border-white/8 pt-4">
          <p className="font-medium text-slate-100">Комната на этом компьютере</p>
          <p className="text-xs text-slate-400">
            Сюда могут войти телефоны и другие компьютеры. Для этого включите «Доступ с телефона» в настройках. Каждому компьютеру и телевизору нужен свой вход в kino.watch.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {joined && host === "" ? (
              <button type="button" className={button} onClick={() => room.leave()}>
                Выйти{state ? ` (в комнате ${state.members.length})` : ""}
              </button>
            ) : (
              <button
                type="button"
                className={button}
                onClick={() => {
                  room.join("", "");
                  onClose();
                }}
              >
                Открыть комнату
              </button>
            )}
            <button type="button" className={button} onClick={() => run("code", async () => setOwn((await api.pairCode()).code))}>
              Показать код
            </button>
            {own && <output className="kw-num text-lg font-semibold tracking-widest text-gold-300">{own}</output>}
          </div>
        </div>
        {note && <p role="alert" className="text-xs text-amber-200">{note}</p>}
      </div>
    </Modal>
  );
}
