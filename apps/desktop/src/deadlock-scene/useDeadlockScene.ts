import { useEffect, useMemo, useRef, useState } from "react";
import type { Api } from "../lib/api";
import type { DeadlockProfileDetail } from "../lib/bridge";
import { useSceneState } from "../scene/useSceneState";

/** Pictures read at the same time. */
const AT_ONCE = 4;

/** What Deadlock's files offer the scene and the pages, and the heroes' small pictures. */
export function useDeadlockScene(api: Api, active: boolean, detail: DeadlockProfileDetail) {
  const files = useMemo(() => ({ sceneState: async () => api.deadlockSceneState() }), [api]);
  // The order of the mods that are on decides which one the game shows.
  const mods = detail.mods
    .map((mod) => `${mod.id}:${mod.installedAt}:${mod.enabled ? 1 : 0}`)
    .join("|");
  const read = useSceneState(files, active, `${detail.id}|${mods}`, "Deadlock");
  const state = read.state?.available ? read.state : null;

  const heroes = state?.heroes.map(({ id }) => id).join("|") ?? "";
  // A mod can bring a picture of its own.
  const pictured = (state?.mods ?? [])
    .filter((mod) => mod.enabled && mod.touches.some(({ kind }) => kind === "portrait"))
    .map(({ id }) => id)
    .join("|");
  const [portraits, setPortraits] = useState<Readonly<Record<string, string>>>({});
  const urls = useRef(new Map<string, string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: other pictures are read when a mod with some goes on or off.
  useEffect(() => {
    let cancelled = false;
    const left = heroes.split("|").filter(Boolean);
    const next = async (): Promise<void> => {
      const hero = left.shift();
      if (hero === undefined || cancelled) return;
      try {
        const bytes = await api.deadlockScenePortrait(hero);
        if (cancelled) return;
        const before = urls.current.get(hero);
        const url = URL.createObjectURL(new Blob([bytes]));
        urls.current.set(hero, url);
        setPortraits((current) => ({ ...current, [hero]: url }));
        if (before) URL.revokeObjectURL(before);
      } catch {
        // The hero's name stands in for the picture.
      }
      return next();
    };
    for (let i = 0; i < AT_ONCE; i += 1) void next();
    return () => {
      cancelled = true;
    };
  }, [api, detail.id, heroes, pictured]);
  useEffect(() => {
    const { current } = urls;
    return () => {
      for (const url of current.values()) URL.revokeObjectURL(url);
      current.clear();
    };
  }, []);

  return { ...read, state, portraitOf: (hero: string): string | undefined => portraits[hero] };
}
