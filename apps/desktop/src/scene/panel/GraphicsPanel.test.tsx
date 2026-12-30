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
import { GraphicsPanel } from "./GraphicsPanel";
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
/** The preset that is lit, or TF2's own while mastercomfig is off. */
const chosen = () =>
  comfigSwitch().getAttribute("aria-checked") === "true"
    ? box.querySelector('[data-testid="graphics-quality"] [aria-pressed="true"]')?.textContent
    : "TF2's own";
async function settle(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const row = (label: string) => {
  const found = box.querySelector<HTMLElement>(`.panel-choice[data-setting="${label}"]`);
  if (!found) throw new Error(`No setting ${label}`);
  return found;
};
const levelOf = (label: string) => row(label).querySelector(".panel-choice-value")?.textContent;
/** Opens the choices of a setting and takes one. */
async function choose(label: string, choice: string) {
  await act(async () => row(label).querySelector<HTMLButtonElement>(".panel-choice-line")?.click());
  const options = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  const option = options.find((element) => element.textContent === choice);
  if (!option) throw new Error(`No ${choice} for ${label}`);
  await act(async () => option.click());
}
async function step(label: string, way: "Next" | "Previous") {
  await act(async () =>
    row(label).querySelector<HTMLButtonElement>(`[aria-label="${way}"]`)?.click(),
  );
}
const comfigSwitch = () => {
  const found = box.querySelector<HTMLButtonElement>('[data-testid="graphics-comfig"]');
  if (!found) throw new Error("No switch");
  return found;
};
const toggleComfig = () => act(async () => comfigSwitch().click());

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
    expect(box.querySelector(".panel-choice")).toBeNull();
    expect(latest).not.toHaveBeenCalled();
    await press("Medium");
    expect(api.moveToComfig).toHaveBeenCalledWith("medium");
    expect(chosen()).toBe("Medium");
    expect(levelOf("Shadows")).toBe("Medium");
    expect(undo.label).toBe("graphics");
    await takeBack();
    expect(api.undoComfigMove).toHaveBeenCalledOnce();
    expect(chosen()).toBe("TF2's own");
  });

  it("goes back to TF2's own from mastercomfig, and Undo brings everything back", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await toggleComfig();
    expect(api.leaveComfig).toHaveBeenCalledOnce();
    expect(chosen()).toBe("TF2's own");
    await takeBack();
    expect(profile).toEqual({ layer: "comfig", state: MEDIUM });
  });

  it("switches mastercomfig on with the preset it had, or Medium at first", async () => {
    await show(vanilla);
    await toggleComfig();
    expect(api.moveToComfig).toHaveBeenLastCalledWith("medium");
    await press("Low");
    await toggleComfig();
    expect(chosen()).toBe("TF2's own");
    await toggleComfig();
    expect(api.moveToComfig).toHaveBeenLastCalledWith("low");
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

  it("puts the profile's own quality back when it closes", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await act(async () => button("Ultra").focus());
    await act(async () => root.render(null));
    expect(setLevel).toHaveBeenLastCalledWith("medium");
    expect(onAside).toHaveBeenLastCalledWith(null);
  });

  it("changes nothing while the game runs, but shows its pictures", async () => {
    blocked = "Close TF2 to change this.";
    await show({ layer: "comfig", state: MEDIUM });
    expect(button("High").disabled).toBe(true);
    expect(comfigSwitch().disabled).toBe(true);
    const lines = [...box.querySelectorAll<HTMLButtonElement>("button.panel-choice-line")];
    expect(lines).toHaveLength(8);
    expect(lines.every(({ disabled }) => disabled)).toBe(true);
    await act(async () =>
      row("Shadows").dispatchEvent(new MouseEvent("pointerover", { bubbles: true })),
    );
    await settle(200);
    expect(onAside.mock.lastCall?.[0]).not.toBeNull();
    await act(async () => row("Add-ons").click());
    expect(button("Flat mouse").disabled).toBe(true);
    await press("More");
    const menu = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(menu.map(({ disabled }) => disabled)).toEqual([true, false, false, false]);
  });

  it("leaves files alone that were changed elsewhere", async () => {
    await show({ layer: "comfig", state: { ...MEDIUM, supportedLoader: false } });
    expect(box.textContent).toContain("changed outside execs");
    expect(box.querySelector('[data-testid="graphics-quality"]')).toBeNull();
    expect(box.querySelector('[data-testid="graphics-comfig"]')).toBeNull();
    expect(box.querySelector(".panel-choice")).toBeNull();
    expect(latest).not.toHaveBeenCalled();
  });

  it("explains a preset that mastercomfig no longer has", async () => {
    await show({ layer: "comfig", state: { ...MEDIUM, preset: "medium_high" } });
    expect(box.textContent).toContain("no longer supports");
    expect(chosen()).toBeUndefined();
    // Switched off and on again, it can only get one that is still there.
    await toggleComfig();
    await toggleComfig();
    expect(api.moveToComfig).toHaveBeenLastCalledWith("medium");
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
    expect(line()).toBeUndefined();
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
  const off = async () => {
    await toggleComfig();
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
    await off();
    await go("High");
    await off();
    await go("Undo");
    expect(chosen()).toBe("High");
    await go("Undo");
    expect(chosen()).toBe("TF2's own");
    expect(undo.label).toBeNull();
    expect(reasons).toEqual([]);
  });

  it("says once why a move can't be taken back, and goes on with new changes", async () => {
    await go("High");
    await off();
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
    await off();
    const id = (await preview.getActiveProfileDetail())?.id ?? "";
    await preview.writeManagedCfg("tf/cfg/execs_binds.cfg", "bind w +back\n", id);
    await go("Undo");
    expect(undo.gone[0]).toContain("This profile changed since.");
    expect(undo.label).toBeNull();
  });

  it("keeps a move that only could not be taken back now", async () => {
    await off();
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

describe("GraphicsPanel settings", () => {
  beforeEach(async () => {
    await show({ layer: "comfig", state: MEDIUM });
  });

  it("saves a burst of changes once and leaves unknown modules as they are", async () => {
    await choose("Water", "High");
    await step("Water", "Next");
    await choose("Textures", "Low");
    await settle(1000);
    expect(setModules.mock.calls).toEqual([
      [{ shadows: "off", killfeed: "off", water: "ultra", texture_quality: "low" }],
    ]);
    await takeBack();
    expect(profile.state.modules).toEqual({ ...MEDIUM.modules, water: "ultra" });
    await takeBack();
    await takeBack();
    expect(profile.state.modules).toEqual(MEDIUM.modules);
  });

  it("goes back to the preset with the arrow or by choosing the preset's level", async () => {
    await press("Back to Medium: Medium");
    await settle(1000);
    expect(setModules).toHaveBeenLastCalledWith({ killfeed: "off" });
    await choose("Water", "Ultra");
    await choose("Water", "Medium");
    await settle(1000);
    expect(setModules).toHaveBeenCalledTimes(1);
    expect(box.querySelector(".panel-setting-back")).toBeNull();
  });

  it("adds a setting only once the profile changed it, and keeps it in reach", async () => {
    const names = () =>
      [...box.querySelectorAll<HTMLElement>(".panel-setting [data-setting]")].map(
        ({ dataset }) => dataset.setting,
      );
    expect(names()).toHaveLength(8);
    const lighting = (level: string) => ({ ...MEDIUM, modules: { lighting: level } });
    await show({ layer: "comfig", state: lighting("medium") });
    expect(names()).not.toContain("Lighting");
    await show({ layer: "comfig", state: lighting("ultra") });
    expect(names()).toContain("Lighting");
    await press("Back to Medium: Medium");
    await settle(1000);
    expect(setModules).toHaveBeenLastCalledWith({});
    expect(names()).toContain("Lighting");
    await choose("Lighting", "Very low");
    await settle(1000);
    expect(setModules).toHaveBeenLastCalledWith({ lighting: "very_low" });
  });

  it("opens the game's pictures for a setting that has them", async () => {
    await act(async () => row("Water").querySelector("button")?.focus());
    await settle(200);
    expect(onAside.mock.lastCall?.[0]).toMatchObject({ props: { afterLabel: "Ultra" } });
    await act(async () => row("Add-ons").click());
    expect(onAside).toHaveBeenLastCalledWith(null);
  });
});

describe("GraphicsPanel add-ons", () => {
  it("switches add-ons one after another without losing one", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await act(async () => row("Add-ons").click());
    await press("Flat mouse");
    await press("No footsteps");
    await settle(0);
    expect(profile.state.addons).toEqual(["no-tutorial", "flat-mouse", "no-footsteps"]);
    await takeBack();
    expect(profile.state.addons).toEqual(["no-tutorial", "flat-mouse"]);
    await press("More");
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    await act(async () => items[0].click());
    expect(onImportCustom).toHaveBeenCalledOnce();
  });

  it("leaves transparent weapons to Weapon, and leads there while they are on", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await act(async () => row("Add-ons").click());
    expect(box.textContent).not.toMatch(/transparent/i);
    const addons: OfficialAddon[] = ["no-tutorial", "transparent-viewmodels"];
    await show({ layer: "comfig", state: { ...MEDIUM, addons } });
    await act(async () => row("Transparent weapons").click());
    expect(onNavigate).toHaveBeenCalledWith("viewmodels");
    await press("Flat mouse");
    await settle(0);
    expect(profile.state.addons).toEqual([...addons, "flat-mouse"]);
  });

  it("does not send one that failed along with the next", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    await act(async () => row("Add-ons").click());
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
    expect(button("Flat mouse").getAttribute("aria-pressed")).toBe("false");
    await takeBack();
    expect(profile.state.addons).toEqual(["no-tutorial"]);
    expect(undo.label).toBeNull();
  });

  it("goes back to Graphics, which counts what is on", async () => {
    await show({ layer: "comfig", state: MEDIUM });
    expect(levelOf("Add-ons")).toBe("1");
    await act(async () => row("Add-ons").click());
    await press("No tutorial");
    await settle(0);
    await press("Back to Graphics");
    expect(levelOf("Add-ons")).toBe("None");
  });
});
