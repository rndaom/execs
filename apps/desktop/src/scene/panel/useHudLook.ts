import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../../lib/api";
import {
  BridgeError,
  type HudInstallProgress,
  invokeErrorMessage,
  type SceneLook,
} from "../../lib/bridge";
import { applyHudInstallProgress, type HudInstallRun } from "../../lib/hud-install-ui";

/** A HUD that can be looked at without being the profile's. */
export type HudChoice =
  | { kind: "stock" }
  | { kind: "hud"; id: string }
  /** One that only its author's page has, so there is nothing to draw. */
  | { kind: "page"; id: string }
  | { kind: "copy"; id: string };

export type HudLookFailure = {
  reason: string;
  /** `draw`: the files are here, only the picture is not. */
  at: "download" | "draw";
};

type LookApi = Pick<Api, "previewHud" | "cancelHudDownload" | "onHudInstallProgress">;

/** The HUD being saved; `file` is one from a file or a listing, which no row here is for. */
export type HudSaving = HudChoice | { kind: "file" };

/** Passing over a row on the way elsewhere should not change the picture. */
const TRY_DELAY = 120;
/** Stepping with the arrow keys only downloads where it stops. */
export const STEP_DELAY = 250;
const PROFILE: SceneLook = { kind: "profile" };

export function sameHudChoice(a: HudChoice | null, b: HudChoice | null): boolean {
  if (!a || !b) return a === b;
  return a.kind === b.kind && ("id" in a ? a.id : "") === ("id" in b ? b.id : "");
}

function lookAt(choice: HudChoice): SceneLook | null {
  switch (choice.kind) {
    case "stock":
      return { kind: "stock" };
    case "hud":
      return { kind: "hud", id: choice.id };
    case "copy":
      return { kind: "hudCopy", id: choice.id };
    case "page":
      return null;
  }
}

/**
 * The HUD in the scene while the panel is open. The last click wins: it stops
 * the download before it, and the picture stays until the next one is there.
 */
export function useHudLook(api: LookApi, draw: (look: SceneLook | null) => Promise<void>) {
  const [shown, setShown] = useState<HudChoice | null>(null);
  const [look, setLook] = useState<SceneLook | null>(null);
  const [tried, setTried] = useState<SceneLook | null>(null);
  const [download, setDownload] = useState<HudInstallRun | null>(null);
  const [failed, setFailed] = useState<HudLookFailure | null>(null);
  const request = useRef(0);
  const running = useRef<string | null>(null);
  const startTimer = useRef(0);
  const tryTimer = useRef(0);
  const latest = useRef({ api, draw });
  latest.current = { api, draw };

  const stop = useCallback(() => {
    request.current += 1;
    clearTimeout(startTimer.current);
    clearTimeout(tryTimer.current);
  }, []);
  // Too late to stop means that it is there already, which does no harm.
  const cancel = useCallback(() => {
    const id = running.current;
    running.current = null;
    if (id !== null) void latest.current.api.cancelHudDownload(id).catch(() => {});
  }, []);

  const show = useCallback(
    (next: HudChoice | null, delay = 0) => {
      stop();
      const own = request.current;
      setTried(null);
      setShown(next);
      setFailed(null);
      if (next?.kind !== "hud") {
        cancel();
        setDownload(null);
        setLook(next && lookAt(next));
        return;
      }
      setDownload({ id: next.id, step: null });
      const start = async () => {
        // Asking for another HUD stops the download before it.
        running.current = next.id;
        try {
          await latest.current.api.previewHud(next.id);
          if (own === request.current) setLook(lookAt(next));
        } catch (error) {
          if (own !== request.current) return;
          if (error instanceof BridgeError && error.code === "DownloadCancelled") {
            setShown(null);
            setLook(null);
          } else if (error instanceof BridgeError && error.code === "HudNoDownload") {
            setShown({ kind: "page", id: next.id });
            setLook(null);
          } else setFailed({ reason: invokeErrorMessage(error), at: "download" });
        } finally {
          if (own === request.current) {
            running.current = null;
            setDownload(null);
          }
        }
      };
      if (delay > 0) startTimer.current = window.setTimeout(() => void start(), delay);
      else void start();
    },
    [stop, cancel],
  );

  /** Shows a HUD for as long as the pointer rests on its row; null is the profile's own. */
  const tryOn = useCallback((choice: HudChoice | null, here: boolean) => {
    clearTimeout(tryTimer.current);
    tryTimer.current = window.setTimeout(
      () => setTried(here ? (choice ? lookAt(choice) : PROFILE) : null),
      TRY_DELAY,
    );
  }, []);

  useEffect(() => {
    let current = true;
    latest.current.draw(tried ?? look).catch((error) => {
      if (current && !tried && look) setFailed({ reason: invokeErrorMessage(error), at: "draw" });
    });
    return () => {
      current = false;
    };
  }, [tried, look]);

  useEffect(
    () => () => {
      stop();
      cancel();
      latest.current.draw(null).catch(() => {});
    },
    [stop, cancel],
  );

  const onProgress = useCallback(
    (progress: HudInstallProgress) => setDownload((run) => applyHudInstallProgress(run, progress)),
    [],
  );
  return { shown, download, failed, show, tryOn, onProgress };
}
