export type Rgba = [number, number, number, number];
export type Box = { x: number; y: number; w: number; h: number };

export const WHITE: Rgba = [255, 255, 255, 255];
export const css = (c: Rgba) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;

export const meet = (a: Box, b: Box): Box => {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x),
    h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y),
  };
};
export const join = (a: Box | null, b: Box): Box => {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
};

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const BACKDROPS = Array.from({ length: 7 }, (_, i) => 0.06 + (i * 0.59) / 6);
const MIDDLE = 0.355;
const SPREAD = BACKDROPS.reduce((sum, b) => sum + (b - MIDDLE) ** 2, 0);
const blends = new Map<string, Rgba>();

/**
 * The game mixes see-through colours in linear light and a canvas does not. Returns the colour and
 * alpha that come closest to the game's result over backgrounds from dark to fairly bright. Pictures
 * arrive with the same change already made.
 */
export function blend(c: Rgba, alpha = 1): Rgba {
  const a = (c[3] / 255) * alpha;
  if (a > 0.996 || a < 0.004) return [c[0], c[1], c[2], a * 255];
  const key = `${c[0]},${c[1]},${c[2]},${a.toFixed(3)}`;
  const known = blends.get(key);
  if (known) return known;
  let slope = 0;
  const level = [c[0], c[1], c[2]].map((v) => {
    const seen = BACKDROPS.map((b) => toSrgb(a * toLinear(v / 255) + (1 - a) * toLinear(b)));
    const mid = seen.reduce((sum, s) => sum + s, 0) / seen.length;
    slope += seen.reduce((sum, s, i) => sum + (BACKDROPS[i] - MIDDLE) * (s - mid), 0) / SPREAD / 3;
    return mid;
  });
  const al = Math.min(1, Math.max(0.004, 1 - slope));
  const [r, g, b] = level.map((v) =>
    Math.round(Math.min(1, Math.max(0, (v - (1 - al) * MIDDLE) / al)) * 255),
  );
  const out: Rgba = [r, g, b, al * 255];
  if (blends.size > 4000) blends.clear();
  blends.set(key, out);
  return out;
}

export type Glyph = { char: string; at: number; font: string };

const bitmaps = new Map<string, HTMLCanvasElement>();

/** Letters with the game's own blur and scanlines. `pad` is the room left on every side. */
export function softText(
  glyphs: Glyph[],
  size: { w: number; h: number; base: number; pad: number },
  c: Rgba,
  blur: number,
  scan: number,
): HTMLCanvasElement {
  const key = JSON.stringify([glyphs, size, c, blur, scan]);
  const known = bitmaps.get(key);
  if (known) return known;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(size.w) + size.pad * 2;
  canvas.height = Math.ceil(size.h) + size.pad * 2;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return canvas;
  g.fontKerning = "none";
  g.fillStyle = "#fff";
  for (const glyph of glyphs) {
    g.font = glyph.font;
    g.fillText(glyph.char, glyph.at + size.pad, size.base + size.pad);
  }
  const { width, height } = canvas;
  const image = g.getImageData(0, 0, width, height);
  let from = new Float32Array(width * height);
  for (let i = 0; i < from.length; i++) from[i] = image.data[i * 4 + 3];
  if (blur > 0) {
    const sigma = 0.683 * blur;
    const share = Array.from({ length: blur * 2 + 1 }, (_, i) =>
      Math.exp(-((i - blur) ** 2) / (2 * sigma * sigma)),
    );
    const sum = share.reduce((a, n) => a + n, 0);
    for (const step of [1, width]) {
      const to = new Float32Array(from.length);
      for (let i = 0; i < to.length; i++) {
        let v = 0;
        for (let k = -blur; k <= blur; k++) v += (from[i + k * step] ?? 0) * share[k + blur];
        to[i] = v / sum;
      }
      from = to;
    }
  }
  const ramp: Rgba[] = [];
  for (let i = 0; i < from.length; i++) {
    const lit = scan < 2 || (Math.floor(i / width) - size.pad) % scan === 0;
    const level = Math.min(255, Math.round(from[i]));
    if (level <= 0) {
      image.data[i * 4 + 3] = 0;
      continue;
    }
    const slot = lit ? level : level + 256;
    const dim = lit ? 1 : 1 / scan;
    ramp[slot] ??= blend([c[0] * dim, c[1] * dim, c[2] * dim, (level * c[3]) / 255]);
    image.data.set(ramp[slot], i * 4);
  }
  g.putImageData(image, 0, 0);
  if (bitmaps.size > 200) bitmaps.clear();
  bitmaps.set(key, canvas);
  return canvas;
}
