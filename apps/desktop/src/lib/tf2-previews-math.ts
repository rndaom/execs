import { FOV_MAX, FOV_MIN } from "./gameplay-ui";

/**
 * Pure optical math for TF2's 4:3-normalized fov_desired (75°–90°) and
 * viewmodel capture lookup. Kept free of image imports so tests run fast.
 */

export const TF2_FOV_CAPTURE_DEG = 90;
export const TF2_STOCK_FOV_DEG = FOV_MIN;

export function clampTf2WorldFov(fov: number): number {
  if (!Number.isFinite(fov)) return FOV_MAX;
  return Math.max(FOV_MIN, Math.min(FOV_MAX, fov));
}

/** Optical scale relative to the 90° capture: 90° -> 1.0, 75° -> ~1.303. */
export function tf2FovZoomScale(fov: number): number {
  const clamped = clampTf2WorldFov(fov);
  const captureTan = Math.tan(((TF2_FOV_CAPTURE_DEG / 2) * Math.PI) / 180);
  const currentTan = Math.tan(((clamped / 2) * Math.PI) / 180);
  return captureTan / currentTan;
}

/** Inner 75° stock reference box size as a percentage of the current frame. */
export function tf2StockFramePct(fov: number): number {
  const clamped = clampTf2WorldFov(fov);
  const stockTan = Math.tan(((TF2_STOCK_FOV_DEG / 2) * Math.PI) / 180);
  const currentTan = Math.tan(((clamped / 2) * Math.PI) / 180);
  return Math.min(100, (stockTan / currentTan) * 100);
}

/** Horizontal view width gain over stock 75°, in whole percent (0% to 30%). */
export function tf2FovGainPct(fov: number): number {
  const clamped = clampTf2WorldFov(fov);
  const stockTan = Math.tan(((TF2_STOCK_FOV_DEG / 2) * Math.PI) / 180);
  const currentTan = Math.tan(((clamped / 2) * Math.PI) / 180);
  return Math.max(0, Math.round(((currentTan - stockTan) / stockTan) * 100));
}

/** Effective 16:9 horizontal FOV produced by Source's 4:3 fov_desired (75° -> 91°, 90° -> 106°). */
export function tf2ActualHorizontalFov(fov: number): number {
  const clamped = clampTf2WorldFov(fov);
  const half43 = Math.tan(((clamped / 2) * Math.PI) / 180);
  const half169 = half43 * (4 / 3);
  return Math.round((2 * Math.atan(half169) * 180) / Math.PI);
}

export const VIEWMODEL_FOV_STOPS = [54, 70, 90, 110] as const;
export type ViewmodelFovStop = (typeof VIEWMODEL_FOV_STOPS)[number];

/** Nearest captured viewmodel FOV stop for a live slider value. */
export function nearestViewmodelStop(fov: number): ViewmodelFovStop {
  if (!Number.isFinite(fov)) return 70;
  let best: ViewmodelFovStop = VIEWMODEL_FOV_STOPS[0];
  let bestDist = Math.abs(fov - best);
  for (const stop of VIEWMODEL_FOV_STOPS) {
    const dist = Math.abs(fov - stop);
    if (dist < bestDist) {
      best = stop;
      bestDist = dist;
    }
  }
  return best;
}

export type ComfigPreviewPreset = "ultra" | "high" | "medium" | "low";

export const COMFIG_PREVIEW_PRESETS: readonly ComfigPreviewPreset[] = [
  "ultra",
  "high",
  "medium",
  "low",
];

/** Default comparison pair for the Comfig preset comparator. */
export function defaultPresetComparePair(selected: string): {
  left: ComfigPreviewPreset;
  right: ComfigPreviewPreset;
} {
  if (selected === "low" || selected === "medium" || selected === "high") {
    return { left: "ultra", right: selected };
  }
  return { left: "low", right: "ultra" };
}
