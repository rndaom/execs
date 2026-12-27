import { useCallback, useMemo } from "react";
import { useAppStatus } from "../../hooks/useAppStatus";
import { draftRecordKey } from "../../hooks/useSeededDraft";
import { useSetting } from "../../hooks/useSetting";
import type { HudRecord, HudSchemaView } from "../../lib/bridge";
import { seedHudOptions } from "../../lib/hud-ui";

type Options = Record<string, string>;

/** The options of the profile's own HUD; each change saves itself. */
export function useHudOptions(
  profileId: string,
  installed: HudRecord | null,
  /** Null while it can't be read, which is not the same as no options. */
  schema: HudSchemaView | null,
  onApply: (take: () => Options | null) => Promise<unknown>,
) {
  const { running } = useAppStatus();
  const seed = useMemo(
    () => (schema ? seedHudOptions(schema, installed) : null),
    [schema, installed],
  );
  const { value, change, unsaved } = useSetting<Options>({
    record: draftRecordKey(profileId, installed?.id ?? ""),
    seed,
    ready: schema !== null,
    locked: running,
    save: (take) => onApply(() => take()?.next ?? null),
    name: () => "HUD option",
    tab: "hud",
  });
  const set = useCallback(
    (name: string, option: string) => change((now) => ({ ...now, [name]: option })),
    [change],
  );
  return useMemo(() => ({ options: value, set, unsaved }), [value, set, unsaved]);
}

export type HudOptionsDraft = ReturnType<typeof useHudOptions>;
