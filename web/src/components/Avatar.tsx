import {
  Anchor, Aperture, Bike, Bird, Bot, Cat, Clapperboard, Coffee, Compass, Crown, Dog, Fish,
  Flame, Gamepad2, Ghost, Guitar, Leaf, Moon, Mountain, Rabbit, Rocket, Snowflake, Sun, Turtle,
  type LucideIcon,
} from "lucide-react";
import clsx from "clsx";

// Drawn from an icon on a gradient, so no picture files are shipped.
const AVATARS: [LucideIcon, string, string][] = [
  [Clapperboard, "#1d4ed8", "#60a5fa"], [Rocket, "#4c1d95", "#a78bfa"], [Cat, "#0f766e", "#5eead4"],
  [Dog, "#9a3412", "#fdba74"], [Ghost, "#334155", "#94a3b8"], [Crown, "#a16207", "#fde047"],
  [Mountain, "#155e75", "#67e8f9"], [Moon, "#1e1b4b", "#818cf8"], [Sun, "#c2410c", "#fcd34d"],
  [Flame, "#991b1b", "#fb923c"], [Leaf, "#166534", "#86efac"], [Snowflake, "#0369a1", "#bae6fd"],
  [Gamepad2, "#86198f", "#f0abfc"], [Guitar, "#7c2d12", "#fca5a5"], [Bot, "#374151", "#67e8f9"],
  [Bird, "#0e7490", "#a7f3d0"], [Fish, "#1e3a8a", "#38bdf8"], [Rabbit, "#9d174d", "#fbcfe8"],
  [Turtle, "#3f6212", "#bef264"], [Compass, "#78350f", "#fcd34d"], [Anchor, "#172554", "#93c5fd"],
  [Aperture, "#581c87", "#f472b6"], [Bike, "#065f46", "#fde68a"], [Coffee, "#451a03", "#d6a77a"],
];

export const AVATAR_IDS = AVATARS.map((_, i) => String(i + 1));

// Avatar shows a built-in avatar by its id. Ids saved by earlier versions were
// file names with a number in them; they map onto the current set.
export function Avatar({ id, className }: { id: string; className?: string }) {
  const n = Number(/\d+/.exec(id)?.[0] || 1);
  const [Icon, from, to] = AVATARS[(Math.max(1, n) - 1) % AVATARS.length];
  return (
    <span
      className={clsx("grid place-items-center", className)}
      style={{ background: `linear-gradient(135deg, ${from}, ${to})` }}
      aria-hidden="true"
    >
      <Icon className="h-3/5 w-3/5 text-pure" strokeWidth={1.8} />
    </span>
  );
}
