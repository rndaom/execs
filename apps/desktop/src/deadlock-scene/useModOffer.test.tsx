// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import type { DeadlockProfileDetail, GameBananaMod } from "../lib/bridge";
import { createPreviewApi } from "../lib/preview-bridge";
import { mountPanel } from "./panel/fake-host";
import type { DeadlockPanelHost } from "./panel/host";
import { useModOffer } from "./useModOffer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let panel: Awaited<ReturnType<typeof mountPanel>> | null = null;
afterEach(async () => {
  await panel?.close();
  panel = null;
});

async function open(mods: DeadlockProfileDetail["mods"]) {
  const api = createPreviewApi("deadlock-hud");
  const detail = await api.getDeadlockProfileDetail();
  if (!detail) throw new Error("expected a Deadlock profile");
  const { records } = await api.searchGameBananaMods(
    "",
    "new",
    31713,
    1,
    false,
    false,
    "mod",
    "deadlock",
  );
  const Shown = ({ host }: { host: DeadlockPanelHost }) => {
    const { show } = useModOffer(host);
    return records.map((mod: GameBananaMod) => (
      <button key={mod.id} type="button" onClick={() => show(mod)}>
        {mod.name}
      </button>
    ));
  };
  panel = await mountPanel(api, { ...detail, mods, conflicts: [] }, Shown);
  return { ...panel, detail };
}

const source = {
  kind: "gameBanana" as const,
  id: 900_001,
  section: "mod",
  fileId: 9_000_011,
  fileName: "hud.zip",
  pageUrl: "",
};

it("lists the files of an installed mod instead of installing it again", async () => {
  const api = createPreviewApi("deadlock-hud");
  const mod = (await api.getDeadlockProfileDetail())?.mods[0];
  if (!mod) throw new Error("expected a mod");
  const { box, click, spies } = await open([{ ...mod, source }]);
  await click("HUD++");
  await click("Other files");
  expect(box.querySelector('[data-testid^="scene-file-"]')).not.toBeNull();
  expect(spies.install).not.toHaveBeenCalled();
});

it("installs one mod at a time", async () => {
  const { click, spies, button } = await open([]);
  spies.install.mockReturnValue(new Promise(() => {}));
  await click("Minimal Hero Portraits");
  await click("Install");
  expect(spies.install).toHaveBeenCalledOnce();
  await click("HUD++");
  expect(button("Install").title).toBe("Another mod is still installing.");
  expect(button("Install").disabled).toBe(true);
});
