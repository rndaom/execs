import { useEffect, useMemo, useRef, useState } from "react";
import type { StockCrosshairSprite } from "../lib/bridge";
import { parseDesign } from "../lib/crosshair-designer";
import { crosshairLabel } from "../lib/crosshair-labels";
import { presetDesign } from "../lib/crosshair-presets";
import {
  type CrosshairDraft,
  crosshairNeedsPack,
  EXTERNAL_CROSSHAIR_CHOICE,
  TF2_DEFAULT_CHOICE,
  tf2CrosshairFile,
} from "../lib/crosshair-ui";
import { weaponCrosshair } from "../lib/scene-ui";
import type { PanelHost } from "../scene/panel/host";
import { crosshairPixelsFor, type PreviewPixels } from "./crosshairPixels";
import { designLibrary, ownCrosshairs } from "./crosshairSave";

/** What the scene draws in place of the crosshair in use. */
export type CrosshairLook = { name: string; pixels: PreviewPixels | null };

/** The profile's crosshair for the panel beside the scene. */
export function useCrosshair(
  host: PanelHost,
  stockSprites: Record<string, StockCrosshairSprite> | null,
) {
  const { detail, weapon, crosshair, aim } = host;
  const { draft, live, color, saved, previewFor } = crosshair;
  const record = detail.crosshair ?? null;

  const designs = useMemo(() => designLibrary(draft.design), [draft.design]);
  const weaponOwn = useMemo(() => weaponCrosshair(stockSprites, weapon), [stockSprites, weapon]);
  const pixelsFor = (name: string): PreviewPixels | null =>
    name === TF2_DEFAULT_CHOICE
      ? weaponOwn
      : crosshairPixelsFor(name, { previewFor, stockSprites, customRgba: draft.customRgba });

  const blocked = host.ready ? host.blocked : "This profile is still being read.";
  /** One setting is enough: no pack before or after. */
  const plain = (next: CrosshairDraft) =>
    !saved.live && !crosshairNeedsPack(next) && !crosshairNeedsPack(draft);
  const main = (current: CrosshairDraft, name: string): CrosshairDraft => ({
    ...current,
    shape: name,
    // A weapon that now has the main crosshair is no exception.
    assignments: Object.fromEntries(
      Object.entries(current.assignments).filter(([, value]) => value !== name),
    ),
  });

  return {
    draft,
    color,
    own: ownCrosshairs(draft),
    /** The pack's record, on or off. */
    record,
    /** The pack draws the crosshair. */
    live,
    exceptions: Object.keys(draft.assignments).length,
    /** Choices for single weapons kept with a pack that is off. */
    earlier: crosshair.earlier,
    external:
      draft.shape === EXTERNAL_CROSSHAIR_CHOICE || saved.draft.shape === EXTERNAL_CROSSHAIR_CHOICE,
    pixelsFor,
    labelFor: (name: string) => crosshairLabel(name, designs),
    designFor: (name: string) => presetDesign(name) ?? parseDesign(designs[name]),
    /** Why the pack can't change now, or null. */
    blocked,
    /** Why this can't be the main crosshair now, or null. */
    blockedFor: (name: string) => (host.ready && plain(main(draft, name)) ? null : blocked),
    /** What is shown was not saved. */
    failed: crosshair.failed,
    retry: () => void crosshair.flush(),
    discard: crosshair.discard,
    pickMain: (name: string) => crosshair.change((current) => main(current, name)),
    change: (next: CrosshairDraft) => crosshair.change(() => next),
    remove: crosshair.remove,
    saveDesign: crosshair.saveDesign,
    addImage: crosshair.addImage,
    addVtf: crosshair.addVtf,
    rebuild: () => void crosshair.rebuild(),
    /** Everything the pack holds, for good. */
    removeAll: () => {
      void host
        .write(async () => void (await host.api.removeCrosshairs()), {
          success: "Custom crosshairs deleted",
          failure: "Could not delete the custom crosshairs",
        })
        .then((done) => {
          if (done) crosshair.forget();
        });
    },
    /** Draws `next` in the scene until the panel closes. */
    show: ({ name, pixels }: CrosshairLook) => {
      const file = tf2CrosshairFile(name);
      aim.show({ pixels, file: !live && file !== null && file !== "" });
    },
  };
}

export type CrosshairUse = ReturnType<typeof useCrosshair>;

/** Points the scene at the crosshair under the pointer, or at the one `rest` names. */
export function useCrosshairLook(use: CrosshairUse, rest: CrosshairLook) {
  const [tried, setTried] = useState<string | null>(null);
  const name = tried ?? rest.name;
  const pixels = tried === null ? rest.pixels : use.pixelsFor(tried);
  const { show, live } = use;
  const latest = useRef(show);
  latest.current = show;
  const shown = useRef(pixels);
  shown.current = pixels;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another picture is one with other pixels.
  useEffect(() => latest.current({ name, pixels: shown.current }), [name, pixels?.rgba, live]);
  return setTried;
}
