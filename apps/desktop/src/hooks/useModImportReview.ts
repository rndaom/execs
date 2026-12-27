import { useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import type { ModImportReview } from "../lib/bridge";

/** The one installable choice when nothing needs the player's decision. */
export function onlyModImportChoice(review: ModImportReview): string | null {
  const [only] = review.choices;
  return review.choices.length === 1 && !only.disabledReason && !only.hud ? only.id : null;
}

/** The packs to install, or the one HUD choice to hand to the HUD installer. */
export type ChosenModImport = { token: string; ids: string[]; hud?: string };

type Choice = { ids: string[]; hud?: string };

/**
 * Holds the chooser for a prepared native mod review. Preparing (download,
 * extraction) and installing run as settings writes; choosing sits between
 * them, so the header never says "Installing" while the player reads the
 * author's instructions and other saves are not held behind the dialog.
 * Cancellation releases the native snapshot and never reaches the write command.
 */
export function useModImportReview(
  api: Api,
  profileId: string | null | undefined,
  active: boolean,
) {
  const [review, setReview] = useState<ModImportReview | null>(null);
  const pending = useRef<{
    review: ModImportReview;
    resolve: (choice: Choice | null) => void;
  } | null>(null);
  const context = useRef({ profileId, active });
  context.current = { profileId, active };

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function close(choice: Choice | null) {
    const current = pending.current;
    pending.current = null;
    setReview(null);
    if (!current) return;
    if (choice === null) void api.cancelModImport(current.review.token).catch(() => {});
    current.resolve(choice);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: each pane/profile lifetime invalidates pending native reviews.
  useEffect(() => {
    return () => {
      const current = pending.current;
      pending.current = null;
      if (current) {
        void api.cancelModImport(current.review.token).catch(() => {});
        current.resolve(null);
      }
      setReview(null);
    };
  }, [api, profileId, active]);

  /** Snapshot the profile a preparation starts in. */
  function begin() {
    return context.current;
  }

  /**
   * Ask the player which prepared packs to install. A review with a single
   * installable choice installs it directly, wherever the player is by then.
   * `null` means cancelled; `left` that the profile changed or its pages closed
   * before there was anything to choose from.
   */
  async function choose(
    next: ModImportReview,
    started: ReturnType<typeof begin>,
  ): Promise<ChosenModImport | "left" | null> {
    const only = onlyModImportChoice(next);
    const sameProfile = mounted.current && context.current.profileId === started.profileId;
    if (only !== null && sameProfile) return { token: next.token, ids: [only] };
    if (!sameProfile || !context.current.active) {
      await api.cancelModImport(next.token).catch(() => {});
      return "left";
    }
    close(null);
    const choice = await new Promise<Choice | null>((resolve) => {
      pending.current = { review: next, resolve };
      setReview(next);
    });
    return choice ? { token: next.token, ...choice } : null;
  }

  return {
    review,
    begin,
    choose,
    cancel: () => close(null),
    confirm: (ids: string[]) => close({ ids }),
    /** Hand one HUD choice to the HUD installer instead of installing packs. */
    confirmHud: (id: string) => close({ ids: [], hud: id }),
  };
}
