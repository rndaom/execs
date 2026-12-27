import { useCallback, useMemo } from "react";
import { draftRecordKey } from "../../hooks/useSeededDraft";
import { saveUnlessRunning, useSetting } from "../../hooks/useSetting";
import type { OfficialAddon } from "../../lib/bridge";
import { setModuleLevel } from "../../lib/comfig-ui";
import type { PanelHost } from "./host";

const SAVE = { success: "Graphics saved", failure: "Could not save graphics" };
type Ids = Partial<Record<OfficialAddon, true>>;
const listOf = (ids: Ids) => Object.keys(ids) as OfficialAddon[];

type Host = Pick<PanelHost, "api" | "detail" | "blocked" | "write">;

/** mastercomfig's modules; each change saves itself. */
export function useComfigModules(
  { api, detail, blocked, write }: Host,
  saved: Record<string, string>,
) {
  const { value: modules, change } = useSetting({
    record: draftRecordKey(detail.id, detail.layer, "home-modules"),
    seed: saved,
    ready: detail.layer === "comfig",
    locked: blocked !== null,
    save: (take) =>
      write(async () => {
        const going = take();
        if (going) await api.setComfigModules(going.next);
      }, SAVE),
    name: () => "graphics",
    tab: "comfig",
  });
  return useMemo(
    () => ({
      modules,
      /** An empty level goes back to what the preset chooses. */
      setLevel: (id: string, level: string) =>
        change((current) => setModuleLevel(current, id, level)),
    }),
    [modules, change],
  );
}

/** mastercomfig's add-ons, which Graphics and the weapon panel both switch. */
export function useComfigAddons({ api, detail, blocked, write }: Host, saved: OfficialAddon[]) {
  const key = [...saved].sort().join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the same add-ons are the same seed.
  const seed = useMemo((): Ids => Object.fromEntries(saved.map((id) => [id, true])), [key]);
  const { value, change } = useSetting<Ids>({
    record: draftRecordKey(detail.id, detail.layer, "home-addons"),
    seed,
    ready: detail.layer === "comfig",
    locked: blocked !== null,
    save: (take) =>
      saveUnlessRunning(
        (action) => write(action, SAVE),
        async () => {
          const going = take();
          if (going) await api.setComfigAddons(listOf(going.next));
        },
      ),
    name: () => "add-ons",
    keepFailed: false,
    delay: 0,
    tab: "comfig",
  });
  const set = useCallback(
    (id: OfficialAddon, on: boolean, name?: string) =>
      change(({ [id]: _was, ...others }) => (on ? { ...others, [id]: true } : others), name),
    [change],
  );
  return useMemo(() => ({ on: listOf(value), set }), [value, set]);
}
