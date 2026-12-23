// Icons of the player controls.
import {
  ChevronLeft, Ellipsis, List, Maximize, Moon, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward,
  StepForward, Volume2,
} from "lucide-react";
import type { LevelerMode } from "../lib/prefs";

type Props = { className?: string };

export const PlayerIconBack = ({ className = "h-5 w-5" }: Props) => <ChevronLeft className={className} />;
export const PlayerIconPlay = ({ className = "h-6 w-6" }: Props) => <Play className={className} fill="currentColor" />;
export const PlayerIconPause = ({ className = "h-6 w-6" }: Props) => <Pause className={className} fill="currentColor" />;
export const PlayerIconPrev = ({ className = "h-5 w-5" }: Props) => <SkipBack className={className} fill="currentColor" />;
export const PlayerIconNext = ({ className = "h-5 w-5" }: Props) => <SkipForward className={className} fill="currentColor" />;
export const PlayerIconZoom = ({ className = "h-[18px] w-[18px]" }: Props) => <Maximize className={className} />;
export const PlayerIconEpisodes = ({ className = "h-[17px] w-[17px]" }: Props) => <List className={className} />;
export const PlayerIconSpeaker = ({ className = "h-[19px] w-[19px]" }: Props) => <Volume2 className={className} />;
export const PlayerIconSkipKey = ({ className = "h-[18px] w-[18px]" }: Props) => <StepForward className={className} />;
export const PlayerIconMore = ({ className = "h-[18px] w-[18px]" }: Props) => <Ellipsis className={className} />;

export function PlayerIconSeek15({ forward = false, className = "h-7 w-7" }: Props & { forward?: boolean }) {
  const Arrow = forward ? RotateCw : RotateCcw;
  return (
    <span className={`relative grid place-items-center ${className}`} aria-hidden="true">
      <Arrow className="h-full w-full" strokeWidth={1.6} />
      <span className="kw-num absolute text-[8px] font-bold leading-none">15</span>
    </span>
  );
}

// The moon is filled when the volume leveler works at full strength.
export const PlayerIconMoon = ({ mode, className = "h-5 w-5" }: Props & { mode: LevelerMode }) => (
  <Moon className={className} fill={mode === "strong" ? "currentColor" : "none"} />
);

export function PlayerIconSubBadge({ code, active }: { code: string | null; active: boolean }) {
  return (
    <span
      className={`rounded border-2 px-1 py-0.5 text-[9px] font-bold leading-none ${
        active ? "border-[#7FBCFF] text-[#7FBCFF]" : "border-current"
      }`}
    >
      {code || "CC"}
    </span>
  );
}
