// Picks accent and ambient colours from a poster (36-bin hue histogram).

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface AccentPreset {
  id: string;
  label: string;
  hex: string; // #RRGGBB (for adaptive, fallback neutral)
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: "adaptive", label: "Адаптивный", hex: "#E2E6EC" },
  { id: "ff60a5fa", label: "Синий", hex: "#60A5FA" },
  { id: "ff38bdf8", label: "Голубой", hex: "#38BDF8" },
  { id: "ff2dd4bf", label: "Бирюзовый", hex: "#2DD4BF" },
  { id: "ff6fbf73", label: "Зелёный", hex: "#6FBF73" },
  { id: "fffbbf24", label: "Жёлтый", hex: "#FBBF24" },
  { id: "ffffab40", label: "Оранжевый", hex: "#FFAB40" },
  { id: "fff87171", label: "Красный", hex: "#F87171" },
  { id: "fff472b6", label: "Розовый", hex: "#F472B6" },
  { id: "ffa78bfa", label: "Фиолетовый", hex: "#A78BFA" },
  { id: "ffffffff", label: "Белый", hex: "#FFFFFF" },
];

export const NEUTRAL_ACCENT: RGB = { r: 226, g: 230, b: 236 }; // #E2E6EC
export const DEFAULT_AMBIENT: RGB = { r: 11, g: 16, b: 24 }; // #0B1018

export function hexToRgb(hex: string): RGB {
  const clean = hex.replace(/^#/, "");
  const h = clean.length === 8 ? clean.slice(2) : clean;
  if (h.length !== 6) return NEUTRAL_ACCENT;
  const n = parseInt(h, 16);
  if (Number.isNaN(n)) return NEUTRAL_ACCENT;
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToCss(c: RGB): string {
  return `${c.r} ${c.g} ${c.b}`;
}

export function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const f = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r * (1 - f) + b.r * f),
    g: Math.round(a.g * (1 - f) + b.g * f),
    b: Math.round(a.b * (1 - f) + b.b * f),
  };
}

export function onAccentColor(c: RGB): string {
  const lum = (c.r / 255) * 0.2126 + (c.g / 255) * 0.7152 + (c.b / 255) * 0.0722;
  return lum > 0.55 ? "#0A0C10" : "#FFFFFF";
}

// 36-bin HSV dominant accent extractor
export function extractAccentFromRGBA(data: Uint8ClampedArray): RGB | null {
  const weights = new Float64Array(36);
  const sumR = new Float64Array(36);
  const sumG = new Float64Array(36);
  const sumB = new Float64Array(36);
  let opaque = 0;
  let colorful = 0;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 192) continue;
    opaque++;
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const max = Math.max(r, g, b);
    const diff = max - Math.min(r, g, b);
    const sat = max === 0 ? 0 : diff / max;
    if (max < 0.09 || sat < 0.13) continue;
    colorful++;

    let h = 0;
    if (max === r) h = (g - b) / diff;
    else if (max === g) h = (b - r) / diff + 2;
    else h = (r - g) / diff + 4;

    const bin = Math.floor((((h * 60 + 360) % 360) / 10)) % 36;
    const w = (sat * 0.35 + 0.65) * (max * 0.35 + 0.65);
    weights[bin] += w;
    sumR[bin] += r * w;
    sumG[bin] += g * w;
    sumB[bin] += b * w;
  }

  if (opaque === 0 || colorful < Math.max(1, opaque * 0.025)) return null;

  let best = 0;
  let bestScore = -1;
  for (let i = 0; i < 36; i++) {
    const score = weights[i] + (weights[(i + 35) % 36] + weights[(i + 1) % 36]) * 0.75;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }

  let tw = 0, tr = 0, tg = 0, tb = 0;
  for (let d = -1; d <= 1; d++) {
    const idx = (best + d + 36) % 36;
    tw += weights[idx];
    tr += sumR[idx];
    tg += sumG[idx];
    tb += sumB[idx];
  }
  if (tw === 0) return null;

  const r = tr / tw, g = tg / tw, b = tb / tw;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta <= 1e-4) return null;

  const targetSat = Math.max(0.28, Math.min(0.56, delta / max));
  const targetVal = Math.max(0.88, Math.min(0.95, max));
  const invSat = 1 - targetSat;
  const rawRgb = {
    r: Math.round(((((r - min) * targetSat) / delta) + invSat) * targetVal * 255),
    g: Math.round(((((g - min) * targetSat) / delta) + invSat) * targetVal * 255),
    b: Math.round(((((b - min) * targetSat) / delta) + invSat) * targetVal * 255),
  };
  // Soften crimson/red hues slightly toward coral so adaptive UI badges
  // never look like dark "error red" alerts on dark surfaces.
  if (rawRgb.r > 190 && rawRgb.g < 145 && rawRgb.b < 145) {
    return mixRgb(rawRgb, { r: 245, g: 220, b: 210 }, 0.28);
  }
  return rawRgb;
}

// Dark atmospheric ambient tint
export function extractAmbientFromRGBA(data: Uint8ClampedArray): RGB {
  let tw = 0, sr = 0, sg = 0, sb = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 160) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max < 24 || min > 228) continue;
    const w = (max - min) / 255 + 0.2;
    sr += r * w;
    sg += g * w;
    sb += b * w;
    tw += w;
  }
  if (tw === 0) return DEFAULT_AMBIENT;
  return {
    r: Math.round((sr / tw) * 0.17 + 8),
    g: Math.round((sg / tw) * 0.17 + 9),
    b: Math.round((sb / tw) * 0.17 + 12),
  };
}

const swatchCache = new Map<string, { accent: RGB; ambient: RGB }>();

export function extractPosterSwatch(url: string): Promise<{ accent: RGB; ambient: RGB }> {
  const hit = swatchCache.get(url);
  if (hit) return Promise.resolve(hit);

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const w = 36;
        const h = 54;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve({ accent: NEUTRAL_ACCENT, ambient: DEFAULT_AMBIENT });
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const pixels = ctx.getImageData(0, 0, w, h).data;
        const accent = extractAccentFromRGBA(pixels) || NEUTRAL_ACCENT;
        const ambient = extractAmbientFromRGBA(pixels);
        const swatch = { accent, ambient };
        if (swatchCache.size > 200) {
          const first = swatchCache.keys().next().value;
          if (first) swatchCache.delete(first);
        }
        swatchCache.set(url, swatch);
        resolve(swatch);
      } catch {
        resolve({ accent: NEUTRAL_ACCENT, ambient: DEFAULT_AMBIENT });
      }
    };
    img.onerror = () => resolve({ accent: NEUTRAL_ACCENT, ambient: DEFAULT_AMBIENT });
    img.src = url;
  });
}

// Applies the active accent & ambient colors to :root CSS variables so the
// whole theme follows them.
export function applyPalette(accent: RGB, ambient?: RGB) {
  const root = document.documentElement;
  const light200 = mixRgb(accent, { r: 255, g: 255, b: 255 }, 0.55);
  const light300 = mixRgb(accent, { r: 255, g: 255, b: 255 }, 0.30);
  const dark600 = mixRgb(accent, { r: 0, g: 0, b: 0 }, 0.20);

  root.style.setProperty("--kw-accent", rgbToCss(accent));
  root.style.setProperty("--kw-on-accent", onAccentColor(accent));
  root.style.setProperty("--c-gold-200", rgbToCss(light200));
  root.style.setProperty("--c-gold-300", rgbToCss(light300));
  root.style.setProperty("--c-gold-400", rgbToCss(accent));
  root.style.setProperty("--c-gold-500", rgbToCss(accent));
  root.style.setProperty("--c-gold-600", rgbToCss(dark600));
  root.style.setProperty("--bg-glow-1", `rgba(${accent.r}, ${accent.g}, ${accent.b}, 0.14)`);
  root.style.setProperty("--selection", `rgba(${accent.r}, ${accent.g}, ${accent.b}, 0.28)`);
  root.style.setProperty(
    "--kw-shadow-glow",
    `0 0 0 1px rgba(${accent.r}, ${accent.g}, ${accent.b}, 0.25), 0 10px 36px -10px rgba(${accent.r}, ${accent.g}, ${accent.b}, 0.45)`,
  );
  if (ambient) {
    root.style.setProperty("--kw-ambient", rgbToCss(ambient));
    root.style.setProperty("--bg-glow-2", `rgba(${Math.min(255, ambient.r * 3)}, ${Math.min(255, ambient.g * 3)}, ${Math.min(255, ambient.b * 3)}, 0.22)`);
  }
}

export function applyPresetAccent(presetId: string) {
  if (presetId === "adaptive") {
    applyPalette(hexToRgb("#60A5FA"), DEFAULT_AMBIENT);
    return;
  }
  const found = ACCENT_PRESETS.find((p) => p.id === presetId);
  applyPalette(hexToRgb(found?.hex || "#60A5FA"), DEFAULT_AMBIENT);
}
