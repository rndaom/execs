// @vitest-environment jsdom
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BridgeError,
  type ComfigMove,
  type ComfigPreset,
  type OfficialAddon,
  type ProfileDetail,
} from "../../lib/bridge";
import type { ComfigUiState } from "../../lib/comfig-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { TestUndo } from "../undo-test-helpers";
import { changedText, GraphicsPanel } from "./GraphicsPanel";
import type { PanelHost } from "./host";
import { useComfigAddons, useComfigModules } from "./useComfigSettings";

type Profile = { layer: "comfig" | "vanilla"; state: ComfigUiState };
const MEDIUM: ComfigUiState = {
  preset: "medium",
  modules: { shadows: "off", killfeed: "off" },
  addons: ["no-tutorial"],
  supportedLoader: true,
  release: { version: "9.100.0", packages: {} },
};

let box: HTMLDivElement;
let root: Root;
let profile: Profile;
let refresh: () => void;
let fail = false;
/** Saved, but the profile was not read again. */
let unread = false;
let hold: Promise<void> | null = null;
let undo: TestUndo;
let open: boolean;
let blocked: string | null;
const setLevel = vi.fn();
const onAside = vi.fn<PanelHost["onAside"]>();
const onNavigate = vi.fn();
const onImportCustom = vi.fn();
const setModules = vi.fn();
const latest = vi.fn(async () => "9.100.0");

function put(next: Partial<Profile>) {
  profile = { ...profile, ...next };
}

function move(next: Profile): ComfigMove {
  const before = profile;
  profile = next;
  return { restorePoint: { id: "point" }, before } as unknown as ComfigMove;
}

const api = {
  getActiveProfileDetail: vi.fn(async () => ({ layer: profile.layer })),
  getComfigState: vi.fn(async () => profile.state),
  checkComfigRelease: latest,
  openEmbeddedPage: vi.fn(async () => {}),
  openExternal: vi.fn(async () => {}),
  updateComfigVpks: vi.fn(async () => {}),
  setComfigPreset: vi.fn(async (preset: ComfigPreset) =>
    put({ state: { ...profile.state, preset } }),
  ),
  setComfigModules: vi.fn(async (modules: Record<string, string>) => {
    setModules(modules);
    put({ state: { ...profile.state, modules } });
  }),
  setComfigAddons: vi.fn(async (addons: OfficialAddon[]) =>
    put({ state: { ...profile.state, addons } }),
  ),
  moveToComfig: vi.fn(async (preset: ComfigPreset) =>
    move({ layer: "comfig", state: { ...MEDIUM, preset, modules: {}, addons: [] } }),
  ),
  leaveComfig: vi.fn(async () =>
    move({ layer: "vanilla", state: { preset: "medium", modules: {}, addons: [] } }),
  ),
  undoComfigMove: vi.fn(async (done: ComfigMove) => {
    profile = (done as unknown as { before: Profile }).before;
  }),
};

const stage = { setLevel };
const write: PanelHost["write"] = async (action) => {
  await hold;
  if (fail) return false;
  let saved = false;
  try {
    saved = (await action()) !== null;
  } catch {}
  if (!unread) refresh();
  return saved;
};
/** A panel with the settings Home keeps for it. */
function Panel({ host, state }: { host: PanelHost; state: ComfigUiState }) {
  const modules = useComfigModules(host, state.modules);
  const addons = useComfigAddons(host, state.addons);
  if (!open) return null;
  return (
    <GraphicsPanel
      host={{ ...host, modules, addons, undo: undo.add }}
      pane={{ state, onImportCustom }}
    />
  );
}

function Home() {
  const [, render] = useState(0);
  refresh = () => render((count) => count + 1);
  const detail = {
    id: "main",
    name: "Main",
    layer: profile.layer,
    launchOptions: "",
    files: [{ path: "tf/custom/mastercomfig-base.vpk", sha256: "a", storage: "exclusive" }],
  } as unknown as ProfileDetail;
  const host = {
    api,
    detail,
    stage,
    write,
    blocked,
    onAside,
    onNavigate,
    onBack: () => {},
  } as unknown as PanelHost;
  return <Panel host={host} state={profile.state} />;
}

async function show(next: Profile) {
  profile = next;
  await act(async () =>
    root.render(
      <undo.Provider>
        <Home />
      </undo.Provider>,
    ),
  );
}
function button(name: string): HTMLButtonElement {
  const found = [...box.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === name ||
      (element.querySelector("b") ?? element).textContent === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}
const press = (name: string) => act(async () => button(name).click());
const takeBack = async () => {
  await act(async () => void undo.press());
  await settle(1000);
};
const chosen = () =>
  box.querySelector('[data-testid="graphics-quality"] [aria-pressed="true"] b')?.textContent;
async function settle(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function slide(label: string, value: number) {
  const row = [...box.querySelectorAll("label.panel-slide")].find(
    (element) => element.querySelector("span")?.textContent === label,
  );
  const input = row?.querySelector("input");
  if (!input) throw new Error(`No slider ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      String(value),
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  fail = false;
  unread = false;
  blocked = null;
  undo = new TestUndo();
  open = true;
  hold = null;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GraphicsPanel quality", () => {
  const vanilla: Profile = {
    layer: "vanilla",
    state: { preset: "medium", modules: {}, addons: [] },
  };

  it("moves a profile to mastercomfig in one click, and back exactly", async () => {
    await show(vanilla);
    expect(chosen()).toBe("TF2's own");
    expect(box.querySelector(".panel-tabs")).toBeNull();
    expect(box.textContent).toContain("restore point");
    expect(latest).not.toHaveBeenCalled();
    await press("Medium");
    expect(api.moveToComfig).toHaveBeenCalledWith("medium");
    expect(chosen()).toBe("Medium");
    expect(box.querySelector(".panel-tabs")?.textContent).toBe("QualityDetailsAdd-ons");
    expect(undo.label).toBe("graphics");
    await takeBack();
    expect(api.undoComfigMove).toHaveBeenCalledOnce();
    expect(chosen()).toBe("TF2's own");
  });

  it("goes back to TF2's own from mastercomfig, and Undo brings everything back", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await press("TF2's own");
    expect(api.leaveComfig).toHaveBeenCalledOnce();
    expect(chosen()).toBe("TF2's own");
    await takeBack();
    expect(profile).toEqual({ layer: "comfig", state: MEDIUM });
  });

  it("offers the way back from a move whose result could not be read yet", async () => {
    await show(vanilla);
    unread = true;
    await press("Medium");
    expect(profile.layer).toBe("comfig");
    expect(undo.label).toBe("graphics");
    unread = false;
    await act(async () => refresh());
    expect(chosen()).toBe("Medium");
    await takeBack();
    expect(profile).toEqual(vanilla);
  });

  it("offers no way back from a move that failed", async () => {
    await show(vanilla);
    api.moveToComfig.mockRejectedValueOnce(new Error("Network unavailable"));
    await press("Medium");
    expect(chosen()).toBe("TF2's own");
    expect(undo.label).toBeNull();
  });

  it("changes a preset with an ordinary save", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await press("High");
    expect(api.setComfigPreset).toHaveBeenCalledWith("high");
    expect(api.moveToComfig).not.toHaveBeenCalled();
    await takeBack();
    expect(chosen()).toBe("Medium");
  });

  it("shows the saved choice again when it could not be saved", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    fail = true;
    await press("High");
    expect(chosen()).toBe("Medium");
    expect(undo.label).toBeNull();
  });

  it("takes back a preset that is still being saved, and only while it is still in use", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    let go!: () => void;
    hold = new Promise((resolve) => (go = resolve));
    await press("High");
    await act(async () => void undo.press());
    await act(async () => go());
    await settle(0);
    expect(api.setComfigPreset.mock.calls).toEqual([["high"], ["medium"]]);

    hold = null;
    await press("High");
    put({ state: { ...profile.state, preset: "low" } });
    await takeBack();
    expect(profile.state.preset).toBe("low");
    expect(undo.gone).toEqual(["graphics: It was changed again since."]);
  });

  it("offers no way back when a preset fails after the panel was closed", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    let go!: () => void;
    hold = new Promise((resolve) => (go = resolve));
    await press("High");
    open = false;
    await act(async () => refresh());
    fail = true;
    await act(async () => go());
    expect(undo.label).toBeNull();
    open = true;
    await act(async () => refresh());
    expect(chosen()).toBe("Medium");
  });

  it("shows a preset in the scene while it is pointed at", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    expect(setLevel).toHaveBeenLastCalledWith("medium");
    await act(async () => button("Ultra").focus());
    expect(setLevel).toHaveBeenLastCalledWith("ultra");
    await act(async () => button("Ultra").blur());
    expect(setLevel).toHaveBeenLastCalledWith("medium");
  });

  it("closes the pictures of the presets before itself", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await press("Compare presets in game");
    const [pictures, close] = onAside.mock.lastCall ?? [];
    expect(pictures).not.toBeNull();
    await act(async () => close?.());
    expect(onAside).toHaveBeenLastCalledWith(null);
    expect(button("Compare presets in game").getAttribute("aria-pressed")).toBe("false");
  });

  it("puts the profile's own quality back when it closes", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await act(async () => button("Ultra").focus());
    await act(async () => root.render(null));
    expect(setLevel).toHaveBeenLastCalledWith("medium");
    expect(onAside).toHaveBeenLastCalledWith(null);
  });

  it("changes nothing while the game runs, but its pictures can be compared", async () => {
    blocked = "Close TF2 to change this.";
    await show({ layer: "comfig", state: MEDIUM });
    expect(button("High").disabled).toBe(true);
    expect(button("TF2's own").disabled).toBe(true);
    await press("Compare presets in game");
    expect(onAside.mock.lastCall?.[0]).not.toBeNull();
    await press("Details");
    expect(box.querySelectorAll(".panel-list input:not(:disabled)")).toHaveLength(1);
    await press("Add-ons");
    expect(button("Flat mouse").disabled).toBe(true);
    expect(button("Import…").disabled).toBe(true);
  });

  it("leaves files alone that were changed elsewhere", async () => {
    await show({ layer: "comfig", state: { ...MEDIUM, supportedLoader: false } });
    expect(box.textContent).toContain("changed outside execs");
    expect(box.querySelector('[data-testid="graphics-quality"]')).toBeNull();
    expect(box.querySelector(".panel-tabs")).toBeNull();
    expect(latest).not.toHaveBeenCalled();
  });

  it("explains a preset that mastercomfig no longer has", async () => {
    await show({ layer: "comfig", state: { ...MEDIUM, preset: "medium_high" } });
    expect(box.textContent).toContain("no longer supports");
    expect(chosen()).toBeUndefined();
  });

  it("offers an update, and another try when it could not be checked", async () => {
    latest.mockResolvedValueOnce("9.100.1");
    await show({ layer: "comfig", state: MEDIUM });
    const line = () => box.querySelector('[data-testid="graphics-release"]')?.textContent;
    expect(line()).toContain("mastercomfig 9.100.0");
    await press("Update to 9.100.1");
    expect(api.updateComfigVpks).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    latest.mockRejectedValueOnce(new Error("Network unavailable"));
    await show({ layer: "comfig", state: MEDIUM });
    expect(line()).toContain("Network unavailable");
    await press("Try again");
    expect(line()).toContain("Up to date.");
  });
});

describe("GraphicsPanel undo with restore points", () => {
  let preview: ReturnType<typeof createPreviewApi>;
  let reasons: string[];

  function Page() {
    const [read, setRead] = useState<{ detail: ProfileDetail; state: ComfigUiState } | null>(null);
    const load = async () => {
      const [detail, state] = [
        await preview.getActiveProfileDetail(),
        await preview.getComfigState(),
      ];
      if (detail && state) setRead({ detail, state });
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: the first read; each save reads again.
    useEffect(() => void load(), []);
    if (!read) return null;
    const host = {
      api: preview,
      detail: read.detail,
      stage: null,
      write: async (action: () => Promise<void>) => {
        try {
          if ((await action()) === null) return false;
        } catch (error) {
          reasons.push((error as Error).message);
          return false;
        }
        await load();
        return true;
      },
      blocked: null,
      onAside: () => {},
      onBack: () => {},
    } as unknown as PanelHost;
    return (
      <>
        <button type="button" onClick={() => void undo.press()}>
          Undo
        </button>
        <Panel host={host} state={read.state} />
      </>
    );
  }
  const go = async (name: string) => {
    await press(name);
    await settle(1000);
  };

  beforeEach(async () => {
    reasons = [];
    preview = createPreviewApi("home");
    await act(async () =>
      root.render(
        <undo.Provider>
          <Page />
        </undo.Provider>,
      ),
    );
    await settle(0);
  });

  it("offers after three moves only what can still be put back", async () => {
    await go("TF2's own");
    await go("High");
    await go("TF2's own");
    await go("Undo");
    expect(chosen()).toBe("High");
    await go("Undo");
    expect(chosen()).toBe("TF2's own");
    expect(undo.label).toBeNull();
    expect(reasons).toEqual([]);
  });

  it("says once why a move can't be taken back, and goes on with new changes", async () => {
    await go("High");
    await go("TF2's own");
    const { points } = await preview.listRestorePoints();
    await preview.deleteRestorePoint(points[0].id);
    await go("Undo");
    expect(reasons).toEqual([]);
    expect(undo.gone).toEqual(["graphics: That restore point no longer exists."]);
    // The move before it was made from a setup that is gone too.
    await go("Undo");
    expect(undo.gone).toHaveLength(2);
    expect(undo.label).toBeNull();
    await go("Low");
    await go("Undo");
    expect(chosen()).toBe("TF2's own");
  });

  it("gives up on a move once the profile's cfgs changed", async () => {
    await go("TF2's own");
    const id = (await preview.getActiveProfileDetail())?.id ?? "";
    await preview.writeManagedCfg("tf/cfg/execs_binds.cfg", "bind w +back\n", id);
    await go("Undo");
    expect(undo.gone[0]).toContain("This profile changed since.");
    expect(undo.label).toBeNull();
  });

  it("keeps a move that only could not be taken back now", async () => {
    await go("TF2's own");
    const real = preview.undoComfigMove;
    preview.undoComfigMove = async () => {
      throw new BridgeError("Close TF2 before changing files.", "GameRunning");
    };
    await go("Undo");
    expect(reasons).toEqual(["Close TF2 before changing files."]);
    preview.undoComfigMove = real;
    await go("Undo");
    expect(chosen()).toBe("Medium");
  });
});

describe("GraphicsPanel details", () => {
  beforeEach(async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await press("Details");
  });

  it("saves a burst of changes once and leaves unknown modules as they are", async () => {
    await slide("Water", 3);
    await slide("Water", 4);
    await slide("Lighting", 0);
    await settle(1000);
    expect(setModules.mock.calls).toEqual([
      [{ shadows: "off", killfeed: "off", water: "ultra", lighting: "very_low" }],
    ]);
    await takeBack();
    expect(profile.state.modules).toEqual({ ...MEDIUM.modules, water: "ultra" });
    await takeBack();
    expect(profile.state.modules).toEqual(MEDIUM.modules);
  });

  it("goes back to the preset with the arrow or by choosing the preset's level", async () => {
    expect(box.textContent).toContain("1 changed from Medium.");
    await press("Back to Medium: Medium");
    await settle(1000);
    expect(setModules).toHaveBeenLastCalledWith({ killfeed: "off" });
    await slide("Water", 4);
    await slide("Water", 2);
    await settle(1000);
    expect(setModules).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain("All as Medium has them.");
  });

  it("does not call a saved level changed when the preset has the same", async () => {
    await show({ layer: "comfig", state: { ...MEDIUM, modules: { water: "medium" } } });
    expect(box.textContent).toContain("All as Medium has them.");
    await show({
      layer: "comfig",
      state: { ...MEDIUM, preset: "low", modules: { water: "medium" } },
    });
    expect(box.textContent).toContain("1 changed from Low.");
  });

  it("shows only what was changed", async () => {
    const find = box.querySelector<HTMLInputElement>(".panel-find input");
    const type = (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(find, text);
        find?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("nothing like it ");
    expect(box.textContent).toContain('Nothing found for "nothing like it".');
    await type("");
    await press("Show only these");
    expect(box.querySelectorAll(".panel-setting")).toHaveLength(1);
    await press("Show all");
    expect(box.querySelectorAll(".panel-setting").length).toBeGreaterThan(30);
  });

  it("opens the game's pictures for a setting that has them", async () => {
    const water = [...box.querySelectorAll(".panel-setting")].find((row) =>
      row.textContent?.startsWith("Water"),
    );
    await act(async () => water?.querySelector("input")?.focus());
    await settle(200);
    expect(onAside.mock.lastCall?.[0]).toMatchObject({ props: { afterLabel: "Ultra" } });
    await press("Quality");
    expect(onAside).toHaveBeenLastCalledWith(null);
  });
});

describe("GraphicsPanel add-ons", () => {
  it("switches add-ons one after another without losing one", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await press("Add-ons");
    await press("Flat mouse");
    await press("No footsteps");
    await settle(0);
    expect(profile.state.addons).toEqual(["no-tutorial", "flat-mouse", "no-footsteps"]);
    await takeBack();
    expect(profile.state.addons).toEqual(["no-tutorial", "flat-mouse"]);
    await press("Import…");
    expect(onImportCustom).toHaveBeenCalledOnce();
  });

  it("leaves transparent weapons to Weapon, and leads there while they are on", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await press("Add-ons");
    expect(box.textContent).not.toMatch(/transparent/i);
    const addons: OfficialAddon[] = ["no-tutorial", "transparent-viewmodels"];
    await show({ layer: "comfig", state: { ...MEDIUM, addons } });
    expect(box.textContent).toContain("Transparent weapons are on too.");
    await press("Weapon");
    expect(onNavigate).toHaveBeenCalledWith("viewmodels");
    await press("Flat mouse");
    await settle(0);
    expect(profile.state.addons).toEqual([...addons, "flat-mouse"]);
  });

  it("does not send one that failed along with the next", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await press("Add-ons");
    let stop!: () => void;
    api.setComfigAddons.mockImplementationOnce(
      () => new Promise((_, reject) => (stop = () => reject(new Error("Network unavailable")))),
    );
    await press("Flat mouse");
    await settle(0);
    await press("No footsteps");
    await act(async () => stop());
    await settle(0);
    expect(profile.state.addons).toEqual(["no-tutorial", "no-footsteps"]);
    expect(button("Flat mouse").getAttribute("aria-checked")).toBe("false");
    await takeBack();
    expect(profile.state.addons).toEqual(["no-tutorial"]);
    expect(undo.label).toBeNull();
  });
});

describe("changedText", () => {
  it("counts changes from a preset, and what is set for Custom", () => {
    expect(changedText("medium", 0)).toBe("All as Medium has them.");
    expect(changedText("medium", 2)).toBe("2 changed from Medium.");
    expect(changedText("none", 21)).toBe("21 set.");
    expect(changedText("none", 0)).toBe("Nothing set yet.");
  });
});
