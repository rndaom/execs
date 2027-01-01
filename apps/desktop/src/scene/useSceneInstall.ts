import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { DownloadsContext } from "../deadlock-scene/downloads";
import type { Api } from "../lib/api";
import type { GameBananaDownloadVariant, GameBananaMod } from "../lib/bridge";
import type { GameId } from "../lib/game";
import { gameBananaDefaultVariant, type InstallProgress } from "../lib/gamebanana-browser-ui";
import type { ModInstallResult } from "../lib/mods-ui";

export type SceneInstall =
  | { id: number; at: "files" }
  | { id: number; at: "choose"; variants: GameBananaDownloadVariant[] }
  | { id: number; at: "installing"; fileId: number; progress?: InstallProgress }
  /** `kept` is the file that is downloaded and still has to be installed. */
  | { id: number; at: "failed"; reason: string; kept?: number };

/** One GameBanana install at a time, from the author's files to the profile. */
export function useSceneInstall(
  api: Pick<
    Api,
    "gameBananaDownloadVariants" | "onGameBananaInstallProgress" | "cancelGameBananaDownload"
  > &
    Partial<Pick<Api, "cancelDeadlockDownload">>,
  onInstall: (
    mod: GameBananaMod,
    fileId: number,
    /** Every file asked for, where a listing can bring several. */
    fileIds: number[],
  ) => Promise<ModInstallResult>,
  onInstalled: (mod: GameBananaMod) => void,
  game: GameId = "tf2",
) {
  const downloads = useContext(DownloadsContext);
  const [install, setInstall] = useState<SceneInstall | null>(null);
  const token = useRef(0);
  const callbacks = useRef({ onInstall, onInstalled });
  callbacks.current = { onInstall, onInstalled };

  useEffect(() => {
    if (downloads) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    api
      .onGameBananaInstallProgress((progress) => {
        setInstall((current) =>
          current?.at === "installing" && current.id === progress.id
            ? { ...current, progress }
            : current,
        );
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [api, downloads]);

  const choose = useCallback(
    async (mod: GameBananaMod, files: number | number[]) => {
      const fileIds = typeof files === "number" ? [files] : files;
      const [fileId] = fileIds;
      if (fileId === undefined) return;
      const own = ++token.current;
      setInstall(downloads ? null : { id: mod.id, at: "installing", fileId });
      let result: ModInstallResult;
      try {
        result = await callbacks.current.onInstall(mod, fileId, fileIds);
      } catch (err) {
        result = { failed: err instanceof Error ? err.message : "" };
      }
      if (own !== token.current) return;
      if (result === true) {
        setInstall(null);
        callbacks.current.onInstalled(mod);
      } else if (result === "review-required" || result === "superseded") {
        setInstall(null);
      } else {
        setInstall({
          id: mod.id,
          at: "failed",
          reason: (typeof result === "object" && result.failed) || "It could not be installed.",
          kept: typeof result === "object" && result.kept ? fileId : undefined,
        });
      }
    },
    [downloads],
  );

  const get = useCallback(
    /** `ask` shows the files even when there is only one, as with a mod that is installed. */
    async (mod: GameBananaMod, ask = false) => {
      const own = ++token.current;
      setInstall({ id: mod.id, at: "files" });
      try {
        const variants = await api.gameBananaDownloadVariants(
          mod.id,
          mod.section,
          "pack",
          ...((game === "tf2" ? [] : [game]) as [GameId?]),
        );
        if (own !== token.current) return;
        const only = ask ? null : gameBananaDefaultVariant(variants);
        if (only !== null) await choose(mod, only);
        else if (variants.some((variant) => variant.supported))
          setInstall({ id: mod.id, at: "choose", variants });
        else setInstall({ id: mod.id, at: "failed", reason: "execs can't install its files." });
      } catch (err) {
        if (own !== token.current) return;
        setInstall({
          id: mod.id,
          at: "failed",
          reason: err instanceof Error ? err.message : "GameBanana didn't answer.",
        });
      }
    },
    [api, choose, game],
  );

  /** Stops the download; past that point the install finishes. */
  const cancel = useCallback(
    (mod: GameBananaMod, fileId: number) => {
      if (downloads) return downloads.cancel(mod);
      const stop = game === "deadlock" ? api.cancelDeadlockDownload : api.cancelGameBananaDownload;
      void stop?.(mod.id, fileId, mod.section).catch(() => {});
    },
    [api, game, downloads],
  );

  /** Leaves a file choice or a failure behind; a running install carries on. */
  const leave = useCallback(() => {
    setInstall((current) => {
      if (current?.at === "installing") return current;
      token.current += 1;
      return null;
    });
  }, []);
  return { install, get, choose, cancel, leave };
}
