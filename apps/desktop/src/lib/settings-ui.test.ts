import { describe, expect, it, vi } from "vitest";
import { emptyLibrary, previewSavedLibrary } from "./library-ui";
import {
  canWriteSettings,
  homePanel,
  homePanelTab,
  ROW_PANELS,
  SETTINGS_TAB_GROUPS,
  SETTINGS_TAB_LABELS,
  SETTINGS_TABS,
  settingsSurface,
  showSettingsChrome,
} from "./settings-ui";

describe("settings chrome", () => {
  it("starts the list of settings with what Home changes", () => {
    const names = SETTINGS_TAB_GROUPS[0]?.map((tab) => SETTINGS_TAB_LABELS[tab]);
    expect(names).toEqual(["HUD", "Crosshair", "Weapon", "Graphics"]);
  });

  it("lists every tab, including Inventory, in production builds", async () => {
    vi.stubEnv("DEV", false);
    vi.resetModules();
    try {
      const production = await import("./settings-ui");
      const listed = production.SETTINGS_TAB_GROUPS.flat();
      expect(new Set(listed).size).toBe(listed.length);
      expect([...listed, "home"].sort()).toEqual([...SETTINGS_TABS].sort());
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows only when a usable library has an active profile", () => {
    expect(showSettingsChrome(null)).toBe(false);
    expect(showSettingsChrome(emptyLibrary("/tf2", true))).toBe(false);
    expect(showSettingsChrome(previewSavedLibrary("/tf2"))).toBe(true);
    expect(
      showSettingsChrome({
        ...previewSavedLibrary("/tf2"),
        usable: false,
        rootMismatch: true,
        activeProfileId: null,
        profiles: [],
      }),
    ).toBe(false);
  });

  it("blocks writes while TF2 is running or busy", () => {
    expect(canWriteSettings(false, false)).toBe(true);
    expect(canWriteSettings(true, false)).toBe(false);
    expect(canWriteSettings(false, true)).toBe(false);
  });
});

describe("Home and its panels", () => {
  it("gives every panel a tab of its own, with a word in the row for all but Gameplay", () => {
    expect(ROW_PANELS.map(({ label }) => label)).toEqual([
      "HUD",
      "Crosshair",
      "Weapon",
      "Graphics",
    ]);
    for (const { id, tab } of ROW_PANELS) {
      expect(homePanel(tab)).toBe(id);
      expect(homePanelTab(id)).toBe(tab);
      expect(settingsSurface(tab)).toBe("home");
    }
    expect(homePanel("gameplay")).toBe("gameplay");
    expect(homePanelTab("gameplay")).toBe("gameplay");
    expect(settingsSurface("gameplay")).toBe("home");
    expect(homePanelTab(null)).toBe("home");
    expect(homePanel("home")).toBeNull();
    expect(homePanel("mods")).toBeNull();
    expect(settingsSurface("mods")).toBe("mods");
  });
});
