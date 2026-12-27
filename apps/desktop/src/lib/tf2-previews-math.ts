export type ComfigPreviewPreset = "ultra" | "high" | "medium" | "low";

export const COMFIG_PREVIEW_PRESETS: readonly ComfigPreviewPreset[] = [
  "ultra",
  "high",
  "medium",
  "low",
];

function isPreviewPreset(id: string): id is ComfigPreviewPreset {
  return COMFIG_PREVIEW_PRESETS.some((preset) => preset === id);
}

/** Which two presets' pictures to compare: the one in use against the one looked at. */
export function presetComparePair(
  current: string,
  looked: string,
): { left: ComfigPreviewPreset; right: ComfigPreviewPreset } {
  const right = isPreviewPreset(looked) ? looked : isPreviewPreset(current) ? current : "ultra";
  if (isPreviewPreset(current) && current !== right) return { left: current, right };
  return { left: right === "ultra" ? "low" : "ultra", right };
}
