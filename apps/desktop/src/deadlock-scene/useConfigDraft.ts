import { useCallback, useMemo } from "react";
import { type SettingOptions, useSetting } from "../hooks/useSetting";
import type { DeadlockProfileDetail } from "../lib/bridge";
import type { SettingsTab } from "../lib/settings-ui";
import type { ConfigDraft } from "./panel/host";

/** Saves what `action` writes; null from it ends the save with nothing to do. */
export type SaveDetail = (action: () => Promise<DeadlockProfileDetail | null>) => Promise<boolean>;

/** One group of the profile's settings: every change saves itself and can be undone. */
export function useConfigDraft<T extends object>({
  profileId,
  tab,
  save,
  write,
  ...options
}: Pick<SettingOptions<T>, "split" | "join" | "name" | "seed" | "locked"> & {
  profileId: string;
  /** The page or panel these settings are on. */
  tab: SettingsTab;
  save: SaveDetail;
  /** Refused unless `profileId` is the active profile. */
  write: (config: T, profileId: string) => Promise<DeadlockProfileDetail>;
}): ConfigDraft<T> & { flush: () => Promise<boolean> } {
  const { value, change, unsaved, flush } = useSetting<T>({
    ...options,
    record: `${profileId}:deadlock-${tab}`,
    reread: true,
    tab,
    save: (take) =>
      save(async () => {
        const going = take();
        return going ? write(going.next, profileId) : null;
      }),
  });
  const patch = useCallback(
    (update: Partial<T>, name?: string) => change((now) => ({ ...now, ...update }), name),
    [change],
  );
  const replace = useCallback((next: T, name: string) => change(next, name), [change]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `save` and `write` are the same path for as long as the profile is.
  return useMemo(
    () => ({
      draft: value,
      unsaved,
      patch,
      replace,
      again: () => (unsaved ? flush() : save(() => write(value, profileId))),
      flush,
    }),
    [value, unsaved, patch, replace, flush, profileId],
  );
}
