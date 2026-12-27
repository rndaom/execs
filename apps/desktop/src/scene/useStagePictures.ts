import { useEffect, useState } from "react";
import type { SceneClassId } from "../lib/scene-ui";
import type { Stage, Worn } from "./stage";

const SIZE = 120;
const KEPT = 80;
/** Pictures already drawn, for as long as the stage that drew them. */
const drawn = new WeakMap<Stage, Map<string, string>>();

export function stagePictureKey(cls: SceneClassId, { item, look, rev }: Worn): string {
  return [cls, item, look.kind, look.kind === "mod" ? look.id : "", rev].join("|");
}

/** Small pictures of one class or weapon in each of these looks, as they are drawn. */
export function useStagePictures(
  stage: Stage | null,
  cls: SceneClassId,
  worn: readonly Worn[],
): (worn: Worn) => string | undefined {
  const [, setCount] = useState(0);
  const key = worn.map((entry) => stagePictureKey(cls, entry)).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key says everything `worn` does.
  useEffect(() => {
    if (!stage) return;
    const pictures = drawn.get(stage) ?? new Map<string, string>();
    drawn.set(stage, pictures);
    let current = true;
    void (async () => {
      for (const entry of worn) {
        const id = stagePictureKey(cls, entry);
        if (pictures.has(id)) continue;
        // One at a time, so leaving the list leaves the rest undrawn.
        const url = await stage.picture(cls, entry, SIZE).then(asUrl, () => null);
        if (url) pictures.set(id, url);
        if (!current) return;
        const oldest = pictures.keys().next().value;
        if (pictures.size > KEPT && oldest) pictures.delete(oldest);
        setCount((count) => count + 1);
      }
    })();
    return () => {
      current = false;
    };
  }, [stage, cls, key]);
  return (entry) => (stage ? drawn.get(stage)?.get(stagePictureKey(cls, entry)) : undefined);
}

function asUrl(bitmap: ImageBitmap): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  context?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context ? canvas.toDataURL() : null;
}
