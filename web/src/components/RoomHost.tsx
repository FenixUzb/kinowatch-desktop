import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import type { DiscoverItem } from "../api";
import { room, useRoom, type RoomState } from "../lib/room";
import { QuickPlayer } from "./QuickPlayer";

// RoomHost opens what the room plays, wherever in the app the viewer is, and
// shows that the room is still there after the player was closed.
export function RoomHost() {
  const { joined, online, error, hostName, state } = useRoom();
  const [opened, setOpened] = useState<RoomState | null>(null);
  const handled = useRef(-1);

  useEffect(() => {
    if (!joined) {
      handled.current = -1;
      return;
    }
    if (!state?.id || state.openRev === handled.current) return;
    const joining = handled.current === -1;
    handled.current = state.openRev;
    if (state.by === room.member && !joining) return;
    const cur = room.player;
    if (cur?.id === state.id) {
      if (cur.season === state.season && cur.episode === state.episode) return;
      cur.change?.(state.season, state.episode);
      return;
    }
    cur?.close();
    setOpened(state);
  }, [joined, state]);

  return (
    <>
      {opened && (
        <QuickPlayer
          key={`${opened.id}:${opened.openRev}`}
          item={{ id: opened.id, title: opened.title, type: opened.type, isSerial: opened.season > 0 } as DiscoverItem}
          season={opened.season || undefined}
          episode={opened.episode || undefined}
          onClose={() => setOpened(null)}
        />
      )}
      {joined && (
        <div className="fixed bottom-4 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border border-white/10 bg-ink-850 py-2 pl-4 pr-2 text-sm text-slate-200 shadow-2xl" role="status">
          <Users className="h-4 w-4 text-gold-400" />
          <span className="max-w-[50vw] truncate">
            {online ? `Смотрите вместе${hostName ? `: ${hostName}` : ""} · ${state?.members.length || 1}` : error || "Нет связи с комнатой"}
          </span>
          <button type="button" className="rounded-full bg-white/8 px-3 py-1.5 text-xs hover:bg-white/14" onClick={() => room.leave()}>
            Выйти
          </button>
        </div>
      )}
    </>
  );
}
