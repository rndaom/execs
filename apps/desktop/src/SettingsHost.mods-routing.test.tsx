// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import type { Api } from "./lib/api";
import { BridgeError, type GameBananaPage, type ModImportReview } from "./lib/bridge";
import {
  DIRECT_BURNING_OVERLAY_ID,
  DIRECT_DEVELOPER_TEXTURES_ID,
  DIRECT_FLAT_TEXTURES_ID,
  DIRECT_SENTRY_OVERLAY_ID,
  PREVIEW_GAMEBANANA_RECORDS,
  PREVIEW_MODS_CATALOG,
  PREVIEW_MODS_STATUS,
} from "./lib/mods-ui";
import { SettingsHost } from "./SettingsHost";

// Real settings queue, Mods pane, import dialog, cards, and toast. Only IPC is
// substituted, so handled native errors cannot accidentally become success UI.
const hudMessage =
  "This VPK contains a HUD. No files were installed. Extract the HUD and import its folder in HUD.";
const record = PREVIEW_GAMEBANANA_RECORDS.find((mod) => mod.id === 700_000);
if (!record) throw new Error("Missing GameBanana test fixture");
const page: GameBananaPage = {
  records: [record],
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
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

let profileId: string;
let refreshKey: number;
let api: ReturnType<typeof makeApi>;
let root: Root;
let box: HTMLDivElement;
const onNavigate = vi.fn();
const onHudReviewRequired = vi.fn();
const onError = vi.fn();
const onBusyChange = vi.fn();
const onBindSyncHandled = vi.fn();
function makeApi() {
  return {
    getActiveProfileDetail: vi.fn(async () => ({
      id: profileId,
      layer: "vanilla",
      files: [],
      launchOptions: "",
      hud: null,
      mods: [],
    })),
    getFilesContext: vi.fn(async () => ({ profileId, root: "fixture", layer: "vanilla" })),
    getComfigState: vi.fn(async () => null),
    getPreloaderStatus: vi.fn(async () => ({
      ...PREVIEW_MODS_STATUS,
      modsCached: false,
      status: { ...PREVIEW_MODS_STATUS.status, untrackedModified: [] },
    })),
    getDefaultMods: vi.fn(async () => ({
      cached: false,
      catalog: {
        addons: PREVIEW_MODS_CATALOG.addons.filter(
          (addon) =>
            addon.id === DIRECT_FLAT_TEXTURES_ID ||
            addon.id === DIRECT_DEVELOPER_TEXTURES_ID ||
            addon.id === DIRECT_BURNING_OVERLAY_ID ||
            addon.id === DIRECT_SENTRY_OVERLAY_ID,
        ),
        particleMods: [],
      },
    })),
    gameBananaModCategories: vi.fn(async () => []),
    searchGameBananaMods: vi.fn(async () => page),
    gameBananaDownloadVariants: vi.fn(async () => [
      {
        id: 7_000_001,
        fileName: "preview.zip",
        description: "Main version",
        sizeBytes: 1000,
        addedAt: 100,
        supported: true,
      },
    ]),
    prepareImportModArchive: vi.fn(async (): Promise<ModImportReview | null> => null),
    prepareImportModFolder: vi.fn(async (): Promise<ModImportReview | null> => null),
    prepareGameBananaMod: vi.fn(async (): Promise<ModImportReview | null> => null),
    cancelModImport: vi.fn(async () => {}),
    confirmModImport: vi.fn(async () => ({ id: profileId })),
  };
}
const singlePack: ModImportReview = {
  token: "one",
  readmes: [],
  choices: [
    {
      id: "0:0",
      name: "Pack",
      path: "pack.vpk",
      files: 1,
      bytes: 20,
      contentRoots: [],
      disabledReason: null,
      soundSlots: [],
    },
  ],
};
async function render() {
  await act(async () => {
    root.render(
      <ToastProvider>
        <AppStatusProvider value={{ error: null, setError: onError, busy: false, running: false }}>
          <SettingsHost
            api={api as unknown as Api}
            tab="mods"
            running={false}
            externalBusy={false}
            refreshKey={refreshKey}
            bindSyncRequest={null}
            onBindSyncHandled={onBindSyncHandled}
            onBusyChange={onBusyChange}
            onError={onError}
            onNavigate={onNavigate}
            onHudReviewRequired={onHudReviewRequired}
          />
        </AppStatusProvider>
      </ToastProvider>,
    );
  });
}
function element(id: string): HTMLElement {
  const found = box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!found) throw new Error(`Missing ${id}: ${box.textContent}`);
  return found;
}
function button(label: string): HTMLButtonElement {
  const found = [...box.querySelectorAll("button")].find((item) => item.textContent === label);
  if (!found) throw new Error(`Missing button ${label}: ${box.textContent}`);
  return found;
}
async function click(id: string) {
  await act(async () => element(id).click());
}
async function chooseGameBananaFile() {
  await click("mods-gb-install-700000");
}
async function importMod(kind: "archive" | "folder") {
  await click("mods-import");
  await click(`mods-import-${kind}`);
}
function expectOnlyHudRecovery() {
  expect(element("mods-hud-import-required").textContent).toContain(hudMessage);
  expect(box.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(box.querySelector('[data-testid="toast"]')).toBeNull();
  expect(box.textContent).not.toContain("Mod imported");
  expect(box.textContent).not.toContain("Mod installed");
  expect(onError.mock.calls.filter(([message]) => message !== null)).toEqual([]);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  window.localStorage.clear();
  profileId = "A";
  refreshKey = 1;
  api = makeApi();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Mods HUD recovery through the real settings host", () => {
  it("shows only direct author choices with the uncached saved particle still removable", async () => {
    await render();
    expect(api.getDefaultMods).toHaveBeenCalledOnce();
    expect(element("mods-addon-flat-textures-v1")).toBeTruthy();
    expect(element("mods-addon-developer-textures-overhaul-v2")).toBeTruthy();
    expect(element("mods-addon-no-burning-overlay")).toBeTruthy();
    expect(element("mods-addon-no-sentry-shield-overlay")).toBeTruthy();
    expect(element("mods-particle-square-series")).toBeTruthy();
    expect(box.querySelector('[data-testid="mods-download"]')).toBeNull();
    expect(box.textContent).toContain("Once off, it can't be turned on again");
  });

  it.each(["archive", "folder"] as const)(
    "routes a rejected %s import to one actionable HUD review without success feedback",
    async (kind) => {
      api[
        kind === "archive" ? "prepareImportModArchive" : "prepareImportModFolder"
      ].mockRejectedValueOnce(new BridgeError(hudMessage, "HudImportRequired"));
      await render();
      await importMod(kind);
      expectOnlyHudRecovery();
      await act(async () => button("Review in HUD").click());
      expect(onNavigate).toHaveBeenCalledExactlyOnceWith("hud");
      expect(onHudReviewRequired).not.toHaveBeenCalled();
      expect(api.prepareImportModArchive).toHaveBeenCalledTimes(kind === "archive" ? 1 : 0);
      expect(api.prepareImportModFolder).toHaveBeenCalledTimes(kind === "folder" ? 1 : 0);
    },
  );

  it("keeps a GameBanana HUD redirect actionable without a misleading retry alert", async () => {
    vi.useFakeTimers();
    const install = deferred<Awaited<ReturnType<typeof api.prepareGameBananaMod>>>();
    api.prepareGameBananaMod.mockReturnValueOnce(install.promise);
    await render();
    await chooseGameBananaFile();
    expect(element("mods-gb-install-700000").textContent).toBe("Installing…");
    await act(async () => vi.advanceTimersByTimeAsync(450));
    // Only the install itself is a save.
    expect(box.querySelector('[data-testid="toast"]')).toBeNull();
    await act(async () => install.reject(new BridgeError(hudMessage, "HudImportRequired")));
    expectOnlyHudRecovery();
    expect(box.textContent).not.toContain("Retry this mod");
    expect(box.textContent).not.toContain("Preview mod 01 installed.");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(box.querySelector('[data-testid="toast"]')).toBeNull();
  });

  it.each(["archive", "folder", "gamebanana"] as const)(
    "clears a previous HUD import warning when a new %s attempt starts",
    async (kind) => {
      api.prepareImportModArchive.mockRejectedValueOnce(
        new BridgeError(hudMessage, "HudImportRequired"),
      );
      await render();
      await importMod("archive");
      expectOnlyHudRecovery();
      const next = deferred<Awaited<ReturnType<typeof api.prepareImportModArchive>>>();
      if (kind === "gamebanana") {
        api.prepareGameBananaMod.mockReturnValueOnce(next.promise);
        await chooseGameBananaFile();
      } else {
        api[
          kind === "archive" ? "prepareImportModArchive" : "prepareImportModFolder"
        ].mockReturnValueOnce(next.promise);
        await importMod(kind);
      }
      expect(box.querySelector('[data-testid="mods-hud-import-required"]')).toBeNull();
      await act(async () => next.resolve(null));
    },
  );

  it("clears HUD import recovery when the active profile identity changes", async () => {
    api.prepareImportModArchive.mockRejectedValueOnce(
      new BridgeError(hudMessage, "HudImportRequired"),
    );
    await render();
    await importMod("archive");
    expectOnlyHudRecovery();
    profileId = "B";
    refreshKey += 1;
    await render();
    expect(box.querySelector('[data-testid="mods-hud-import-required"]')).toBeNull();
    expect(box.querySelector('[data-testid="toast"]')).toBeNull();
  });

  it.each(["HudImportRequired", "HudReviewRequired", "HudLiveReviewRequired"])(
    "does not publish a late %s failure into another profile",
    async (code) => {
      const previous = deferred<Awaited<ReturnType<typeof api.prepareImportModArchive>>>();
      api.prepareImportModArchive.mockReturnValueOnce(previous.promise);
      await render();
      await importMod("archive");
      profileId = "B";
      refreshKey += 1;
      await render();
      await act(async () => previous.reject(new BridgeError(hudMessage, code)));
      expect(box.querySelector('[data-testid="mods-hud-import-required"]')).toBeNull();
      expect(box.querySelector('[data-testid="toast"]')).toBeNull();
      expect(onHudReviewRequired).not.toHaveBeenCalled();
    },
  );

  it.each(["HudReviewRequired", "HudLiveReviewRequired"])(
    "routes %s to the profile ownership review once without a second failure surface",
    async (code) => {
      api.prepareImportModArchive.mockRejectedValueOnce(
        new BridgeError("Review this profile's HUDs.", code),
      );
      await render();
      await importMod("archive");
      expect(onHudReviewRequired).toHaveBeenCalledExactlyOnceWith("A");
      expect(onNavigate).not.toHaveBeenCalled();
      expect(box.querySelector('[data-testid="mods-hud-import-required"]')).toBeNull();
      expect(box.querySelector('[data-testid="toast"]')).toBeNull();
      expect(box.querySelector('[role="alert"]')).toBeNull();
    },
  );

  it("does not leave a failed GameBanana card behind after a profile changes", async () => {
    const previous = deferred<Awaited<ReturnType<typeof api.prepareGameBananaMod>>>();
    api.prepareGameBananaMod.mockReturnValueOnce(previous.promise);
    await render();
    await chooseGameBananaFile();
    profileId = "B";
    refreshKey += 1;
    await render();
    await act(async () => previous.reject(new BridgeError(hudMessage, "HudImportRequired")));
    expect(box.querySelector('[data-testid="mods-hud-import-required"]')).toBeNull();
    expect(box.querySelector('[data-testid="toast"]')).toBeNull();
    expect(box.querySelector('[role="alert"]')).toBeNull();
    expect(box.textContent).not.toContain("Review HUDs before installing");
    expect(element("mods-gb-install-700000").getAttribute("aria-label")).toBe(
      "Install Preview mod 01",
    );
  });

  it("holds nothing else back while a mod downloads", async () => {
    const download = deferred<Awaited<ReturnType<typeof api.prepareGameBananaMod>>>();
    api.prepareGameBananaMod.mockReturnValueOnce(download.promise);
    await render();
    onBusyChange.mockClear();
    await chooseGameBananaFile();
    expect(onBusyChange).not.toHaveBeenCalledWith(true);
    await act(async () => download.resolve(singlePack));
    expect(api.confirmModImport).toHaveBeenCalledWith(singlePack.token, ["0:0"]);
  });

  it("says nothing about a cancelled download", async () => {
    api.prepareGameBananaMod.mockRejectedValueOnce(
      new BridgeError("The download was cancelled.", "DownloadCancelled"),
    );
    await render();
    await chooseGameBananaFile();
    expect(box.querySelector('[role="alert"]')).toBeNull();
    expect(element("mods-gb-install-700000").textContent).toBe("Install");
  });

  it("installs a kept download from its card", async () => {
    api.prepareGameBananaMod.mockResolvedValueOnce(singlePack);
    api.confirmModImport.mockRejectedValueOnce(new BridgeError("Close TF2.", "DownloadKept"));
    await render();
    await chooseGameBananaFile();
    expect(element("mods-gb-card-700000").textContent).toContain("Close TF2.");
    expect(element("mods-gb-install-700000").textContent).toBe("Install");
    api.prepareGameBananaMod.mockResolvedValueOnce(singlePack);
    await click("mods-gb-install-700000");
    expect(api.confirmModImport).toHaveBeenCalledTimes(2);
    expect(box.querySelector('[data-testid="mods-gb-install-selected"]')).toBeNull();
  });

  it("keeps a cancelled GameBanana review quiet", async () => {
    api.prepareGameBananaMod.mockResolvedValueOnce(null);
    await render();
    await chooseGameBananaFile();
    expect(box.textContent).not.toContain("Retry this mod");
    expect(box.textContent).not.toContain("Preview mod 01 installed.");
    expect(box.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps an ordinary failed import on the existing error toast", async () => {
    api.prepareImportModArchive.mockRejectedValueOnce(
      new BridgeError("Archive could not be read.", "Io"),
    );
    await render();
    await importMod("archive");
    expect(element("toast").getAttribute("data-kind")).toBe("error");
    expect(element("toast").textContent).toContain("Archive could not be read");
    expect(box.querySelector('[data-testid="mods-hud-import-required"]')).toBeNull();
    expect(onHudReviewRequired).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();
  });
});
