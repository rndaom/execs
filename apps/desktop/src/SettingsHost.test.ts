// biome-ignore-all lint/suspicious/noExplicitAny: Fault-injection doubles deliberately expose incomplete IPC payloads and pane props.
// The host and hooks are real; child panes expose their props and IPC is fault-injected.
import { JSDOM } from "jsdom";
import { act, createElement as h, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutosaveActivity } from "./hooks/useAutosave";
import { SettingsHost } from "./SettingsHost";

const capture = vi.hoisted(() => ({
  panes: {} as Record<string, any>,
  status: null as any,
  writeFor: null as any,
  running: [] as boolean[],
  toast: {
    deferDraft: vi.fn(),
    resolveDraft: vi.fn(),
    startSave: vi.fn(),
    finishSave: vi.fn(),
    failSave: vi.fn(),
    cancelSave: vi.fn(),
    clearSource: vi.fn(),
    noteQuietSave: vi.fn(),
  },
}));
vi.mock("./components/ui/Toast", () => ({ useToast: () => capture.toast }));
vi.mock("./hooks/useAppStatus", () => ({
  useAppStatus: () => ({ error: null }),
  AppStatusProvider: ({ children, value }: any) => {
    capture.status = value;
    capture.running.push(value.running);
    return children;
  },
}));
vi.mock("./LaunchPane", () => ({
  LaunchPane: (p: any) => {
    capture.panes.launch = p;
    return null;
  },
}));
vi.mock("./scene/ScenePane", () => ({
  default: (p: any) => {
    Object.assign(capture.panes, p.panes);
    capture.panes.gameplay = {
      profileId: p.detail.id,
      managedText: p.managedText,
      effective: p.effective,
      cfgReady: p.cfgReady,
      onSave: (text: string) =>
        p.writeFor("gameplay")(() => p.writeCfg(text, "gameplay"), { quiet: true }),
    };
    capture.writeFor = p.writeFor;
    return h("div", { "data-testid": "scene-mock", "data-profile": p.detail.id });
  },
}));
vi.mock("./BindsPane", () => ({
  BindsPane: (p: any) => {
    capture.panes.binds = p;
    return null;
  },
}));
vi.mock("./FilesPane", () => ({ FilesPane: () => null }));
vi.mock("./ModsPane", () => ({ ModsPane: () => null }));
vi.mock("./SoundsPane", () => ({
  SoundsPane: (p: any) => {
    capture.panes.sounds = p;
    return null;
  },
}));
vi.mock("./InventoryPane", () => ({
  InventoryPane: (p: any) => {
    capture.panes.inventory = { ...p, activity: useContext(AutosaveActivity) };
    return null;
  },
}));

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});
let root: Root;
let container: HTMLElement;
const noop = () => {};
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
let api: any;
let props: any;
function requiredElement(selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}
async function render(p: any = {}) {
  Object.assign(props, p);
  await act(async () => root.render(h(SettingsHost, props)));
}
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  capture.panes = {};
  capture.status = null;
  capture.running = [];
  api = {
    getFilesContext: vi.fn(async () => {
      const d = await api.getActiveProfileDetail();
      return { profileId: d.id, root: "fixture", layer: d.layer };
    }),
    getPreloaderStatus: vi.fn(async () => ({
      status: { gameinfoFound: true, untrackedModified: [], patchedFiles: [], addons: [] },
    })),
    getActiveProfileDetail: vi.fn(async () => ({
      id: "A",
      layer: "vanilla",
      files: [],
      launchOptions: "-novid",
      crosshair: null,
    })),
    readProfileFile: vi.fn(async (path: string) => ({ path, text: "" })),
    getComfigState: vi.fn(async () => null),
    getProfileLaunchOptions: vi.fn(async () => "-novid"),
    getStockCrosshairSprites: vi.fn(async () => ({})),
    getCrosshairContentSources: vi.fn(async () => ({ hits: {}, incomplete: [] })),
    getCrosshairSourceStatus: vi.fn(async () => ({ state: "none" })),
    getGameResolution: vi.fn(async () => null),
    getHudCatalog: vi.fn(async () => ({ entries: [], warning: null })),
    getHudState: vi.fn(async () => ({ profileId: "A", installed: null, schemaSupported: false })),
    getHudStats: vi.fn(async () => ({ stats: {}, warning: null })),
    getHudSchema: vi.fn(async () => null),
    writeOwnedFile: vi.fn(async () => ({})),
    writeManagedCfg: vi.fn(async () => ({})),
    applyHitsoundsWithSettings: vi.fn(async () => ({})),
  };
  props = {
    api,
    tab: "gameplay",
    running: false,
    externalBusy: false,
    refreshKey: 1,
    bindSyncRequest: null,
    onBindSyncHandled: noop,
    onBusyChange: noop,
    onError: noop,
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("settings snapshot integrity", () => {
  it("deactivates inventory modal handlers when the retained pane is hidden", async () => {
    await render({ tab: "inventory" });
    expect(capture.panes.inventory.activity).toBe(true);
    await render({ tab: "gameplay" });
    expect(capture.panes.inventory.activity).toBe(false);
    await render({ tab: "inventory", visible: false });
    expect(capture.panes.inventory.activity).toBe(false);
    await render({ visible: true });
    expect(capture.panes.inventory.activity).toBe(true);
  });

  it("mounts Inventory in production builds", async () => {
    vi.stubEnv("DEV", false);
    try {
      await render({ tab: "inventory" });
      expect(capture.panes.inventory.active).toBe(true);
      expect(capture.panes.inventory.activity).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("binds a retained HUD options callback to its original HUD identity", async () => {
    api.getHudState.mockResolvedValue({
      profileId: "A",
      installed: { id: "rayshud", options: {} },
      schemaSupported: true,
    });
    api.getHudSchema.mockResolvedValue({ author: "A", sections: [] });
    await render({ tab: "hud" });
    const oldSave = capture.panes.hud.onApplyOptions;
    api.getHudState.mockResolvedValue({
      profileId: "A",
      installed: { id: "budhud", options: {} },
      schemaSupported: true,
    });
    await render({ refreshKey: 2 });
    api.applyHudOptions = vi.fn().mockRejectedValue(new Error("The installed HUD changed."));
    await act(async () => expect(oldSave(() => ({ option: "A" }))).resolves.toBe(false));
    expect(api.applyHudOptions).toHaveBeenCalledWith({ option: "A" }, "A", "rayshud");
  });

  it("reads the profile again after a write that failed, since part of it may be done", async () => {
    await render({ tab: "home" });
    const work = vi.fn(async () => {
      api.getActiveProfileDetail.mockResolvedValue({
        id: "A",
        layer: "vanilla",
        files: [{ path: "tf/cfg/execs_gameplay.cfg" }],
        launchOptions: "-novid",
      });
      api.readProfileFile.mockResolvedValue({
        path: "tf/cfg/execs_gameplay.cfg",
        text: "fov_desired 75\n",
      });
      throw new Error("disk full");
    });
    await act(async () => {
      await expect(capture.writeFor("gameplay")(work, { quiet: true })).resolves.toBe(false);
    });
    expect(capture.panes.gameplay.managedText).toBe("fov_desired 75\n");
  });

  it("retries stock decoding after leaving during the first request and ignores obsolete results", async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    api.getStockCrosshairSprites
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await render({ tab: "crosshair" });
    await render({ tab: "sounds" });
    await render({ tab: "crosshair" });
    const sprites = { crosshair3: { width: 1, height: 1, rgba: [255, 255, 255, 255] } };
    await act(async () => second.resolve(sprites));
    await act(async () => first.resolve({ obsolete: true }));
    expect(api.getStockCrosshairSprites).toHaveBeenCalledTimes(2);
    expect(capture.panes.crosshair.stockSprites).toEqual(sprites);
  });

  it("retries a failed stock decode on the next visit", async () => {
    api.getStockCrosshairSprites.mockRejectedValueOnce(new Error("decode failed"));
    await render({ tab: "crosshair" });
    await render({ tab: "sounds" });
    await render({ tab: "crosshair" });
    expect(api.getStockCrosshairSprites).toHaveBeenCalledTimes(2);
    expect(capture.panes.crosshair.stockSprites).toEqual({});
  });

  it("refreshes the saved crosshair source check on each visit", async () => {
    api.getCrosshairSourceStatus
      .mockResolvedValueOnce({ state: "unverified" })
      .mockResolvedValueOnce({ state: "current" });
    await render({ tab: "crosshair" });
    expect(capture.panes.crosshair.sourceStatus).toEqual({ state: "unverified" });
    await render({ tab: "sounds" });
    await render({ tab: "crosshair" });
    expect(api.getCrosshairSourceStatus).toHaveBeenCalledTimes(2);
    expect(capture.panes.crosshair.sourceStatus).toEqual({ state: "current" });
  });
  it("publishes the new profile identity only with its complete cfg seed", async () => {
    const path = "tf/cfg/execs_gameplay.cfg";
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "vanilla",
      files: [{ path }],
      launchOptions: "-novid",
    });
    api.readProfileFile.mockResolvedValue({ path, text: "fov_desired 75\n" });
    await render();
    const file = deferred<any>();
    api.getActiveProfileDetail.mockResolvedValue({
      id: "B",
      layer: "vanilla",
      files: [{ path }],
      launchOptions: "-novid",
    });
    api.readProfileFile.mockReturnValue(file.promise);
    await render({ refreshKey: 2 });
    expect(capture.panes.gameplay.profileId).toBe("A");
    expect(capture.panes.gameplay.managedText).toBe("fov_desired 75\n");
    await act(async () => file.resolve({ path, text: "fov_desired 90\n" }));
    expect(capture.panes.gameplay.profileId).toBe("B");
    expect(capture.panes.gameplay.managedText).toBe("fov_desired 90\n");
  });
  it("preserves newer launch typing through a save response and reload", async () => {
    const pending = deferred<any>();
    api.setProfileLaunchOptions = vi.fn(() => pending.promise);
    await render({ tab: "launch" });
    await act(async () => capture.panes.launch.onChange("-novid -nojoy"));
    let saving!: Promise<any>;
    await act(async () => {
      saving = capture.panes.launch.onSave();
    });
    await act(async () => capture.panes.launch.onChange("-novid -nojoy -console"));
    expect(capture.panes.launch.value).toContain("-console");
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "vanilla",
      files: [],
      launchOptions: "-novid -nojoy",
    });
    await act(async () => {
      pending.resolve({ launchOptions: "-novid -nojoy", steamWrite: "steam-running" });
      await saving;
    });
    expect(capture.panes.launch.value).toBe("-novid -nojoy -console");
    expect(capture.panes.launch.saved).toBe("-novid -nojoy");
  });

  it.each(["Io", "FileTooLarge", "InvalidPath", "NotFound"])(
    "retains the last complete snapshot after %s and blocks saves until recovery",
    async (code) => {
      const path = "tf/cfg/execs_gameplay.cfg";
      api.getActiveProfileDetail.mockResolvedValue({
        id: "A",
        layer: "vanilla",
        files: [{ path }],
        launchOptions: "-novid",
      });
      api.readProfileFile.mockResolvedValue({ path, text: "fov_desired 75\n" });
      await render();
      api.readProfileFile.mockRejectedValue({ code, message: "unreadable" });
      await render({ refreshKey: 2, bindSyncRequest: 1 });
      expect(capture.panes.gameplay.managedText).toBe("fov_desired 75\n");
      expect(container.textContent).toContain(path);
      await act(async () =>
        expect(capture.panes.gameplay.onSave("fov_desired 90\n")).resolves.toBe(false),
      );
      expect(api.writeOwnedFile).not.toHaveBeenCalled();
      expect(api.writeManagedCfg).not.toHaveBeenCalled();
      api.readProfileFile.mockResolvedValue({ path, text: "fov_desired 80\n" });
      await render({ refreshKey: 3, bindSyncRequest: null });
      expect(capture.panes.gameplay.managedText).toBe("fov_desired 80\n");
      expect(container.textContent).not.toContain("Could not read settings");
    },
  );
  it("adopts a sensitivity changed in TF2's options after the game closes", async () => {
    const gameplay = "tf/cfg/execs_gameplay.cfg";
    const managed = "fov_desired 90\nsensitivity 3\nzoom_sensitivity_ratio 1\n";
    const source = {
      profileId: "A",
      root: "fixture",
      layer: "vanilla",
      sha256: "old",
      librarySha256: "old",
    };
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "vanilla",
      files: [{ path: "tf/cfg/config.cfg" }, { path: gameplay }],
      launchOptions: "",
    });
    let current = managed;
    api.readProfileFile.mockImplementation(async (path: string) =>
      path === gameplay
        ? { path, text: current, source }
        : { path, text: 'sensitivity "2.2"\nzoom_sensitivity_ratio "1"\n' },
    );
    api.writeOwnedFile.mockImplementation(async (_path: string, text: string) => {
      current = text;
      return {};
    });
    await render();
    expect(api.writeOwnedFile).not.toHaveBeenCalled();

    await render({ refreshKey: 2, bindSyncRequest: 1 });
    expect(api.writeOwnedFile).toHaveBeenCalledWith(
      gameplay,
      "fov_desired 90\nsensitivity 2.2\nzoom_sensitivity_ratio 1\n",
      source,
    );
    expect(capture.panes.gameplay.managedText).toContain("sensitivity 2.2");
  });
  it("loads after TF2 closes when the profile has no managed binds file", async () => {
    // TF2's own config.cfg always binds movement keys. Without execs_binds.cfg
    // execs manages no binds, so config.cfg stays in charge and nothing is written.
    const gameplay = "tf/cfg/overrides/execs_gameplay.cfg";
    const source = {
      profileId: "A",
      root: "fixture",
      layer: "comfig",
      sha256: "old",
      librarySha256: "old",
    };
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "comfig",
      files: [{ path: "tf/cfg/config.cfg" }, { path: gameplay }],
      launchOptions: "",
    });
    let current =
      "fov_desired 90\nsensitivity 3\nviewmodel_fov 80\ncl_flipviewmodels 0\ntf_use_min_viewmodels 0\ntf_dingaling_volume 0.75\ncl_crosshair_red 255\n";
    api.readProfileFile.mockImplementation(async (path: string) =>
      path === gameplay
        ? { path, text: current, source }
        : {
            path,
            text: 'bind "w" "+forward"\nbind "SPACE" "+jump"\nsensitivity "2.2"\nviewmodel_fov "64"\ncl_flipviewmodels "1"\ntf_use_min_viewmodels "1"\ntf_dingaling_volume "0.5"\ncl_crosshair_red "150"\n',
          },
    );
    api.writeOwnedFile.mockImplementation(async (_path: string, text: string) => {
      current = text;
      return {};
    });
    const onBindSyncHandled = vi.fn();
    await render({ onBindSyncHandled });
    await render({ refreshKey: 2, bindSyncRequest: 1 });
    expect(container.textContent).not.toContain("source identity is unavailable");
    expect(api.writeOwnedFile).toHaveBeenCalledTimes(1);
    expect(api.writeOwnedFile).toHaveBeenCalledWith(
      gameplay,
      "fov_desired 90\nsensitivity 2.2\nviewmodel_fov 64\ncl_flipviewmodels 1\ntf_use_min_viewmodels 1\ntf_dingaling_volume 0.5\ncl_crosshair_red 150\n",
      source,
    );
    expect(onBindSyncHandled).toHaveBeenCalledWith(1);
  });
  it("refuses unknown initial cfg bytes instead of offering default controls", async () => {
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "vanilla",
      files: [{ path: "tf/cfg/config.cfg" }],
      launchOptions: "",
    });
    api.readProfileFile.mockResolvedValue({ path: "tf/cfg/config.cfg", text: null });
    await render();
    expect(capture.panes.gameplay.cfgReady).toBe(false);
    expect(container.textContent).toContain("Retry loading settings");
  });
  it("keeps Comfig and Launch usable when an unrelated CFG cannot be read", async () => {
    const path = "tf/cfg/oversized.cfg";
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "vanilla",
      files: [{ path }],
      launchOptions: "-novid",
    });
    api.readProfileFile.mockRejectedValue(new Error("unreadable"));
    api.setProfileLaunchOptions = vi.fn(async () => ({
      launchOptions: "-novid",
      steamWrite: "written",
    }));
    api.setComfigModules = vi.fn(async () => ({}));
    await render({ tab: "gameplay", onNavigate: vi.fn() });
    expect(capture.panes.gameplay.cfgReady).toBe(false);
    expect(container.textContent).toContain(path);
    expect(container.textContent).toContain("Review in Files");
    expect(container.textContent).toContain("Copy affected file path");
    await render({ tab: "comfig" });
    await act(async () =>
      expect(capture.writeFor("comfig")(() => api.setComfigModules({ lod: "high" }))).resolves.toBe(
        true,
      ),
    );
    expect(api.setComfigModules).toHaveBeenCalledWith({ lod: "high" });
    const onLaunchOptionsSaved = vi.fn();
    const launchSync = {
      profileOptions: "-novid",
      steamOptions: "",
      inSync: false,
      steamRunning: true,
    };
    await render({ tab: "launch", launchSync, onLaunchOptionsSaved });
    expect(capture.status.running).toBe(false);
    expect(capture.panes.launch.steamSync).toBe(launchSync);
    await act(async () => expect(capture.panes.launch.onSave()).resolves.toBe(true));
    expect(api.setProfileLaunchOptions).toHaveBeenCalledOnce();
    // Steam's copy is re-read after the save rather than inferred from it.
    expect(onLaunchOptionsSaved).toHaveBeenCalledOnce();
  });
  it("uses the selected HUD projection in Gameplay startup inference", async () => {
    const contents: Record<string, string> = {
      "tf/cfg/autoexec.cfg": "exec hud_settings",
      "tf/custom/hud-a/cfg/hud_settings.cfg": "viewmodel_fov 45",
      "tf/custom/hud-b/cfg/hud_settings.cfg": "viewmodel_fov 70",
    };
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "vanilla",
      launchOptions: "",
      name: "A",
      files: [
        ...Object.keys(contents).map((path) => ({ path })),
        { path: "tf/custom/hud-a/info.vdf" },
        { path: "tf/custom/hud-b/info.vdf" },
      ],
      hudRoots: ["hud-a", "hud-b"],
      selectedHudRoot: "hud-b",
    });
    api.readProfileFile.mockImplementation(async (path: string) => ({
      path,
      text: contents[path] ?? null,
    }));
    await render({ tab: "gameplay" });
    expect(capture.panes.gameplay.effective.viewmodel_fov).toBe("70");
    expect(capture.status.running).toBe(false);
  });
  it("ignores a late superseded profile read", async () => {
    await render();
    const pending = deferred<any>();
    api.getActiveProfileDetail.mockResolvedValue({
      id: "B",
      layer: "vanilla",
      files: [{ path: "tf/cfg/config.cfg" }],
      launchOptions: "",
    });
    api.readProfileFile.mockReturnValue(pending.promise);
    await render({ refreshKey: 2 });
    api.getActiveProfileDetail.mockResolvedValue({
      id: "C",
      layer: "vanilla",
      files: [],
      launchOptions: "",
    });
    await render({ refreshKey: 3 });
    await act(async () => pending.resolve({ path: "tf/cfg/config.cfg", text: "fov_desired 75" }));
    expect(capture.panes.gameplay.profileId).toBe("C");
    expect(capture.panes.gameplay.managedText).toBe("");
  });
  it("serializes managed writes and sends profile identity to the atomic backend operation", async () => {
    await render({ tab: "binds" });
    capture.toast.startSave.mockClear();
    capture.toast.finishSave.mockClear();
    capture.toast.cancelSave.mockClear();
    const pending = deferred<any>();
    api.writeManagedCfg.mockReturnValueOnce(pending.promise).mockResolvedValue({});
    let first!: Promise<boolean>;
    await act(async () => {
      first = capture.panes.binds.onSave(() => "bind space +jump");
    });
    await render({ tab: "gameplay" });
    let second!: Promise<boolean>;
    await act(async () => {
      second = capture.panes.gameplay.onSave("fov_desired 75");
    });
    expect(api.writeManagedCfg).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({});
      await first;
      await second;
    });
    expect(api.writeManagedCfg.mock.calls).toEqual([
      ["tf/cfg/execs_binds.cfg", "bind space +jump", "A", undefined],
      ["tf/cfg/execs_gameplay.cfg", "fov_desired 75", "A", "gameplay"],
    ]);
    expect(api.writeOwnedFile).not.toHaveBeenCalled();
    // Each ends without a word.
    expect(capture.toast.cancelSave.mock.calls.flat()).toEqual(
      capture.toast.startSave.mock.calls.map(([source]) => source),
    );
    expect(capture.toast.startSave).toHaveBeenCalledTimes(2);
    expect(capture.toast.finishSave).not.toHaveBeenCalled();
  });
  it("saves sound settings and changed files through one native command", async () => {
    await render({ tab: "sounds" });
    const pack = { hit: { change: "clear" }, kill: { change: "keep" } };
    const take = (text: string) => () => ({ text, unset: [], pack });
    await act(async () => {
      expect(await capture.panes.sounds.onSave(take("tf_dingaling_volume 0.7\n"), true)).toBe(true);
    });
    expect(api.applyHitsoundsWithSettings).toHaveBeenCalledWith(
      "tf/cfg/execs_gameplay.cfg",
      "tf_dingaling_volume 0.7\n",
      "A",
      pack.hit,
      pack.kill,
    );
    expect(api.writeManagedCfg).not.toHaveBeenCalled();

    api.applyHitsoundsWithSettings.mockRejectedValueOnce(new Error("source unavailable"));
    await act(async () => {
      expect(await capture.panes.sounds.onSave(take("tf_dingaling_volume 0.9\n"), true)).toBe(
        false,
      );
    });
    expect(api.writeManagedCfg).not.toHaveBeenCalled();
  });
  it("does not publish cfg seeds when later comfig loading fails", async () => {
    await render();
    api.getActiveProfileDetail.mockResolvedValue({
      id: "B",
      layer: "vanilla",
      files: [],
      launchOptions: "-nojoy",
    });
    api.getComfigState.mockRejectedValue(new Error("comfig unavailable"));
    await render({ refreshKey: 2 });
    expect(capture.panes.gameplay.profileId).toBe("A");
    expect(container.textContent).toContain("comfig unavailable");
  });
  it("hides the previous profile's panes when the selected profile fails to load", async () => {
    await render({ activeProfileId: "A", activeProfileName: "Alpha" });
    expect(requiredElement('[data-testid="scene-mock"]').getAttribute("data-profile")).toBe("A");
    api.getActiveProfileDetail.mockResolvedValue({
      id: "B",
      layer: "vanilla",
      files: [],
      launchOptions: "-nojoy",
    });
    api.getComfigState.mockRejectedValueOnce(new Error("comfig unavailable"));
    await render({ activeProfileId: "B", activeProfileName: "Beta", refreshKey: 2 });
    expect(container.querySelector('[data-testid="scene-mock"]')).toBeNull();
    expect(container.textContent).toContain("Beta: comfig unavailable");
    const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Retry loading settings",
    );
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(requiredElement('[data-testid="scene-mock"]').getAttribute("data-profile")).toBe("B");
  });
  it("rejects a retained save callback after active profile identity changes", async () => {
    await render();
    const oldSave = capture.panes.gameplay.onSave;
    api.getActiveProfileDetail.mockResolvedValue({
      id: "B",
      layer: "vanilla",
      files: [],
      launchOptions: "",
    });
    await render({ refreshKey: 2 });
    await act(async () => expect(oldSave("fov_desired 75")).resolves.toBe(false));
    expect(api.writeManagedCfg).not.toHaveBeenCalled();
  });
  it("blocks the old pane throughout a profile transition and releases the complete replacement", async () => {
    await render();
    const surface = () => requiredElement('[data-testid="settings-surface-home"]');
    expect(surface().hasAttribute("inert")).toBe(false);
    await render({ externalBusy: true });
    expect(surface().hasAttribute("inert")).toBe(true);
    const pending = deferred<any>();
    api.getActiveProfileDetail.mockResolvedValue({
      id: "B",
      layer: "vanilla",
      files: [{ path: "tf/cfg/config.cfg" }],
      launchOptions: "",
    });
    api.readProfileFile.mockReturnValue(pending.promise);
    await render({ externalBusy: false, refreshKey: 2 });
    expect(capture.panes.gameplay.profileId).toBe("A");
    expect(surface().hasAttribute("inert")).toBe(true);
    await act(async () => pending.resolve({ path: "tf/cfg/config.cfg", text: "fov_desired 80" }));
    expect(capture.panes.gameplay.profileId).toBe("B");
    expect(surface().hasAttribute("inert")).toBe(false);
  });
  it("keeps controls live during an own save and its reload, and after a running-state reload", async () => {
    await render({ tab: "launch" });
    const surface = () => requiredElement('[data-testid="settings-surface-launch"]');
    const saving = deferred<any>();
    const reloading = deferred<any>();
    api.setProfileLaunchOptions = vi.fn(() => saving.promise);
    await act(async () => capture.panes.launch.onChange("-nojoy"));
    let result!: Promise<boolean>;
    await act(async () => {
      result = capture.panes.launch.onSave();
    });
    expect(surface().hasAttribute("inert")).toBe(false);
    api.getComfigState.mockReturnValueOnce(reloading.promise);
    await act(async () => saving.resolve({ launchOptions: "-nojoy", steamWrite: "steam-running" }));
    expect(surface().hasAttribute("inert")).toBe(false);
    expect(capture.status.running).toBe(false);
    await act(async () => {
      reloading.resolve(null);
      await result;
    });
    await render({ running: true });
    expect(surface().hasAttribute("inert")).toBe(false);
  });
  it("keeps drafts locked after TF2 quits until config.cfg changes are loaded", async () => {
    await render({ running: true });
    const pending = deferred<any>();
    api.getComfigState.mockReturnValueOnce(pending.promise);
    capture.running = [];
    const onBindSyncHandled = vi.fn();
    await render({ running: false, refreshKey: 2, bindSyncRequest: 1, onBindSyncHandled });
    expect(capture.running).not.toContain(false);
    await act(async () => pending.resolve(null));
    expect(onBindSyncHandled).toHaveBeenCalledWith(1);
    expect(capture.status.running).toBe(false);
  });
  it("queues a save made while an earlier save reloads", async () => {
    await render({ tab: "gameplay" });
    capture.toast.failSave.mockClear();
    const reloading = deferred<any>();
    api.getComfigState.mockReturnValueOnce(reloading.promise);
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    await act(async () => {
      first = capture.panes.gameplay.onSave("fov_desired 75");
    });
    expect(api.writeManagedCfg).toHaveBeenCalledTimes(1);
    await act(async () => {
      second = capture.panes.gameplay.onSave("fov_desired 80");
    });
    await act(async () => reloading.resolve(null));
    await act(async () => expect(await Promise.all([first, second])).toEqual([true, true]));
    expect(api.writeManagedCfg).toHaveBeenCalledTimes(2);
    expect(capture.toast.failSave).not.toHaveBeenCalled();
  });
  describe("when a save's own reload fails", () => {
    const text = { success: "Now mastercomfig", failure: "Could not save graphics" };
    const retry = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === "Retry loading settings",
      );
    beforeEach(async () => {
      await render({ tab: "home" });
      for (const report of Object.values(capture.toast)) report.mockClear();
    });

    it("counts as saved, says what failed and offers to read again", async () => {
      api.getComfigState.mockRejectedValueOnce(new Error("comfig unavailable"));
      const move = vi.fn(async () => {});
      await act(async () => {
        await expect(capture.writeFor("comfig")(move, text)).resolves.toBe(true);
      });
      expect(move).toHaveBeenCalledTimes(1);
      expect(capture.toast.finishSave).not.toHaveBeenCalled();
      expect(capture.toast.failSave).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: "comfig unavailable" }),
        "Now mastercomfig, but the settings could not be read again",
        expect.any(String),
        true,
      );

      // Nothing else is written on top of settings that were not read.
      const back = vi.fn(async () => {});
      await act(async () => {
        await expect(capture.writeFor("comfig")(back, text)).resolves.toBe(false);
      });
      expect(back).not.toHaveBeenCalled();
      await act(async () => retry()?.click());
      expect(retry()).toBeUndefined();
      await act(async () => {
        await expect(capture.writeFor("comfig")(back, text)).resolves.toBe(true);
      });
      expect(back).toHaveBeenCalledTimes(1);
    });

    it("does not leave a quiet save counted as running", async () => {
      api.getComfigState.mockRejectedValueOnce(new Error("comfig unavailable"));
      await act(async () => {
        await expect(capture.panes.gameplay.onSave("fov_desired 75")).resolves.toBe(true);
      });
      expect(capture.toast.startSave).toHaveBeenCalledOnce();
      expect(capture.toast.cancelSave).not.toHaveBeenCalled();
      expect(capture.toast.failSave).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.stringContaining("saved, but the settings could not be read again"),
        expect.any(String),
        true,
      );
    });

    it("still reports a save that failed itself", async () => {
      await act(async () => {
        await expect(
          capture.writeFor("comfig")(async () => {
            throw new Error("disk full");
          }, text),
        ).resolves.toBe(false);
      });
      expect(capture.toast.failSave).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: "disk full" }),
        "Could not save graphics",
        expect.any(String),
        true,
      );
      expect(retry()).toBeUndefined();
    });
  });
  it("keeps a failed replacement snapshot inaccessible until retry succeeds", async () => {
    await render();
    api.getActiveProfileDetail.mockResolvedValue({
      id: "B",
      layer: "vanilla",
      files: [],
      launchOptions: "",
    });
    api.getComfigState.mockRejectedValueOnce(new Error("temporarily unavailable"));
    await render({ refreshKey: 2 });
    expect(capture.panes.gameplay.profileId).toBe("A");
    expect(requiredElement('[data-testid="settings-surface-home"]').hasAttribute("inert")).toBe(
      true,
    );
    const retry = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Retry loading settings",
    );
    if (!retry) throw new Error("Retry button was not rendered");
    expect(retry.closest("[inert]")).toBeNull();
    await act(async () => retry.click());
    expect(capture.panes.gameplay.profileId).toBe("B");
    expect(requiredElement('[data-testid="settings-surface-home"]').hasAttribute("inert")).toBe(
      false,
    );
  });
  it("refuses mixed source identities even when the active profile returns to its original id", async () => {
    const path = "tf/cfg/execs_gameplay.cfg";
    api.getActiveProfileDetail.mockResolvedValue({
      id: "A",
      layer: "vanilla",
      files: [{ path }],
      launchOptions: "",
    });
    api.readProfileFile.mockResolvedValue({
      path,
      text: "fov_desired 75\n",
      source: {
        profileId: "A",
        root: "fixture",
        layer: "vanilla",
        sha256: "old",
        librarySha256: "old",
      },
    });
    await render();
    api.readProfileFile.mockResolvedValue({
      path,
      text: "fov_desired 90\n",
      source: {
        profileId: "B",
        root: "fixture",
        layer: "vanilla",
        sha256: "other",
        librarySha256: "other",
      },
    });
    await render({ refreshKey: 2 });
    expect(capture.panes.gameplay.managedText).toBe("fov_desired 75\n");
    expect(requiredElement('[data-testid="settings-surface-home"]').hasAttribute("inert")).toBe(
      true,
    );
    expect(container.textContent).toContain("Retry loading settings");
  });
});
