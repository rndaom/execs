import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { Api } from "./api";
import type { GameBananaMod, ModRecord } from "./bridge";
import { gameBananaSectionOf } from "./mods-ui";

export type PackPictureApi = Partial<
  Pick<Api, "packPictures" | "savePackPicture" | "gameBananaModPicture">
>;

/** Pictures the app has already shown of a mod. */
const drawn = new Map<string, string>();
const listed = new Map<string, string>();
/** The first of the author's pictures, large: once they were opened or a tile asked for it. */
const opened = new Map<string, string>();
/** Copies on disk, by `keyOf` or `wideKeyOf`; null is a pack without one. */
const stored = new Map<string, string | null>();
/** What each wide copy was made of since the app started. */
const copied = new Map<string, string>();
const busy = new Set<string>();
/** Packs whose author's picture was asked for since the app started, by `wideKeyOf`. */
const asked = new Set<string>();
let asking = false;
const watchers = new Set<() => void>();
let count = 0;

type Size = readonly [width: number, height: number];
/** As large as the scene draws them. */
const SMALL: Size = [120, 120];
/** For a page with pictures as tiles. */
const WIDE: Size = [480, 270];

/** A pack that is installed again is another one. */
function keyOf({ id, installedAt }: ModRecord): string {
  return `${id}|${installedAt}`;
}

function wideKeyOf(mod: ModRecord): string {
  return `${keyOf(mod)}|wide`;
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

/** The same picture at full size, while the app shows it. */
export function keepOpenedPicture(mod: Pick<GameBananaMod, "section" | "id">, url: string) {
  keep(opened, `${mod.section}:${mod.id}`, url);
}

function listedOf({ source }: ModRecord, pictures = listed): string | undefined {
  return source.kind === "gamebanana"
    ? pictures.get(`${gameBananaSectionOf(source.url)}:${source.id}`)
    : undefined;
}

function pictureOf(mod: ModRecord): string | undefined {
  return drawn.get(mod.id) ?? stored.get(keyOf(mod)) ?? listedOf(mod);
}

/** A picture the app already shows, cut to this size; null when it can't be read. */
function copyOf(url: string, [width, height]: Size): Promise<string | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onerror = () => resolve(null);
    image.onload = () => {
      const canvas = document.createElement("canvas");
      const across = Math.min(image.naturalWidth, (image.naturalHeight * width) / height);
      const down = (across * height) / width;
      const left = (image.naturalWidth - across) / 2;
      const top = (image.naturalHeight - down) / 2;
      // A smaller picture is not made larger than it is.
      const scale = Math.min(1, across / width);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      try {
        canvas
          .getContext("2d")
          ?.drawImage(image, left, top, across, down, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      } catch {
        resolve(null);
      }
    };
    image.src = url;
  });
}

async function load(api: PackPictureApi, wanted: string[]) {
  const keys = [...new Set(wanted)].filter((key) => !stored.has(key) && !busy.has(key));
  if (keys.length === 0) return;
  for (const key of keys) busy.add(key);
  const pictures = (await api.packPictures?.(keys).catch(() => [])) ?? [];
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
    const small = drawing ?? (await copyOf(picture, SMALL));
    if (small && api.savePackPicture) {
      stored.set(key, small);
      await api.savePackPicture(key, small).catch(() => {});
    }
    busy.delete(key);
  }
}

/** Asks GameBanana for the pictures that no page has shown yet, once each. */
async function findWide(api: PackPictureApi, records: ModRecord[]) {
  if (asking) return;
  asking = true;
  let found = 0;
  for (const record of records) {
    const key = wideKeyOf(record);
    const { source } = record;
    if (source.kind !== "gamebanana" || asked.has(key) || stored.get(key) !== null) continue;
    asked.add(key);
    found += 1;
    if (!listedOf(record, opened)) {
      busy.add(key);
      const section = gameBananaSectionOf(source.url);
      const url = await api.gameBananaModPicture?.(source.id, section).catch(() => null);
      busy.delete(key);
      if (url) opened.set(`${section}:${source.id}`, url);
    }
    notify();
  }
  asking = false;
  // Packs that came in the meantime have their turn now.
  if (found > 0) notify();
}

/** Keeps the author's picture as large as a tile shows it. */
async function saveWide(api: PackPictureApi, records: ModRecord[]) {
  for (const record of records) {
    const key = wideKeyOf(record);
    const known = stored.get(key);
    const picture = listedOf(record, opened);
    if (!picture || known === undefined || copied.get(key) === picture || busy.has(key)) continue;
    busy.add(key);
    copied.set(key, picture);
    const wide = await copyOf(picture, WIDE);
    if (wide && api.savePackPicture) {
      stored.set(key, wide);
      await api.savePackPicture(key, wide).catch(() => {});
    }
    busy.delete(key);
    notify();
  }
}

/** Keeps the pictures of these packs for the next start of the app. */
export function useKeptPackPictures(api: PackPictureApi, records: ModRecord[]) {
  const seen = useSyncExternalStore(watch, () => count);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count means new pictures.
  useEffect(() => {
    void load(api, records.map(keyOf));
    void save(api, records);
  }, [api, records, seen]);
}

/** The same for packs that a page shows as tiles. While it is `open`, missing ones are looked up. */
export function useKeptWidePictures(api: PackPictureApi, records: ModRecord[], open: boolean) {
  const seen = useSyncExternalStore(watch, () => count);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count means new pictures.
  useEffect(() => {
    void load(api, records.map(wideKeyOf));
    void saveWide(api, records);
    if (open) void findWide(api, records);
  }, [api, records, seen, open]);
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

/** The author's pictures for a tile, the best first; null while that isn't known yet. */
export function useTilePictures(): (mod: ModRecord) => string[] | null {
  const seen = useSyncExternalStore(watch, () => count);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count means new pictures.
  return useCallback(
    (mod: ModRecord) => {
      const key = wideKeyOf(mod);
      const pictures = [stored.get(key), listedOf(mod, opened), listedOf(mod)].filter(
        (url): url is string => !!url,
      );
      const known = mod.source.kind !== "gamebanana" || (asked.has(key) && !busy.has(key));
      return pictures.length > 0 || known ? pictures : null;
    },
    [seen],
  );
}

/** Tests start without another test's pictures. */
export function forgetPackPictures() {
  drawn.clear();
  listed.clear();
  opened.clear();
  copied.clear();
  stored.clear();
  busy.clear();
  asked.clear();
  asking = false;
}
