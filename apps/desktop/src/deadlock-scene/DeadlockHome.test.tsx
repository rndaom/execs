// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeadlockWorkspace } from "../components/DeadlockWorkspace";
import { ToastProvider } from "../components/ui/Toast";
import type { DeadlockSceneState } from "../lib/bridge";
import { createPreviewApi } from "../lib/preview-bridge";
import type { Setup } from "./stage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const drawn = vi.hoisted(() => ({
  shows: [] as unknown[],
  insets: [] as number[],
  close: [] as boolean[],
  zoom: 1,
  /** What follows the figures, called for every frame. */
  follow: null as (() => void) | null,
  active: [] as boolean[],
  fail: null as string | null,
  /** What the next picture waits for. */
  until: null as Promise<void> | null,
  under: null as "hero" | "enemy" | "place" | null,
  /** The computer can't draw at all. */
  broken: false,
  /** Tells that the graphics card let go or is back. */
  lost: null as ((lost: boolean, reason?: unknown) => void) | null,
}));

vi.mock("./stage", () => ({
  Stage: class {
    set onFrame(follow: (() => void) | null) {
      drawn.follow = follow;
    }
    constructor() {
      if (drawn.broken) throw new Error("no graphics");
    }
    set onLost(tell: ((lost: boolean, reason?: unknown) => void) | null) {
      drawn.lost = tell;
    }
    async show(setup: unknown) {
      drawn.shows.push(setup);
      await drawn.until;
      if (drawn.fail) throw new Error(drawn.fail);
    }
    setCamera() {}
    setInset(px: number) {
      drawn.insets.push(px);
    }
    get zoom() {
      return drawn.zoom;
    }
    setClose(close: boolean) {
      drawn.close.push(close);
    }
    resize() {}
    setActive(on: boolean) {
      drawn.active.push(on);
    }
    setHover() {}
    hit() {
      return drawn.under;
    }
    head() {
      return { x: 100, y: 50, scale: 200 };
    }
    wake() {}
    dispose() {}
  },
}));

const SCENE: DeadlockSceneState = {
  available: true,
  heroes: [
    { id: "hero_abrams", name: "Abrams" },
    { id: "hero_atlas", name: "Atlas" },
    { id: "hero_haze", name: "Haze" },
    { id: "hero_yamato", name: "Yamato" },
  ],
  mods: [
    {
      id: "gone",
      name: "Haze in red",
      enabled: false,
      touches: [{ kind: "model", hero: "hero_haze", files: 2 }],
      shares: [],
    },
  ],
  places: [
    { id: "yard", name: "Yard", kind: "hero" },
    { id: "roof", name: "Roof", kind: "hero" },
    { id: "lane", name: "Lane", kind: "view" },
  ],
};

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(drawn, {
    shows: [],
    insets: [],
    close: [],
    zoom: 1,
    follow: null,
    active: [],
    fail: null,
    until: null,
    under: null,
    broken: false,
    lost: null,
  });
  window.localStorage.clear();
  window.sessionStorage.clear();
  URL.createObjectURL = () => "blob:portrait";
  URL.revokeObjectURL = () => {};
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
});

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(20)));

async function show(scene: DeadlockSceneState | Error = SCENE) {
  const api = createPreviewApi("deadlock-ready");
  const read = vi.spyOn(api, "deadlockSceneState");
  if (scene instanceof Error) read.mockRejectedValue(scene);
  else read.mockResolvedValue(scene);
  vi.spyOn(api, "deadlockScenePortrait").mockResolvedValue(new ArrayBuffer(4));
  await act(async () =>
    root.render(
      <ToastProvider>
        <DeadlockWorkspace
          api={api}
          install={{ path: "/games/Deadlock", clientVersion: "6895" }}
          running={false}
          busy={false}
          error={null}
          onDismissError={() => {}}
          gameSwitcher={null}
          appSettingsOpen={false}
          onLaunch={() => {}}
          onChangeInstall={() => {}}
          onOpenAppSettings={() => {}}
          onCloseAppSettings={() => {}}
        />
      </ToastProvider>,
    ),
  );
  await settle();
  return { api, read };
}

const frame = () => box.querySelector<HTMLElement>(".scene-frame");
const heroes = () => [...box.querySelectorAll<HTMLButtonElement>(".heroes button")];
const panel = () => box.querySelector<HTMLElement>(".scene-frame > .panel");
const last = () => drawn.shows.at(-1) as Setup;

async function press(name: string) {
  const button = [...box.querySelectorAll<HTMLButtonElement>("button")].find(
    (entry) => entry.textContent?.trim() === name,
  );
  if (!button) throw new Error(`no button "${name}"`);
  await act(async () => button.click());
  await settle();
}

async function key(name: string, target: EventTarget | null = document.activeElement) {
  await act(async () =>
    target?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    ),
  );
  await settle();
}

it("shows one hero with every other one below him", async () => {
  await show();
  expect(frame()?.dataset.ready).toBe("true");
  expect(last()).toMatchObject({ view: { at: "hero" }, hero: "hero_abrams", place: "yard" });
  expect(heroes().map((entry) => entry.getAttribute("aria-label"))).toEqual([
    "Abrams",
    "Atlas",
    "Haze, has mods",
    "Yamato",
  ]);
  expect(heroes().filter((entry) => entry.tabIndex === 0)).toHaveLength(1);
  expect(box.querySelectorAll(".heroes i")).toHaveLength(1);
});

it("changes the hero with a click and with the arrow keys, and remembers him", async () => {
  await show();
  await act(async () => heroes()[2].click());
  await settle();
  expect(last().hero).toBe("hero_haze");
  heroes()[2].focus();
  await key("ArrowRight");
  expect(last().hero).toBe("hero_yamato");
  expect(document.activeElement).toBe(heroes()[3]);
  await key("ArrowRight");
  expect(last().hero).toBe("hero_abrams");

  await key("End");
  await act(async () => root.unmount());
  root = createRoot(box);
  await show();
  expect(last().hero).toBe("hero_yamato");
});

it("keeps the hero in the picture until the next one can be drawn", async () => {
  await show();
  let ready = () => {};
  drawn.until = new Promise((done) => {
    ready = done;
  });
  await act(async () => heroes()[2].click());
  expect(heroes()[2].getAttribute("aria-pressed")).toBe("true");
  drawn.under = "hero";
  const point = () =>
    act(async () => {
      frame()?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 100 }));
    });
  await point();
  await settle();
  expect(frame()?.dataset.ready).toBe("true");
  expect(box.querySelector(".scene-stand-in")).toBeNull();
  expect(box.querySelector(".scene-name")?.textContent).toBe("Abrams");

  ready();
  await settle();
  expect(box.querySelector(".scene-name")?.textContent).toBe("Haze");
});

it("opens the hero's own list with a click on him and closes it with Escape", async () => {
  await show();
  drawn.under = "hero";
  await act(async () => frame()?.click());
  await settle();
  expect(panel()?.getAttribute("aria-label")).toBe("Abrams");

  await key("Escape", window);
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(heroes()[0]);

  await act(async () => heroes()[0].click());
  await settle();
  expect(panel()?.getAttribute("aria-label")).toBe("Abrams");
  await act(async () => heroes()[2].click());
  await settle();
  expect(panel()?.getAttribute("aria-label")).toBe("Haze");
});

it("shows your own view with the places there, and what is clicked opens its list", async () => {
  await show();
  await press("Your view");
  expect(last()).toMatchObject({ view: { at: "eye" }, hero: "hero_abrams", enemy: "hero_atlas" });
  expect(last().place).toBe("lane");
  expect(heroes()).toHaveLength(0);
  expect(box.querySelector(".scene-aim")).not.toBeNull();
  expect(box.querySelector<HTMLElement>(".scene-bar")?.hidden).toBe(false);

  drawn.under = "enemy";
  await act(async () =>
    frame()?.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 200, clientY: 200 })),
  );
  await settle();
  expect(panel()?.getAttribute("aria-label")).toBe("HUD");
  await key("Escape", window);
  expect(panel()).toBeNull();
  await key("Escape", window);
  expect(frame()?.dataset.view).toBe("hero");
});

it("waits with the crosshair and the health bar until your own view is in the picture", async () => {
  await show();
  let ready = () => {};
  drawn.until = new Promise((done) => {
    ready = done;
  });
  await press("Your view");
  expect(box.querySelector(".scene-aim, .scene-bar")).toBeNull();
  ready();
  await settle();
  expect(box.querySelector(".scene-aim")).not.toBeNull();
  expect(box.querySelector<HTMLElement>(".scene-bar")?.hidden).toBe(false);
});

it("shows your own view in a hero's place when none is made for it", async () => {
  await show({ ...SCENE, places: SCENE.places.filter(({ kind }) => kind === "hero") });
  await press("Your view");
  expect(last()).toMatchObject({ view: { at: "eye" }, place: "yard" });
  expect(box.querySelector('[data-testid="scene-problem"]')).toBeNull();
});

it("goes nearer to the enemy only while the HUD or the crosshair is being set", async () => {
  await show();
  await press("Your view");
  expect(drawn.close.at(-1)).toBe(false);
  for (const [name, near] of [
    ["HUD", true],
    ["Camera", false],
    ["Crosshair", true],
    ["Graphics", false],
  ] as const) {
    await press(name);
    expect(drawn.close.at(-1)).toBe(near);
  }
  await press("Crosshair");
  await key("Escape");
  expect(panel()).toBeNull();
  expect(drawn.close.at(-1)).toBe(false);
});

it("lets the health bar and the crosshair grow with the lens and not ahead of it", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1280);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
  await show();
  await press("Your view");
  const size = () =>
    [".scene-bar", ".scene-aim"].map((at) => {
      const { transform } = box.querySelector<HTMLElement>(at)?.style ?? { transform: "" };
      return Number(/scale\(([\d.]+)\)/.exec(transform)?.[1]);
    });
  const wide = () => Number(box.querySelector(".scene-aim svg")?.getAttribute("width"));
  const before = wide();
  expect(before).toBeGreaterThan(0);
  expect(size()).toEqual([1, 1]);

  await press("HUD");
  expect(wide()).toBeCloseTo(before * 1.6);
  for (const at of size()) expect(at).toBeCloseTo(1 / 1.6);
  drawn.zoom = 1.6;
  drawn.follow?.();
  expect(size()).toEqual([1, 1]);
  vi.restoreAllMocks();
});

it("keeps the same words in the row whether a list is open or not", async () => {
  const words = () =>
    [...box.querySelectorAll<HTMLElement>(".frame-choices button")].map((it) => it.textContent);
  await show();
  const before = words();
  expect(before).toEqual(["Yard", "Roof", "HUD", "Crosshair", "Camera", "Graphics"]);
  await act(async () => heroes()[0].click());
  await settle();
  expect(panel()).not.toBeNull();
  expect(words()).toEqual(before);
});

it("remembers one place for heroes and another for your own view", async () => {
  await show();
  await press("Roof");
  expect(last().place).toBe("roof");
  await press("Your view");
  expect(last().place).toBe("lane");
  await press("Hero");
  expect(last().place).toBe("roof");
});

it("marks a long first picture in the middle and a later one in the corner", async () => {
  const mark = () => box.querySelector<HTMLElement>(".scene-wait");
  const hold = () => {
    let go = () => {};
    drawn.until = new Promise((done) => {
      go = done;
    });
    return async () => {
      go();
      drawn.until = null;
      await settle();
    };
  };
  const wait = () => act(async () => void (await vi.advanceTimersByTimeAsync(350)));

  const first = hold();
  await show();
  expect(mark()).toBeNull();
  await wait();
  expect(mark()?.dataset.first).toBe("true");
  expect(box.querySelector(".scene-stand-in")).toBeNull();
  await first();
  expect(frame()?.dataset.ready).toBe("true");
  expect(mark()).toBeNull();

  const second = hold();
  await press("Roof");
  await wait();
  expect(mark()).not.toBeNull();
  expect(mark()?.dataset.first).toBeUndefined();
  await second();
  expect(mark()).toBeNull();
});

it("shows the hero's portrait and says why when he can't be drawn", async () => {
  drawn.fail = "This pack could not be read.";
  await show();
  expect(box.querySelector(".scene-stand-in")?.textContent).toBe("Abrams");
  expect(box.querySelector(".scene-stand-in img")).not.toBeNull();
  expect(box.querySelector('[data-testid="scene-problem"]')?.textContent).toBe(
    "Abrams can't be shown. Try again",
  );

  await press("Your view");
  expect(box.querySelector<HTMLElement>(".scene-bar")?.hidden).toBe(false);
  expect(box.querySelector(".scene-aim")).not.toBeNull();
  await press("Hero");
  drawn.fail = null;
  await press("Try again");
  expect(box.querySelector(".scene-stand-in")).toBeNull();
  expect(box.querySelector('[data-testid="scene-problem"]')).toBeNull();
});

/** The crosshair is there and can be seen. */
const crosshairWidth = () =>
  Number(box.querySelector(".scene-aim svg")?.getAttribute("width") ?? Number.NaN);

it("shows the crosshair at its size on a computer that can't draw the scene", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1280);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
  drawn.broken = true;
  await show();
  await press("Your view");
  expect(crosshairWidth()).toBeGreaterThan(0);
  expect(box.querySelector<HTMLElement>(".scene-aim")?.style.left).toBe("640px");
  vi.restoreAllMocks();
});

it("shows the crosshair once a returning graphics card draws what failed before", async () => {
  drawn.fail = "This pack could not be read.";
  await show();
  await press("Your view");
  await act(async () => drawn.lost?.(true));
  expect(crosshairWidth()).not.toBeNaN();
  await act(async () => drawn.lost?.(false));
  expect(crosshairWidth()).not.toBeNaN();
  expect(frame()?.dataset.ready).toBe("true");
});

it.each([
  ["There is no floor at this place.", "Abrams can't be shown."],
  ["This mod's files are missing.", "This mod's files are missing."],
])("says why the hero is gone after the graphics card is back: %s", async (reason, told) => {
  await show();
  await act(async () => drawn.lost?.(true));
  await act(async () => drawn.lost?.(false, new Error(reason)));
  expect(box.querySelector('[data-testid="scene-problem"]')?.textContent).toBe(`${told} Try again`);
  expect(box.querySelector(".scene-stand-in")?.textContent).toBe("Abrams");
  await press("Try again");
  expect(frame()?.dataset.ready).toBe("true");
  expect(box.querySelector('[data-testid="scene-problem"]')).toBeNull();
});

it("starts the scene again when the heroes are read after it could not start", async () => {
  drawn.broken = true;
  const { read } = await show(new Error("Deadlock's files are being updated."));
  read.mockResolvedValue(SCENE);
  await press("Try again");
  expect(box.querySelector('[data-testid="scene-problem"]')).not.toBeNull();
  await press("Your view");
  expect(crosshairWidth()).not.toBeNaN();
  drawn.broken = false;
  await press("Try again");
  expect(frame()?.dataset.ready).toBe("true");
});

it.each([
  ["This mod's files are missing.", "This mod's files are missing."],
  ["The files changed while they were read.", "Deadlock's files are being changed right now."],
  ["There is no floor at this place.", "Abrams can't be shown."],
])("tells what the player can do something about: %s", async (reason, told) => {
  drawn.fail = reason;
  await show();
  expect(box.querySelector('[data-testid="scene-problem"]')?.textContent).toBe(`${told} Try again`);
});

it("reads Deadlock's files again after a failure", async () => {
  const { read } = await show(new Error("Deadlock's files are being updated."));
  expect(box.querySelector('[data-testid="scene-problem"]')?.textContent).toContain("updated");
  read.mockResolvedValue(SCENE);
  await press("Try again");
  expect(frame()?.dataset.ready).toBe("true");
});

it("draws nothing behind a page", async () => {
  await show();
  await act(async () =>
    box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-gameplay"]')?.click(),
  );
  await settle();
  expect(drawn.active.at(-1)).toBe(false);
  await press("Hero");
  expect(drawn.active.at(-1)).toBe(true);
});

it("waits to load the scene when the app opens on Mods", async () => {
  sessionStorage.setItem("execs:deadlock-open", JSON.stringify({ tab: "mods" }));
  await show({
    ...SCENE,
    places: SCENE.places.map((place) => ({ ...place, revision: `files-${place.id}` })),
  });
  expect(drawn.active.at(-1)).toBe(false);
  expect(drawn.shows).toEqual([]);
  await press("Your view");
  expect(last()).toMatchObject({
    place: "lane",
    placeRev: "files-lane",
    instead: "yard",
    insteadRev: "files-yard",
  });
});
