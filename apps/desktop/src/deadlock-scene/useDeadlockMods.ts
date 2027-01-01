import { useContext, useRef, useState } from "react";
import { useCommitted } from "../hooks/useCommitted";
import type { Api } from "../lib/api";
import type {
  DeadlockModSource,
  DeadlockModView,
  DeadlockProfileDetail,
  GameBananaMod,
  GameBananaSection,
} from "../lib/bridge";
import {
  arranged,
  changeBack,
  changedMods,
  type DeadlockModChange,
  heroModsArrived,
  modsArrived,
  sceneModsNow,
} from "../lib/deadlock-mods-ui";
import type { ModInstallResult } from "../lib/mods-ui";
import { CHANGED_SINCE, nextStepId, type useSceneUndo } from "../scene/useSceneUndo";
import { DownloadsContext } from "./downloads";
import type { SaveDetail } from "./useConfigDraft";

const REMOVED_SINCE = "It was removed since.";

/** The profile's mods, and the changes to them from Home and the Mods page. */
export function useDeadlockMods({
  api,
  detail,
  undo,
  save,
  onInstall,
  onImport,
}: {
  api: Api;
  detail: DeadlockProfileDetail;
  undo: Pick<ReturnType<typeof useSceneUndo>, "add" | "drop">;
  save: SaveDetail;
  onInstall: (
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onImport: () => Promise<void>;
}) {
  const downloads = useContext(DownloadsContext);
  const latest = useRef(detail);
  latest.current = detail;
  const committed = useCommitted();
  /** What is being saved, shown until it is. */
  const [saving, setSaving] = useState<readonly { id: number; change: DeadlockModChange }[]>([]);
  const [removing, setRemoving] = useState<{ mod: DeadlockModView; profile: string } | null>(null);
  const list = saving.reduce<DeadlockModView[]>(
    (mods, entry) => changedMods(mods, entry.change),
    detail.mods,
  );
  const shown = useRef(list);
  shown.current = list;
  /** The mods each step of Undo is about. */
  const steps = useRef(new Map<number, string[]>());

  /** `profile` is the one on screen when the player asked for it; another one is refused. */
  async function put(change: DeadlockModChange, profile: string): Promise<boolean> {
    const id = nextStepId();
    setSaving((current) => [...current, { id, change }]);
    try {
      return await save(async () => {
        // Mods can have come or gone while this waited for its turn.
        const ids = latest.current.mods.map((mod) => mod.id);
        const switches = (change.switches ?? []).filter((entry) => ids.includes(entry.id));
        const order = change.order ? arranged(ids, change.order) : null;
        return api.setDeadlockMods({ switches, order }, profile);
      });
    } finally {
      setSaving((current) => current.filter((entry) => entry.id !== id));
    }
  }

  /** Turns mods on and off and puts them in another order, as one change. */
  function change(next: DeadlockModChange, label: string): Promise<boolean> {
    const before = shown.current;
    const profile = latest.current.id;
    if (changeBack(before, next, changedMods(before, next)) === null) return Promise.resolve(false);
    const id = nextStepId();
    const about = [
      ...(next.switches ?? []).map((entry) => entry.id),
      ...(next.order ?? []).filter((mod, index) => before[index]?.id !== mod),
    ];
    steps.current.set(id, about);
    const made = put(next, profile);
    undo.add({
      id,
      label,
      made,
      undo: async () => {
        const now = shown.current;
        const back = changeBack(before, next, now);
        if (back) return put(back, profile);
        return { gone: now.some((mod) => about.includes(mod.id)) ? CHANGED_SINCE : REMOVED_SINCE };
      },
    });
    return made;
  }

  /**
   * Runs what brings mods into the profile and makes them one step of Undo. Mods the
   * player put into Deadlock's folder can join the profile with any change, and another
   * install can end meanwhile; only those from `source` belong to this step, because
   * Undo removes them for good.
   */
  async function arrive<T>(
    bring: () => Promise<T>,
    source: (source: DeadlockModSource) => boolean,
    name: string | undefined,
    hero?: string,
  ): Promise<T> {
    const { id: profile, mods: held } = latest.current;
    const had = new Set(held.map(({ id }) => id));
    const result = await bring();
    await committed();
    // Another profile's mods didn't come with this.
    if (latest.current.id !== profile) return result;
    const fresh = latest.current.mods.filter((mod) => !had.has(mod.id) && source(mod.source));
    if (fresh.length === 0) return result;
    const own = fresh.map(({ id }) => id);
    const before = latest.current.mods;
    let way: DeadlockModChange = {};
    try {
      const next = hero
        ? heroModsArrived(sceneModsNow(await api.deadlockSceneState(), before), hero, own)
        : modsArrived(
            before.map(({ id }) => id),
            own,
            latest.current.conflicts,
          );
      if (changeBack(before, next, changedMods(before, next)) && (await put(next, profile)))
        way = next;
    } catch {
      // It is installed; only the mods it stands in for still come first.
    }
    const step = nextStepId();
    steps.current.set(step, own);
    undo.add({
      id: step,
      label: name ?? (fresh.length > 1 ? `${fresh.length} mods` : fresh[0].name),
      made: Promise.resolve(true),
      undo: async () => {
        const now = latest.current.mods;
        if (!own.some((id) => now.some((mod) => mod.id === id))) return { gone: REMOVED_SINCE };
        for (const id of own) {
          if (!latest.current.mods.some((mod) => mod.id === id)) continue;
          if (!(await save(() => api.removeDeadlockMod(id, profile)))) return false;
          await committed();
        }
        const back = changeBack(before, way, latest.current.mods);
        return back ? put(back, profile) : true;
      },
    });
    return result;
  }

  async function remove({ id }: DeadlockModView, profile: string): Promise<boolean> {
    if (!(await save(() => api.removeDeadlockMod(id, profile)))) return false;
    // Nothing brings the file back, so a change that was only about it can't be undone.
    for (const [step, about] of steps.current) {
      const left = about.filter((mod) => mod !== id);
      steps.current.set(step, left);
      if (left.length === 0) {
        steps.current.delete(step);
        undo.drop(step);
      }
    }
    return true;
  }

  return {
    /** The mods in the order they win, with changes that are still being saved. */
    list,
    change,
    /** Asks first: nothing brings a removed mod back. */
    remove: (mod: DeadlockModView) => setRemoving({ mod, profile: latest.current.id }),
    /** The mod that is asked about, for the one dialog that all pages share. */
    removing: removing && {
      mod: removing.mod,
      confirm: () => {
        setRemoving(null);
        return remove(removing.mod, removing.profile);
      },
      cancel: () => setRemoving(null),
    },
    /** Installs files of a GameBanana listing, in the place of what they replace. */
    install: (
      mod: Pick<GameBananaMod, "id" | "section"> & { name?: string },
      fileIds: number[],
      hero?: string,
    ): Promise<ModInstallResult> => {
      const profile = latest.current.id;
      const run = (): Promise<ModInstallResult> => {
        if (latest.current.id !== profile) return Promise.resolve("superseded");
        return arrive(
          () => onInstall(mod.id, fileIds, mod.section),
          (source) =>
            source.kind === "gameBanana" &&
            source.id === mod.id &&
            source.section === mod.section &&
            fileIds.includes(source.fileId),
          mod.name,
          hero,
        );
      };
      return downloads ? downloads.enqueue(mod, fileIds, run) : run();
    },
    importFile: () => {
      const run = () => arrive(onImport, ({ kind }) => kind === "local", undefined);
      return downloads ? downloads.importFile(run) : run();
    },
  };
}
