import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { AutosaveActivity, AutosaveDiscard, AutosavePending } from "../hooks/useAutosave";
import { useHeldClick } from "../hooks/useHeldClick";
import type { PendingSave, SettingsDraft, SettingsDraftStore } from "../lib/settings-drafts";
import type { SettingsTab } from "../lib/settings-ui";
import { useToast } from "./ui/Toast";

/** A discard resets exactly the named pane to its latest persisted props. */
export function SettingsDraftBoundary({
  store,
  profile,
  tab,
  active,
  blocked,
  onDiscard,
  describe,
  children,
}: {
  store: SettingsDraftStore;
  profile: string | null;
  tab: SettingsTab;
  active: boolean;
  blocked: boolean;
  onDiscard?: () => void;
  /** Names and opens the drafts of another game; stays the same function between renders. */
  describe?: (tab: SettingsTab) => Pick<SettingsDraft, "game" | "label" | "onOpen">;
  children: ReactNode;
}) {
  const id = useId();
  const toast = useToast();
  const [generation, setGeneration] = useState(() => ({ id: 0, discard: { current: false } }));
  const owner = `${id}:${generation.id}`;
  const reset = useRef(onDiscard);
  reset.current = onDiscard;
  const report = useCallback(
    (pendingId: string, pending: boolean, save?: PendingSave, from: SettingsTab = tab) => {
      store.report(
        { id: pendingId, owner, profile, tab: from, save, ...describe?.(from) },
        pending,
      );
    },
    [store, owner, profile, tab, describe],
  );
  useEffect(
    () =>
      store.register(owner, () => {
        generation.discard.current = true;
        const drafts = store.getSnapshot().filter((entry) => entry.owner === owner);
        for (const from of new Set([tab, ...drafts.map((entry) => entry.tab)]))
          toast.clearSource(`${profile}:${from}:save`);
        reset.current?.();
        store.removeOwner(owner);
        setGeneration({ id: generation.id + 1, discard: { current: false } });
      }),
    [store, owner, generation, toast, profile, tab],
  );
  const surface = useRef<HTMLDivElement>(null);
  useHeldClick(surface, {
    active,
    blocked,
    record: profile,
    onLate: () =>
      toast.failSave("Try again in a moment.", "execs was busy", `${profile}:${tab}:click`, false),
  });
  return (
    <div ref={surface} hidden={!active} inert={blocked} data-testid={`settings-surface-${tab}`}>
      <AutosaveDiscard.Provider value={generation.discard}>
        <AutosavePending.Provider value={report}>
          <AutosaveActivity.Provider key={generation.id} value={active && !blocked}>
            {children}
          </AutosaveActivity.Provider>
        </AutosavePending.Provider>
      </AutosaveDiscard.Provider>
    </div>
  );
}
