import { useCallback, useEffect, useState } from "react";
import type { Api } from "../lib/api";
import type { DeadlockInstall } from "../lib/bridge";
import type { SetOperationError } from "./useOperationErrors";

export type DeadlockScreen = "finder" | "ready";

export type DeadlockInstallState = {
  screen: DeadlockScreen;
  scanning: boolean;
  installs: DeadlockInstall[];
  selected: string | null;
  confirmed: DeadlockInstall | null;
  missing: string | null;
  retryMissing: () => Promise<void>;
  select: (path: string) => void;
  browse: () => Promise<void>;
  confirm: () => Promise<void>;
  change: () => void;
  previous: DeadlockInstall | null;
  keepCurrent: () => void;
};

/** Finder state and confirmed Deadlock root. No write happens before Confirm. */
export function useDeadlockInstall(
  api: Api,
  {
    enabled,
    setError,
    setBusy,
  }: {
    enabled: boolean;
    setError: SetOperationError;
    setBusy: (busy: boolean) => void;
  },
): DeadlockInstallState {
  const [screen, setScreen] = useState<DeadlockScreen>("finder");
  const [scanning, setScanning] = useState(enabled);
  const [installs, setInstalls] = useState<DeadlockInstall[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<DeadlockInstall | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [previous, setPrevious] = useState<DeadlockInstall | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setScanning(true);
    async function boot() {
      try {
        const stored = await api.getDeadlockRoot();
        if (cancelled) return;
        if (stored) {
          setConfirmed(stored);
          setSelected(stored.path);
          setScreen("ready");
        } else {
          const unavailable = await api.getMissingDeadlockRoot();
          if (cancelled) return;
          setMissing(unavailable);
        }
        const found = await api.scanDeadlockInstalls();
        if (cancelled) return;
        setInstalls((current) => [
          ...found,
          ...current.filter((item) => !found.some((entry) => entry.path === item.path)),
        ]);
        setError(null, "deadlock:scan");
        if (!stored && found.length === 1) {
          setSelected((current) => current ?? found[0].path);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Could not scan for Deadlock.",
            "deadlock:scan",
          );
        }
      } finally {
        if (!cancelled) setScanning(false);
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [api, enabled, setError]);

  const retryMissing = useCallback(async () => {
    setBusy(true);
    try {
      const stored = await api.getDeadlockRoot();
      if (stored) {
        setMissing(null);
        setConfirmed(stored);
        setSelected(stored.path);
        setScreen("ready");
        setError(null, "deadlock:retry");
        return;
      }
      setMissing(await api.getMissingDeadlockRoot());
      setError(
        "Deadlock is still not there. Connect the drive, or choose where Deadlock is now.",
        "deadlock:retry",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not check that folder.",
        "deadlock:retry",
      );
    } finally {
      setBusy(false);
    }
  }, [api, setError, setBusy]);

  const browse = useCallback(async () => {
    setBusy(true);
    try {
      const picked = await api.browseDeadlockRoot();
      if (!picked) return;
      setInstalls((current) =>
        current.some((item) => item.path === picked.path) ? current : [...current, picked],
      );
      setSelected(picked.path);
      setError(null, "deadlock:browse");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "That folder is not a Deadlock install.",
        "deadlock:browse",
      );
    } finally {
      setBusy(false);
    }
  }, [api, setError, setBusy]);

  const confirm = useCallback(async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const stored = await api.confirmDeadlockRoot(selected);
      setMissing(null);
      setPrevious(null);
      setConfirmed(stored);
      setScreen("ready");
      setError(null, "deadlock:confirm");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not remember that install.",
        "deadlock:confirm",
      );
    } finally {
      setBusy(false);
    }
  }, [api, selected, setError, setBusy]);

  const change = useCallback(() => {
    if (confirmed) setPrevious(confirmed);
    setScreen("finder");
    setConfirmed(null);
    setSelected((current) => {
      if (current && installs.some((item) => item.path === current)) return current;
      return installs.length === 1 ? installs[0].path : null;
    });
  }, [confirmed, installs]);

  const keepCurrent = useCallback(() => {
    if (!previous) return;
    setConfirmed(previous);
    setSelected(previous.path);
    setPrevious(null);
    setScreen("ready");
    setError(null, "deadlock:keep");
  }, [previous, setError]);

  return {
    screen,
    scanning,
    installs,
    selected,
    confirmed,
    missing,
    retryMissing,
    select: setSelected,
    browse,
    confirm,
    change,
    previous,
    keepCurrent,
  };
}
