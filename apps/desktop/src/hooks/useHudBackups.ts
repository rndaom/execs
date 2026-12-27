import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import {
  type HudBackup,
  type HudBackupReport,
  type HudCatalogEntry,
  invokeErrorMessage,
} from "../lib/bridge";
import { hudCopyName } from "../lib/hud-ui";

export type HudBackupApi = Pick<Api, "getHudBackups" | "restoreHudBackup" | "deleteHudBackup">;
export type HudBackupAction = { backup: HudBackup; action: "restore" | "delete" };
export type HudBackups = ReturnType<typeof useHudBackups>;

/**
 * The kept HUD copies and the two things that can be done with one. Reading
 * them hashes every file, so nothing is read until `load` is called.
 */
export function useHudBackups(
  api: HudBackupApi,
  ready: boolean,
  catalog: HudCatalogEntry[],
  onChanged?: () => void,
) {
  const nameOf = (backup: HudBackup) => hudCopyName(backup, catalog);
  const [report, setReport] = useState<HudBackupReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [review, setReview] = useState<HudBackupAction | null>(null);
  const request = useRef(0);
  const load = useCallback(async () => {
    const revision = ++request.current;
    setLoading(true);
    try {
      const next = await api.getHudBackups();
      if (request.current !== revision) return;
      setReport(next);
      setUnread(null);
      setError(null);
    } catch (error) {
      if (request.current === revision) setUnread(invokeErrorMessage(error));
    } finally {
      if (request.current === revision) setLoading(false);
    }
  }, [api]);
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );

  /** Does what `review` asks; false when it did not happen. */
  async function perform(): Promise<boolean> {
    if (!review || !ready || busy) return false;
    const { backup, action } = review;
    setReview(null);
    setBusy(true);
    setResult(null);
    try {
      if (action === "delete") {
        await api.deleteHudBackup(backup.id, backup.revision);
        setResult(`Deleted ${nameOf(backup)}.`);
        await load();
        onChanged?.();
      } else {
        const path = await api.restoreHudBackup(backup.id, backup.revision);
        if (path !== null) setResult(`Saved to ${path}.`);
      }
      setError(null);
      return true;
    } catch (error) {
      // A held file can leave a partly cleared backup. Re-read the remaining
      // bytes before offering another revision-bound action.
      if (action === "delete") {
        await load();
        onChanged?.();
      }
      setError(invokeErrorMessage(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return {
    report,
    nameOf,
    loading,
    busy,
    ready,
    unread,
    error,
    result,
    review,
    setReview,
    load,
    perform,
  };
}
