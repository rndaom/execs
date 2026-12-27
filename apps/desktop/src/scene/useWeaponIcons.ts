import { useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";

const BATCH = 12;

/** TF2's own backpack pictures for these paths, as they arrive. */
export function useWeaponIcons(
  api: Pick<Api, "getInventoryIcons">,
  paths: readonly string[],
): Record<string, string> {
  const [icons, setIcons] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = paths.join("|");
  useEffect(() => {
    const missing = key.split("|").filter((path) => path && !asked.current.has(path));
    for (const path of missing) asked.current.add(path);
    void (async () => {
      for (let start = 0; start < missing.length && mounted.current; start += BATCH) {
        const images = await api
          .getInventoryIcons(missing.slice(start, start + BATCH))
          .catch(() => ({}) as Awaited<ReturnType<Api["getInventoryIcons"]>>);
        if (!mounted.current) return;
        const next: Record<string, string> = {};
        for (const [path, image] of Object.entries(images)) {
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext("2d");
          if (!context) continue;
          const pixels = context.createImageData(image.width, image.height);
          pixels.data.set(image.rgba);
          context.putImageData(pixels, 0, 0);
          next[path] = canvas.toDataURL();
        }
        setIcons((current) => ({ ...current, ...next }));
      }
    })();
  }, [api, key]);
  return icons;
}
