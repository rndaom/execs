import type { StockCrosshairSprite } from "../lib/bridge";
import { isCrosshairPreset, presetPixels } from "../lib/crosshair-presets";
import { fileCrosshairSize } from "../lib/crosshair-size";
import {
  CROSSHAIR_CANVAS_SIZE,
  CUSTOM_CROSSHAIR_SHAPE,
  isBuiltinCrosshairShape,
  renderCrosshairRgba,
  tf2CrosshairFile,
} from "../lib/crosshair-ui";
import { stockCrosshairRgba } from "../lib/stock-crosshair-shapes";

export type PreviewPixels = { width: number; height: number; rgba: number[] | Uint8ClampedArray };

/** A colour as dark as this reads better on a light ground than on the app's own. */
const DARK = 0.16;

/** How light a colour looks, from 0 to 1. */
function luminance(red: number, green: number, blue: number): number {
  const [r, g, b] = [red, green, blue].map((value) =>
    value <= 10 ? value / 3294 : ((value / 255 + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Even the lightest solid pixel of this picture is dark. */
export function isDark(rgba: number[] | Uint8ClampedArray): boolean {
  let solid = 0;
  for (let at = 3; at < rgba.length; at += 4) solid = Math.max(solid, rgba[at]);
  if (solid === 0) return false;
  for (let at = 0; at < rgba.length; at += 4)
    if (rgba[at + 3] >= solid / 2 && luminance(rgba[at], rgba[at + 1], rgba[at + 2]) > DARK)
      return false;
  return true;
}

const builtinCache = new Map<string, PreviewPixels>();
const stockFallbackCache = new Map<string, PreviewPixels | null>();

function square(rgba: Uint8ClampedArray): PreviewPixels {
  return { width: CROSSHAIR_CANVAS_SIZE, height: CROSSHAIR_CANVAS_SIZE, rgba };
}

/**
 * One answer to "what does this crosshair look like" for every picture on the
 * page: execs shapes, TF2's own sprites (decoded from the player's files, or
 * their known geometry until then), the legacy imported image and every
 * library entry. `tf-default` and external materials have no single picture.
 */
export function crosshairPixelsFor(
  name: string,
  {
    previewFor,
    stockSprites,
    customRgba,
  }: {
    previewFor: (name: string) => PreviewPixels | null;
    stockSprites: Record<string, StockCrosshairSprite> | null;
    customRgba: number[] | null;
  },
): PreviewPixels | null {
  const file = tf2CrosshairFile(name);
  if (file !== null) {
    if (file === "") return null;
    const sprite = stockSprites?.[file];
    if (sprite) return sprite;
    if (!stockFallbackCache.has(file)) {
      const rgba = stockCrosshairRgba(file);
      stockFallbackCache.set(file, rgba ? square(rgba) : null);
    }
    return stockFallbackCache.get(file) ?? null;
  }
  if (isCrosshairPreset(name)) {
    // Stable objects, so pictures repaint only when something changes.
    let cached = builtinCache.get(name);
    const rgba = cached ? null : presetPixels(name);
    if (!cached && rgba) {
      cached = square(rgba);
      builtinCache.set(name, cached);
    }
    return cached ?? null;
  }
  if (name === CUSTOM_CROSSHAIR_SHAPE) {
    return customRgba
      ? { width: CROSSHAIR_CANVAS_SIZE, height: CROSSHAIR_CANVAS_SIZE, rgba: customRgba }
      : previewFor(name);
  }
  if (isBuiltinCrosshairShape(name)) {
    let cached = builtinCache.get(name);
    if (!cached) {
      cached = square(renderCrosshairRgba(name));
      builtinCache.set(name, cached);
    }
    return cached;
  }
  return previewFor(name);
}

/**
 * How many game pixels `CrosshairThumb` stands for, so that the crosshair in it
 * comes out as large as TF2 draws it. A weapon script scales the sprite;
 * `cl_crosshair_file` always covers the same square.
 */
export function crosshairThumbSize(
  pixels: PreviewPixels | null,
  scale: number,
  file: boolean,
): number {
  const sprite = Math.max(1, pixels?.width ?? 0, pixels?.height ?? 0);
  // The thumb shrinks a larger sprite to fit.
  const canvas = Math.max(CROSSHAIR_CANVAS_SIZE, sprite);
  return file ? (fileCrosshairSize(scale) * canvas) / sprite : (canvas * scale) / 32;
}
