import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { Api } from "./api";
import type { GameBananaMod, ModRecord } from "./bridge";
import { gameBananaSectionOf } from "./mods-ui";

export type PackPictureApi = Partial<Pick<Api, "packPictures" | "savePackPicture">>;

/** Pictures the app has already shown of a mod. Nothing is fetched for them. */
const drawn = new Map<string, string>();
const listed = new Map<string, string>();
/** Small copies on disk, by `keyOf`; null is a pack without one. */
const stored = new Map<string, string | null>();
const busy = new Set<string>();
const watchers = new Set<() => void>();
let count = 0;

/** As large as the scene draws them. */
const SIZE = 120;

/** A pack that is installed again is another one. */
function keyOf({ id, installedAt }: ModRecord): string {
  return `${id}|${installedAt}`;
}

function notify() {
  count += 1;
  for (const changed of watchers) changed();
}

function keep(pictures: Map<string, string>, key: string, url: string) {
  if (pictures.get(key) === url) return;
  pictures.set(key, url);
  notify();
}

/** An installed mod as the scene drew it. */
export function keepDrawnPicture(modId: string, url: string) {
  keep(drawn, modId, url);
}

/** The author's own small picture, from a list that shows it. */
export function keepListedPicture(mod: Pick<GameBananaMod, "section" | "id" | "thumb">) {
  if (mod.thumb) keep(listed, `${mod.section}:${mod.id}`, mod.thumb);
}

function listedOf({ source }: ModRecord): string | undefined {
  return source.kind === "gamebanana"
    ? listed.get(`${gameBananaSectionOf(source.url)}:${source.id}`)
    : undefined;
}

function pictureOf(mod: ModRecord): string | undefined {
  return drawn.get(mod.id) ?? stored.get(keyOf(mod)) ?? listedOf(mod);
}

/** A picture the page already shows, cut square; null when it can't be read. */
function smallCopy(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onerror = () => resolve(null);
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = SIZE;
      canvas.height = SIZE;
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const left = (image.naturalWidth - side) / 2;
      const top = (image.naturalHeight - side) / 2;
      try {
        canvas.getContext("2d")?.drawImage(image, left, top, side, side, 0, 0, SIZE, SIZE);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      } catch {
        resolve(null);
      }
    };
    image.src = url;
  });
}

async function load(api: PackPictureApi, records: ModRecord[]) {
  const keys = [...new Set(records.map(keyOf))].filter((key) => !stored.has(key) && !busy.has(key));
  if (keys.length === 0 || !api.packPictures) return;
  for (const key of keys) busy.add(key);
  const pictures = await api.packPictures(keys).catch(() => []);
  keys.forEach((key, index) => {
    stored.set(key, pictures[index] ?? null);
    busy.delete(key);
  });
  notify();
}

/** Stores what was seen since: a drawing always, the author's picture where there is nothing. */
async function save(api: PackPictureApi, records: ModRecord[]) {
  for (const record of records) {
    const key = keyOf(record);
    const known = stored.get(key);
    const drawing = drawn.get(record.id);
    const picture = drawing ?? (known === null ? listedOf(record) : undefined);
    if (!picture || picture === known || known === undefined || busy.has(key)) continue;
    busy.add(key);
    const small = drawing ?? (await smallCopy(picture));
    if (small && api.savePackPicture) {
      stored.set(key, small);
      await api.savePackPicture(key, small).catch(() => {});
    }
    busy.delete(key);
  }
}

/** Keeps the pictures of these packs for the next start of the app. */
export function useKeptPackPictures(api: PackPictureApi, records: ModRecord[]) {
  const seen = useSyncExternalStore(watch, () => count);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count means new pictures.
  useEffect(() => {
    void load(api, records);
    void save(api, records);
  }, [api, records, seen]);
}

function watch(changed: () => void) {
  watchers.add(changed);
  return () => {
    watchers.delete(changed);
  };
}

export function usePackPictures(): (mod: ModRecord) => string | undefined {
  const seen = useSyncExternalStore(watch, () => count);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count means new pictures.
  return useCallback((mod: ModRecord) => pictureOf(mod), [seen]);
}

/** Tests start without another test's pictures. */
export function forgetPackPictures() {
  drawn.clear();
  listed.clear();
  stored.clear();
  busy.clear();
}
