import { useEffect, useState } from "react";
import type { Api } from "../lib/api";
import type { WriteLockState } from "../lib/write-lock-ui";

export function useDeadlockWriteLock(api: Api): WriteLockState {
  const [state, setState] = useState<WriteLockState>({
    running: true,
    quitNonce: 0,
    degraded: null,
  });

  useEffect(() => {
    let cancelled = false;
    let unhealthy = false;
    let ready = false;
    let observedEvent = false;
    let lastRunning: boolean | null = null;
    let quitNonce = 0;
    const stops: Array<() => void> = [];

    setState({ running: true, quitNonce, degraded: null });

    function failClosed(message: string) {
      if (cancelled || unhealthy) return;
      unhealthy = true;
      setState({ running: true, quitNonce, degraded: message });
    }

    function observe(next: boolean) {
      if (cancelled || unhealthy) return;
      if (lastRunning === true && next === false) quitNonce += 1;
      lastRunning = next;
      if (ready) setState({ running: next, quitNonce, degraded: null });
    }

    function retain(unlisten: () => void) {
      if (cancelled) unlisten();
      else stops.push(unlisten);
    }

    const runningSub = api
      .onDeadlockRunning((next) => {
        if (cancelled || unhealthy) return;
        observedEvent = true;
        observe(next);
      })
      .then(retain)
      .catch(() => failClosed("execs cannot watch Deadlock — writes are disabled for safety."));
    const healthSub = api
      .onDeadlockLockUnavailable(() =>
        failClosed("execs can no longer watch Deadlock — writes are disabled for safety."),
      )
      .then(retain)
      .catch(() =>
        failClosed("execs cannot watch the Deadlock lock health — writes are disabled for safety."),
      );

    void Promise.all([runningSub, healthSub]).then(async () => {
      if (cancelled || unhealthy) return;
      ready = true;
      if (lastRunning !== null) {
        setState({ running: lastRunning, quitNonce, degraded: null });
      }
      try {
        const lock = await api.getDeadlockWriteLock();
        if (!observedEvent) observe(lock.running);
      } catch {
        if (!observedEvent) {
          failClosed("Could not read the Deadlock write lock — writes are disabled for safety.");
        }
      }
    });

    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, [api]);

  return state;
}
