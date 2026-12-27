// @vitest-environment jsdom
import { act, type ComponentProps, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import type { Api } from "./lib/api";
import type { ModImportReview, ModRecord } from "./lib/bridge";
import { PREVIEW_GAMEBANANA_RECORDS, PREVIEW_MODS_STATUS } from "./lib/mods-ui";
import type { SceneModChange } from "./lib/scene-ui";
import type { SettingsTab } from "./lib/settings-ui";
import { SettingsHost } from "./SettingsHost";
import { modSteps } from "./scene/modSteps";
import { UndoContext } from "./scene/useSceneUndo";

type Home = ComponentProps<typeof import("./scene/ScenePane").default>;
const page = vi.hoisted(
  () =>
    ({}) as {
      home: Home;
      set: ReturnType<typeof modSteps>["set"];
      install: (off: SceneModChange[]) => Promise<unknown>;
    },
);

// Home is reduced to what it is given; the queue, Mods and Undo are the real ones.
vi.mock("./scene/ScenePane", () => ({
  default: (props: Home) => {
    page.home = props;
    const mods = modSteps(useContext(UndoContext), {
      records: () => page.home.detail.mods ?? [],
      onSetMods: props.onSetMods,
    });
    page.set = mods.set;
    page.install = (off) =>
      props.onInstall(700_000, 7, {
        replaces: async () => off,
        onInstalled: (packs, turnedOff) => mods.installed("Fresh", packs, turnedOff),
      });
    return (
      <button
        type="button"
        data-testid="home-remove"
        onClick={() => void props.onRemoveMod("hat")}
      />
    );
  },
}));

const listing = PREVIEW_GAMEBANANA_RECORDS.find((mod) => mod.id === 700_000);
if (!listing) throw new Error("Missing GameBanana test fixture");

const record = (id: string, name: string, more: Partial<ModRecord> = {}): ModRecord => ({
  id,
  name,
  source: { kind: "local" },
  pack: `${id}.vpk`,
  files: 1,
  bytes: 20,
  installedAt: "2026-01-01T00:00:00Z",
  ...more,
});
const reviewOf = (...ids: string[]): ModImportReview => ({
  token: "one",
  readmes: [],
  choices: ids.map((id) => ({
    id,
    name: id,
    path: `${id}.vpk`,
    files: 1,
    bytes: 20,
    contentRoots: [],
    disabledReason: null,
    soundSlots: [],
  })),
});

let mods: ModRecord[];
let brings: ModRecord[];
let api: ReturnType<typeof makeApi>;
let root: Root;
let box: HTMLDivElement;
const detail = () => ({
  id: "A",
  layer: "vanilla",
  files: [],
  launchOptions: "",
  hud: null,
  mods,
});
function makeApi() {
  return {
    getActiveProfileDetail: vi.fn(async () => detail()),
    getFilesContext: vi.fn(async () => ({ profileId: "A", root: "fixture", layer: "vanilla" })),
    getComfigState: vi.fn(async () => null),
    getPreloaderStatus: vi.fn(async () => ({
      ...PREVIEW_MODS_STATUS,
      status: { ...PREVIEW_MODS_STATUS.status, untrackedModified: [], profileParticleMods: [] },
    })),
    getDefaultMods: vi.fn(async () => ({
      cached: false,
      catalog: { addons: [], particleMods: [] },
    })),
    getProfileLibrary: vi.fn(async () => ({
      profiles: [{ id: "B", name: "Second" }],
      activeProfileId: "A",
    })),
    checkModUpdates: vi.fn(async () => []),
    getStockCrosshairSprites: vi.fn(async () => null),
    getGameResolution: vi.fn(async () => null),
    getHudState: vi.fn(async () => ({ installed: null, live: null })),
    getReplacedHud: vi.fn(async () => ({ kind: "stock" })),
    gameBananaModCategories: vi.fn(async () => []),
    searchGameBananaMods: vi.fn(async () => ({
      records: [listing],
      total: { kind: "exact", value: 1 },
      perPage: 20,
      complete: true,
      ordering: "server",
      filters: {
        query: "global",
        category: "global",
        contentRating: "global",
        installability: "global",
      },
      cache: { source: "network", freshForMs: 600_000 },
    })),
    gameBananaDownloadVariants: vi.fn(async () => [
      { id: 7, fileName: "a.zip", description: "", sizeBytes: 1, addedAt: 1, supported: true },
    ]),
    prepareImportModArchive: vi.fn(async () => reviewOf("0:0")),
    prepareGameBananaMod: vi.fn(async () => reviewOf("0:0")),
    cancelModImport: vi.fn(async () => {}),
    confirmModImport: vi.fn(async () => {
      mods = [...mods, ...brings];
      return detail();
    }),
    confirmModImportAsHud: vi.fn(async () => detail()),
    copyModToProfile: vi.fn(async () => detail()),
    setModEnabled: vi.fn(async (id: string, enabled: boolean) => {
      mods = mods.map((mod) =>
        mod.id === id ? { ...mod, inactivePack: enabled ? undefined : mod.pack } : mod,
      );
      return detail();
    }),
    removeMod: vi.fn(async (id: string) => {
      mods = mods.filter((mod) => mod.id !== id);
      return detail();
    }),
  };
}

async function render(tab: SettingsTab = "mods") {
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
            refreshKey={1}
            bindSyncRequest={null}
            onBindSyncHandled={() => {}}
            onBusyChange={() => {}}
            onError={() => {}}
          />
        </AppStatusProvider>
      </ToastProvider>,
    );
  });
}
function named(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
  if (!found) throw new Error(`Missing ${label}: ${document.body.textContent}`);
  return found;
}
const click = (target: HTMLElement) => act(async () => target.click());
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const pressId = async (id: string) => {
  const target = byId(id);
  if (!target) throw new Error(`Missing ${id}`);
  await click(target);
};
const undo = () => byId("scene-undo")?.textContent ?? null;
const packs = () => click(named("Custom packs (2)"));
const toggle = (name: string) => click(named(`Enable ${name}`));
const importMod = async () => {
  await pressId("mods-import");
  await pressId("mods-import-archive");
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  mods = [record("hat", "Hat"), record("trail", "Trail", { inactivePack: "trail.vpk" })];
  brings = [record("new", "New pack")];
  api = makeApi();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

it("takes back packs turned on and off, newest first", async () => {
  await render();
  await packs();
  await toggle("Hat");
  await toggle("Trail");
  expect(api.setModEnabled.mock.calls).toEqual([
    ["hat", false],
    ["trail", true],
  ]);
  expect(undo()).toBe("Undo Trail");
  await pressId("scene-undo");
  expect(api.setModEnabled).toHaveBeenLastCalledWith("trail", false);
  expect(undo()).toBe("Undo Hat");
  await pressId("scene-undo");
  expect(api.setModEnabled).toHaveBeenLastCalledWith("hat", true);
  expect(undo()).toBeNull();
});

it("adds no step for a change that failed", async () => {
  api.setModEnabled.mockRejectedValueOnce(new Error("Disk full."));
  await render();
  await packs();
  await toggle("Hat");
  expect(byId("toast")?.textContent).toContain("Disk full");
  expect(undo()).toBeNull();
});

it("removes what was installed from Browse, by the name it has there", async () => {
  await render();
  await pressId("mods-gb-install-700000");
  expect(undo()).toBe(`Undo ${listing.name}`);
  await pressId("scene-undo");
  expect(api.removeMod.mock.calls).toEqual([["new"]]);
  expect(mods.map(({ id }) => id)).toEqual(["hat", "trail"]);
  expect(undo()).toBeNull();
});

it("takes back every pack of one import, and goes on where it failed", async () => {
  brings = [record("one", "One"), record("two", "Two")];
  await render();
  await importMod();
  expect(undo()).toBe("Undo 2 mods");
  api.removeMod.mockImplementationOnce(async () => {
    mods = mods.filter(({ id }) => id !== "one");
    return detail();
  });
  api.removeMod.mockRejectedValueOnce(new Error("Disk full."));
  await pressId("scene-undo");
  expect(undo()).toBe("Undo 2 mods");
  await pressId("scene-undo");
  expect(api.removeMod).toHaveBeenLastCalledWith("two");
  expect(mods.map(({ id }) => id)).toEqual(["hat", "trail"]);
  expect(undo()).toBeNull();
});

it("names the step of an imported pack after it", async () => {
  await render();
  await importMod();
  expect(undo()).toBe("Undo New pack");
});

it("adds no step for removing, which says how the pack comes back", async () => {
  await render();
  await packs();
  await click(named("Remove Hat"));
  expect(byId("mods-remove-confirm")?.textContent).toContain(
    "Keep the original file if you want to import it again.",
  );
  await pressId("mods-remove-confirm-yes");
  expect(api.removeMod).toHaveBeenCalledWith("hat");
  expect(undo()).toBeNull();
});

it("adds no step for a pack that is added to another profile", async () => {
  await render();
  await packs();
  await click(named("Add Hat to another profile"));
  await click(named("Add to Second"));
  expect(api.copyModToProfile).toHaveBeenCalledWith("hat", "B");
  expect(undo()).toBeNull();
});

it("tells that a pack turned off on Mods was removed on Home, and takes back what is older", async () => {
  await render();
  await packs();
  await toggle("Trail");
  await toggle("Hat");
  await render("home");
  await pressId("home-remove");
  expect(mods.map(({ id }) => id)).toEqual(["trail"]);
  await pressId("scene-undo");
  expect(api.setModEnabled).toHaveBeenCalledTimes(2);
  expect(byId("toast")?.textContent).toContain("Could not undo Hat");
  expect(byId("toast")?.textContent).toContain("It was removed since");
  await pressId("scene-undo");
  expect(api.setModEnabled).toHaveBeenLastCalledWith("trail", false);
  expect(undo()).toBeNull();
});

it("adds no mod step for an import that became the HUD", async () => {
  const review = reviewOf("0:0", "0:1");
  review.choices[0].hud = "folder";
  api.prepareImportModArchive.mockResolvedValueOnce(review);
  await render();
  await importMod();
  await click(named("Install as HUD"));
  expect(api.confirmModImportAsHud).toHaveBeenCalledWith("one", "0:0");
  // The HUD's own step is the only one.
  expect(undo()).toBe("Undo HUD");
});

it("installs a mod and turns off the one it replaces as one step", async () => {
  await render("home");
  await act(async () => void (await page.install([{ id: "hat", enabled: false }])));
  expect(mods.map(({ id, inactivePack }) => [id, !inactivePack])).toEqual([
    ["hat", false],
    ["trail", false],
    ["new", true],
  ]);
  expect(undo()).toBe("Undo Fresh");
  await pressId("scene-undo");
  expect(mods.map(({ id, inactivePack }) => [id, !inactivePack])).toEqual([
    ["hat", true],
    ["trail", false],
  ]);
  expect(undo()).toBeNull();
});

it("tells that the replaced mod stayed on, and keeps the step of the new one", async () => {
  await render("home");
  api.setModEnabled.mockRejectedValueOnce(new Error("Disk full."));
  await act(async () => void (await page.install([{ id: "hat", enabled: false }])));
  expect(byId("toast")?.textContent).toContain("Could not turn off the mod it replaces");
  expect(undo()).toBe("Undo Fresh");
  api.setModEnabled.mockClear();
  await pressId("scene-undo");
  expect(mods.map(({ id }) => id)).toEqual(["hat", "trail"]);
  expect(api.setModEnabled).not.toHaveBeenCalled();
});

it("turns nothing off for a download that becomes the HUD", async () => {
  const review = reviewOf("0:0", "0:1");
  review.choices[0].hud = "folder";
  api.prepareGameBananaMod.mockResolvedValueOnce(review);
  await render("home");
  let result: unknown;
  await act(async () => {
    void page.install([{ id: "hat", enabled: false }]).then((answer) => (result = answer));
  });
  await click(named("Install as HUD"));
  expect(result).toBe("superseded");
  expect(api.setModEnabled).not.toHaveBeenCalled();
});

it("keeps the step for the mods that changed when a switch of several fails halfway", async () => {
  await render("home");
  const work = api.setModEnabled.getMockImplementation();
  api.setModEnabled.mockImplementation(async (id, enabled) => {
    if (id === "trail") throw new Error("Disk full.");
    return work?.(id, enabled) as never;
  });
  await act(
    async () =>
      void (await page.set(
        [
          { id: "hat", enabled: false },
          { id: "trail", enabled: true },
        ],
        "Hat",
      )),
  );
  expect(undo()).toBe("Undo Hat");
  await pressId("scene-undo");
  expect(api.setModEnabled).toHaveBeenLastCalledWith("hat", true);
  expect(mods[0].inactivePack).toBeUndefined();
  expect(undo()).toBeNull();
});

it("reads the status of Casual setup again only while Mods is open", async () => {
  await render();
  await render("home");
  api.getPreloaderStatus.mockClear();
  await act(async () => void (await page.set([{ id: "hat", enabled: false }], "Hat")));
  expect(api.getPreloaderStatus).not.toHaveBeenCalled();
  await render();
  api.getPreloaderStatus.mockClear();
  await pressId("scene-undo");
  expect(api.getPreloaderStatus).toHaveBeenCalledOnce();
});
