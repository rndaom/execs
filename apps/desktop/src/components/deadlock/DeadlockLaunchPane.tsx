import { useMemo, useState } from "react";
import { type AppStatus, AppStatusProvider } from "../../hooks/useAppStatus";
import { useSetting } from "../../hooks/useSetting";
import { LaunchPane } from "../../LaunchPane";
import type { DeadlockLaunchSyncStatus, DeadlockProfileDetail } from "../../lib/bridge";
import {
  DEADLOCK_LAUNCH_PRESETS,
  deadlockForbiddenTokens,
  hasLaunchToken,
} from "../../lib/deadlock-ui";
import type { LaunchGame, LaunchSteamSync } from "../../lib/launch-ui";
import type { Parts } from "../../lib/setting";

const DEADLOCK_LAUNCH: LaunchGame = {
  name: "Deadlock",
  title: "Deadlock",
  options: DEADLOCK_LAUNCH_PRESETS.map((preset) => ({ ...preset, kind: "flag" })),
  present: (raw, { token }) => hasLaunchToken(raw, token),
  conflict: () => null,
  remembered: {},
  forbidden: deadlockForbiddenTokens,
  steamOpen: "",
};

const textParts = (text: string): Parts => ({ text });
const partsText = (parts: Parts) => parts.text as string;

/** The page's own steps report what went wrong. */
const NO_ERROR: Pick<AppStatus, "error" | "setError"> = { error: null, setError: () => {} };

export function DeadlockLaunchPane({
  detail,
  active,
  launchSync,
  running,
  busy,
  onSaveLaunchOptions,
  onAdoptSteamLaunchOptions,
  onRefreshLaunchSync,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  launchSync: DeadlockLaunchSyncStatus | null;
  running: boolean;
  busy: boolean;
  onSaveLaunchOptions: (options: string, writeSteam: boolean) => Promise<boolean>;
  onAdoptSteamLaunchOptions: () => Promise<boolean>;
  onRefreshLaunchSync?: () => Promise<void>;
}) {
  const saved = detail.launchOptions;
  const [sent, setSent] = useState<{ profile: string; text: string } | null>(null);
  // Saving strips unsafe tokens, so the text that was sent becomes the text that was kept.
  const { value, change, saving, flush } = useSetting({
    record: detail.id,
    seed: saved,
    split: textParts,
    join: partsText,
    locked: running,
    reread: true,
    tab: "launch",
    save: async (take) => {
      const going = take();
      if (!going) return true;
      const ok = await onSaveLaunchOptions(going.next, false);
      if (ok) setSent({ profile: detail.id, text: going.next });
      return ok;
    },
  });

  // What was compared, so that nothing but the options on screen is replaced.
  const steamSync = useMemo<LaunchSteamSync | null>(
    () => launchSync && { ...launchSync, reviewToken: reviewTokenOf(launchSync) },
    [launchSync],
  );
  const stillReviewed = (token: string) => steamSync?.reviewToken === token;

  return (
    <AppStatusProvider value={{ ...NO_ERROR, running, busy }}>
      <LaunchPane
        game={DEADLOCK_LAUNCH}
        profileId={detail.id}
        active={active}
        value={value}
        saved={saved}
        steamSync={steamSync}
        lastSave={
          sent?.profile === detail.id && value === saved ? { sent: sent.text, saved } : null
        }
        // The page's own save must not lock the field under someone still typing.
        locked={busy && !saving}
        onChange={(next) => {
          setSent(null);
          change(next);
        }}
        savesItself
        onSave={flush}
        onRefresh={async () => {
          await onRefreshLaunchSync?.();
          return true;
        }}
        onWriteSteam={async (token) => stillReviewed(token) && onSaveLaunchOptions(saved, true)}
        onAdoptSteam={async (token) => stillReviewed(token) && onAdoptSteamLaunchOptions()}
      />
    </AppStatusProvider>
  );
}

function reviewTokenOf({ profileOptions, steamOptions }: DeadlockLaunchSyncStatus): string {
  return JSON.stringify([profileOptions, steamOptions]);
}
