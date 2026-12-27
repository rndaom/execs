// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { modView, TestMods } from "../../deadlock-scene/mods-test-helpers";
import type { DeadlockPanelHost } from "../../deadlock-scene/panel/host";
import type {
  DeadlockGameinfo,
  DeadlockInstall,
  DeadlockLibrary,
  DeadlockProfileDetail,
  DeadlockSceneTouch,
} from "../../lib/bridge";
import type { DeadlockModsTask } from "../../lib/deadlock-ui";
import { DeadlockModsPane } from "./DeadlockModsPane";

const TOUCHES: Record<string, DeadlockSceneTouch[]> = {
  "dl-mod-1": [{ kind: "hud", files: 24 }],
  "dl-mod-2": [{ kind: "hud", files: 14 }],
  "dl-mod-3": [{ kind: "sound", hero: "hero_haze", files: 18 }],
};
const INSTALL = {
  path: "/games/Deadlock",
  clientVersion: "6895",
} as unknown as DeadlockInstall;

let test: TestMods;
const spies = {
  onTaskChange: vi.fn<(task: DeadlockModsTask) => void>(),
  onHero: vi.fn(),
  onRepairGameinfo: vi.fn(async () => {}),
  onResetGameinfo: vi.fn(async () => {}),
  onOpenGameinfo: vi.fn(),
  onChangeInstall: vi.fn(),
  onSetupImported: vi.fn(),
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
});
afterEach(async () => {
  await test.close();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async (
  change: (detail: DeadlockProfileDetail) => DeadlockProfileDetail = (detail) => detail,
  task: DeadlockModsTask = "installed",
) => {
  const Shown = ({ host }: { host: DeadlockPanelHost }) => {
    const detail = change(host.detail);
    return (
      <DeadlockModsPane
        host={{ ...host, detail, mods: { ...host.mods, list: detail.mods } }}
        active
        install={INSTALL}
        library={{ activeProfileId: detail.id } as unknown as DeadlockLibrary}
        task={task}
        {...spies}
      />
    );
  };
  test = await TestMods.open(Shown, TOUCHES);
};
const find = (id: string) => test.box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const gameinfo = (more: Partial<DeadlockGameinfo>) => (detail: DeadlockProfileDetail) =>
  ({
    ...detail,
    gameinfo: { ...detail.gameinfo, ...more },
  }) as DeadlockProfileDetail;

describe("the Mods page", () => {
  it("groups the mods by hero and by what they change", async () => {
    await open();
    const list = find("deadlock-mods-list");
    expect([...(list?.querySelectorAll("h2") ?? [])].map((title) => title.textContent)).toEqual([
      "Haze",
      "HUD",
    ]);
    expect(list?.textContent).toContain("Made for Deadlock build 6400");
    await test.press("Find mods for Haze", test.box);
    expect(spies.onHero).toHaveBeenCalledWith("hero_haze");
  });

  it("switches a mod with one click, which Undo takes back", async () => {
    await open();
    const save = vi.spyOn(test.api, "setDeadlockMods");
    const toggle = find("deadlock-mods-list")?.querySelector<HTMLElement>('[role="switch"]');
    await act(async () => toggle?.click());
    await test.settle();
    expect(save).toHaveBeenCalledWith(
      { switches: [{ id: "dl-mod-3", enabled: true }], order: null },
      test.detail.id,
    );
    expect(test.on).toContain("dl-mod-3");
    await test.takeBack();
    expect(test.on).not.toContain("dl-mod-3");
  });

  it("says which mod wins over which, and turns that around", async () => {
    await open();
    const clashes = () => find("deadlock-mod-clashes");
    expect(clashes()?.querySelector("p")?.textContent).toBe("HUD++Wins over");
    expect(clashes()?.querySelector("li")?.textContent).toContain("Clean Minimap Icons2 files");
    await test.press("Clean Minimap Icons", clashes() as HTMLElement);
    expect(clashes()?.textContent).toContain("citadel_hud_minimap.css");
    await test.press("Let Clean Minimap Icons win over HUD++", test.box);
    expect(test.order).toEqual(["dl-mod-2", "dl-mod-1", "dl-mod-3"]);
    expect(clashes()?.querySelector("p")?.textContent).toBe("Clean Minimap IconsWins over");
    await test.takeBack();
    expect(test.order).toEqual(["dl-mod-1", "dl-mod-2", "dl-mod-3"]);
  });

  it("searches once there are many mods", async () => {
    await open();
    expect(test.box.querySelector('[placeholder="Search your mods"]')).toBeNull();
    await test.close();
    await open((detail) => ({
      ...detail,
      mods: [...detail.mods, ...["a", "b", "c", "d", "e"].map((id) => modView(id))],
    }));
    const input = test.box.querySelector<HTMLInputElement>('[placeholder="Search your mods"]');
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          value,
        );
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("haze");
    expect(find("deadlock-mods-list")?.textContent).toContain("Classic Footsteps");
    expect(find("deadlock-mods-list")?.textContent).not.toContain("HUD++");
    await type("nobody");
    expect(find("deadlock-mods-list")?.textContent).toContain('Nothing found for "nobody".');
  });

  it("offers to turn off mods that an update of the game left behind", async () => {
    await open((detail) => ({
      ...detail,
      mods: detail.mods.map((mod) =>
        mod.id === "dl-mod-1" && mod.enabled
          ? {
              ...mod,
              layoutIssues: [
                { layoutPath: "panorama/layout/top_bar.vxml_c", missingIds: ["mod_broker"] },
              ],
            }
          : mod,
      ),
    }));
    expect(find("deadlock-outdated-layouts")?.textContent).toContain("HUD++");
    await test.press("Turn it off", test.box);
    expect(test.on).toEqual(["dl-mod-2"]);
    expect(find("deadlock-outdated-layouts")).toBeNull();
  });

  const gameinfoQuestion = () =>
    document.querySelector<HTMLElement>('[data-testid="deadlock-gameinfo-confirm"]');
  const R_FARZ = { section: "ConVars", key: "r_farz", yours: "6000", game: null, fits: true };

  it("puts the player's lines back after an update, without a question", async () => {
    await open(gameinfo({ state: "updated", changes: [R_FARZ] }));
    expect(find("deadlock-gameinfo-changes")).toBeNull();
    await test.press("Show 1 line", test.box);
    expect(find("deadlock-gameinfo-changes")?.textContent).toBe("r_farzConVars6000");
    await test.press("Repair", test.box);
    expect(gameinfoQuestion()).toBeNull();
    expect(spies.onRepairGameinfo).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "an update",
      { replaced: true, modsOff: true },
      "Deadlock was updated, so your mods don't load.",
    ],
    ["the file without mods", { modsOff: true }, "Your mods don't load."],
    [
      "an update that took settings",
      { replaced: true },
      "Deadlock was updated, so some of your settings aren't in use.",
    ],
    [
      "an update with lines of the player's own",
      { state: "updated" as const, replaced: true, modsOff: true, changes: [R_FARZ] },
      "Deadlock was updated, so your mods don't load and your changes in gameinfo.gi aren't in use.",
    ],
  ])("offers one Repair after %s", async (_, change, text) => {
    await open(gameinfo(change));
    expect(find("deadlock-gameinfo-notice")?.textContent).toContain(text);
    await test.press("Repair", test.box);
    expect(spies.onRepairGameinfo).toHaveBeenCalledOnce();
  });

  it("waits with Repair while Steam updates Deadlock", async () => {
    await open(gameinfo({ replaced: true, modsOff: true, updating: true }));
    const repair = find("deadlock-repair-gameinfo") as HTMLButtonElement;
    expect(repair.disabled).toBe(true);
    expect(repair.title).toBe("Steam is updating Deadlock");
  });

  it("shows the lines first when some may not be the player's own", async () => {
    await open(gameinfo({ state: "updated", sure: false, changes: [{ ...R_FARZ, game: "8000" }] }));
    expect(find("deadlock-gameinfo-notice")?.textContent).toContain("Deadlock's older ones");
    expect(find("deadlock-gameinfo-changes")?.textContent).toContain("6000, Deadlock's own 8000");
  });

  it("names the lines that don't fit any more, and offers no Repair for them", async () => {
    await open(gameinfo({ state: "yours", changes: [{ ...R_FARZ, fits: false }] }));
    expect(find("deadlock-gameinfo-notice")?.textContent).toContain(
      "1 line of yours doesn't fit Deadlock's new gameinfo.gi.",
    );
    expect(find("deadlock-gameinfo-changes")?.textContent).toContain("r_farz");
    expect(find("deadlock-repair-gameinfo")).toBeNull();
    await test.press("Open in Files", find("deadlock-gameinfo-notice") as HTMLElement);
    expect(spies.onOpenGameinfo).toHaveBeenCalledOnce();
  });

  it("warns about sections that matchmaking checks", async () => {
    await open(gameinfo({ state: "yours", checked: ["RenderSystem", "Particles"] }));
    expect(find("deadlock-gameinfo-notice")).toBeNull();
    expect(find("deadlock-gameinfo-checked")?.textContent).toContain(
      "RenderSystem, Particles differ from Deadlock's own.",
    );
  });

  it("asks before Deadlock's own gameinfo.gi takes the place of the player's", async () => {
    await open(gameinfo({ state: "yours" }));
    await test.press("Use Deadlock's own", test.box);
    expect(gameinfoQuestion()?.textContent).toMatch(/ lost\./);
    await test.press("Cancel", gameinfoQuestion() as HTMLElement);
    expect(gameinfoQuestion()).toBeNull();
    expect(spies.onResetGameinfo).not.toHaveBeenCalled();
    await test.press("Use Deadlock's own", test.box);
    await test.press("Use Deadlock's own", gameinfoQuestion() as HTMLElement);
    expect(spies.onResetGameinfo).toHaveBeenCalledOnce();
  });

  it("offers no way back while the file is Deadlock's own", async () => {
    await open(gameinfo({ state: "game" }));
    expect(find("deadlock-reset-gameinfo")).toBeNull();
  });

  it("leads to GameBanana when there are no mods", async () => {
    await open((detail) => ({ ...detail, mods: [] }));
    expect(find("deadlock-mods-empty")).not.toBeNull();
    await test.press("Browse mods", test.box);
    expect(spies.onTaskChange).toHaveBeenCalledWith("browse");
  });

  it("installs from Browse and marks what is there", async () => {
    await open(undefined, "browse");
    await test.settle(400);
    expect(find("mods-gb-installed-900001")).not.toBeNull();
    await act(async () => find("mods-gb-install-900003")?.click());
    await test.settle(50);
    for (const id of [9_000_031, 9_000_032])
      await act(async () =>
        document.querySelector<HTMLElement>(`[data-testid="scene-file-${id}"]`)?.click(),
      );
    await test.press("Install 2 files");
    await test.settle(1000);
    expect(test.order.slice(-2)).toEqual(["dl-gb-900003-9000031", "dl-gb-900003-9000032"]);
    expect(find("mods-gb-installed-900003")).not.toBeNull();
  });
});
