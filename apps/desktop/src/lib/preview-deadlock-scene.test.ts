import { describe, expect, it } from "vitest";
import { createPreviewApi } from "./preview-bridge";

describe("Deadlock mods in the preview", () => {
  it("switches and orders mods in one change, or none of it", async () => {
    const api = createPreviewApi("deadlock-ready");
    const list = async () =>
      (await api.getDeadlockProfileDetail())?.mods.map(({ id, enabled }) => `${id} ${enabled}`);
    const before = await list();
    const off = { id: "dl-mod-1", enabled: false };

    await expect(
      api.setDeadlockMods({ switches: [off, { id: "gone", enabled: true }] }, "dl-main"),
    ).rejects.toThrow("Deadlock mod not found.");
    await expect(
      api.setDeadlockMods({ switches: [off], order: ["dl-mod-3", "dl-mod-1"] }, "dl-main"),
    ).rejects.toThrow("exactly once");
    expect(await list()).toEqual(before);

    await api.setDeadlockMods(
      {
        switches: [off, { id: "dl-mod-3", enabled: true }],
        order: ["dl-mod-3", "dl-mod-1", "dl-mod-2"],
      },
      "dl-main",
    );
    expect(await list()).toEqual(["dl-mod-3 true", "dl-mod-1 false", "dl-mod-2 true"]);
  });

  it("tells what each mod changes and which ones share files", async () => {
    const api = createPreviewApi("deadlock-ready");
    const { available, heroes, mods } = await api.deadlockSceneState();
    expect(available).toBe(true);
    expect(heroes.length).toBeGreaterThan(0);
    const [hud, minimap, footsteps] = mods;
    expect(hud.touches).toEqual([{ kind: "hud", files: 24 }]);
    expect(hud.shares).toEqual([{ id: minimap.id, kind: "hud", files: 2 }]);
    expect(footsteps.shares).toEqual([]);

    const model = await api.deadlockSceneHero(heroes[0].id, { kind: "stock" });
    expect(new TextDecoder().decode(model.slice(0, 4))).toBe("glTF");
  });
});
