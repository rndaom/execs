import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import type {
  GameBananaDownloadVariant,
  GameBananaInstallProgress,
  GameBananaMod,
} from "../lib/bridge";
import { gameBananaDefaultVariant } from "../lib/gamebanana-browser-ui";
import type { ModInstallResult } from "../lib/mods-ui";

export type SceneInstall =
  | { id: number; at: "files" }
  | { id: number; at: "choose"; variants: GameBananaDownloadVariant[] }
  | { id: number; at: "installing"; fileId: number; progress?: GameBananaInstallProgress }
  /** `kept` is the file that is downloaded and still has to be installed. */
  | { id: number; at: "failed"; reason: string; kept?: number };

/** One GameBanana install at a time, from the author's files to the profile. */
export function useSceneInstall(
  api: Pick<
    Api,
    "gameBananaDownloadVariants" | "onGameBananaInstallProgress" | "cancelGameBananaDownload"
  >,
  onInstall: (mod: GameBananaMod, fileId: number) => Promise<ModInstallResult>,
  onInstalled: (mod: GameBananaMod) => void,
) {
  const [install, setInstall] = useState<SceneInstall | null>(null);
  const token = useRef(0);
  const callbacks = useRef({ onInstall, onInstalled });
  callbacks.current = { onInstall, onInstalled };

  useEffect(() => {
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
  }, [api]);

  const choose = useCallback(async (mod: GameBananaMod, fileId: number) => {
    token.current += 1;
    setInstall({ id: mod.id, at: "installing", fileId });
    let result: ModInstallResult;
    try {
      result = await callbacks.current.onInstall(mod, fileId);
    } catch (err) {
      result = { failed: err instanceof Error ? err.message : "" };
    }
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
  }, []);

  const get = useCallback(
    async (mod: GameBananaMod) => {
      const own = ++token.current;
      setInstall({ id: mod.id, at: "files" });
      try {
        const variants = await api.gameBananaDownloadVariants(mod.id, mod.section, "pack");
        if (own !== token.current) return;
        const only = gameBananaDefaultVariant(variants);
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
    [api, choose],
  );

  /** Stops the download; past that point the install finishes. */
  const cancel = useCallback(
    (mod: GameBananaMod, fileId: number) => {
      void api.cancelGameBananaDownload(mod.id, fileId, mod.section).catch(() => {});
    },
    [api],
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
