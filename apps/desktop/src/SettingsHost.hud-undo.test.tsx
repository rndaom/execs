// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import type { Api } from "./lib/api";
import { BridgeError, type HudBackup, type HudRecord, type ReplacedHud } from "./lib/bridge";
import { emptyHudState, PREVIEW_HUD_SCHEMA } from "./lib/hud-ui";
import type { ModInstallResult } from "./lib/mods-ui";
import type { SettingsTab } from "./lib/settings-ui";
import { SettingsHost } from "./SettingsHost";
import type { HomePanes } from "./scene/panel/host";
import { type HudOptionsDraft, useHudOptions } from "./scene/panel/useHudOptions";

type Home = {
  hud: HomePanes["hud"];
  options: HudOptionsDraft;
  install: (id: number, fileId: number) => Promise<ModInstallResult>;
};
type Mods = {
  onImportArchive: () => Promise<boolean>;
  onInstallGameBananaHud: (mod: { id: number }, fileId: number) => Promise<ModInstallResult>;
};
const page = vi.hoisted(() => ({}) as { home: Home; mods: Mods });

// Both pages are reduced to what they are given; the queue, the options and Undo are the real ones.
vi.mock("./scene/ScenePane", () => ({
  default: ({ panes: { hud }, onInstall }: { panes: HomePanes; onInstall: Home["install"] }) => {
    const { profileId, state, schema, onApplyOptions } = hud;
    const options = useHudOptions(profileId ?? "", state.installed, schema, onApplyOptions);
    page.home = { hud, options, install: onInstall };
    return null;
  },
}));
vi.mock("./ModsPane", () => ({
  ModsPane: (props: Mods) => {
    page.mods = props;
    return null;
  },
}));

const record = (id: string, options: Record<string, string> = {}): HudRecord => ({
  id,
  hash: null,
  source: "hudDb",
  options,
});
const COPY: HudBackup = {
  id: "live/edited/7hud",
  name: "7hud",
  location: "TF2 folder",
  modifiedAt: null,
  bytes: 1024,
  files: 3,
  revision: "r1",
};

let hud: HudRecord | null;
let replaced: ReplacedHud | null;
/** What execs kept of each HUD that was left with options. */
let kept: Map<string, HudRecord>;
let profileId: string;
let api: ReturnType<typeof makeApi>;
let root: Root;
let box: HTMLDivElement;

const detail = () => ({
  id: profileId,
  layer: "vanilla",
  files: [],
  launchOptions: "",
  hud,
  mods: [],
});
/** Puts a HUD in the profile and remembers what was there, as the app does. */
function put(next: HudRecord | null) {
  const before = hud;
  if (!before) replaced = { kind: "stock" };
  else if (Object.keys(before.options).length === 0) replaced = { kind: "download", id: before.id };
  else {
    const id = `library/${kept.size}/${before.id}`;
    kept.set(id, before);
    const was = { hud: before, optionFiles: null };
    replaced = { kind: "copy", id, revision: "r1", was } as ReplacedHud;
  }
  hud = next;
  return detail();
}
function makeApi() {
  return {
    getActiveProfileDetail: vi.fn(async () => detail()),
    getFilesContext: vi.fn(async () => ({ profileId, root: "fixture", layer: "vanilla" })),
    getComfigState: vi.fn(async () => null),
    getPreloaderStatus: vi.fn(async () => ({
      status: { gameinfoFound: true, untrackedModified: [], patchedFiles: [], addons: [] },
    })),
    getStockCrosshairSprites: vi.fn(async () => null),
    getGameResolution: vi.fn(async () => null),
    getHudState: vi.fn(async () => ({
      ...emptyHudState(),
      profileId,
      installed: hud,
      schemaSupported: hud !== null,
    })),
    getHudSchema: vi.fn(async () => PREVIEW_HUD_SCHEMA),
    getReplacedHud: vi.fn(async () => {
      if (!replaced) throw new BridgeError("It isn't known.", "ReplacedHudUnknown");
      return replaced;
    }),
    installHud: vi.fn(async (id: string) => put(record(id))),
    returnToStockHud: vi.fn(async () => put(null)),
    installHudBackup: vi.fn(async (id: string, _revision: string, _was?: unknown) =>
      put(kept.get(id) ?? record("7hud")),
    ),
    updateHud: vi.fn(async () => put(hud && { ...hud, hash: "new" })),
    importHudArchive: vi.fn(async () => put(record("my-hud"))),
    importHudFolder: vi.fn(async () => put(record("my-hud"))),
    applyHudOptions: vi.fn(async (options: Record<string, string>) => {
      if (hud) hud = { ...hud, options };
      return detail();
    }),
    downloadGameBananaHud: vi.fn(async () => {}),
    installGameBananaHud: vi.fn(async () => put(record("gb-hud"))),
    prepareImportModArchive: vi.fn(async () => review()),
    prepareGameBananaMod: vi.fn(async () => review()),
    cancelModImport: vi.fn(async () => {}),
    confirmModImport: vi.fn(async () => detail()),
    confirmModImportAsHud: vi.fn(async () => put(record("gb-hud"))),
  };
}
const review = () => ({
  token: "one",
  readmes: [],
  choices: [
    {
      id: "0:0",
      name: "gb-hud",
      path: "gb-hud",
      files: 1,
      bytes: 20,
      contentRoots: [],
      disabledReason: null,
      soundSlots: [],
      hud: "folder",
    },
  ],
});

let refreshKey: number;
let pending: boolean;
async function render(tab: SettingsTab) {
  await act(async () => {
    root.render(
      <ToastProvider>
        <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
          <div data-header-action />
          <SettingsHost
            api={api as unknown as Api}
            tab={tab}
            running={false}
            externalBusy={false}
            refreshKey={refreshKey}
            bindSyncRequest={null}
            onBindSyncHandled={() => {}}
            onBusyChange={() => {}}
            onError={() => {}}
            onPendingChange={(next) => {
              pending = next;
            }}
          />
        </AppStatusProvider>
      </ToastProvider>,
    );
  });
}
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const undo = () => byId("scene-undo")?.textContent ?? null;
const toast = () => byId("toast")?.textContent ?? "";
const pressUndo = () => act(async () => byId("scene-undo")?.click());
async function run<T>(work: () => Promise<T>): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await work();
  });
  return result;
}
/** Starts what asks about the files it found, and takes the HUD in them. */
async function asHud(start: () => Promise<unknown>) {
  let result!: Promise<unknown>;
  await act(async () => {
    result = start();
  });
  const choose = [...document.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Install as HUD" || textContent === "Replace rayshud",
  );
  if (!choose) throw new Error(document.body.textContent ?? "");
  await act(async () => choose.click());
  return result;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  hud = record("rayshud", { minmode: "true" });
  replaced = null;
  kept = new Map();
  profileId = "A";
  refreshKey = 1;
  api = makeApi();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await render("home");
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("every way to replace the HUD is one step", () => {
  const ways: [name: string, tab: SettingsTab, change: () => Promise<unknown>, now: string][] = [
    ["Use this HUD", "home", () => run(() => page.home.hud.onUse("budhud")), "budhud"],
    ["TF2's own", "home", () => run(() => page.home.hud.onUse(null)), ""],
    ["a kept copy", "home", () => run(() => page.home.hud.onUseCopy(COPY)), "7hud"],
    ["an imported archive", "home", () => run(() => page.home.hud.onImportArchive()), "my-hud"],
    ["an imported folder", "home", () => run(() => page.home.hud.onImportFolder()), "my-hud"],
    [
      "Browse on Mods",
      "mods",
      () => run(() => page.mods.onInstallGameBananaHud({ id: 7 }, 1)),
      "gb-hud",
    ],
    ["a HUD imported on Mods", "mods", () => asHud(page.mods.onImportArchive), "gb-hud"],
  ];
  it.each(ways)("%s", async (_name, tab, change, now) => {
    await render(tab);
    expect(await change()).toBe(true);
    expect(hud?.id ?? "").toBe(now);
    expect(undo()).toBe("Undo HUD");
    await pressUndo();
    expect(hud).toEqual(record("rayshud", { minmode: "true" }));
    expect(undo()).toBeNull();
  });

  it("an update", async () => {
    await run(async () => page.home.hud.onUpdate());
    expect(hud?.hash).toBe("new");
    await pressUndo();
    expect(hud).toEqual(record("rayshud", { minmode: "true" }));
  });

  it("a HUD found in a mod's files on Home, which adds no mod", async () => {
    expect(await asHud(() => page.home.install(7, 1))).toBe("superseded");
    expect(hud?.id).toBe("gb-hud");
    expect(undo()).toBe("Undo HUD");
    await pressUndo();
    expect(hud?.id).toBe("rayshud");
    expect(undo()).toBeNull();
  });
});

it("takes back an option changed on Home, then the HUD from Mods it belongs to", async () => {
  await render("mods");
  await run(() => page.mods.onInstallGameBananaHud({ id: 7 }, 1));
  await render("home");
  await act(async () => page.home.options.set("Ubercharge", "20"));
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(hud).toMatchObject({ id: "gb-hud", options: { Ubercharge: "20" } });
  expect(undo()).toBe("Undo HUD option");

  await pressUndo();
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(hud).toMatchObject({ id: "gb-hud" });
  expect(hud?.options).toEqual({});
  expect(undo()).toBe("Undo HUD");
  await pressUndo();
  expect(hud).toEqual(record("rayshud", { minmode: "true" }));
  expect(undo()).toBeNull();
});

/** Holds the options of the HUD back until the test lets them be read, or fails them. */
function holdSchema() {
  let end!: (fail: boolean) => void;
  const gate = new Promise<boolean>((resolve) => (end = resolve));
  const work = async () => PREVIEW_HUD_SCHEMA;
  api.getHudSchema.mockImplementation(async () => {
    if (await gate) throw new Error("offline");
    return work();
  });
  return (fail = false) =>
    act(async () => {
      api.getHudSchema.mockImplementation(work);
      end(fail);
    });
}
const wait = () => act(async () => vi.advanceTimersByTimeAsync(800));
const option = (value: string) => act(async () => page.home.options.set("Ubercharge", value));

it("saves an option that is changed while the options are read again", async () => {
  const read = holdSchema();
  await option("20");
  await wait();
  expect(page.home.hud.schema).toBeNull();
  await option("30");
  await wait();
  expect(hud?.options.Ubercharge).toBe("20");
  expect(pending).toBe(true);
  // A read that fails loses nothing.
  await read(true);
  await wait();
  expect(pending).toBe(true);
  expect(page.home.options.options.Ubercharge).toBe("30");
  await run(async () => page.home.hud.onRetryLocal());
  await wait();
  expect(hud?.options.Ubercharge).toBe("30");
  expect(pending).toBe(false);
});

it("keeps an option's step until the options of its HUD are read", async () => {
  await option("20");
  await wait();
  await run(() => page.home.hud.onUse("budhud"));
  const read = holdSchema();
  await pressUndo();
  expect(hud?.id).toBe("rayshud");
  await pressUndo();
  expect(undo()).toBe("Undo HUD option");
  expect(toast()).not.toContain("Could not undo");
  await read();
  await pressUndo();
  await wait();
  expect(hud).toEqual(record("rayshud", { minmode: "true" }));
  expect(undo()).toBeNull();
});

it("saves an option that waits before the HUD is replaced", async () => {
  await option("20");
  await act(async () => void page.home.hud.onUse("budhud"));
  await wait();
  expect(hud?.id).toBe("budhud");
  await pressUndo();
  await wait();
  expect(hud).toMatchObject({ id: "rayshud", options: { Ubercharge: "20" } });
});

it("does not put the options of one HUD on another that can't be taken back", async () => {
  await option("20");
  await wait();
  api.getReplacedHud.mockRejectedValueOnce(new BridgeError("unknown", "ReplacedHudUnknown"));
  await run(() => page.home.hud.onUse("budhud"));
  await option("20");
  await wait();
  await pressUndo();
  await wait();
  expect(hud).toMatchObject({ id: "budhud" });
  expect(hud?.options).toEqual({});
  await option("20");
  await wait();
  api.applyHudOptions.mockClear();
  await pressUndo();
  await wait();
  await pressUndo();
  await wait();
  expect(toast()).toContain("It was changed again since");
  expect(api.applyHudOptions).toHaveBeenCalledOnce();
  expect(hud).toMatchObject({ id: "budhud" });
  expect(hud?.options).toEqual({});
  expect(undo()).toBeNull();
});

it("downloads the old one again when no copy was needed, and goes back to TF2's own", async () => {
  hud = null;
  await run(() => page.home.hud.onUse("budhud"));
  await run(() => page.home.hud.onUse("flawhud"));
  api.installHud.mockClear();
  await pressUndo();
  expect(api.installHud).toHaveBeenCalledExactlyOnceWith("budhud");
  await pressUndo();
  expect(hud).toBeNull();
  expect(undo()).toBeNull();
});

it.each<[string, () => Promise<unknown>]>([
  ["a failed install", () => page.home.hud.onUse("budhud")],
  ["a failed install from Mods", () => page.mods.onInstallGameBananaHud({ id: 7 }, 1)],
  ["a file that was not chosen", () => page.home.hud.onImportFolder()],
])("adds no step for %s", async (_name, change) => {
  api.installHud.mockRejectedValue(new Error("offline"));
  api.installGameBananaHud.mockRejectedValue(new Error("offline"));
  api.importHudFolder.mockResolvedValue(null as never);
  await render("mods");
  await render("home");
  expect(await run(change)).not.toBe(true);
  expect(undo()).toBeNull();
});

it("offers no step while the player still chooses a file", async () => {
  let choose!: (result: ReturnType<typeof detail>) => void;
  api.importHudArchive.mockImplementation(() => new Promise((resolve) => (choose = resolve)));
  let done!: Promise<boolean>;
  await act(async () => {
    done = page.home.hud.onImportArchive();
  });
  expect(undo()).toBeNull();
  await act(async () => choose(put(record("my-hud"))));
  expect(await done).toBe(true);
  expect(undo()).toBe("Undo HUD");
});

it("keeps the step when going back fails, and lets go of it once the copy is deleted", async () => {
  await run(() => page.home.hud.onUse("budhud"));
  api.installHudBackup.mockRejectedValueOnce(new Error("The disk is full."));
  await pressUndo();
  expect(toast()).toContain("The disk is full");
  expect(undo()).toBe("Undo HUD");
  api.installHudBackup.mockRejectedValueOnce(new BridgeError("deleted", "HudCopyGone"));
  await pressUndo();
  expect(toast()).toContain("Its kept copy was deleted");
  expect(undo()).toBeNull();
  expect(hud?.id).toBe("budhud");
});

it("leaves a HUD alone that was chosen since", async () => {
  await run(() => page.home.hud.onUse("budhud"));
  hud = record("flawhud");
  refreshKey = 2;
  await render("home");
  await pressUndo();
  expect(toast()).toContain("It was changed again since");
  expect(api.installHudBackup).not.toHaveBeenCalled();
  expect(undo()).toBeNull();
});

it("says that a HUD from Mods can't be taken back, and lets go of the HUD steps before it", async () => {
  await run(() => page.home.hud.onUse("budhud"));
  await render("mods");
  api.getReplacedHud.mockRejectedValueOnce(new BridgeError("unknown", "ReplacedHudUnknown"));
  expect(await run(() => page.mods.onInstallGameBananaHud({ id: 7 }, 1))).toBe(true);
  expect(toast()).toContain("Undo can't bring back the HUD you had");
  expect(undo()).toBeNull();
  expect(hud?.id).toBe("gb-hud");
});

it("adds no step to another profile", async () => {
  let install!: () => void;
  api.installHud.mockImplementation(
    (id) => new Promise((resolve) => (install = () => resolve(put(record(id))))),
  );
  await act(async () => void page.home.hud.onUse("budhud"));
  expect(undo()).toBe("Undo HUD");
  profileId = "B";
  refreshKey = 2;
  await render("home");
  await act(async () => install());
  expect(undo()).toBeNull();
});

it("tells which HUD is being saved, also when it is taken back", async () => {
  let go!: () => void;
  const slow = (next: HudRecord | null) => () =>
    new Promise<ReturnType<typeof detail>>((resolve) => (go = () => resolve(put(next))));
  api.installHud.mockImplementation(slow(record("budhud")));
  await act(async () => void page.home.hud.onUse("budhud"));
  expect(page.home.hud.saving).toEqual({ kind: "hud", id: "budhud" });
  // Leaving the page and coming back doesn't lose it.
  await render("mods");
  await render("home");
  expect(page.home.hud.saving).toEqual({ kind: "hud", id: "budhud" });
  await act(async () => go());
  expect(page.home.hud.saving).toBeNull();

  const old = hud;
  api.installHudBackup.mockImplementation(slow(record("rayshud")));
  await pressUndo();
  expect(page.home.hud.saving).toEqual({ kind: "copy", id: "library/0/rayshud" });
  await act(async () => go());
  expect(page.home.hud.saving).toBeNull();
  expect(hud).not.toBe(old);
});

it("makes a click that fell into a reload of the settings once that is done", async () => {
  await render("home");
  const surface = byId("settings-surface-home") as HTMLElement;
  const target = document.createElement("button");
  const clicked = vi.fn();
  target.textContent = "Use this HUD";
  target.addEventListener("click", clicked);
  surface.append(target);
  document.elementFromPoint = () => (surface.hasAttribute("inert") ? null : target);
  let read!: () => void;
  api.getActiveProfileDetail.mockImplementationOnce(
    () => new Promise((resolve) => (read = () => resolve(detail()))),
  );
  refreshKey = 2;
  await render("home");
  expect(surface.hasAttribute("inert")).toBe(true);
  for (const type of ["pointerdown", "click"])
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }));
    });
  expect(clicked).not.toHaveBeenCalled();
  await act(async () => read());
  expect(surface.hasAttribute("inert")).toBe(false);
  expect(clicked).toHaveBeenCalledOnce();
});
