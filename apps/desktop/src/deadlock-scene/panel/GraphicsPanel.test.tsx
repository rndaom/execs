// @vitest-environment jsdom
import { act, isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DeadlockConfigImportReview,
  DeadlockModView,
  DeadlockPerfConfig,
} from "../../lib/bridge";
import { GraphicsPanel } from "./GraphicsPanel";
import { TestHome } from "./panel-test-helpers";

const START: DeadlockPerfConfig = {
  preset: "stock",
  overrides: { aspectRatio: 2.15 },
  extraConvars: { some_convar: "1", other_convar: "2" },
};

let home: TestHome;

async function open(performance: DeadlockPerfConfig = START, live = {}) {
  home = await TestHome.open(GraphicsPanel, (detail) => {
    return {
      ...detail,
      performance,
      performanceStatus: { ...detail.performanceStatus, note: null, live },
    };
  });
  await home.api.setDeadlockPerfConfig(performance, home.detail.id);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});

afterEach(async () => {
  await home.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GraphicsPanel", () => {
  it("sets a preset as one step of Undo and leaves the camera and add-ons alone", async () => {
    await open({
      ...START,
      overrides: { aspectRatio: 2.15, shadowQuality: 3 },
      mods: {
        soundUpdateCap: true,
        particlePruning: "off",
        brighterLighting: false,
        lowDetailMap: false,
      },
    });
    await home.press("Competitive");
    await home.settle();
    expect(home.detail.performance).toMatchObject({
      preset: "competitive",
      overrides: { aspectRatio: 2.15 },
      mods: { soundUpdateCap: true },
      extraConvars: START.extraConvars,
    });
    expect(home.detail.performance.overrides.shadowQuality).toBeUndefined();

    expect(home.undo.label).toBe("graphics preset");
    await home.takeBack();
    expect(home.detail.performance.preset).toBe("stock");
    expect(home.detail.performance.overrides.shadowQuality).toBe(3);
    expect(home.undo.label).toBeNull();
  });

  it("leaves nothing of a preset or a setting behind when it is taken back", async () => {
    await open({ preset: "stock", overrides: {} });
    const save = vi.spyOn(home.api, "setDeadlockPerfConfig");
    const written = () => JSON.parse(JSON.stringify(save.mock.lastCall?.[0]));
    await home.press("Competitive+");
    await home.settle();
    await home.press("Details", "Depth of field");
    await home.settle();
    expect(written()).toMatchObject({
      preset: "competitive_plus",
      overrides: { depthOfField: true },
    });
    await home.takeBack();
    expect(written()).toMatchObject({ preset: "competitive_plus" });
    expect(written().overrides).toStrictEqual({});
    await home.takeBack();
    expect(written()).toMatchObject({ preset: "stock" });
    expect(written().overrides).toStrictEqual({});
    expect(written()).not.toHaveProperty("extraConvars");
  });

  it("shows what the game is set to where the preset decides nothing", async () => {
    await open(START, { upscaling: 1, fpsMax: 240 });
    expect(home.field("Frame rate cap").value).toBe("240");
    await home.press("Details");
    expect(home.picked("Upscaling")).toBe("FSR");
    expect(home.has("Back to Deadlock's own")).toBe(false);

    // The same as the game has now is still a choice of its own.
    await home.pick("Upscaling", "Off");
    await home.settle();
    expect(home.detail.performance.overrides.upscaling).toBe(0);
  });

  it("goes back to the preset, one setting or all of them", async () => {
    await open({ ...START, preset: "competitive" });
    await home.press("Details");
    await home.pick("Fog", "High");
    await home.pick("Anti-aliasing", "FXAA");
    await home.settle();
    expect(home.detail.performance.overrides).toMatchObject({ fogQuality: 1, antialiasing: 1 });
    await home.press("Back to Graphics");
    expect(home.picked("Details")).toBe("2 changed");
    await home.type("Frame rate cap", "144");
    await home.press("Details");

    await home.pick("Fog", "Low");
    await home.settle();
    expect(home.detail.performance.overrides.fogQuality).toBeUndefined();
    const all = '.panel-top [aria-label="Back to Competitive"]';
    await act(async () => home.box.querySelector<HTMLElement>(all)?.click());
    await home.settle();
    expect(home.detail.performance.overrides).toEqual({ aspectRatio: 2.15, fpsMax: 144 });
    expect(home.box.querySelector(all)).toBeNull();
  });

  it("shows the settings of the upscaling in use only", async () => {
    await open({ ...START, preset: "competitive" });
    await home.press("Details");
    expect(home.has("DLSS quality")).toBe(false);
    await home.pick("Upscaling", "DLSS");
    await home.pick("DLSS quality", "Quality");
    await home.settle();
    expect(home.detail.performance.overrides).toMatchObject({ upscaling: 4, dlssSettingsMode: 3 });
  });

  it("can take back a setting that the upscaling hides", async () => {
    await open({ ...START, preset: "competitive", overrides: { dlssSettingsMode: 3 } });
    await home.press("Details");
    expect(home.has("DLSS quality")).toBe(false);
    const all = '.panel-top [aria-label="Back to Competitive"]';
    await act(async () => home.box.querySelector<HTMLElement>(all)?.click());
    await home.settle();
    expect(home.detail.performance.overrides).toEqual({});
  });

  it("shows real pictures of a setting beside the panel", async () => {
    await open();
    await home.press("Details");
    const row = home.button("Shadows").closest(".panel-setting");
    await act(async () => {
      row?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    await home.settle(200);
    const shown = home.onAside.mock.lastCall?.[0];
    expect(isValidElement(shown) && shown.props).toMatchObject({ afterLabel: "Medium" });
    await home.press("Back to Graphics", "Add-ons");
    expect(home.onAside).toHaveBeenLastCalledWith(null);
  });

  it("switches the performance mods, each as its own step", async () => {
    await open();
    await home.press("Add-ons");
    await home.pick("Particle pruning", "Standard");
    await home.press("Low detail map");
    await home.settle();
    expect(home.detail.performance.mods).toMatchObject({
      particlePruning: "standard",
      lowDetailMap: true,
      soundUpdateCap: false,
    });
    expect(home.undo.label).toBe("Low detail map");
    await home.takeBack();
    expect(home.detail.performance.mods).toMatchObject({
      particlePruning: "standard",
      lowDetailMap: false,
    });
  });

  it("removes extra ConVars and cleans up video.txt", async () => {
    await open();
    await home.reread({
      performanceStatus: { ...home.detail.performanceStatus, deadVideoKeys: ["setting.mem_level"] },
    });
    await home.press("Add-ons");
    expect(home.box.querySelector('[data-testid="graphics-dead"]')?.textContent).toContain(
      "mem_level",
    );
    const clean = vi.spyOn(home.api, "cleanDeadlockVideoDeadKeys");
    await home.press("Clean up");
    await home.settle();
    expect(clean).toHaveBeenCalledOnce();
    expect(home.has("Clean up")).toBe(false);
    await home.press("Remove some_convar");
    await home.settle();
    expect(home.detail.performance.extraConvars).toEqual({ other_convar: "2" });
    await home.press("Remove all");
    await home.settle();
    expect(home.detail.performance.extraConvars ?? {}).toEqual({});
    await home.takeBack();
    expect(home.detail.performance.extraConvars).toEqual({ other_convar: "2" });
  });

  it("saves a switch and a number", async () => {
    await open();
    await home.press("Details", "Color correction");
    await home.type("Bodies stay for", "0");
    await home.settle();
    expect(home.detail.performance.overrides).toMatchObject({
      colorCorrection: false,
      ragdollDuration: 0,
    });
  });

  it("keeps a change that waits when the profile is read again", async () => {
    await open();
    await home.press("Add-ons", "Sound update cap");
    await home.reread({});
    expect(home.button("Sound update cap").getAttribute("aria-pressed")).toBe("true");
    await home.settle();
    expect(home.detail.performance.mods?.soundUpdateCap).toBe(true);
  });

  it("changes nothing while Deadlock runs", async () => {
    await open();
    await home.block("Close Deadlock first");
    expect(home.button("Competitive").disabled).toBe(true);
    await home.press("Add-ons");
    expect(home.button("Someone's settings").disabled).toBe(true);
  });
});

describe("importing someone's settings", () => {
  it("lists what comes and what is left out, and is one step of Undo", async () => {
    await open();
    await home.press("Add-ons", "Someone's settings");
    expect(home.box.querySelector("h1")?.textContent).toBe("Import");
    expect(home.box.textContent).toContain("SceneSystem");
    expect(home.box.textContent).toContain("r_shadows");
    expect(home.box.querySelectorAll('[data-testid="import-settings"] li')).toHaveLength(2);

    await home.press("Import 1 ConVar too", "Import");
    await home.settle();
    expect(home.detail.performance).toMatchObject({
      overrides: { aspectRatio: 2.15, ragdollDuration: 2 },
      extraConvars: {
        ...START.extraConvars,
        citadel_hud_objective_health_idle_timeout: "5",
      },
    });
    expect(home.box.querySelector("h1")?.textContent).toBe("Add-ons");
    await home.takeBack();
    expect(home.detail.performance.overrides.ragdollDuration).toBeUndefined();
    expect(home.detail.performance.extraConvars).toEqual(START.extraConvars);
  });

  it("leaves the extra ConVars out until they are asked for", async () => {
    await open();
    await home.press("Add-ons", "Someone's settings", "Import");
    await home.settle();
    expect(home.detail.performance.overrides.ragdollDuration).toBe(2);
    expect(home.detail.performance.extraConvars).toEqual(START.extraConvars);
  });

  const pack: DeadlockConfigImportReview = {
    fileName: "pack.zip",
    fileKind: "pack_zip",
    matchedSettings: [],
    overridesPatch: { fogQuality: 1 },
    extraConvars: {},
    pgiSectionWarnings: [],
    blockedConvars: [],
    ignoredKeys: [],
    skippedHardwareKeys: [],
    skippedLineCount: 0,
    packStagingId: "stage-1",
    packVpks: ["one", "two"].map((title) => ({
      archivePath: `addons/${title}.vpk`,
      title,
      bytes: 800_000,
      filesCount: 24,
    })),
  };

  it("goes into no other profile than the one it was opened for", async () => {
    await open();
    const cancel = vi.spyOn(home.api, "cancelDeadlockStagedMod").mockResolvedValue();
    const dialog = vi.spyOn(home.api, "importDeadlockConfigDialog").mockResolvedValue(pack);
    const { id } = home.detail;
    await home.press("Add-ons", "Someone's settings");
    expect(dialog).toHaveBeenCalledWith(id);
    await home.reread({ id: "another" });
    expect(home.box.querySelector("h1")?.textContent).toBe("Add-ons");
    expect(cancel).toHaveBeenCalledWith("stage-1");
  });

  it("installs the chosen mods of a pack, and lets go of the pack otherwise", async () => {
    await open();
    const cancel = vi.spyOn(home.api, "cancelDeadlockStagedMod").mockResolvedValue();
    const apply = vi.spyOn(home.api, "applyDeadlockConfigImport");
    const remove = vi.spyOn(home.api, "removeDeadlockMod");
    vi.spyOn(home.api, "importDeadlockConfigDialog").mockResolvedValue(pack);
    await home.press("Add-ons", "Someone's settings", "Back to Add-ons");
    expect(cancel).toHaveBeenCalledWith("stage-1");
    expect(apply).not.toHaveBeenCalled();

    // The write also takes in a mod that the player put into the game's folder.
    let mods: DeadlockModView[] = [];
    const read = home.api.getDeadlockProfileDetail;
    vi.spyOn(home.api, "getDeadlockProfileDetail").mockImplementation(async () => {
      const now = await read();
      return now && { ...now, mods: [...now.mods, ...mods] };
    });
    const now = async () => {
      const profile = await home.api.getDeadlockProfileDetail();
      if (!profile) throw new Error("No profile");
      return profile;
    };
    const mod = home.detail.mods[0];
    apply.mockImplementation(async (overrides) => {
      const { performance } = await now();
      await home.api.setDeadlockPerfConfig(
        {
          ...performance,
          overrides: { ...performance.overrides, ...overrides },
        },
        home.detail.id,
      );
      mods = [
        { ...mod, id: "by-hand", source: { kind: "external" } },
        { ...mod, id: "one", source: { kind: "local", fileName: "pack.zip" } },
        { ...mod, id: "two", source: { kind: "local", fileName: "pack.zip" } },
      ];
      return now();
    });
    remove.mockImplementation(async (id) => {
      if (!mods.some((entry) => entry.id === id)) throw new Error("Deadlock mod not found.");
      mods = mods.filter((entry) => entry.id !== id);
      return now();
    });
    await home.press("Someone's settings", "None", "All", "Import");
    await home.settle();
    expect(apply).toHaveBeenCalledWith(
      { fogQuality: 1 },
      {},
      "stage-1",
      ["addons/one.vpk", "addons/two.vpk"],
      home.detail.id,
    );
    expect(home.detail.performance.overrides.fogQuality).toBe(1);
    expect(home.undo.label).toBe("pack.zip");

    // One of them is removed in the meantime.
    mods = mods.filter(({ id }) => id !== "two");
    await home.takeBack();
    expect(mods.map(({ id }) => id)).toEqual(["by-hand"]);
    expect(home.detail.performance.overrides).toEqual({ aspectRatio: 2.15 });
    expect(home.undo.label).toBeNull();
  });
});
