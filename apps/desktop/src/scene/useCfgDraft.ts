import { useCallback, useMemo } from "react";
import { useAppStatus } from "../hooks/useAppStatus";
import { draftRecordKey } from "../hooks/useSeededDraft";
import { useSetting } from "../hooks/useSetting";
import {
  allCfgLines,
  type CfgLines,
  isLinePart,
  lineParts,
  linesFromParts,
  unsetCvars,
} from "../lib/cfg-lines";
import {
  clampGameplay,
  defaultGameplay,
  type GameplaySettings,
  managedCfgScopeOf,
  serializeGameplay,
} from "../lib/gameplay-ui";
import type { Parts, SettingRules } from "../lib/setting";
import type { CfgDraft, PanelHost } from "./panel/host";

// What is written is within TF2's limits, so that is what counts as a change.
const RULES: SettingRules = {
  key: (name, value) =>
    isLinePart(name)
      ? value
      : clampGameplay({ ...defaultGameplay(), [name]: value })[name as keyof GameplaySettings],
  follows: isLinePart,
};

type Scope = { settings: GameplaySettings; lines: CfgLines };

/** One scope of the shared managed cfg: every change saves itself and can be undone. */
export function useCfgDraft(
  profileId: string | null,
  scope: "gameplay" | "viewmodels",
  seeded: GameplaySettings,
  /** The lines of this scope that the managed cfg has. */
  lines: CfgLines,
  ready: boolean,
  write: PanelHost["write"],
  /** Writes the text of the managed cfg, without lines for `unset`, inside a write. */
  writeCfg: (text: string, scope: "gameplay" | "viewmodels", unset: string[]) => Promise<void>,
  /** What Undo calls the change. */
  name: (before: GameplaySettings, after: GameplaySettings) => string,
): CfgDraft {
  const { running } = useAppStatus();
  const split = useCallback(
    ({ settings, lines }: Scope): Parts => ({ ...cfgParts(settings, scope), ...lineParts(lines) }),
    [scope],
  );
  const join = useCallback(
    (parts: Parts): Scope => ({
      settings: {
        ...seeded,
        ...Object.fromEntries(Object.entries(parts).filter(([name]) => !isLinePart(name))),
      },
      lines: linesFromParts(parts),
    }),
    [seeded],
  );
  const { value, change, unsaved } = useSetting({
    record: draftRecordKey(profileId, `home-${scope}`),
    seed: useMemo(() => ({ settings: seeded, lines }), [seeded, lines]),
    split,
    join,
    rules: RULES,
    ready,
    locked: running,
    save: (take) =>
      write(
        async () => {
          const going = take();
          if (!going) return;
          const { settings, lines } = going.next;
          await writeCfg(
            serializeGameplay(clampGameplay(settings)),
            scope,
            unsetCvars(lines, scope),
          );
        },
        { quiet: true },
      ),
    name: (before, after) => name(before.settings, after.settings),
    tab: scope,
  });
  const patch = useCallback(
    (update: Partial<GameplaySettings>) =>
      change((now) => ({ settings: { ...now.settings, ...update }, lines: allCfgLines(scope) })),
    [change, scope],
  );
  return useMemo(
    () => ({ draft: value.settings, patch, unsaved }),
    [value.settings, patch, unsaved],
  );
}

/** The settings of one scope, by name. */
export function cfgParts(settings: GameplaySettings, scope: string): Parts {
  return Object.fromEntries(
    Object.entries(settings).filter(([name]) => managedCfgScopeOf(name) === scope),
  );
}
