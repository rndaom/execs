import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { draftRecordKey } from "../../hooks/useSeededDraft";
import { saveUnlessRunning, useSetting } from "../../hooks/useSetting";
import type {
  ViewmodelBuildRecipe,
  ViewmodelRecord,
  ViewmodelSourceCatalog,
} from "../../lib/bridge";
import { LOST, type SettingRules } from "../../lib/setting";
import {
  cachedViewmodelCatalog,
  loadViewmodelCatalog,
  subscribeViewmodelCatalog,
  viewmodelCatalogIsFresh,
} from "../../lib/viewmodel-catalog-cache";
import { type ViewmodelDraftChoices, viewmodelDraftBuildRequest } from "../../lib/viewmodel-ui";
import type { PanelHost } from "./host";

const NONE: ViewmodelDraftChoices = {};

/** What the pack hides, leaving out animations TF2 has since dropped. */
function choicesOf(
  catalog: ViewmodelSourceCatalog,
  recipe: ViewmodelBuildRecipe,
): ViewmodelDraftChoices {
  const known = new Set(catalog.groups.map(({ id }) => id));
  const kept = recipe.choices.filter(({ groupId }) => known.has(groupId));
  return Object.fromEntries(kept.map(({ groupId, mode }) => [groupId, mode]));
}

const SAVE = { failure: "Could not change the weapon", quiet: true };

/**
 * Which weapons are hidden, kept in a pack made from the player's own TF2
 * files. A change shows at once and builds the pack again a moment later.
 */
export function useHiddenWeapons({
  api,
  profileId,
  record,
  profilePreload,
  blocked,
  write,
}: Pick<PanelHost, "api" | "blocked" | "write"> & {
  profileId: string;
  record: ViewmodelRecord | null;
  /** Whether packs load in Casual, once that is known. */
  profilePreload: boolean | null;
}) {
  const [catalog, setCatalog] = useState(cachedViewmodelCatalog);
  useEffect(() => subscribeViewmodelCatalog(setCatalog), []);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useCallback(() => {
    setProblem(null);
    loadViewmodelCatalog(api.getViewmodelSourceCatalog).catch((error: unknown) =>
      setProblem(error instanceof Error ? error.message : "Your TF2 files could not be read."),
    );
  }, [api]);

  const recipe = record?.source === "stockBuilt" ? record.buildRecipe : undefined;
  const seed = useMemo(
    () => (catalog ? (recipe ? choicesOf(catalog, recipe) : NONE) : null),
    [catalog, recipe],
  );
  const now = useRef({ record, catalog, profilePreload, choices: NONE });
  Object.assign(now.current, { record, catalog, profilePreload });
  const [rules] = useState(
    (): SettingRules => ({
      // A pack that was brought in can't be built again.
      remember: (_name, value) =>
        now.current.record && now.current.record.source !== "stockBuilt" ? LOST : value,
      // Undo must not put a pack over one that was brought in since.
      gone: (parts) =>
        !now.current.record ||
        now.current.record.source === "stockBuilt" ||
        Object.keys(parts).length === 0 ||
        Object.keys(now.current.choices).length > 0
          ? null
          : "Another weapon pack was added since.",
    }),
  );
  /** Brings the pack to these choices. Runs inside a write. */
  const build = async (choices: ViewmodelDraftChoices) => {
    if (Object.keys(choices).length === 0) {
      await api.removeViewmodels();
      return;
    }
    // Another page may have let go of these since the choice was made.
    const catalog =
      now.current.catalog ?? (await loadViewmodelCatalog(api.getViewmodelSourceCatalog));
    const preload = now.current.profilePreload ?? (await api.getPreloaderStatus()).profilePreload;
    await api.buildSelectedViewmodelPack(viewmodelDraftBuildRequest(catalog, choices, preload));
  };

  const { value, change } = useSetting<ViewmodelDraftChoices>({
    record: draftRecordKey(profileId, "hidden-weapons"),
    seed,
    rules,
    locked: blocked !== null,
    save: async (take) => {
      const saved = await saveUnlessRunning(
        (action) => write(action, SAVE),
        async () => {
          const going = take();
          if (going) await build(going.next);
        },
      );
      // Most likely TF2's files changed since they were read.
      if (saved === false) read();
      return saved;
    },
    name: () => "weapon",
    keepFailed: false,
    tab: "viewmodels",
  });
  now.current.choices = value;

  return {
    /** Reads TF2's files unless that was done a moment ago. */
    load: useCallback(() => {
      if (!viewmodelCatalogIsFresh()) read();
    }, [read]),
    catalog,
    problem,
    retry: read,
    choices: value,
    /** The pack was made from files TF2 has since changed. */
    outdated:
      !!catalog && !!recipe && recipe.catalog.catalogSha256 !== catalog.catalog.catalogSha256,
    ready: catalog !== null && profilePreload !== null,
    choose: (name: string, next: (choices: ViewmodelDraftChoices) => ViewmodelDraftChoices) =>
      change(next, name),
    /** Builds the same choices from TF2's files as they are now. */
    rebuild: () => void write(() => build(value), SAVE),
  };
}

export type HiddenWeapons = ReturnType<typeof useHiddenWeapons>;
