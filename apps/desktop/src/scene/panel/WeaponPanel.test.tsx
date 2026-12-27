// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppStatusProvider } from "../../hooks/useAppStatus";
import type { Api } from "../../lib/api";
import type {
  OfficialAddon,
  ProfileDetail,
  SceneState,
  SceneWeapon,
  ViewmodelBuildRequest,
  ViewmodelRecord,
} from "../../lib/bridge";
import { type GameplaySettings, seedGameplay } from "../../lib/gameplay-ui";
import { PREVIEW_VIEWMODEL_CATALOG as CATALOG } from "../../lib/preview-viewmodels";
import { resetViewmodelCatalogCache } from "../../lib/viewmodel-catalog-cache";
import { TestUndo } from "../undo-test-helpers";
import type { PanelHost } from "./host";
import { useComfigAddons } from "./useComfigSettings";
import { useHiddenWeapons } from "./useHiddenWeapons";
import { type WeaponPane, WeaponPanel } from "./WeaponPanel";

vi.mock("../ModChoices", () => ({
  ModChoices: ({ weapon }: { weapon: SceneWeapon }) => <p>Mods for {weapon.name}</p>,
}));

const weapon = (item: number, name: string, slot: SceneWeapon["slot"], stock = false) =>
  ({ item, name, slot, stock, icon: null, mods: [], category: null }) as unknown as SceneWeapon;
const SCATTERGUN = weapon(13, "Scattergun", "primary", true);
const HOLIDAY = weapon(999, "Holiday Punch", "melee");
const SCENE = {
  available: true,
  classes: [
    {
      id: "scout",
      mods: [],
      weapons: [
        SCATTERGUN,
        weapon(772, "Baby Face's Blaster", "primary"),
        weapon(220, "Shortstop", "primary"),
        weapon(0, "Bat", "melee", true),
        HOLIDAY,
      ],
    },
    {
      id: "soldier",
      mods: [],
      weapons: [
        weapon(18, "Rocket Launcher", "primary", true),
        weapon(354, "Concheror", "secondary"),
        weapon(6, "Shovel", "melee", true),
      ],
    },
  ],
  mods: [],
} as unknown as SceneState;

let box: HTMLDivElement;
let root: Root;
let record: ViewmodelRecord | null;
let blocked: string | null;
let held: { cls: "scout" | "soldier"; weapon: SceneWeapon };
let draft: GameplaySettings;
let hudShowsClear: boolean | undefined;
let fail: boolean;
let refresh: () => void;
let pane: WeaponPane;
/** The panel is open. */
let open: boolean;
let undo: TestUndo;
let profileId: string;
let addons: OfficialAddon[];
/** Holds saves back until the test lets them go. */
let hold: Promise<void> | null;
const stage = { hide: vi.fn() };
const load = vi.fn(async () => CATALOG);
const patch = vi.fn((update: Partial<GameplaySettings>) => {
  draft = { ...draft, ...update };
  refresh();
});
const onNavigate = vi.fn();
const api = {
  getInventoryIcons: async () => ({}),
  getViewmodelSourceCatalog: load,
  buildSelectedViewmodelPack: vi.fn(async ({ preload, ...recipe }: ViewmodelBuildRequest) => {
    if (fail) throw new Error("TF2's files changed.");
    record = {
      id: "execs-viewmodels",
      source: "stockBuilt",
      preload,
      options: {},
      buildRecipe: { schema: 1, ...recipe },
    };
  }),
  removeViewmodels: vi.fn(async () => {
    record = null;
  }),
  setComfigAddons: vi.fn(async (next: OfficialAddon[]) => {
    if (fail) throw new Error("The add-on could not be downloaded.");
    addons = next;
  }),
};
let queue: Promise<unknown> = Promise.resolve();
const write = ((action) => {
  const own = queue.then(async () => {
    await hold;
    try {
      if ((await action()) === null) return false;
      return true;
    } catch {
      return false;
    } finally {
      refresh();
    }
  });
  queue = own;
  return own;
}) as PanelHost["write"];

function Home() {
  const [, render] = useState(0);
  refresh = () => render((count) => count + 1);
  const detail = { id: profileId, layer: "comfig", viewmodel: record } as unknown as ProfileDetail;
  const shared = { api: api as unknown as Api, detail, blocked, write };
  const hidden = useHiddenWeapons({
    ...shared,
    profileId,
    record,
    profilePreload: pane.profilePreload,
  });
  const host = {
    ...shared,
    hidden,
    addons: useComfigAddons(shared, addons),
    stage,
    scene: SCENE,
    memory: { cls: held.cls, held: {} },
    weapon: held.weapon,
    mods: { onShow: vi.fn() },
    onClass: vi.fn(),
    onWeapon: (next: SceneWeapon) => {
      held = { ...held, weapon: next };
      refresh();
    },
    hud: { clear: hudShowsClear },
    undo: undo.add,
    ready: true,
    gun: { draft, patch },
    onNavigate,
    onBack: vi.fn(),
  } as unknown as PanelHost;
  return (
    <AppStatusProvider value={{ running: false, busy: false, error: null, setError: () => {} }}>
      {open ? <WeaponPanel host={host} pane={{ ...pane, record }} /> : null}
    </AppStatusProvider>
  );
}

const render = () =>
  act(async () =>
    root.render(
      <undo.Provider profileId={profileId}>
        <Home />
      </undo.Provider>,
    ),
  );
const text = () => document.body.textContent ?? "";
function button(name: string, within: ParentNode = document) {
  const found = [...within.querySelectorAll("button")].find(
    (one) => (one.getAttribute("aria-label") ?? one.textContent) === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}
function choice(label: string, name: string) {
  const picks = document.querySelector(`fieldset[aria-label="${label}"]`);
  if (!picks) throw new Error(`No choice "${label}"`);
  return button(name, picks);
}
const click = (one: HTMLElement) => act(async () => one.click());
const settle = () => act(async () => vi.advanceTimersByTimeAsync(700));
const hands = (name: string) => choice(`${held.weapon.name} in your hands`, name);
const hidden = () =>
  Object.fromEntries((record?.buildRecipe?.choices ?? []).map((one) => [one.groupId, one.mode]));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  resetViewmodelCatalogCache();
  vi.clearAllMocks();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  record = null;
  blocked = null;
  fail = false;
  hudShowsClear = undefined;
  held = { cls: "scout", weapon: SCATTERGUN };
  draft = seedGameplay("", {});
  undo = new TestUndo();
  open = true;
  profileId = "main";
  addons = [];
  hold = null;
  queue = Promise.resolve();
  pane = {
    record: null,
    profilePreload: true,
    onRemove: vi.fn(async () => {
      record = null;
      refresh();
      return true;
    }),
    onImport: vi.fn(),
    modsImportHint: null,
    onOpenMods: vi.fn(),
    onDismissModsImportHint: vi.fn(),
    canBeTransparent: true,
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("all weapons", () => {
  it("changes every setting TF2 has for the weapon in view with one click", async () => {
    await render();
    await click(choice("Weapons on screen", "Off"));
    await click(choice("Size", "Minimized"));
    await click(choice("Side", "Left-handed"));
    await click(button("Bullet tracers"));
    expect(patch.mock.calls.map(([update]) => update)).toEqual([
      { r_drawviewmodel: 0 },
      { tf_use_min_viewmodels: 1 },
      { cl_flipviewmodels: 1 },
      { r_drawtracers_firstperson: draft.r_drawtracers_firstperson },
    ]);
    expect(text()).toContain("Not while connected to a server.");
  });

  it("doesn't call one weapon shown while all are off, and turns them on from there", async () => {
    draft = { ...draft, r_drawviewmodel: 0 };
    await render();
    for (const name of ["Shown", "Hands only", "Hidden"]) {
      expect(hands(name).getAttribute("aria-pressed")).toBe("false");
      expect(hands(name).disabled).toBe(true);
    }
    await click(button("Turn weapons on"));
    expect(patch).toHaveBeenLastCalledWith({ r_drawviewmodel: 1 });
    expect(hands("Shown").getAttribute("aria-pressed")).toBe("true");
    expect(text()).not.toContain("Turn weapons on");
  });

  it("names itself and each pick", async () => {
    await render();
    expect(document.querySelector("h1")?.textContent).toBe("Weapon");
    expect(document.querySelector("h2")?.textContent).toBe("Scattergun");
    expect(
      [...document.querySelectorAll(".panel-titled > span")].map((e) => e.textContent),
    ).toEqual(["Weapons on screen", "Size", "Side"]);
  });

  it("keeps an imported fraction of the distance until the slider moves", async () => {
    draft = { ...draft, viewmodel_fov: 70.5 };
    await render();
    expect(document.querySelector("output")?.textContent).toBe("70.5°");
    expect(patch).not.toHaveBeenCalled();
  });

  it("switches transparency with its own Undo, and says when the HUD doesn't draw it", async () => {
    await render();
    await click(button("Transparent"));
    await settle();
    expect(addons).toEqual(["transparent-viewmodels"]);
    expect(undo.label).toBe("transparent");
    await act(async () => void undo.press());
    await settle();
    expect(addons).toEqual([]);

    hudShowsClear = false;
    await click(button("Transparent"));
    expect(text()).toContain("This HUD doesn't show it.");
    expect(button("Transparent").disabled).toBe(false);
  });

  it("leads to Graphics where the profile has no mastercomfig", async () => {
    pane = { ...pane, canBeTransparent: false };
    await render();
    expect(document.querySelector('[role="switch"][aria-label="Transparent"]')).toBeNull();
    await click(button("Graphics"));
    expect(onNavigate).toHaveBeenCalledWith("comfig");
  });
});

describe("one weapon", () => {
  it("hides it with its inspecting, builds by itself and goes back", async () => {
    await render();
    expect(text()).toContain("Hiding it also hides Baby Face's Blaster.");
    await click(hands("Hidden"));
    expect(stage.hide).toHaveBeenLastCalledWith("all");
    expect(api.buildSelectedViewmodelPack).not.toHaveBeenCalled();
    await settle();
    expect(api.buildSelectedViewmodelPack).toHaveBeenCalledTimes(1);
    expect(hidden()).toEqual({ "scout/sg": "full", "scout/sg-inspect": "full" });
    expect(text()).toContain("Always the same for Baby Face's Blaster.");
    expect(hands("Hidden").getAttribute("aria-pressed")).toBe("true");
    expect(undo.label).toBe("Scattergun");

    await act(async () => void undo.press());
    await settle();
    expect(api.removeViewmodels).toHaveBeenCalledOnce();
    expect(hands("Shown").getAttribute("aria-pressed")).toBe("true");
    expect(stage.hide).toHaveBeenLastCalledWith(null);
  });

  it("leaves inspecting alone for hands only, and switches it on its own", async () => {
    await render();
    await click(hands("Hands only"));
    expect(stage.hide).toHaveBeenLastCalledWith("weapon");
    await click(button("Shown while inspecting"));
    await settle();
    expect(api.buildSelectedViewmodelPack).toHaveBeenCalledTimes(1);
    expect(hidden()).toEqual({ "scout/sg": "weapon", "scout/sg-inspect": "full" });
  });

  it("carries the choice over to a slot, a class or everything", async () => {
    await render();
    expect(document.querySelector('[aria-label="Same for"]')).toBeNull();
    await click(hands("Hidden"));
    await click(button("Scout's primaries"));
    await settle();
    expect(Object.keys(hidden())).toEqual(["scout/db", "scout/sg", "scout/sg-inspect", "scout/ss"]);
    expect(text()).not.toContain("Scout's primaries");
    await click(button("Every weapon"));
    await settle();
    expect(Object.keys(hidden())).toHaveLength(CATALOG.groups.length);
    expect(document.querySelector('[aria-label="Same for"]')).toBeNull();
  });

  it("brings along what shares its movements, and tells when it stays partly visible", async () => {
    held = { cls: "soldier", weapon: weapon(354, "Concheror", "secondary") };
    await render();
    expect(text()).toContain("Hiding it also hides Shovel.");
    await click(hands("Hidden"));
    await settle();
    expect(hidden()).toEqual({ "soldier/s": "full", "soldier/wh": "full" });
    expect(stage.hide).toHaveBeenLastCalledWith("all");

    held = { ...held, weapon: weapon(6, "Shovel", "melee") };
    await render();
    await click(hands("Shown"));
    held = { ...held, weapon: weapon(354, "Concheror", "secondary") };
    await render();
    expect(text()).toContain("Partly visible: it moves like Shovel.");
    expect(stage.hide).toHaveBeenLastCalledWith(null);
    await click(button("Same for that"));
    expect(text()).not.toContain("Partly visible");
    expect(stage.hide).toHaveBeenLastCalledWith("all");
  });

  it("puts the choice back and reads TF2's files again when it wasn't saved", async () => {
    fail = true;
    await render();
    await click(hands("Hidden"));
    await settle();
    expect(hands("Shown").getAttribute("aria-pressed")).toBe("true");
    expect(undo.label).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    await settle();
    expect(api.buildSelectedViewmodelPack).toHaveBeenCalledTimes(1);
  });

  it("saves a choice made just before the panel closes", async () => {
    await render();
    await click(hands("Hidden"));
    open = false;
    await render();
    await settle();
    expect(api.buildSelectedViewmodelPack).toHaveBeenCalledTimes(1);
    expect(stage.hide).toHaveBeenLastCalledWith(null);
  });

  it("builds what was chosen last, also when that was chosen during a build", async () => {
    let go!: () => void;
    hold = new Promise((resolve) => (go = resolve));
    await render();
    await click(hands("Hidden"));
    await settle();
    await click(hands("Hands only"));
    await act(async () => go());
    await settle();
    expect(hidden()).toEqual({ "scout/sg": "weapon", "scout/sg-inspect": "full" });

    hold = new Promise((resolve) => (go = resolve));
    await click(hands("Hidden"));
    await settle();
    await click(hands("Hands only"));
    await act(async () => go());
    await settle();
    expect(hands("Hands only").getAttribute("aria-pressed")).toBe("true");
    expect(hidden()).toEqual({ "scout/sg": "weapon", "scout/sg-inspect": "full" });
  });

  it("takes back only the last weapon, and leaves other profiles alone", async () => {
    await render();
    await click(hands("Hidden"));
    await settle();
    held = { ...held, weapon: weapon(0, "Bat", "melee", true) };
    await render();
    await click(hands("Hidden"));
    expect(undo.label).toBe("Bat");
    await act(async () => void undo.press());
    await settle();
    expect(hidden()).toEqual({ "scout/sg": "full", "scout/sg-inspect": "full" });
    expect(undo.label).toBe("Scattergun");

    profileId = "other";
    record = null;
    await render();
    await settle();
    expect(undo.label).toBeNull();
    expect(hands("Shown").getAttribute("aria-pressed")).toBe("true");
    expect(record).toBeNull();
  });

  it("offers to build again after TF2 changed, with the same choices", async () => {
    record = {
      id: "execs-viewmodels",
      source: "stockBuilt",
      preload: true,
      options: {},
      buildRecipe: {
        schema: 1,
        catalog: { patchVersion: "1", catalogSha256: "older" },
        sourceFingerprints: [],
        choices: [
          { groupId: "scout/sg", mode: "full" },
          { groupId: "scout/gone", mode: "full" },
        ],
      },
    };
    await render();
    await settle();
    expect(api.buildSelectedViewmodelPack).not.toHaveBeenCalled();
    await click(button("Repair"));
    expect(hidden()).toEqual({ "scout/sg": "full" });
    expect(text()).not.toContain("Repair");
  });

  it("can't be changed while TF2 runs, before the files are read, or without its own movements", async () => {
    blocked = "Close TF2 first";
    await render();
    expect(hands("Hidden").disabled).toBe(true);
    blocked = null;
    pane = { ...pane, profilePreload: null };
    await render();
    expect(hands("Hidden").disabled).toBe(true);
    held = { cls: "scout", weapon: HOLIDAY };
    await render();
    expect(text()).toContain("This one can't be hidden on its own.");
  });

  it("says when TF2's files can't be read and tries again", async () => {
    load.mockRejectedValueOnce(new Error("TF2's files could not be opened."));
    await render();
    expect(text()).toContain("TF2's files could not be opened.");
    await click(button("Try again"));
    expect(hands("Shown")).toBeTruthy();
  });
});

describe("your own VPK", () => {
  const imported: ViewmodelRecord = { id: "own", source: "imported", preload: true, options: {} };

  it("asks before a choice or Remove takes it away", async () => {
    record = { ...imported, sourceChanged: true };
    await render();
    expect(text()).toContain("Changed outside execs.");
    await click(hands("Hidden"));
    await settle();
    expect(api.buildSelectedViewmodelPack).not.toHaveBeenCalled();
    await click(button("Cancel"));
    expect(text()).toContain("Your own VPK decides what shows.");
    expect(document.querySelector('.panel-pick [aria-pressed="true"]')?.textContent).toBe("On");
    await click(hands("Hidden"));
    await click(button("Replace"));
    await settle();
    expect(api.buildSelectedViewmodelPack).toHaveBeenCalledTimes(1);

    record = imported;
    await render();
    await click(button("Delete Imported VPK"));
    expect(pane.onRemove).not.toHaveBeenCalled();
    await click(button("Delete"));
    expect(pane.onRemove).toHaveBeenCalledOnce();

    record = imported;
    await render();
    await click(hands("Shown"));
    await click(button("Delete"));
    expect(pane.onRemove).toHaveBeenCalledTimes(2);
  });

  it("offers no Undo into a pack that is gone", async () => {
    record = imported;
    await render();
    await click(hands("Hidden"));
    await click(button("Replace"));
    await settle();
    expect(undo.label).toBeNull();
  });

  it("isn't replaced by taking back a change made before it", async () => {
    await render();
    await click(hands("Hidden"));
    await settle();
    await click(hands("Shown"));
    await settle();
    expect(undo.label).toBe("Scattergun");
    record = imported;
    await render();
    await act(async () => void undo.press());
    await settle();
    expect(record).toBe(imported);
    expect(api.buildSelectedViewmodelPack).toHaveBeenCalledTimes(1);
    expect(undo.gone).toHaveLength(1);
  });

  it("takes back one of two changes that still wait to replace it", async () => {
    record = imported;
    await render();
    await click(hands("Hidden"));
    await click(button("Replace"));
    held = { ...held, weapon: weapon(0, "Bat", "melee", true) };
    await render();
    await click(hands("Hidden"));
    await act(async () => void undo.press());
    await settle();
    expect(hidden()).toEqual({ "scout/sg": "full", "scout/sg-inspect": "full" });
  });

  it("waits with the question's answer while TF2 runs", async () => {
    record = imported;
    await render();
    await click(hands("Hidden"));
    blocked = "Close TF2 first";
    await render();
    expect(button("Replace").disabled).toBe(true);
    blocked = null;
    await render();
    await click(button("Replace"));
    await settle();
    expect(record?.source).toBe("stockBuilt");
  });

  it("imports one, and sends a mixed pack to Mods", async () => {
    pane = { ...pane, modsImportHint: "That pack has more than viewmodels." };
    await render();
    await click(button("Import…"));
    expect(pane.onImport).toHaveBeenCalledWith(true);
    await click(button("Open Mods"));
    expect(pane.onOpenMods).toHaveBeenCalledOnce();
    await click(button("Dismiss"));
    expect(pane.onDismissModsImportHint).toHaveBeenCalledOnce();
  });

  it("asks before an import takes the place of another VPK or of hidden weapons", async () => {
    record = imported;
    await render();
    await click(button("Import…"));
    expect(text()).toContain("execs keeps no copy of it.");
    expect(pane.onImport).not.toHaveBeenCalled();
    await click(button("Replace"));
    expect(pane.onImport).toHaveBeenCalledOnce();

    record = null;
    await render();
    await click(hands("Hidden"));
    await settle();
    await click(button("Import…"));
    expect(text()).toContain("Replace what you have hidden?");
    await click(button("Cancel"));
    expect(pane.onImport).toHaveBeenCalledOnce();
  });
});

it("lists the weapon's mods on the other tab", async () => {
  await render();
  await click(button("Mods"));
  expect(text()).toContain("Mods for Scattergun");
  expect(document.querySelector('[aria-label="Size"]')).toBeNull();
});
