// @vitest-environment jsdom
// biome-ignore-all lint/suspicious/noExplicitAny: Pane stubs expose real host callbacks and controlled IPC cancellation.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import { SettingsHost } from "./SettingsHost";

const capture = vi.hoisted(() => ({ panes: {} as Record<string, any> }));
vi.mock("./scene/ScenePane", () => ({
  default: (p: any) => {
    Object.assign(capture.panes, p.panes);
    return null;
  },
}));
vi.mock("./ModsPane", () => ({
  ModsPane: (p: any) => {
    capture.panes.mods = p;
    return null;
  },
}));
let root: Root;
let box: HTMLElement;
let api: any;
let props: any;
const detail = { id: "A", layer: "vanilla", files: [], launchOptions: "" };
const cases = [
  ["hud", "onImportArchive", "importHudArchive", "HUD imported"],
  ["hud", "onImportFolder", "importHudFolder", "HUD imported"],
  ["mods", "onImportArchive", "prepareImportModArchive", "Mod imported"],
  ["mods", "onImportFolder", "prepareImportModFolder", "Mod imported"],
  ["viewmodels", "onImport", "importViewmodels", "VPK imported"],
  ["comfig", "onImportCustom", "importComfigCustom", "comfig-custom folder imported"],
] as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  capture.panes = {};
  api = {
    getFilesContext: vi.fn(async () => ({
      profileId: detail.id,
      root: "fixture",
      layer: detail.layer,
    })),
    getActiveProfileDetail: vi.fn(async () => detail),
    getComfigState: vi.fn(async () => null),
    getHudCatalog: vi.fn(async () => ({ entries: [], warning: null })),
    getHudStats: vi.fn(async () => ({ stats: {}, warning: null })),
    getHudState: vi.fn(async () => ({ profileId: "A", installed: null, schemaSupported: false })),
    getHudSchema: vi.fn(async () => null),
    getReplacedHud: vi.fn(async () => ({ kind: "stock" })),
    getPreloaderStatus: vi.fn(async () => ({
      status: { gameinfoFound: true, untrackedModified: [], patchedFiles: [], addons: [] },
    })),
    getStockCrosshairSprites: vi.fn(async () => ({})),
    getCrosshairContentSources: vi.fn(async () => ({ hits: {}, incomplete: [] })),
    getCrosshairSourceStatus: vi.fn(async () => ({ state: "none" })),
    getGameResolution: vi.fn(async () => null),
    ...Object.fromEntries(cases.map(([, , command]) => [command, vi.fn(async () => detail)])),
    cancelModImport: vi.fn(async () => {}),
    confirmModImport: vi.fn(async () => detail),
  };
  props = {
    api,
    running: false,
    externalBusy: false,
    refreshKey: 1,
    bindSyncRequest: null,
    bindSyncChanges: {},
    onBindSyncHandled: vi.fn(),
    onBusyChange: vi.fn(),
    onError: vi.fn(),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("picker cancellation through SettingsHost and ToastProvider", () => {
  it.each(cases)(
    "balances %s %s after cancel, failure and successful retry",
    async (tab, callback, command, message) => {
      await act(async () =>
        root.render(
          <ToastProvider>
            <AppStatusProvider
              value={{ running: false, busy: false, error: null, setError: props.onError }}
            >
              <SettingsHost {...props} tab={tab} />
            </AppStatusProvider>
          </ToastProvider>,
        ),
      );
      let cancel!: (result: null) => void;
      api[command].mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            cancel = resolve;
          }),
      );
      let result!: Promise<boolean>;
      await act(async () => {
        result = capture.panes[tab][callback](false);
      });
      expect(props.onBusyChange).toHaveBeenLastCalledWith(true);
      const reads = api.getComfigState.mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(box.querySelector('[data-testid="toast"]')).toBeNull();
      await act(async () => {
        cancel(null);
        expect(await result).toBe(false);
      });
      expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
      expect(api.getComfigState).toHaveBeenCalledTimes(reads);
      expect(box.querySelector('[data-testid="toast"]')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(box.querySelector('[data-testid="toast"]')).toBeNull();

      api[command].mockRejectedValueOnce(new Error("injected import failure"));
      await act(async () => expect(capture.panes[tab][callback](false)).resolves.toBe(false));
      expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
      expect(box.querySelector('[data-testid="toast"]')?.textContent).toContain(
        "injected import failure",
      );
      api[command].mockResolvedValueOnce(null);
      await act(async () => expect(capture.panes[tab][callback](false)).resolves.toBe(false));
      expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
      expect(box.querySelector('[data-testid="toast"]')?.textContent).toContain(
        "injected import failure",
      );
      if (tab === "mods") {
        api[command].mockResolvedValueOnce({
          token: "review",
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
            },
            {
              id: "0:1",
              name: "Pack part 2",
              path: "pack.7z.002",
              files: 1,
              bytes: 20,
              contentRoots: [],
              disabledReason: "Split archive volumes cannot be installed.",
            },
          ],
        });
        await act(async () => {
          result = capture.panes[tab][callback](false);
        });
        expect(api.confirmModImport).not.toHaveBeenCalled();
        // The chooser is open outside the settings queue: nothing reads as saving.
        expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
        await act(async () => {
          [...box.querySelectorAll("button")]
            .find((button) => button.textContent === "Install selected")
            ?.click();
        });
        await expect(result).resolves.toBe(true);
        expect(api.confirmModImport).toHaveBeenCalledExactlyOnceWith("review", ["0:0"]);
      } else {
        await act(async () => expect(capture.panes[tab][callback](false)).resolves.toBeTruthy());
      }
      expect(props.onBusyChange).toHaveBeenLastCalledWith(false);
      expect(box.querySelector('[data-testid="toast"]')?.textContent).toBe(message);
      expect(api[command]).toHaveBeenCalledTimes(4);
    },
  );
});

it("installs a single choice after the picker's closing re-read the profile", async () => {
  const app = (externalBusy: boolean) => (
    <ToastProvider>
      <AppStatusProvider
        value={{ running: false, busy: false, error: null, setError: props.onError }}
      >
        <SettingsHost {...props} externalBusy={externalBusy} tab="mods" />
      </AppStatusProvider>
    </ToastProvider>
  );
  await act(async () => root.render(app(false)));
  let pick!: (review: unknown) => void;
  api.prepareImportModArchive.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        pick = resolve;
      }),
  );
  let result!: Promise<boolean>;
  await act(async () => {
    result = capture.panes.mods.onImportArchive();
  });
  await act(async () => root.render(app(true)));
  await act(async () =>
    pick({
      token: "review",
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
        },
      ],
    }),
  );
  expect(api.confirmModImport).not.toHaveBeenCalled();
  await act(async () => root.render(app(false)));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  await expect(result).resolves.toBe(true);
  expect(api.confirmModImport).toHaveBeenCalledWith("review", ["0:0"]);
});
