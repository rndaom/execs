// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { AppStatusProvider } from "../hooks/useAppStatus";
import type { Api } from "../lib/api";
import type { GameBananaMod, ModRecord, SceneState } from "../lib/bridge";
import { PREVIEW_GAMEBANANA_RECORDS } from "../lib/mods-ui";
import { homePanel, type SettingsTab } from "../lib/settings-ui";
import { SettingsLayout } from "../SettingsLayout";
import type { PanelHost } from "./panel/host";
import ScenePane, { type ScenePaneProps } from "./ScenePane";
import type { View } from "./stage";
import { UndoButton } from "./UndoButton";
import { forgetCategoryMods } from "./useCategoryMods";
import { UndoContext, useSceneUndo } from "./useSceneUndo";

const stages = vi.hoisted(() => ({
  fail: false,
  picture: false,
  unread: false,
  hit: null as string | null,
  last: null as null | Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock("./stage", () => ({
  Stage: class {
    onFrame = null;
    onLost = null;
    load = vi.fn(async () => {
      if (stages.unread) throw new Error("This map could not be read.");
    });
    wear = vi.fn(async () => {});
    setHands = vi.fn(async () => {});
    setPlace = vi.fn(async () => {});
    go = vi.fn();
    setLevel = vi.fn();
    setTrying = vi.fn();
    setGun = vi.fn();
    setInset = vi.fn();
    setWorldFov = vi.fn();
    setPortrait = vi.fn();
    resize = vi.fn();
    setHover = vi.fn();
    picture = vi.fn(async () => {
      if (!stages.picture) throw new Error("nothing to draw");
      return { width: 1, height: 1, close: () => {} };
    });
    point = vi.fn();
    hit = vi.fn(() => stages.hit);
    head = vi.fn(() => ({ x: 10, y: 10 }));
    wake = vi.fn();
    stop = vi.fn();
    start = vi.fn();
    dispose = vi.fn();
    constructor() {
      if (stages.fail) throw new Error("no graphics");
      stages.last = this as never;
    }
  },
}));
vi.mock("./hud", () => ({
  readHud: vi.fn(async (pack: ArrayBuffer) => ({
    id: new TextDecoder().decode(pack) || "hud",
    file: {},
  })),
}));
vi.mock("./HudLayer", () => ({
  HudLayer: ({ hud }: { hud: { id: string } }) => <i data-hud={hud.id} />,
}));

// Each panel has tests of its own; here they only pass on what Home gives them.
const given = vi.hoisted(() => ({ host: null as unknown, hosts: {} as Record<string, unknown> }));
const home = () => given.host as PanelHost;
const stub = vi.hoisted(() => async (title: string) => {
  const { Panel } = await import("./panel/Panel");
  return ({ host }: { host: PanelHost }) => {
    given.host = host;
    given.hosts[title] = host;
    return (
      <Panel title={title} back="Close" onBack={host.onBack}>
        <i />
      </Panel>
    );
  };
});
vi.mock("./panel/HudPanel", async () => ({ HudPanel: await stub("HUD") }));
vi.mock("./panel/CrosshairPanel", async () => ({ CrosshairPanel: await stub("Crosshair") }));
vi.mock("./panel/WeaponPanel", async () => ({ WeaponPanel: await stub("Weapon") }));
vi.mock("./panel/GraphicsPanel", async () => ({ GraphicsPanel: await stub("Graphics") }));
vi.mock("./panel/GameplayPanel", async (original) => ({
  ...(await original<typeof import("./panel/GameplayPanel")>()),
  GameplayPanel: await stub("Gameplay"),
}));

const found = PREVIEW_GAMEBANANA_RECORDS.find((mod) => mod.route === "mod");
if (!found) throw new Error("Missing GameBanana test fixture");
const listing: GameBananaMod = found;

const local = (id: string): ModRecord => ({
  id,
  name: id,
  source: { kind: "local" },
  pack: `${id}.vpk`,
  files: 1,
  bytes: 1,
  installedAt: "2026-01-01T00:00:00Z",
});
const scene = (): SceneState => ({
  available: true,
  classes: ["scout", "heavy", "soldier"].map((id) => ({
    id,
    category: id === "scout" ? 10 : null,
    mods: id === "scout" ? ["bunny", "sounds"] : [],
    weapons: [
      { item: 13, name: "Scattergun", slot: "primary", stock: true, category: 11, mods: [] },
      { item: 45, name: "Force-A-Nature", slot: "primary", stock: false, mods: [] },
      { item: 0, name: "Bat", slot: "melee", stock: true, mods: [] },
    ],
  })),
  mods: [
    {
      id: "bunny",
      name: "Bunny",
      enabled: false,
      manage: "switch",
      touches: [{ kind: "body", class: "scout", by: ["model"] }],
    },
    { id: "sounds", name: "Yells", enabled: true, manage: "switch", note: "sound", touches: [] },
  ],
  places: [
    { id: "yard", name: "Yard", kind: "yard" },
    { id: "farm", name: "Farm", kind: "team" },
    { id: "canal", name: "Canal", kind: "view" },
  ],
});

let state: SceneState;
let running: boolean;
let busy: boolean;
type Install = ScenePaneProps["onInstall"];
/** What was switched last. */
const switched = () => vi.mocked(props.onSetMods).mock.lastCall?.[0];
let props: Omit<ScenePaneProps, "view" | "onView" | "panel">;
let api: Record<string, ReturnType<typeof vi.fn>>;
let progress: ((value: unknown) => void) | null;
const gone = vi.fn();
let root: Root;
let box: HTMLDivElement;
let header: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  gone.mockClear();
  forgetCategoryMods();
  stages.fail = false;
  stages.unread = false;
  stages.picture = false;
  stages.hit = null;
  state = scene();
  running = false;
  busy = false;
  progress = null;
  api = {
    sceneState: vi.fn(async () => state),
    sceneHud: vi.fn(async () => new ArrayBuffer(0)),
    getHudCatalog: vi.fn(async () => ({ entries: [] })),
    getHudBackups: vi.fn(async () => ({ backups: [], unreadable: [] })),
    deleteHudBackup: vi.fn(async () => {}),
    getInventoryIcons: vi.fn(async () => ({})),
    cancelGameBananaDownload: vi.fn(async () => {}),
    openExternal: vi.fn(async () => {}),
    searchGameBananaMods: vi.fn(async () => ({ records: [listing], complete: true })),
    gameBananaDownloadVariants: vi.fn(async () => [
      { id: 7, fileName: "a.zip", description: "", bytes: 100, supported: true },
    ]),
    onGameBananaInstallProgress: vi.fn(async (handler) => {
      progress = handler;
      return () => {};
    }),
  };
  props = {
    api: api as unknown as Api,
    active: true,
    detail: {
      id: "main",
      layer: "vanilla",
      files: [],
      launchOptions: "",
      hud: null,
      mods: [local("bunny"), local("sounds")],
    } as never,
    refreshKey: 0,
    effective: {},
    managedText: "",
    cfgReady: true,
    comfigPreset: "medium",
    hud: { installed: null } as never,
    panes: {
      hud: { schema: null, onApplyOptions: vi.fn(async () => true) },
      crosshair: {},
      viewmodels: { record: null, profilePreload: true },
      comfig: { state: { modules: {}, addons: [] } },
    } as never,
    writeFor: vi.fn((): PanelHost["write"] => async (action) => (await action()) !== null),
    gameHeight: 1080,
    stockSprites: null,
    packPreviews: null,
    writeCfg: vi.fn(async () => {}),
    onSetMods: vi.fn(async () => true),
    onRemoveMod: vi.fn(async () => true),
    onInstall: vi.fn<Install>(async (_id, _file, more) => {
      more.onInstalled([local("fresh")], []);
      return true;
    }),
    onNavigate: vi.fn(),
  };
  header = document.createElement("div");
  header.dataset.headerAction = "";
  box = document.createElement("div");
  document.body.append(header, box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  header.remove();
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The app around Home: it holds which panel is open and where the player is. */
function Shell() {
  const undo = useSceneUndo(props.detail.id, gone);
  const [tab, setTab] = useState<SettingsTab>("home");
  const [view, setView] = useState<View>({ at: "team" });
  const navigate = (next: SettingsTab) => {
    props.onNavigate(next);
    setTab(next);
    if (homePanel(next)) setView({ at: "eye" });
  };
  const show = (next: View) => {
    setTab((current) => (next.at === "eye" ? current : "home"));
    setView(next);
  };
  return (
    <UndoContext.Provider value={undo}>
      <UndoButton />
      <SettingsLayout
        tab={tab}
        view={view}
        onTab={navigate}
        onView={show}
        onBack={() => {}}
        onAppSettings={() => {}}
      >
        <ScenePane
          {...props}
          view={view}
          onView={show}
          panel={homePanel(tab)}
          onNavigate={navigate}
        />
      </SettingsLayout>
    </UndoContext.Provider>
  );
}

async function render() {
  // What execs can switch or remove has a record in the profile.
  const records = props.detail.mods ?? [];
  const missing = state.mods.filter(
    (mod) => mod.manage && !records.some((record) => record.id === mod.id),
  );
  if (missing.length > 0) {
    const mods = [...records, ...missing.map((mod) => local(mod.id))];
    props = { ...props, detail: { ...props.detail, mods } as never };
  }
  await act(async () => {
    root.render(
      <AppStatusProvider value={{ running, busy } as never}>
        <Shell />
      </AppStatusProvider>,
    );
  });
}
const button = (name: string, within: ParentNode = document) => {
  const match = [...within.querySelectorAll("button")].find(
    (entry) => (entry.getAttribute("aria-label") ?? entry.textContent ?? "").trim() === name,
  );
  if (!match) throw new Error(`No button named ${name}`);
  return match;
};
const click = (target: Element) =>
  act(async () => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
const row = (name: string) => {
  const match = [...document.querySelectorAll("[data-testid=scene-mods] .panel-row")].find(
    (entry) => entry.querySelector("b")?.textContent === name,
  );
  if (!match) throw new Error(`No mod named ${name}`);
  return match;
};
const card = () => {
  const found = [...document.querySelectorAll('[data-testid="scene-web"] button')].find(
    (entry) => entry.querySelector("b")?.textContent === listing.name,
  );
  if (!found) throw new Error(`No card for ${listing.name}`);
  return found;
};
const press = (key: string, more: KeyboardEventInit = {}) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, ...more }));
  });

describe("the team", () => {
  it("offers nine real buttons and opens a class", async () => {
    await render();
    const classes = document.querySelectorAll('[data-testid="scene-classes"] button');
    expect(classes).toHaveLength(9);
    await click(button("Scout"));
    expect(document.querySelector(".panel h1")?.textContent).toBe("Scout");
    expect(stages.last?.go).toHaveBeenLastCalledWith({ at: "class", cls: "scout" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Back to the team");
    await press("Escape");
    expect(document.querySelector(".panel")).toBeNull();
  });

  it("opens the class under the pointer inside the app's own sections", async () => {
    const section = document.createElement("section");
    box.replaceWith(section);
    section.append(box);
    await render();
    stages.hit = "heavy";
    const frame = document.querySelector(".scene-frame") as Element;
    await act(async () => {
      frame.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    expect(document.querySelector(".panel h1")?.textContent).toBe("Heavy");
    section.replaceWith(box);
  });

  it("turns a mod on with one click and back with Undo", async () => {
    await render();
    await click(button("Scout"));
    await click(row("Bunny"));
    expect(switched()).toEqual([{ id: "bunny", enabled: true }]);
    expect(header.textContent).toContain("Undo Bunny");
    await click(button("Undo Bunny", header));
    expect(switched()).toEqual([{ id: "bunny", enabled: false }]);
    expect(header.textContent).toBe("");
  });

  it("takes back a switch that is still being saved, once it is", async () => {
    const end = slowly();
    await render();
    await click(button("Scout"));
    await click(row("Bunny"));
    await press("z", { ctrlKey: true });
    expect(props.onSetMods).toHaveBeenCalledTimes(1);
    expect(header.textContent).toBe("");
    await end(true);
    expect(switched()).toEqual([{ id: "bunny", enabled: false }]);
    await end(true);
    expect(header.textContent).toBe("");
  });

  it("listens to Ctrl+Z with Caps Lock on, but not to a key that is held", async () => {
    await render();
    await click(button("Scout"));
    await click(row("Bunny"));
    await press("Z", { ctrlKey: true, repeat: true });
    expect(props.onSetMods).toHaveBeenCalledTimes(1);
    await press("Z", { ctrlKey: true });
    expect(switched()).toEqual([{ id: "bunny", enabled: false }]);
  });

  it("passes over a mod that is gone or was switched elsewhere, and takes back what is older", async () => {
    withHat("cosmetic");
    await render();
    await click(button("Scout"));
    await click(row("Hat"));
    await click(row("Bunny"));
    const mods = props.detail.mods?.filter(({ id }) => id !== "bunny");
    props = { ...props, detail: { ...props.detail, mods } };
    state.mods = state.mods.filter(({ id }) => id !== "bunny");
    await render();
    await click(button("Undo Bunny", header));
    expect(props.onSetMods).toHaveBeenCalledTimes(2);
    expect(gone).toHaveBeenLastCalledWith("Bunny", "It was removed since.");
    await click(button("Undo Hat", header));
    expect(switched()).toEqual([{ id: "hat", enabled: false }]);

    await click(row("Hat"));
    const off = props.detail.mods?.map((mod) => ({ ...mod, inactivePack: mod.pack }));
    props = { ...props, detail: { ...props.detail, mods: off } };
    await render();
    await click(button("Undo Hat", header));
    expect(props.onSetMods).toHaveBeenCalledTimes(4);
    expect(gone).toHaveBeenLastCalledWith("Hat", "It was changed again since.");
  });

  it("names the mod that covers another and brings it out with one click", async () => {
    const hare = { ...state.mods[0], id: "hare", name: "Hare", enabled: true } as never;
    state.mods = [{ ...state.mods[0], enabled: true } as never, hare];
    state.classes[0]?.mods.push("hare");
    await render();
    await click(button("Scout"));
    expect(row("Hare").textContent).toContain("Covered by Bunny");
    expect(row("Hare").getAttribute("aria-pressed")).toBe("false");
    expect(row("Bunny").getAttribute("aria-pressed")).toBe("true");
    await click(row("Hare"));
    expect(switched()).toEqual([{ id: "bunny", enabled: false }]);
  });

  it("says when a mod only has sounds", async () => {
    await render();
    await click(button("Scout"));
    expect(row("Yells").textContent).toContain("Sounds only");
  });

  const scoutWears = () =>
    stages.last?.wear?.mock.calls.filter(([cls]) => cls === "scout").at(-1)?.[1];
  const over = (target: Element, away = false) =>
    act(async () => {
      target.dispatchEvent(
        new MouseEvent(away ? "pointerout" : "pointerover", { bubbles: true, relatedTarget: null }),
      );
      await vi.advanceTimersByTimeAsync(300);
    });

  it("tries a mod under the pointer and puts the old look back", async () => {
    vi.useFakeTimers();
    await render();
    await click(button("Scout"));
    await over(row("Bunny"));
    expect(scoutWears()).toMatchObject({ look: { kind: "with", on: ["bunny"], off: [] } });
    await over(row("Bunny"), true);
    expect(scoutWears()).toMatchObject({ look: { kind: "profile" } });
    expect(props.onSetMods).not.toHaveBeenCalled();
  });

  it("tries TF2's own weapon and leaves the class's other mods on", async () => {
    vi.useFakeTimers();
    state.mods[0] = { ...state.mods[0], enabled: true } as never;
    state.classes[0]?.weapons[0]?.mods.push("cannon");
    state.mods.push({
      id: "cannon",
      name: "Cannon",
      enabled: true,
      manage: "switch",
      touches: [{ kind: "weapon", name: "Scattergun", item: 13, by: ["model"] }],
    });
    await render();
    await click(button("Scout"));
    await click(button("Primary"));
    await over(row("TF2's own"));
    expect(scoutWears()).toMatchObject({ look: { kind: "with", on: [], off: ["cannon"] } });
  });

  it("keeps the tried look until the chosen mod is on", async () => {
    vi.useFakeTimers();
    await render();
    await click(button("Scout"));
    await over(row("Bunny"));
    await click(row("Bunny"));
    expect(scoutWears()).toMatchObject({ look: { kind: "with", on: ["bunny"], off: [] } });
    state = scene();
    state.mods[0] = { ...state.mods[0], enabled: true } as never;
    props = { ...props, refreshKey: 1 };
    await render();
    expect(scoutWears()).toMatchObject({ look: { kind: "profile" }, rev: 1 });
  });

  /** Saves that end when the test says so. */
  const slowly = () => {
    const ends: ((saved: boolean) => void)[] = [];
    props.onSetMods = vi.fn(() => new Promise<boolean>((resolve) => ends.push(resolve)));
    return (saved: boolean) => act(async () => ends.shift()?.(saved));
  };
  const isOn = (name: string) => row(name).getAttribute("aria-pressed") === "true";
  const switchOnAndUndo = async () => {
    const end = slowly();
    await render();
    await click(button("Scout"));
    await click(row("Bunny"));
    expect(isOn("Bunny")).toBe(true);
    expect(scoutWears()).toMatchObject({ look: { kind: "with", on: ["bunny"], off: [] } });
    await end(true);
    state = scene();
    state.mods[0] = { ...state.mods[0], enabled: true } as never;
    props = { ...props, refreshKey: 1 };
    await render();
    expect(scoutWears()).toMatchObject({ look: { kind: "profile" } });
    await click(button("Undo Bunny", header));
    expect(isOn("Bunny")).toBe(false);
    expect(scoutWears()).toMatchObject({ look: { kind: "with", on: [], off: ["bunny"] } });
    return end;
  };

  it("shows what Undo goes back to while it is being saved", async () => {
    const end = await switchOnAndUndo();
    await end(true);
    expect(isOn("Bunny")).toBe(false);
    state = scene();
    props = { ...props, refreshKey: 2 };
    await render();
    expect(isOn("Bunny")).toBe(false);
    expect(scoutWears()).toMatchObject({ look: { kind: "profile" } });
    expect(header.textContent).toBe("");
  });

  it("goes back to the look that is on when Undo is not saved", async () => {
    const end = await switchOnAndUndo();
    await end(false);
    expect(isOn("Bunny")).toBe(true);
    expect(scoutWears()).toMatchObject({ look: { kind: "profile" } });
    expect(button("Undo Bunny", header)).toBeTruthy();
  });

  /** A second mod for Scout, which does not replace Bunny unless it has the same model. */
  const withHat = (kind: "body" | "cosmetic", on: string[] = []) => {
    state = scene();
    state.classes[0]?.mods.push("hat");
    const touches = [{ kind, class: "scout", by: ["model"] }];
    state.mods.push({ ...state.mods[0], id: "hat", name: "Hat", touches } as never);
    state.mods = state.mods.map((mod) => ({ ...mod, enabled: on.includes(mod.id) }));
  };
  let reads = 0;
  const readAgain = async () => {
    props = { ...props, refreshKey: `read ${++reads}` };
    await render();
  };

  it("keeps the second of two quick switches on while the first is read", async () => {
    withHat("cosmetic");
    const end = slowly();
    await render();
    await click(button("Scout"));
    const bothOn = () => {
      expect([isOn("Bunny"), isOn("Hat")]).toEqual([true, true]);
      const look = scoutWears()?.look;
      if (look.kind === "with") expect(look.off).toEqual([]);
    };
    await click(row("Bunny"));
    await click(row("Hat"));
    bothOn();
    await end(true);
    bothOn();
    withHat("cosmetic", ["bunny"]);
    await readAgain();
    bothOn();
    expect(scoutWears()).toMatchObject({ look: { kind: "with", on: ["hat"] } });
    // The scene may be read just before the save is reported.
    withHat("cosmetic", ["bunny", "hat"]);
    await readAgain();
    bothOn();
    await end(true);
    bothOn();
    expect(scoutWears()).toMatchObject({ look: { kind: "profile" } });
    // What another page changes later is shown again.
    withHat("cosmetic", ["bunny"]);
    await readAgain();
    expect([isOn("Bunny"), isOn("Hat")]).toEqual([true, false]);
  });

  it("shows the last of two quick clicks on the same mod", async () => {
    const end = slowly();
    await render();
    await click(button("Scout"));
    await click(row("Bunny"));
    await click(row("Bunny"));
    expect(isOn("Bunny")).toBe(false);
    await end(true);
    state.mods[0] = { ...state.mods[0], enabled: true } as never;
    await readAgain();
    expect(isOn("Bunny")).toBe(false);
    await end(true);
    expect(isOn("Bunny")).toBe(false);
    state = scene();
    await readAgain();
    expect(isOn("Bunny")).toBe(false);
  });

  it("takes back only the switch that failed, also for Undo", async () => {
    withHat("body");
    const end = slowly();
    await render();
    await click(button("Scout"));
    await click(row("Bunny"));
    await click(row("Hat"));
    expect(switched()).toEqual([
      { id: "bunny", enabled: false },
      { id: "hat", enabled: true },
    ]);
    expect([isOn("Bunny"), isOn("Hat")]).toEqual([false, true]);
    await end(false);
    expect([isOn("Bunny"), isOn("Hat")]).toEqual([false, true]);
    await end(true);
    expect([isOn("Bunny"), isOn("Hat")]).toEqual([false, true]);
    // Right away, before the scene was read again.
    await click(button("Undo Hat", header));
    expect(switched()).toEqual([{ id: "hat", enabled: false }]);
    expect([isOn("Bunny"), isOn("Hat")]).toEqual([false, false]);
    withHat("body", ["hat"]);
    await readAgain();
    expect(isOn("Hat")).toBe(false);
    await end(true);
    expect(isOn("Hat")).toBe(false);
    expect(header.textContent).toBe("");
  });

  const wait = () => document.querySelector(".scene-wait");
  const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  it("shows the loading mark for a slow picture only, until it is there", async () => {
    vi.useFakeTimers();
    await render();
    await click(button("Scout"));
    const drawing = (ms: number) => () => new Promise((done) => setTimeout(done, ms));
    stages.last?.wear.mockImplementation(drawing(250));
    await click(row("Bunny"));
    for (let i = 0; i < 6; i++) {
      await pass(50);
      expect(wait()).toBeNull();
    }
    stages.last?.wear.mockImplementation(drawing(900));
    await click(row("Bunny"));
    await pass(250);
    expect(wait()).toBeNull();
    await pass(100);
    expect(wait()?.querySelector("[role=img]")?.getAttribute("aria-label")).toBe("Loading");
    await pass(600);
    expect(wait()).toBeNull();
  });

  it("shows the loading mark until the first picture is there", async () => {
    vi.useFakeTimers();
    let read = (_state: SceneState) => {};
    api.sceneState.mockImplementation(
      () =>
        new Promise((done) => {
          read = done;
        }),
    );
    await render();
    await pass(350);
    expect(wait()?.getAttribute("data-first")).toBe("true");
    await act(async () => read(state));
    await pass(50);
    expect(wait()).toBeNull();
  });

  it("lets the picture settle a moment after the pointer leaves the list", async () => {
    vi.useFakeTimers();
    await render();
    await click(button("Scout"));
    const point = (target: Element) =>
      act(async () => {
        target.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
      });
    await point(row("Bunny"));
    expect(stages.last?.setTrying).toHaveBeenLastCalledWith(true);
    await point(button("Primary"));
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(stages.last?.setTrying).toHaveBeenLastCalledWith(true);
    await act(async () => vi.advanceTimersByTimeAsync(600));
    expect(stages.last?.setTrying).toHaveBeenLastCalledWith(false);
  });

  it("switches a mod for the Destruction PDA under the PDA tab", async () => {
    const pda = (item: number, name: string, slot: string, mods: string[]) =>
      ({ item, name, slot, stock: true, mods }) as never;
    state.classes.push({
      id: "engineer",
      mods: [],
      weapons: [
        pda(25, "Construction PDA", "pda", []),
        pda(26, "Destruction PDA", "pda2", ["remote"]),
      ],
    });
    state.mods.push({
      id: "remote",
      name: "Remote",
      enabled: false,
      manage: "switch",
      touches: [{ kind: "weapon", name: "Destruction PDA", item: 26, by: ["model"] }],
    });
    await render();
    await click(button("Engineer"));
    await click(button("PDA"));
    expect(document.querySelector("[data-testid=scene-mods]")?.textContent).not.toContain("Remote");
    await click(button("Destruction PDA"));
    expect(button("PDA").getAttribute("aria-pressed")).toBe("true");
    await click(row("Remote"));
    expect(switched()).toEqual([{ id: "remote", enabled: true }]);
    await click(button("Undo Remote", header));
    expect(switched()).toEqual([{ id: "remote", enabled: false }]);
  });

  it("tries a mod for buildings on the Engineer's page without drawing its picture", async () => {
    vi.useFakeTimers();
    state.classes.push({
      id: "engineer",
      mods: [],
      weapons: [{ item: 28, name: "Toolbox", slot: "building", stock: true, mods: [] }],
    });
    state.mods.push({
      id: "turret",
      name: "Turret",
      enabled: false,
      manage: "switch",
      touches: [{ kind: "building", name: "Sentry Gun", class: "engineer", by: ["model"] }],
    });
    await render();
    await click(button("Engineer"));
    await click(button("Buildings"));
    expect(stages.last?.go).toHaveBeenLastCalledWith({
      at: "class",
      cls: "engineer",
      page: "buildings",
    });
    await over(row("Turret"));
    expect(stages.last?.wear).toHaveBeenLastCalledWith(
      "engineer",
      expect.objectContaining({ look: { kind: "with", on: ["turret"], off: [] } }),
    );
    expect(stages.last?.picture).not.toHaveBeenCalledWith(
      "engineer",
      expect.objectContaining({ item: 28 }),
      expect.anything(),
    );
    expect(row("Turret").querySelector("svg")).toBeTruthy();
  });

  it("tells the stage which page is open", async () => {
    await render();
    await click(button("Scout"));
    await click(button("Primary"));
    expect(stages.last?.go).toHaveBeenLastCalledWith({ at: "class", cls: "scout", page: "weapon" });
    await click(button("Looks"));
    expect(stages.last?.go).toHaveBeenLastCalledWith({ at: "class", cls: "scout" });
  });

  it("only shows a pack that was kept out of the profile", async () => {
    vi.useFakeTimers();
    state.classes[0]?.weapons[0]?.mods.push("external-1");
    state.mods.push({
      id: "external-1",
      name: "Loose",
      enabled: true,
      manage: null,
      touches: [{ kind: "weapon", name: "Scattergun", item: 13, by: ["model"] }],
    });
    await render();
    await click(button("Scout"));
    await click(button("Primary"));
    expect(row("Loose").tagName).toBe("DIV");
    expect(row("Loose").textContent).toBe("LooseNot added by execsOn");
    expect(() => button("Remove Loose")).toThrow();
    expect(row("TF2's own").tagName).toBe("DIV");
    await over(row("TF2's own"));
    expect(scoutWears()).toMatchObject({ look: { kind: "profile" } });
    expect(stages.last?.picture).toHaveBeenCalledWith(
      "scout",
      expect.objectContaining({ look: { kind: "mod", id: "external-1" } }),
      expect.any(Number),
    );
  });

  it("leaves the figure alone for a mod that shows nothing", async () => {
    vi.useFakeTimers();
    state.classes[0]?.weapons[0]?.mods.push("old");
    state.mods.push({
      id: "old",
      name: "Old",
      enabled: true,
      note: "ignored",
      manage: "switch",
      touches: [{ kind: "weapon", name: "Scattergun", item: 13, by: ["model"] }],
    });
    await render();
    await click(button("Scout"));
    await over(row("Yells"));
    await click(button("Primary"));
    expect(row("Old").textContent).toContain("TF2 ignores this mod");
    expect(row("Old").tagName).toBe("DIV");
    expect(row("TF2's own").getAttribute("aria-pressed")).toBe("true");
    expect(button("Remove Old")).toBeTruthy();
    const before = stages.last?.wear?.mock.calls.length;
    await over(row("Old"));
    expect(stages.last?.wear?.mock.calls.length).toBe(before);
    expect(stages.last?.picture).not.toHaveBeenCalledWith(
      "scout",
      expect.objectContaining({ item: 13 }),
      expect.anything(),
    );
  });

  it("shows a mod by its own picture, then its GameBanana one, then an icon", async () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:drawn");
    const picture = (name: string) => row(name).querySelector("img")?.getAttribute("src");
    props.detail = {
      ...props.detail,
      mods: [
        { ...local("bunny"), source: { kind: "gamebanana", id: listing.id, url: listing.url } },
        local("sounds"),
      ],
    };
    await render();
    await click(button("Scout"));
    expect(picture("Bunny")).toBe(listing.thumb);
    expect(picture("Yells")).toBeUndefined();
    expect(row("Yells").querySelector("svg")).toBeTruthy();
    await press("Escape");
    stages.picture = true;
    await click(button("Scout"));
    expect(picture("Bunny")).toBe("data:drawn");
    expect(picture("TF2's own")).toBe("data:drawn");
    vi.restoreAllMocks();
  });

  it("asks before removing a mod", async () => {
    await render();
    await click(button("Scout"));
    await click(button("Remove Bunny"));
    expect(props.onRemoveMod).not.toHaveBeenCalled();
    const dialog = () =>
      document.querySelector('[data-testid="scene-remove-confirm"]')?.textContent;
    expect(dialog()).toContain("Keep the original file if you want to import it again.");
    await click(button("Remove mod"));
    expect(props.onRemoveMod).toHaveBeenCalledWith("bunny");

    const [bunny] = props.detail.mods ?? [];
    const mods = [{ ...bunny, id: "bunny", source: { kind: "external" } }] as never;
    props = { ...props, detail: { ...props.detail, mods } };
    await render();
    await click(button("Remove Bunny"));
    expect(dialog()).toContain("This may be your only copy.");
  });

  it("holds the chosen weapon and lists what changes it", async () => {
    await render();
    await click(button("Scout"));
    await click(button("Primary"));
    expect(stages.last?.wear).toHaveBeenLastCalledWith(
      "scout",
      expect.objectContaining({ item: 13 }),
    );
    await click(button("Force-A-Nature"));
    expect(stages.last?.wear).toHaveBeenLastCalledWith(
      "scout",
      expect.objectContaining({ item: 45 }),
    );
    expect(document.querySelector(".panel h2")?.textContent).toBe("Force-A-Nature");
    expect(button("Search GameBanana")).toBeTruthy();
  });

  it("changes nothing while TF2 runs", async () => {
    running = true;
    await render();
    await click(button("Scout"));
    expect(row("Bunny").hasAttribute("disabled")).toBe(true);
    expect(button("Remove Bunny").disabled).toBe(true);
    await click(card());
    expect(
      (document.querySelector('[data-testid="scene-get"]') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("rests while TF2 runs until something here changes", async () => {
    running = true;
    await render();
    await click(button("Your view"));
    const scene = document.querySelector(".scene-frame") as HTMLElement;
    const { start, stop } = stages.last as { start: Mock; stop: Mock };
    await act(async () => {
      scene.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
    });
    expect(stop).toHaveBeenCalled();
    start.mockClear();
    await click(button("Graphics"));
    expect(start).toHaveBeenCalledOnce();
  });

  it("remembers the chosen place", async () => {
    await render();
    await click(button("Farm"));
    expect(stages.last?.setPlace).toHaveBeenCalledWith("team", "farm");
    expect(JSON.parse(localStorage.getItem("execs:home") ?? "{}").team).toBe("farm");
    expect(document.querySelector(".frame-row")?.textContent).not.toContain("Canal");
  });

  it("offers the places of your own view beside its panels, and remembers that one too", async () => {
    const places = () => document.querySelector(".frame-places")?.textContent;
    await render();
    expect(places()).toBeUndefined();
    await click(button("Your view"));
    expect(places()).toBe("YardCanal");
    await click(button("Graphics"));
    expect(places()).toBe("YardCanal");
    await click(button("Canal"));
    expect(stages.last?.setPlace).toHaveBeenCalledWith("eye", "canal");
    expect(button("Canal").getAttribute("aria-pressed")).toBe("true");
    expect(JSON.parse(localStorage.getItem("execs:home") ?? "{}")).toMatchObject({
      team: null,
      eye: "canal",
    });
  });
});

describe("getting a mod", () => {
  const get = () => document.querySelector('[data-testid="scene-get"]') as Element;

  it("installs the only file at once and shows progress on the picture", async () => {
    let finish: (value: true) => void = () => {};
    props.onInstall = vi.fn<Install>(
      (_id, _file, more) =>
        new Promise((resolve) => {
          finish = () => {
            more.onInstalled([local("fresh")], []);
            resolve(true);
          };
        }),
    );
    await render();
    await click(button("Scout"));
    await click(card());
    await click(get());
    expect(props.onInstall).toHaveBeenCalledWith(listing.id, 7, expect.anything());
    await act(async () =>
      progress?.({ id: listing.id, stage: "downloading", downloadedBytes: 30, totalBytes: 100 }),
    );
    expect(document.querySelector("[data-testid=scene-web]")?.textContent).toContain(
      "Downloading 30%",
    );
    await act(async () => finish(true));
    expect(document.querySelector('[data-testid="scene-mod-pictures"]')).toBeNull();
    expect(header.textContent).toContain(`Undo ${listing.name}`);
  });

  it("asks only when the author offers several files", async () => {
    api.gameBananaDownloadVariants.mockResolvedValue([
      { id: 7, fileName: "red.zip", description: "Red", bytes: 100, supported: true },
      { id: 8, fileName: "blue.zip", description: "Blue", bytes: 100, supported: true },
    ]);
    await render();
    await click(button("Scout"));
    await click(card());
    await click(get());
    expect(props.onInstall).not.toHaveBeenCalled();
    const files = document.querySelectorAll('[data-testid="scene-files"] button');
    expect(files).toHaveLength(2);
    await click(files[1] as Element);
    expect(props.onInstall).toHaveBeenCalledWith(listing.id, 8, expect.anything());
  });

  it("cancels a download without a word", async () => {
    let finish: (value: "superseded") => void = () => {};
    props.onInstall = vi.fn(
      () =>
        new Promise<"superseded">((resolve) => {
          finish = resolve;
        }),
    );
    const cancel = () => document.querySelector('[data-testid="scene-cancel"]');
    await render();
    await click(button("Scout"));
    await click(card());
    await click(get());
    expect(cancel()).toBeNull();
    const report = (stage: string) =>
      act(async () => progress?.({ id: listing.id, stage, downloadedBytes: 1, totalBytes: 2 }));
    await report("downloading");
    await click(cancel() as Element);
    expect(api.cancelGameBananaDownload).toHaveBeenCalledWith(listing.id, 7, "mod");
    await report("installing");
    expect(cancel()).toBeNull();
    await act(async () => finish("superseded"));
    expect(get().textContent).toBe("Install");
    expect(document.querySelector(".scene-shot-note")).toBeNull();
  });

  it("installs a finished download without asking for it again", async () => {
    props.onInstall = vi.fn(async () => ({ failed: "TF2 is open.", kept: true }));
    await render();
    await click(button("Scout"));
    await click(card());
    await click(get());
    expect(get().textContent).toBe("Install");
    await click(get());
    expect(props.onInstall).toHaveBeenLastCalledWith(listing.id, 7, expect.anything());
    expect(api.gameBananaDownloadVariants).toHaveBeenCalledTimes(1);
  });

  it("keeps the reason beside the mod when it fails", async () => {
    props.onInstall = vi.fn(async () => ({ failed: "The download was damaged." }));
    await render();
    await click(button("Scout"));
    await click(card());
    await click(get());
    expect(document.querySelector(".scene-shot-note")?.textContent).toBe(
      "The download was damaged.",
    );
    expect(get().textContent).toBe("Try again");
  });

  it("names the mod it replaces, and Undo brings that back as it removes the new one", async () => {
    state.mods[0] = { ...state.mods[0], enabled: true } as never;
    const fresh = local("fresh");
    let replaced: unknown;
    props.onInstall = vi.fn<Install>(async (_id, _file, more) => {
      state = scene();
      state.classes[0]?.mods.push("fresh");
      state.mods = [
        { ...state.mods[0], enabled: true } as never,
        {
          id: "fresh",
          name: "Fresh",
          enabled: true,
          manage: "switch",
          touches: [{ kind: "body", class: "scout", by: ["model"] }],
        },
      ];
      const off = await more.replaces([fresh]);
      replaced = off;
      more.onInstalled([fresh], off);
      return true;
    });
    await render();
    await click(button("Scout"));
    await click(card());
    await click(get());
    expect(replaced).toEqual([{ id: "bunny", enabled: false }]);
    const off = { ...local("bunny"), inactivePack: "bunny.vpk" };
    props = { ...props, detail: { ...props.detail, mods: [off, fresh] } };
    await render();
    // The save did it all; nothing is switched afterwards.
    expect(props.onSetMods).not.toHaveBeenCalled();
    await press("z", { ctrlKey: true });
    expect(props.onSetMods).toHaveBeenCalledExactlyOnceWith([{ id: "bunny", enabled: true }], {
      remove: ["fresh"],
    });
    expect(header.textContent).toBe("");
  });

  it("offers nothing to take back once it was removed again", async () => {
    await render();
    await click(button("Scout"));
    await click(card());
    await click(get());
    await press("z", { ctrlKey: true });
    expect(props.onSetMods).not.toHaveBeenCalled();
    expect(gone).toHaveBeenCalledWith(listing.name, "It was removed since.");
    expect(header.textContent).toBe("");
  });
});

describe("your view", () => {
  const open = async (panel?: string) => {
    await render();
    await click(button("Your view"));
    if (panel) await click(button(panel));
  };
  const title = () => document.querySelector(".panel h1")?.textContent ?? null;
  const pressed = () =>
    [
      ...document.querySelectorAll(
        '.frame-row > [aria-pressed="true"], [data-panel][aria-pressed="true"]',
      ),
    ].map((entry) => entry.getAttribute("aria-label") ?? entry.textContent);
  const at = (hit: string | null) =>
    act(async () => {
      stages.hit = hit;
      const event = new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 200 });
      document.querySelector(".scene-frame")?.dispatchEvent(event);
    });

  it("puts the class's first weapon in your hands", async () => {
    await open();
    expect(stages.last?.go).toHaveBeenLastCalledWith({ at: "eye" });
    const setup = stages.last?.load.mock.calls[0]?.[0] as { hands: unknown };
    expect(setup.hands).toMatchObject({ cls: "soldier", item: 13 });
  });

  it("opens one panel at a time from its word and closes it with the same word", async () => {
    await open("Weapon");
    expect([title(), pressed()]).toEqual(["Weapon", ["Your view", "Weapon"]]);
    await click(button("HUD"));
    expect([title(), pressed()]).toEqual(["HUD", ["Your view", "HUD"]]);
    expect(document.querySelectorAll(".panel")).toHaveLength(1);
    await click(button("HUD"));
    expect([title(), pressed()]).toEqual([null, ["Your view"]]);
  });

  it("opens the panel of the thing that is clicked in the scene", async () => {
    await open();
    await at("gun");
    expect(title()).toBe("Weapon");
    await at("place");
    expect(title()).toBe("Graphics");
    await at("place");
    expect(title()).toBeNull();
  });

  it("goes back one step at a time with Escape", async () => {
    await open("Crosshair");
    await press("Escape");
    expect([title(), pressed()]).toEqual([null, ["Your view"]]);
    expect(document.activeElement?.textContent).toBe("Crosshair");
    await press("Escape");
    expect(pressed()).toEqual(["Team"]);
  });

  it("closes pictures beside the panel before the panel", async () => {
    await open("HUD");
    const close = vi.fn(() => home().onAside(null));
    await act(async () => home().onAside(<p>Pictures</p>, close));
    expect(document.querySelector(".scene-aside")?.textContent).toBe("Pictures");
    await press("Escape");
    expect(close).toHaveBeenCalledOnce();
    expect(document.querySelector(".scene-aside")).toBeNull();
    expect(title()).toBe("HUD");
    await press("Escape");
    expect(title()).toBeNull();
  });

  it("closes the panel on the way to the team, a class or a page", async () => {
    await open("Weapon");
    await click(button("Team"));
    expect(title()).toBeNull();
    await click(button("Your view"));
    expect(title()).toBeNull();
    await at("heavy");
    expect(title()).toBe("Heavy");
    expect(pressed()).toEqual(["Team"]);
  });

  it("keeps the picture beside the open panel", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
    await open("HUD");
    expect(stages.last?.setInset).toHaveBeenLastCalledWith(400);
    await press("Escape");
    expect(stages.last?.setInset).toHaveBeenLastCalledWith(0);
    vi.restoreAllMocks();
  });

  it("shows what stops a change from reaching the game in every panel", async () => {
    props.notice = <p>autoexec.cfg sets this again.</p>;
    await open("Graphics");
    expect(document.querySelector(".panel")?.textContent).toContain("sets this again");
  });

  it("shows the loading mark while another class's hands or the HUD are read", async () => {
    vi.useFakeTimers();
    const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
    const wait = () => document.querySelector(".scene-wait");
    api.sceneHud.mockImplementation(
      () => new Promise((done) => setTimeout(() => done(new ArrayBuffer(0)), 500)),
    );
    await open("Weapon");
    await pass(350);
    expect(wait()).not.toBeNull();
    await pass(200);
    expect(wait()).toBeNull();
    stages.last?.setHands.mockImplementation(() => new Promise(() => {}));
    await act(async () => home().onClass("heavy"));
    await pass(350);
    expect(wait()).not.toBeNull();
    await click(button("Team"));
    expect(wait()).toBeNull();
  });

  it("saves a change to the weapon through the profile's own settings, with Undo", async () => {
    vi.useFakeTimers();
    await open("Weapon");
    await act(async () => home().gun.patch({ tf_use_min_viewmodels: 1, cl_flipviewmodels: 1 }));
    expect(stages.last?.setGun).toHaveBeenLastCalledWith(
      expect.objectContaining({ minimized: true, left: true }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(props.writeCfg).toHaveBeenCalledTimes(1);
    expect(vi.mocked(props.writeCfg).mock.calls[0]?.[0]).toContain("tf_use_min_viewmodels 1");
    expect(vi.mocked(props.writeCfg).mock.calls[0]?.[1]).toBe("viewmodels");
    await click(button("Undo weapons", header));
    expect(home().gun.draft).toMatchObject({ tf_use_min_viewmodels: 0, cl_flipviewmodels: 0 });
  });

  it("draws Your view with the profile's world FOV, within what the game allows", async () => {
    props = { ...props, managedText: "fov_desired 120\n" };
    await open("Weapon");
    expect(stages.last?.setWorldFov).toHaveBeenLastCalledWith(90);
    props = { ...props, managedText: "fov_desired 80\n" };
    await render();
    expect(stages.last?.setWorldFov).toHaveBeenLastCalledWith(80);
  });

  const openGameplay = async () => {
    await open();
    await click(button("All settings"));
    await click(button("Gameplay"));
  };

  it("sees as far as Gameplay is set to, before that is saved and while TF2 runs", async () => {
    vi.useFakeTimers();
    props = { ...props, managedText: "fov_desired 90\n" };
    running = true;
    await openGameplay();
    const gameplay = () => given.hosts.Gameplay as PanelHost;
    await act(async () => gameplay().gameplay.patch({ fov_desired: 75 }));
    expect(stages.last?.setWorldFov).toHaveBeenLastCalledWith(75);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(props.writeCfg).not.toHaveBeenCalled();
    running = false;
    await render();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(props.writeCfg).toHaveBeenCalledWith(
      expect.stringContaining("fov_desired 75\n"),
      "gameplay",
      [],
    );
  });

  it("shows damage numbers in Your view until the panel closes", async () => {
    await openGameplay();
    const host = given.hosts.Gameplay as PanelHost;
    await act(async () => host.onNumbers("combined"));
    expect(document.querySelector(".scene-numbers")?.textContent).toBe("-24");
    await act(async () => host.onBack());
    expect(document.querySelector(".scene-numbers")).toBeNull();
  });

  it("takes changes back in the order they were made, whatever panel they came from", async () => {
    vi.useFakeTimers();
    await open("Crosshair");
    await act(async () => home().crosshair.look({ scale: 48 }));
    await click(button("Weapon"));
    const distance = home().gun.draft.viewmodel_fov;
    await act(async () => home().gun.patch({ viewmodel_fov: 80 }));
    await act(async () => home().crosshair.look({ color: [9, 9, 9] }));
    expect(header.textContent).toContain("Undo crosshair");
    await click(button("Undo crosshair", header));
    await click(button("Undo weapons", header));
    expect(home().crosshair.scale).toBe(48);
    expect(home().gun.draft.viewmodel_fov).toBe(distance);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(vi.mocked(props.writeCfg).mock.lastCall?.[0]).toContain("cl_crosshair_scale 48\n");
    await click(button("Undo crosshair", header));
    expect(home().crosshair.scale).toBe(32);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(vi.mocked(props.writeCfg).mock.lastCall?.[0]).toContain("cl_crosshair_scale 32\n");
    expect(header.textContent).toBe("");
  });

  it("keeps a crosshair change while TF2 runs and saves nothing", async () => {
    vi.useFakeTimers();
    running = true;
    await open("Crosshair");
    await act(async () => home().crosshair.look({ color: [9, 0, 0] }));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(props.writeCfg).not.toHaveBeenCalled();
    expect(home().crosshair.color).toEqual([9, 0, 0]);
    expect(home().blocked).toBe("Close TF2 to change this.");
  });

  it("dresses your hands for a mod that a panel tries", async () => {
    vi.useFakeTimers();
    await open("Weapon");
    await act(async () => {
      home().mods.onTry([{ id: "bunny", enabled: true }]);
      await vi.advanceTimersByTimeAsync(300);
    });
    const look = { kind: "with", on: ["bunny"], off: [] };
    expect(stages.last?.setHands).toHaveBeenLastCalledWith(expect.objectContaining({ look }));
    await press("Escape");
    expect(stages.last?.setHands).toHaveBeenLastCalledWith(
      expect.objectContaining({ look: { kind: "profile" } }),
    );
  });

  it("reads your hands again after the viewmodels changed", async () => {
    await open();
    const before = stages.last?.setHands.mock.calls.length ?? 0;
    props.detail = { ...props.detail, viewmodel: { id: "pack", options: {} } } as never;
    await render();
    expect(stages.last?.setHands.mock.calls.length).toBe(before + 1);
  });
});

describe("the HUD in your view", () => {
  const drawn = () => document.querySelector("[data-hud]")?.getAttribute("data-hud");
  const install = (id: string | null) => {
    props.hud = { installed: id && { id, source: "hudDb", options: {} } } as never;
  };
  beforeEach(() => {
    api.sceneHud.mockImplementation(async (look: { kind: string }) =>
      new TextEncoder().encode(look.kind),
    );
  });
  const openHud = async () => {
    await render();
    await click(button("Your view"));
    await click(button("HUD"));
    expect(drawn()).toBe("profile");
  };

  it("draws the one a panel tries until the panel closes", async () => {
    await openHud();
    await act(async () => home().hud.show({ kind: "stock" }));
    expect(drawn()).toBe("stock");
    await press("Escape");
    expect(drawn()).toBe("profile");
  });

  it("draws the last of several, and only tells about its own failure", async () => {
    await openHud();
    let fail: (error: Error) => void = () => {};
    api.sceneHud.mockImplementationOnce(
      () =>
        new Promise((_done, reject) => {
          fail = reject;
        }),
    );
    let first: Promise<void> = Promise.resolve();
    await act(async () => {
      first = home().hud.show({ kind: "mod", id: "slow" });
      await home().hud.show({ kind: "stock" });
    });
    await act(async () => fail(new Error("gone")));
    await expect(first).resolves.toBeUndefined();
    expect(drawn()).toBe("stock");
    api.sceneHud.mockRejectedValueOnce(new Error("This HUD can't be drawn."));
    await act(async () => {
      await expect(home().hud.show({ kind: "mod", id: "bad" })).rejects.toThrow("can't be drawn");
    });
    expect(drawn()).toBe("stock");
  });

  it("keeps a HUD on screen until the profile's new one is read", async () => {
    await openHud();
    await act(async () => home().hud.show({ kind: "stock" }));
    let end: (pack: Uint8Array) => void = () => {};
    api.sceneHud.mockImplementationOnce(
      () =>
        new Promise((done) => {
          end = done;
        }),
    );
    install("new");
    await render();
    await act(async () => home().hud.show(null));
    expect(drawn()).toBe("stock");
    await act(async () => end(new TextEncoder().encode("fresh")));
    expect(drawn()).toBe("fresh");
  });
});

describe("when the scene cannot be shown", () => {
  const problem = () => document.querySelector('[data-testid="scene-problem"]')?.textContent;

  it("keeps the classes and the panels without graphics", async () => {
    stages.fail = true;
    await render();
    expect(problem()).toContain("This computer can't draw the scene.");
    expect(document.querySelector(".scene-list")).not.toBeNull();
    await click(button("Scout"));
    expect(document.querySelector(".panel h1")?.textContent).toBe("Scout");
    await click(button("Your view"));
    await click(button("HUD"));
    expect(document.querySelector(".panel h1")?.textContent).toBe("HUD");
    expect(home().stage).toBeNull();
  });

  it("says when the game's files can't be read and offers another try", async () => {
    state = { ...state, available: false };
    await render();
    expect(problem()).toContain("TF2's files could not be read.");
    state = scene();
    await click(button("Try again"));
    expect(problem()).toBeUndefined();
  });

  const pane = () => document.querySelector("[data-ready]");
  const wait = () => document.querySelector(".scene-wait");
  it("is ready once a returning graphics card draws what failed before", async () => {
    vi.useFakeTimers();
    stages.unread = true;
    await render();
    expect(problem()).toContain("This map could not be read.");
    const lost = (now: boolean) =>
      act(async () => {
        const told = stages.last?.onLost as unknown as ((lost: boolean) => void) | undefined;
        told?.(now);
      });
    await lost(true);
    await lost(false);
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect([problem(), wait()]).toEqual([undefined, null]);
    expect(pane()).not.toBeNull();
  });

  it("starts the scene again when the files are read after it could not start", async () => {
    stages.fail = true;
    state = { ...state, available: false };
    await render();
    state = scene();
    await click(button("Try again"));
    expect(problem()).toContain("This computer can't draw the scene.");
    stages.fail = false;
    await click(button("Try again"));
    expect(problem()).toBeUndefined();
    expect(pane()).not.toBeNull();
  });
});
