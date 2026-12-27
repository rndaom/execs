// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../components/ui/Toast";
import { useCrosshairSetting } from "../../crosshair/useCrosshairSetting";
import { AppStatusProvider } from "../../hooks/useAppStatus";
import { AutosavePending } from "../../hooks/useAutosave";
import type { Api } from "../../lib/api";
import type { CrosshairRecord, ProfileDetail, SceneWeapon } from "../../lib/bridge";
import { allCfgLines, type CfgLines, unsetCvars } from "../../lib/cfg-lines";
import { defaultCrosshairDesign, designCode } from "../../lib/crosshair-designer";
import { defaultGameplay, type GameplaySettings, seedGameplay } from "../../lib/gameplay-ui";
import type { SceneClassId } from "../../lib/scene-ui";
import { TestUndo } from "../undo-test-helpers";
import { CrosshairPanel, type CrosshairPaneProps } from "./CrosshairPanel";
import type { Aim, PanelHost } from "./host";

let root: Root;
let box: HTMLDivElement;
let record: CrosshairRecord | null;
let settings: GameplaySettings;
let lines: CfgLines;
let running: boolean;
let open: boolean;
let pane: Partial<CrosshairPaneProps>;
let packPreviews: Parameters<typeof useCrosshairSetting>[0]["packPreviews"];
let steps: TestUndo;
let shown: Partial<Aim> | null;
let again: () => void;
const sprite = { width: 64, height: 64, rgba: Array(64 * 64 * 4).fill(255) };
const pending = vi.fn();
const onNavigate = vi.fn();
const onWeapon = vi.fn();
const onOpenMods = vi.fn();

/** Keeps the pack the way the profile does. */
const api = {
  applyCrosshairs: vi.fn(
    async (
      shape: string,
      assignments: Record<string, string>,
      _pixels: unknown,
      color: unknown,
      library: Record<string, { format: string; bytes: number[] }>,
      design: string | null,
      options: { scale: number; stock: { file: string; scale: number }; libraryNames: string[] },
    ) => {
      const kept = record?.library ?? {};
      record = {
        id: "execs-crosshairs",
        shape,
        assignments,
        color: color as [number, number, number],
        library: Object.fromEntries(
          [...options.libraryNames].sort().map((name) => {
            const format = library[name]?.format ?? kept[name];
            if (!format) throw new Error(`No pixels for ${name}`);
            return [name, format];
          }),
        ),
        design,
        scale: options.scale,
        stock: options.stock,
      };
      settings = { ...settings, cl_crosshair_file: "" };
      lines = allCfgLines("crosshair");
    },
  ),
  deactivateCrosshairs: vi.fn(async (stock: { file: string; scale: number }) => {
    if (record) record = { ...record, inactive: true, stock };
    settings = {
      ...settings,
      cl_crosshair_file: stock.file as GameplaySettings["cl_crosshair_file"],
      cl_crosshair_scale: stock.scale,
    };
    lines = allCfgLines("crosshair");
  }),
  removeCrosshairs: vi.fn(async () => {
    record = null;
  }),
  previewCrosshairVtf: vi.fn(async () => sprite),
};

function Home() {
  const [, setTick] = useState(0);
  const [cls, setCls] = useState<SceneClassId>("scout");
  again = () => setTick((tick) => tick + 1);
  const write: PanelHost["write"] = async (action) => {
    try {
      return (await action()) !== null;
    } catch {
      return false;
    } finally {
      again();
    }
  };
  const crosshair = useCrosshairSetting({
    profileId: "A",
    record,
    settings,
    lines,
    packPreviews,
    ready: true,
    api: api as unknown as Api,
    write,
    writeCfg: async (text, scope, unset) => {
      settings = seedGameplay(text, {});
      const all = Object.keys(allCfgLines(scope)).filter((name) => !unset.includes(name));
      lines = Object.fromEntries(all.map((name) => [name, true]));
    },
  });
  const host = {
    api: api as unknown as Api,
    detail: { id: "A", files: [], crosshair: record } as unknown as ProfileDetail,
    scene: {
      classes: [
        {
          id: "scout",
          weapons: [
            { item: 13, name: "Scattergun", stock: true, script: "tf_weapon_scattergun" },
            { item: 0, name: "Bat", stock: true, script: "tf_weapon_bat" },
          ],
        },
      ],
      mods: [],
    },
    memory: { cls, held: {} },
    onClass: setCls,
    weapon: { item: 13, script: "tf_weapon_scattergun" } as SceneWeapon,
    onWeapon,
    aim: {
      show: (aim: Partial<Aim> | null) => {
        shown = aim;
      },
    },
    write,
    undo: steps.add,
    blocked: running ? "Close TF2 to change this." : null,
    ready: true,
    crosshair,
    onNavigate,
    onBack: vi.fn(),
  } as unknown as PanelHost;
  return open ? (
    <CrosshairPanel
      host={host}
      pane={{
        stockSprites: { crosshair1: sprite, default: sprite },
        sourceStatus: null,
        stockArtSources: null,
        hudOverlayState: "none",
        hudName: "Example HUD",
        onOpenMods,
        ...pane,
      }}
    />
  ) : null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  record = null;
  settings = { ...defaultGameplay(), cl_crosshair_file: "crosshair3" };
  lines = allCfgLines("crosshair");
  running = false;
  open = true;
  pane = {};
  packPreviews = null;
  steps = new TestUndo();
  shown = null;
  for (const mock of [pending, onNavigate, onWeapon, onOpenMods]) mock.mockClear();
  for (const mock of Object.values(api)) mock.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () =>
    root.render(
      <ToastProvider>
        <AppStatusProvider value={{ running, busy: false, error: null, setError: () => {} }}>
          <AutosavePending.Provider value={pending}>
            <steps.Provider>
              <Home />
            </steps.Provider>
          </AutosavePending.Provider>
        </AppStatusProvider>
      </ToastProvider>,
    ),
  );
}
function element<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
}
/** The last one: TF2's own dot goes by the same name as the shape. */
function tile(name: string): HTMLButtonElement {
  const found = [...box.querySelectorAll<HTMLButtonElement>(".panel-tile")]
    .filter((entry) => entry.getAttribute("aria-label") === name)
    .at(-1);
  if (!found) throw new Error(`Missing tile ${name}`);
  return found;
}
const chosen = () =>
  [...box.querySelectorAll('.panel-tile[aria-pressed="true"]')].map((entry) =>
    entry.getAttribute("aria-label"),
  );
function named(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === text,
  );
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
const click = (button: HTMLElement) => act(async () => button.click());
const wait = () => act(async () => vi.advanceTimersByTimeAsync(701));
const undo = async () => {
  await act(async () => void steps.press());
  await wait();
};
async function fill(selector: string, value: string) {
  await act(async () => {
    const field = element<HTMLInputElement>(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function pickFile(name: string, bytes: number[]) {
  await act(async () => {
    const field = element<HTMLInputElement>('input[type="file"]');
    Object.defineProperty(field, "files", {
      configurable: true,
      value: [new File([new Uint8Array(bytes)], name)],
    });
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  // Reading a file takes a few turns.
  for (let index = 0; index < 5; index += 1) await act(async () => {});
  await wait();
}
const pack = (more: Partial<CrosshairRecord> = {}): CrosshairRecord => ({
  id: "execs-crosshairs",
  shape: "shape-dot",
  assignments: {},
  library: { "shape-dot": "rgba" },
  stock: { file: "crosshair3", scale: 32 },
  ...more,
});
const live = (more?: Partial<CrosshairRecord>) => {
  record = pack(more);
  settings = { ...settings, cl_crosshair_file: "" };
};

describe("picking a crosshair", () => {
  it("shows TF2's own, the shapes and the player's in one list", async () => {
    live({ library: { "shape-dot": "rgba", "png-mine": "rgba" } });
    await render();
    const titles = [...box.querySelectorAll("h2")].map((title) => title.textContent);
    expect(titles).toEqual(["TF2's own", "Shapes", "Yours"]);
    expect(chosen()).toEqual(["Dot"]);
    // Earlier shapes stay out unless the profile uses one.
    expect(box.querySelector('[aria-label="Chevron"]')).toBeNull();
    expect(
      document.querySelector('[aria-label="Remove mine"], [aria-label="Remove Mine"]'),
    ).not.toBeNull();
  });

  it("finds a crosshair by its present and its earlier words", async () => {
    const own = Array.from({ length: 20 }, (_, index) => [`png-mine-${index}`, "rgba"]);
    live({ library: Object.fromEntries(own) });
    await render();
    const found = () =>
      [...box.querySelectorAll(".panel-tile")].map((entry) => entry.getAttribute("aria-label"));
    const all = ["Gap cross + dot", "Gap cross", "Gap cross", "Gap cross + dot"];
    await fill(".panel-find input", "gap cross");
    expect(found()).toEqual(all);
    await fill(".panel-find input", "cross with gaps");
    expect(found()).toEqual(all);
    await fill(".panel-find input", "zzz ");
    expect(found()).toEqual([]);
    expect(box.textContent).toContain('Nothing found for "zzz".');
  });

  it("changes one setting between TF2's own crosshairs and writes no files", async () => {
    await render();
    await click(box.querySelectorAll<HTMLButtonElement>(".panel-tile")[1]);
    await wait();
    expect(settings.cl_crosshair_file).toBe("crosshair1");
    expect(chosen()).toHaveLength(1);
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
    await undo();
    expect(settings.cl_crosshair_file).toBe("crosshair3");
    expect(steps.label).toBeNull();
  });

  it("saves a shape after a pause, the last of several clicks, and goes back", async () => {
    await render();
    await click(tile("Circle"));
    await click(tile("Dot"));
    expect(chosen()).toEqual(["Dot"]);
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
    expect(pending.mock.calls.at(-1)?.[1]).toBe(true);
    await wait();
    expect(api.applyCrosshairs).toHaveBeenCalledTimes(1);
    const [shape, , , , library, , options] = api.applyCrosshairs.mock.calls[0];
    expect(shape).toBe("shape-dot");
    expect(library["shape-dot"].bytes).toHaveLength(64 * 64 * 4);
    expect(options.stock.file).toBe("crosshair3");
    expect(settings.cl_crosshair_file).toBe("");
    expect(pending.mock.calls.at(-1)?.[1]).toBe(false);
    expect(steps.label).toBe("crosshair");
    await undo();
    expect(chosen()).toEqual(["Circle"]);
    await undo();
    expect(api.deactivateCrosshairs).toHaveBeenCalledWith({ file: "crosshair3", scale: 32 });
    expect(settings.cl_crosshair_file).toBe("crosshair3");
    expect(chosen()).not.toContain("Dot");
    expect(steps.label).toBeNull();
    expect(api.applyCrosshairs).toHaveBeenCalledTimes(2);
  });

  it("takes the lines out again when the profile had none before", async () => {
    lines = {};
    settings = { ...settings, cl_crosshair_scale: 40, cl_crosshair_red: 10 };
    const before = settings;
    await render();
    for (const [change, sent] of [
      [() => click(box.querySelectorAll<HTMLButtonElement>(".panel-tile")[1]), 0],
      [() => click(tile("Dot")), 1],
    ] as const) {
      await change();
      await wait();
      expect(api.applyCrosshairs).toHaveBeenCalledTimes(sent);
      expect(unsetCvars(lines, "crosshair")).toEqual([]);
      await undo();
      expect(lines).toEqual({});
      expect(settings).toEqual(before);
      expect(steps.label).toBeNull();
    }
  });

  it("goes from the pack back to TF2's own and undoes that too", async () => {
    live();
    await render();
    await click(box.querySelectorAll<HTMLButtonElement>(".panel-tile")[1]);
    await wait();
    expect(record?.inactive).toBe(true);
    expect(settings.cl_crosshair_file).toBe("crosshair1");
    await undo();
    expect(record?.inactive).toBeUndefined();
    expect(record?.shape).toBe("shape-dot");
    expect(settings.cl_crosshair_file).toBe("");
  });

  it("tries the crosshair under the pointer in the scene", async () => {
    await render();
    const before = shown;
    const point = (name: string, type: string) =>
      act(async () => {
        tile(name)
          .closest("li")
          ?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
      });
    await point("Dot", "pointerover");
    expect(shown?.pixels?.rgba).not.toBe(before?.pixels?.rgba);
    expect(shown?.file).toBe(false);
    await point("Dot", "pointerout");
    expect(shown).toEqual(before);
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
  });

  it("shows what was undone while the pointer rests on the tile", async () => {
    await render();
    const before = shown;
    const point = (name: string, type: string, movementX = 0) =>
      act(async () => {
        const event = new PointerEvent(type, { bubbles: true, pointerType: "mouse" });
        Object.defineProperties(event, {
          movementX: { value: movementX },
          movementY: { value: 0 },
        });
        tile(name).closest("li")?.dispatchEvent(event);
      });
    await point("Dot", "pointerover");
    await click(tile("Dot"));
    await undo();
    expect(shown).toEqual(before);
    // Other tiles that come under the resting pointer, then moves on the same one.
    await point("Dot", "pointermove");
    await point("Dot", "pointermove", 2);
    expect(shown).toEqual(before);
    await point("Dot", "pointerout");
    await point("Circle", "pointerover");
    expect(shown?.pixels).not.toEqual(before?.pixels);
  });

  it("keeps an unsaved choice after a failure, to try again or go back", async () => {
    api.applyCrosshairs.mockRejectedValueOnce(new Error("disk full"));
    await render();
    await click(tile("Dot"));
    await wait();
    expect(box.textContent).toContain("not saved yet");
    expect(chosen()).toEqual(["Dot"]);
    await click(named("Try again"));
    await wait();
    expect(record?.shape).toBe("shape-dot");
    expect(box.textContent).not.toContain("not saved yet");
    api.applyCrosshairs.mockRejectedValueOnce(new Error("disk full"));
    await click(tile("Circle"));
    await wait();
    await click(named("Go back"));
    expect(chosen()).toEqual(["Dot"]);
  });

  it("lets the last click win when it returns to the saved one during a save", async () => {
    live();
    await render();
    let go!: () => void;
    const apply = api.applyCrosshairs.getMockImplementation() as typeof api.applyCrosshairs;
    api.applyCrosshairs.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (go = resolve));
      return apply(...args);
    });
    await click(tile("Circle"));
    await wait();
    await click(tile("Dot"));
    await act(async () => go());
    await wait();
    expect(chosen()).toEqual(["Dot"]);
    expect(record?.shape).toBe("shape-dot");
  });

  it("never lets an older look land on a taken back shape", async () => {
    live();
    await render();
    await fill(".crosshair-look .panel-slide input", "48");
    await click(tile("Circle"));
    await act(async () => void steps.press());
    await wait();
    expect(record?.shape).toBe("shape-dot");
    expect(settings.cl_crosshair_scale).toBe(48);
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
    await undo();
    expect(settings.cl_crosshair_scale).toBe(32);
  });

  it("saves what was picked when the panel closes", async () => {
    await render();
    await click(tile("Dot"));
    open = false;
    await act(async () => again());
    await wait();
    expect(record?.shape).toBe("shape-dot");
    expect(steps.label).toBe("crosshair");
    await undo();
    expect(record?.inactive).toBe(true);
  });

  it("leaves only TF2's own to choose while TF2 runs", async () => {
    running = true;
    await render();
    expect(tile("Dot").disabled).toBe(true);
    expect(tile("Dot").title).toBe("Close TF2 to change this.");
    expect(box.querySelectorAll<HTMLButtonElement>(".panel-tile")[1].disabled).toBe(false);
  });

  it("sets size and color at once, and sees through a mistyped color", async () => {
    await render();
    await fill('input[aria-label="Size"], .crosshair-look .panel-slide input', "48");
    await wait();
    expect(settings.cl_crosshair_scale).toBe(48);
    await click(element('[aria-label="Cyan"]'));
    await wait();
    expect([settings.cl_crosshair_red, settings.cl_crosshair_green]).toEqual([0, 255]);
    await fill(".crosshair-hex", "#12");
    await wait();
    expect(settings.cl_crosshair_red).toBe(0);
    expect(element<HTMLInputElement>(".crosshair-hex").value).toBe("#12");
    await fill(".crosshair-hex", "#117bf1");
    await wait();
    expect(settings.cl_crosshair_red).toBe(17);
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
  });
});

describe("the player's own", () => {
  it("imports a VTF under its file name and refuses other files", async () => {
    await render();
    await pickFile("notes.txt", [1, 2, 3, 4]);
    expect(element('[role="alert"]').textContent).toBeTruthy();
    await pickFile("My cross.vtf", [0x56, 0x54, 0x46, 0, 7]);
    expect(record?.shape).toBe("vtf-my-cross");
    expect(api.applyCrosshairs.mock.calls[0][4]["vtf-my-cross"].bytes).toEqual([
      0x56, 0x54, 0x46, 0, 7,
    ]);
    expect(steps.label).toBe("crosshair");
  });

  it("asks before it removes a VTF, which can't come back", async () => {
    live({ shape: "vtf-a", library: { "vtf-a": "vtf" }, assignments: { tf_weapon_bat: "vtf-a" } });
    packPreviews = { "vtf-a": sprite };
    await render();
    await click(element('[aria-label^="Delete "]'));
    expect(record?.library).toHaveProperty("vtf-a");
    await click(element('[data-testid="crosshair-remove"] .btn-danger'));
    await wait();
    expect(record).toBeNull();
    expect(steps.label).toBeNull();
  });

  it("removes an image at once and brings it back with its pixels", async () => {
    live({ library: { "png-a": "rgba", "shape-dot": "rgba" } });
    packPreviews = { "png-a": sprite };
    await render();
    await click(element('[aria-label^="Remove "]'));
    await wait();
    expect(record?.library).not.toHaveProperty("png-a");
    await undo();
    expect(record?.library).toHaveProperty("png-a", "rgba");
    expect(api.applyCrosshairs.mock.calls.at(-1)?.[4]["png-a"].bytes).toHaveLength(64 * 64 * 4);
  });

  it("keeps an earlier single image when the last of the others goes", async () => {
    live({ library: { "png-a": "rgba" }, shape: "png-a" });
    packPreviews = { "png-a": sprite, custom: sprite };
    await render();
    await click(element('[aria-label^="Remove "]'));
    await wait();
    expect(api.removeCrosshairs).not.toHaveBeenCalled();
    expect(record?.inactive).toBe(true);
    expect(record?.library).toEqual({});
  });

  it("keeps the saved pixels of an image after a change is let go", async () => {
    live({ library: { "png-a": "rgba", "shape-dot": "rgba" } });
    packPreviews = { "png-a": sprite };
    await render();
    api.applyCrosshairs.mockRejectedValueOnce(new Error("disk full"));
    await click(element('[aria-label^="Remove "]'));
    await wait();
    await click(named("Go back"));
    await click(tile("A"));
    await wait();
    expect(record?.shape).toBe("png-a");
    expect(record?.library).toHaveProperty("png-a", "rgba");
    // The pack still has them, so they do not travel again.
    expect(api.applyCrosshairs.mock.calls.at(-1)?.[4]).not.toHaveProperty("png-a");
  });

  it("goes back to a crosshair of an earlier pack by its old name", async () => {
    live({ shape: "circle", library: { circle: "vtf" } });
    packPreviews = { circle: sprite };
    await render();
    const [before] = chosen();
    await click(tile("Dot"));
    await wait();
    expect(chosen()).toEqual(["Dot"]);
    await undo();
    expect(chosen()).toEqual([before]);
    expect(record?.library).toEqual({ [record?.shape ?? ""]: "vtf" });
  });

  it("lists crosshairs of an earlier pack under their present names, with their credit", async () => {
    live({ shape: "circle", library: { circle: "vtf" } });
    packPreviews = { circle: sprite };
    await render();
    expect(chosen()).toHaveLength(1);
    expect(box.textContent).toContain("HbiVnm");
    await wait();
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
  });

  it("deletes everything only after a yes", async () => {
    live();
    await render();
    await click(tile("Circle"));
    await wait();
    expect(steps.label).toBe("crosshair");
    await click(named("Delete custom crosshairs…"));
    expect(api.removeCrosshairs).not.toHaveBeenCalled();
    await click(element('[data-testid="crosshair-remove"] .btn-danger'));
    expect(record).toBeNull();
    expect(steps.label).toBeNull();
  });
});

describe("drawing", () => {
  it("starts from the crosshair in use, saves with the first change, then changes in place", async () => {
    live();
    await render();
    await click(named("Draw"));
    await wait();
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
    await click(tile("Circle"));
    await wait();
    const name = record?.shape ?? "";
    expect(name).toMatch(/^design-/);
    await fill(".panel-slide input[max]", "4");
    await wait();
    expect(record?.shape).toBe(name);
    expect(Object.keys(record?.library ?? {}).filter((key) => key.startsWith("design-"))).toEqual([
      name,
    ]);
    await undo();
    await undo();
    expect(record?.shape).toBe("shape-dot");
    expect(record?.library).not.toHaveProperty(name);
  });

  it.each(["the pointer", "the arrow keys"])(
    "takes back at once a slider that starts a new crosshair, moved by %s",
    async (by) => {
      live();
      await render();
      await click(named("Draw"));
      const pointer = async (type: string) => {
        if (by === "the pointer") await act(async () => window.dispatchEvent(new Event(type)));
      };
      await pointer("pointerdown");
      for (const value of ["3", "4", "5"]) await fill(".panel-slide input[max]", value);
      await pointer("pointerup");
      await wait();
      expect(record?.shape).toMatch(/^design-/);
      await undo();
      expect(record?.shape).toBe("shape-dot");
      expect(steps.label).toBeNull();
    },
  );

  it("shows an earlier dot no smaller than it was drawn", async () => {
    const design = { ...defaultCrosshairDesign(), style: "dot", size: 24, dotSize: 2 };
    live({
      shape: "design-a",
      library: { "design-a": "rgba" },
      design: JSON.stringify({ "design-a": JSON.stringify(design) }),
    });
    await render();
    await click(named("Draw"));
    const radius = [...box.querySelectorAll(".panel-body .panel-slide, .panel-slide")].find(
      (entry) => entry.querySelector("span")?.textContent === "Radius",
    );
    expect(radius?.querySelector("input")?.value).toBe("6");
  });

  it("edits a design that is not in use without choosing it", async () => {
    live({
      library: { "design-a": "rgba", "shape-dot": "rgba" },
      design: JSON.stringify({
        "design-a": JSON.stringify({ ...defaultCrosshairDesign(), label: "Mine" }),
      }),
    });
    await render();
    await click(element('[aria-label="Edit Mine"]'));
    expect(element<HTMLInputElement>('[aria-label="Name"]').value).toBe("Mine");
    await click(tile("Circle"));
    await wait();
    expect(record?.shape).toBe("shape-dot");
    expect(record?.design).toContain("circle");
  });

  it("adds a shared code as a new crosshair", async () => {
    await render();
    await click(named("Draw"));
    await click(named("Paste code"));
    await fill('[aria-label="Design code"]', "nonsense");
    expect(box.textContent).toContain("not a crosshair code");
    await fill('[aria-label="Design code"]', designCode(defaultCrosshairDesign(), "From a friend"));
    await wait();
    expect(record?.shape).toBe("design-from-a-friend");
  });
});

describe("one crosshair per weapon", () => {
  it("gives a weapon its own and takes it back to the main one", async () => {
    live();
    await render();
    await click(named("Per weapon"));
    const row = (name: string) =>
      [...box.querySelectorAll<HTMLButtonElement>(".panel-row")].find(
        (entry) => entry.querySelector("b")?.textContent === name,
      ) as HTMLButtonElement;
    await click(row("Bat"));
    expect(onWeapon).toHaveBeenCalledWith(expect.objectContaining({ name: "Bat" }));
    expect(chosen()).toEqual(["Main"]);
    await click(tile("Circle"));
    await wait();
    expect(record?.assignments).toEqual({ tf_weapon_bat: "shape-circle" });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(row("Bat").textContent).toContain("Circle");
    await click(named("Same for all"));
    await wait();
    expect(record?.assignments).toEqual({});
  });

  it("brings back choices kept with a pack that is off, only when asked", async () => {
    record = pack({ inactive: true, assignments: { tf_weapon_bat: "shape-dot" } });
    await render();
    await click(named("Per weapon"));
    await wait();
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
    await click(named("Bring them back"));
    await wait();
    expect(record?.inactive).toBeUndefined();
    expect(record?.assignments).toEqual({ tf_weapon_bat: "shape-dot" });
    expect(record?.shape).toBe("tf-crosshair3");
  });
});

describe("what gets in the way", () => {
  it("rebuilds the pack on request after a change outside the app", async () => {
    live({ sourceChanged: true });
    await render();
    await click(named("Repair"));
    expect(api.applyCrosshairs).toHaveBeenCalledTimes(1);
  });

  it("offers a new build when TF2 changed its weapon files", async () => {
    live();
    pane.sourceStatus = { state: "changed" };
    await render();
    await click(named("Repair"));
    expect(api.applyCrosshairs).toHaveBeenCalledTimes(1);
  });

  it("points at a HUD that draws its own, and at a mod with other pictures", async () => {
    pane.hudOverlayState = "enabled";
    pane.stockArtSources = {
      hits: { "materials/vgui/crosshairs/crosshair3.vtf": [{ pack: "their-pack.vpk" }] },
      incomplete: [],
    } as never;
    await render();
    await click(named("HUD options"));
    expect(onNavigate).toHaveBeenCalledWith("hud");
    await click(named("Show in Mods"));
    expect(onOpenMods).toHaveBeenCalledWith("their-pack.vpk");
  });

  it("keeps another mod's crosshair until another one is picked", async () => {
    settings = { ...settings, cl_crosshair_file: "my_hud/reticle" };
    await render();
    await click(named("Per weapon"));
    expect(box.textContent).toContain("another pack");
    await wait();
    expect(settings.cl_crosshair_file).toBe("my_hud/reticle");
    expect(api.applyCrosshairs).not.toHaveBeenCalled();
  });
});
