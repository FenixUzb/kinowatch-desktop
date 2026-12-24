import Hls from "hls.js";

// Frames for the seek bar: a second, hidden player loads the lowest quality of
// the same episode, only where the pointer goes, and keeps the pictures.

const STEP = 10; // one picture per this many seconds
const KEEP = 240;
const WIDTH = 240;

export const frameSlot = (time: number) => Math.max(0, Math.floor(time / STEP));

// passiveUrl marks a proxied link as "not what is being watched", so that the
// server neither moves its read-ahead there nor drops what it holds.
export const passiveUrl = (url: string) => url.replace(/\/api\/hls\?(?!p=1)/, "/api/hls?p=1&");

interface LevelLike {
  width?: number;
  bitrate?: number;
  videoCodec?: string;
  url?: string | string[];
  uri?: string;
}

// The smallest picture that is still wide enough for the preview.
export function previewLevelUrl(levels: LevelLike[] | undefined): string {
  const usable = (levels || []).filter((l) => !/hvc1|hev1|av01|dvh/i.test(l.videoCodec || ""));
  const best = [...usable].sort((a, b) => (a.width || a.bitrate || 0) - (b.width || b.bitrate || 0));
  const l = best.find((x) => (x.width || WIDTH) >= WIDTH) || best[0];
  return l?.uri || (Array.isArray(l?.url) ? l.url[0] : l?.url) || "";
}

export class SeekFrames {
  private readonly frames = new Map<number, HTMLCanvasElement>();
  private readonly video = document.createElement("video");
  private hls: Hls | null = null;
  private wanted = -1;
  private loading = -1;
  private timer = 0;
  private dead = false;

  constructor(
    private readonly src: string,
    private readonly onFrame: () => void,
  ) {
    this.video.muted = true;
    this.video.preload = "auto";
    this.video.addEventListener("seeked", this.grab);
    this.video.addEventListener("loadeddata", this.grab);
  }

  get(time: number): HTMLCanvasElement | null {
    return this.frames.get(frameSlot(time)) || null;
  }

  request(time: number) {
    const slot = frameSlot(time);
    this.wanted = slot;
    if (this.dead || this.frames.has(slot)) return;
    // Sweeping along the bar must not load everything on the way.
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(this.load, 120);
  }

  private load = () => {
    if (this.dead || this.loading >= 0 || this.wanted < 0 || this.frames.has(this.wanted)) return;
    this.loading = this.wanted;
    const at = this.loading * STEP + 0.1;
    if (!this.hls) {
      this.hls = new Hls({ startPosition: at, maxBufferLength: 1, maxMaxBufferLength: 2, backBufferLength: 0, enableWorker: false });
      this.hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) this.stop(); // the time alone is still shown
      });
      this.hls.attachMedia(this.video);
      this.hls.loadSource(passiveUrl(this.src));
      return;
    }
    this.video.currentTime = at;
  };

  private grab = () => {
    const v = this.video;
    if (this.dead || this.loading < 0 || !v.videoWidth || v.readyState < 2 || v.seeking) return;
    if (Math.abs(v.currentTime - this.loading * STEP) > STEP) return; // still at the start
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = Math.round((WIDTH * v.videoHeight) / v.videoWidth);
    canvas.getContext("2d")?.drawImage(v, 0, 0, canvas.width, canvas.height);
    this.frames.set(this.loading, canvas);
    if (this.frames.size > KEEP) this.frames.delete(this.frames.keys().next().value!);
    this.loading = -1;
    this.onFrame();
    this.load(); // the pointer may have moved on meanwhile
  };

  private stop() {
    this.dead = true;
    window.clearTimeout(this.timer);
    this.hls?.destroy();
    this.hls = null;
    this.video.removeAttribute("src");
  }

  destroy() {
    this.stop();
    this.frames.clear();
  }
}
