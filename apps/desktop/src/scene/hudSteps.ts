import type { Api } from "../lib/api";
import { type ProfileDetail, parseInvokeError, type ReplacedHud } from "../lib/bridge";
import type { HudSaving } from "./panel/useHudLook";
import { CHANGED_SINCE, nextStepId, type Undone, type useSceneUndo } from "./useSceneUndo";

type SaveText = { success: string; failure: string; pending?: string };
type SaveOptions = {
  /** Nothing changes until the player has chosen a file. */
  picker?: boolean;
  onHandledFailure?: (reason: "review-required" | "superseded") => void;
  onFailure?: (message: string, code?: string) => void;
};

type HudWrites = {
  api: Pick<Api, "getReplacedHud" | "installHud" | "installHudBackup" | "returnToStockHud">;
  /** The one save queue. Resolves to false when it was not saved; null from `work` ends it quietly. */
  write: (
    // biome-ignore lint/suspicious/noConfusingVoidType: an ordinary write returns nothing.
    work: () => Promise<void | null>,
    text: SaveText,
    options?: SaveOptions,
  ) => Promise<boolean>;
  /** The id of the profile's HUD as it is now. */
  current: () => string | null;
  /** Reads the profile's HUD and its options again. */
  reload: () => Promise<void>;
  /** Which HUD is being saved, and null once it is. */
  onSaving: (saving: HudSaving | null, own: object) => void;
  /** The HUD changed and nothing can bring the old one back. */
  onFinal: () => void;
};

const CHANGE: SaveText = { success: "HUD changed", failure: "Could not change the HUD" };

/**
 * Replaces the profile's one HUD, the same from the HUD panel and from Mods, as
 * a step Undo can take back. Resolves to whether the HUD was replaced.
 */
export function hudSteps(
  undo: Pick<ReturnType<typeof useSceneUndo>, "add">,
  { api, write, current, reload, onSaving, onFinal }: HudWrites,
) {
  const show = async (saving: HudSaving, save: () => Promise<boolean>): Promise<boolean> => {
    const own = {};
    onSaving(saving, own);
    try {
      return await save();
    } finally {
      onSaving(null, own);
    }
  };
  return async (
    /** The HUD that takes its place. */
    next: HudSaving,
    /** Null when the player chose no file. */
    work: () => Promise<ProfileDetail | null>,
    text: SaveText = CHANGE,
    options?: SaveOptions,
  ): Promise<boolean> => {
    let way: { replaced: ReplacedHud; now: string | null } | null = null;
    const save = async (): Promise<boolean | "final"> => {
      const saved = await show(next, () =>
        write(
          async () => {
            try {
              const detail = await work();
              if (detail === null) return null;
              // Only known right after the change, inside the same write.
              way = await api.getReplacedHud().then(
                (replaced) => ({ replaced, now: detail.hud?.id ?? null }),
                () => null,
              );
            } finally {
              await reload();
            }
          },
          text,
          options,
        ),
      );
      if (saved && !way) onFinal();
      return saved && (way ? true : "final");
    };
    const goBack = async (): Promise<Undone> => {
      if (!way) return true;
      const { replaced, now } = way;
      let gone: string | null = null;
      const before: HudSaving =
        replaced.kind === "stock"
          ? { kind: "stock" }
          : { kind: replaced.kind === "copy" ? "copy" : "hud", id: replaced.id };
      const done = await show(before, () =>
        write(async () => {
          if (current() !== now) {
            gone = CHANGED_SINCE;
            return null;
          }
          try {
            if (replaced.kind === "copy")
              await api.installHudBackup(replaced.id, replaced.revision, replaced.was);
            else if (replaced.kind === "download") await api.installHud(replaced.id);
            else await api.returnToStockHud();
          } catch (err) {
            if (parseInvokeError(err).code !== "HudCopyGone") throw err;
            gone = "Its kept copy was deleted.";
            return null;
          } finally {
            await reload();
          }
        }, CHANGE),
      );
      return gone === null ? done : { gone };
    };

    const made = save();
    if (options?.picker && !(await made)) return false;
    undo.add({ id: nextStepId(), label: "HUD", key: "hud", made, undo: goBack });
    return (await made) !== false;
  };
}
