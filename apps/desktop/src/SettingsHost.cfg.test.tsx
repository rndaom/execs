// @vitest-environment jsdom
// The host, Gameplay controls, cfg evaluator and autosave hooks are real.
import { act, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import type { Api } from "./lib/api";
import type { SettingsTab } from "./lib/settings-ui";
import { SettingsHost } from "./SettingsHost";

vi.mock("./LaunchPane", () => ({ LaunchPane: () => null }));
vi.mock("./BindsPane", () => ({ BindsPane: () => null }));
vi.mock("./FilesPane", () => ({ FilesPane: () => <p>Files remain available</p> }));
vi.mock("./ModsPane", () => ({ ModsPane: () => null }));
vi.mock("./SoundsPane", () => ({ SoundsPane: () => null }));
// The scene needs a graphics card. The Weapon and Gameplay panels and what saves them are real.
vi.mock("./scene/ScenePane", async () => {
  const { WeaponPanel } = await import("./scene/panel/WeaponPanel");
  const { GameplayPanel, gameplayChange } = await import("./scene/panel/GameplayPanel");
  const { useCfgDraft } = await import("./scene/useCfgDraft");
  const { useComfigAddons } = await import("./scene/panel/useComfigSettings");
  const { useHiddenWeapons } = await import("./scene/panel/useHiddenWeapons");
  const { cfgLines } = await import("./lib/cfg-lines");
  const { seedGameplay } = await import("./lib/gameplay-ui");
  type Host = import("./scene/panel/host").PanelHost;
  type Props = import("react").ComponentProps<typeof import("./scene/ScenePane").default>;
  return {
    default: (props: Props) => {
      const { api, detail, managedText, effective, cfgReady, writeCfg, writeFor, panes, panel } =
        props;
      const seeded = useMemo(() => seedGameplay(managedText, effective), [managedText, effective]);
      const gun = useCfgDraft(
        detail.id,
        "viewmodels",
        seeded,
        useMemo(() => cfgLines(managedText, "viewmodels"), [managedText]),
        cfgReady,
        writeFor("viewmodels"),
        writeCfg,
        () => "viewmodel",
      );
      const gameplay = useCfgDraft(
        detail.id,
        "gameplay",
        seeded,
        useMemo(() => cfgLines(managedText, "gameplay"), [managedText]),
        cfgReady,
        writeFor("gameplay"),
        writeCfg,
        gameplayChange,
      );
      const shared = { api, detail, blocked: null, write: writeFor("viewmodels") };
      const hidden = useHiddenWeapons({
        ...shared,
        profileId: detail.id,
        record: panes.viewmodels.record,
        profilePreload: panes.viewmodels.profilePreload,
      });
      const host = {
        ...shared,
        hidden,
        addons: useComfigAddons(shared, panes.comfig.state.addons),
        gun,
        gameplay,
        onNumbers: () => {},
        ready: cfgReady,
        scene: null,
        weapon: null,
        memory: { cls: "scout", held: {} },
        hud: {},
      } as unknown as Host;
      return panel === "gameplay" ? (
        <>
          {props.notice}
          <GameplayPanel host={host} pane={panes.gameplay} />
        </>
      ) : (
        <WeaponPanel host={host} pane={panes.viewmodels} />
      );
    },
  };
});

const DISTANCE = ".panel-slide input";
const MINIMIZED = '[aria-label="Size"] button:last-child';
const SHOWN = '[aria-label="Weapons on screen"] button:first-child';
let node: HTMLDivElement;
let root: Root;
const noop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
});
afterEach(async () => {
  await act(async () => root.unmount());
  node.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture(
  files: Record<string, string>,
  layer: "vanilla" | "comfig" = "vanilla",
  launchOptions = "-novid",
) {
  const onNavigate = vi.fn();
  const writeManagedCfg = vi.fn(async (path: string, text: string) => {
    files[path] = text;
  });
  const readProfileFile = vi.fn(async (path: string) => ({ path, text: files[path] }));
  const api = {
    getFilesContext: vi.fn(async () => ({ profileId: "A", root: "fixture", layer })),
    getActiveProfileDetail: vi.fn(async () => ({
      id: "A",
      layer,
      files: Object.keys(files).map((path) => ({ path })),
      launchOptions,
    })),
    readProfileFile,
    getComfigState: vi.fn(async () => null),
    getProfileLaunchOptions: vi.fn(async () => launchOptions),
    getHudCatalog: vi.fn(async () => ({ entries: [], warning: null })),
    getHudState: vi.fn(async () => ({ profileId: "A", installed: null, schemaSupported: false })),
    getHudStats: vi.fn(async () => ({ stats: {}, warning: null })),
    getHudSchema: vi.fn(async () => null),
    getPreloaderStatus: vi.fn(async () => null),
    getStockCrosshairSprites: vi.fn(async () => ({})),
    getCrosshairContentSources: vi.fn(async () => ({ hits: {}, incomplete: [] })),
    getCrosshairSourceStatus: vi.fn(async () => ({ state: "none" })),
    getGameResolution: vi.fn(async () => null),
    getViewmodelSourceCatalog: vi.fn(async () => {
      throw new Error("No TF2 files here.");
    }),
    writeManagedCfg,
  } as unknown as Api;
  const render = async (tab: SettingsTab = "gameplay", refreshKey = 1, running = false) => {
    await act(async () =>
      root.render(
        <ToastProvider>
          <AppStatusProvider value={{ error: null, setError: noop, running, busy: false }}>
            <SettingsHost
              api={api}
              tab={tab}
              running={running}
              externalBusy={false}
              refreshKey={refreshKey}
              bindSyncRequest={null}
              onBindSyncHandled={noop}
              onBusyChange={noop}
              onError={noop}
              onNavigate={onNavigate}
            />
          </AppStatusProvider>
        </ToastProvider>,
      ),
    );
    // The scene is loaded when it is first shown.
    await act(async () => vi.dynamicImportSettled());
  };
  return { api, writeManagedCfg, readProfileFile, onNavigate, render };
}

function control<T extends HTMLElement>(selector: string): T {
  const element = node.querySelector<T>(selector);
  if (!element) throw new Error(`Missing control: ${selector}`);
  return element;
}

function autoReload(): HTMLButtonElement {
  const found = [...node.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
    (entry) => entry.textContent === "Auto reload",
  );
  if (!found) throw new Error("Missing Auto reload");
  return found;
}

describe("real Gameplay save preserves cfg settings", () => {
  it("keeps the weapon panel editable when class cfgs and launch options set the same values", async () => {
    const { render, writeManagedCfg } = fixture(
      {
        "tf/cfg/config.cfg": "viewmodel_fov 70\n",
        "tf/cfg/scout.cfg": "viewmodel_fov 120\n",
      },
      "vanilla",
      "+exec personal +viewmodel_fov 110",
    );
    await render("home");
    // Class cfgs and launch options no longer get an explanation fold.
    expect(document.querySelector('[data-testid="conditional-cfg-sources"]')).toBeNull();
    expect(control('[data-testid="settings-surface-home"]').hasAttribute("inert")).toBe(false);
    await act(async () => control(MINIMIZED).click());
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(writeManagedCfg).toHaveBeenCalledOnce();
  });

  it("warns about later overrides without a where-it-comes-from fold", async () => {
    const { render, onNavigate } = fixture({
      "tf/cfg/config.cfg": "sensitivity 3\n",
      "tf/cfg/autoexec.cfg": "exec execs_gameplay\nfov_desired 80\n",
      "tf/cfg/execs_gameplay.cfg": "fov_desired 90\n",
    });
    await render("gameplay");
    const overrides = control<HTMLElement>('[data-testid="cfg-overrides"]');
    expect(overrides.textContent).toContain("fov_desired — tf/cfg/autoexec.cfg:2");
    expect(document.querySelector('[data-testid="cfg-sources"]')).toBeNull();
    await act(async () =>
      overrides
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Open tf/cfg/autoexec.cfg:2 in Files"]',
        )
        ?.click(),
    );
    expect(onNavigate).toHaveBeenCalledWith("files");
  });

  it("clears a quiet autosave failure after its next successful Gameplay write", async () => {
    const { render, writeManagedCfg } = fixture({ "tf/cfg/config.cfg": "viewmodel_fov 70\n" });
    writeManagedCfg.mockRejectedValueOnce(new Error("Disk read only"));
    await render("home");
    await act(async () => control(MINIMIZED).click());
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(node.textContent).toContain("Disk read only");

    const fov = control<HTMLInputElement>(DISTANCE);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!setValue) throw new Error("Input value setter is unavailable");
    await act(async () => {
      setValue.call(fov, "71");
      fov.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(writeManagedCfg).toHaveBeenCalledTimes(2);
    expect(node.textContent).not.toContain("Disk read only");
    expect(node.querySelector('[data-testid="toast"]')).toBeNull();
  });

  it("keeps a draft waiting when Files opens to review an unreadable cfg", async () => {
    const { render, writeManagedCfg, readProfileFile } = fixture({
      "tf/cfg/config.cfg": "viewmodel_fov 70\n",
    });
    await render("gameplay");
    await act(async () => autoReload().click());
    readProfileFile.mockRejectedValue(new Error("unreadable"));
    await render("gameplay", 2);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(node.textContent).toContain("Could not read settings");

    await render("files", 2);
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(node.textContent).not.toContain("Could not save");
    expect(writeManagedCfg).not.toHaveBeenCalled();
  });

  it.each(["vanilla", "comfig"] as const)(
    "preserves mounted custom cfg precedence through an unrelated %s Gameplay save",
    async (layer) => {
      const prefix = layer === "comfig" ? "overrides/" : "";
      const { render, writeManagedCfg } = fixture(
        {
          "tf/cfg/config.cfg": "viewmodel_fov 54\n",
          [`tf/cfg/${prefix}autoexec.cfg`]: "exec personal/settings\n",
          "tf/cfg/personal/settings.cfg": "viewmodel_fov 45\n",
          "tf/custom/alpha/cfg/personal/settings.cfg": "viewmodel_fov 120\n",
          "tf/custom/-alpha/cfg/personal/settings.cfg": "viewmodel_fov 100\n",
          "tf/custom/.disabled/cfg/personal/settings.cfg": "viewmodel_fov 20\n",
        },
        layer,
      );
      await render("home");
      expect(control<HTMLInputElement>(DISTANCE).value).toBe("100");
      await act(async () => control(MINIMIZED).click());
      await act(async () => vi.advanceTimersByTimeAsync(701));
      expect(writeManagedCfg).toHaveBeenCalledOnce();
      expect(writeManagedCfg.mock.calls[0][0]).toBe(`tf/cfg/${prefix}execs_gameplay.cfg`);
      expect(writeManagedCfg.mock.calls[0][1]).toContain("viewmodel_fov 100\n");
      expect(writeManagedCfg.mock.calls[0][1]).toContain("tf_use_min_viewmodels 1\n");
    },
  );

  it.each(["vanilla", "comfig"] as const)(
    "blocks saving when a custom autoexec shadows the %s managed startup route",
    async (layer) => {
      const { render, writeManagedCfg } = fixture(
        {
          "tf/cfg/config.cfg": "viewmodel_fov 54\n",
          "tf/cfg/autoexec.cfg": "viewmodel_fov 45\n",
          "tf/cfg/overrides/autoexec.cfg": "viewmodel_fov 70\n",
          "tf/custom/-alpha/cfg/autoexec.cfg": "viewmodel_fov 100\n",
        },
        layer,
      );
      await render();
      expect(autoReload().disabled).toBe(true);
      expect(node.textContent).toContain("custom pack overrides");
      await act(async () => autoReload().click());
      await act(async () => vi.advanceTimersByTimeAsync(701));
      expect(writeManagedCfg).not.toHaveBeenCalled();
    },
  );

  it("refuses uncertain legacy HUD projection and keeps Files available for review", async () => {
    const { render, writeManagedCfg } = fixture({
      "tf/cfg/config.cfg": "viewmodel_fov 54\n",
      "tf/cfg/autoexec.cfg": "exec hud_settings\n",
      "tf/custom/a_old/info.vdf": "HUD marker",
      "tf/custom/a_old/cfg/hud_settings.cfg": "viewmodel_fov 45\n",
      "tf/custom/z_new/Resource/UI/main.res": "HUD marker",
      "tf/custom/z_new/cfg/hud_settings.cfg": "viewmodel_fov 100\n",
    });
    await render();
    expect(autoReload().disabled).toBe(true);
    expect(node.textContent).toContain("Save current as…");
    await act(async () => autoReload().click());
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(writeManagedCfg).not.toHaveBeenCalled();
    await render("files");
    expect(control('[data-testid="settings-surface-files"]').hasAttribute("inert")).toBe(false);
  });

  it.each([
    'bind f "r_drawviewmodel 0"',
    'alias hidehands "r_drawviewmodel 0"',
    'alias hidehands "exec optional"\nbind f hidehands',
    "",
  ])(
    "keeps startup viewmodels after an unrelated toggle with deferred commands: %s",
    async (payload) => {
      const { render, writeManagedCfg } = fixture({
        "tf/cfg/config.cfg": "r_drawviewmodel 0\n",
        "tf/cfg/autoexec.cfg": `r_drawviewmodel 1\n${payload}\n`,
        "tf/cfg/optional.cfg": "r_drawviewmodel 0\n",
        "tf/cfg/medic.cfg": "r_drawviewmodel 0\n",
      });
      await render("home");
      expect(control(SHOWN).getAttribute("aria-pressed")).toBe("true");
      await act(async () => vi.advanceTimersByTimeAsync(701));
      expect(writeManagedCfg).not.toHaveBeenCalled();
      await act(async () => control(MINIMIZED).click());
      await act(async () => vi.advanceTimersByTimeAsync(701));
      expect(writeManagedCfg).toHaveBeenCalledTimes(1);
      expect(writeManagedCfg.mock.calls[0][1]).toContain("r_drawviewmodel 1\n");
      expect(writeManagedCfg.mock.calls[0][1]).toContain("tf_use_min_viewmodels 1\n");
    },
  );

  it.each(
    [0.1, 45, 54.12345, 100, 179.9].flatMap((value) =>
      ["tf/cfg/config.cfg", "tf/cfg/execs_gameplay.cfg"].map((path) => ({ value, path })),
    ),
  )(
    "preserves viewmodel FOV $value from $path in the real control and save",
    async ({ value, path }) => {
      const { render, writeManagedCfg } = fixture({
        [path]: `viewmodel_fov ${value}\n`,
      });
      await render("home");
      const fov = control<HTMLInputElement>(DISTANCE);
      expect(fov.min).toBe("1");
      expect(fov.max).toBe("179");
      expect(fov.step).toBe("1");
      expect(fov.value).toBe(String(Math.min(179, Math.max(1, Math.round(value)))));
      expect(fov.closest("label")?.textContent).toContain(`${value}°`);
      await act(async () => control(MINIMIZED).click());
      await act(async () => vi.advanceTimersByTimeAsync(701));
      expect(writeManagedCfg.mock.calls[0][1]).toContain(`viewmodel_fov ${value}\n`);
    },
  );

  it.each([
    ["70", 70],
    ["71", 71],
    ["1", 1],
    ["179", 179],
  ])(
    "selects whole viewmodel FOV values when the slider moves to %s",
    async (selected, expected) => {
      const { render, writeManagedCfg } = fixture({ "tf/cfg/config.cfg": "viewmodel_fov 45\n" });
      await render("home");
      const fov = control<HTMLInputElement>(DISTANCE);
      expect(fov.step).toBe("1");
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (!setValue) throw new Error("Input value setter is unavailable");
      await act(async () => {
        setValue.call(fov, selected);
        fov.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(fov.closest("label")?.textContent).toContain(`${expected}°`);
      await act(async () => vi.advanceTimersByTimeAsync(701));
      expect(writeManagedCfg.mock.calls[0][1]).toContain(`viewmodel_fov ${expected}\n`);
    },
  );

  it.each(["vanilla", "comfig"] as const)(
    "uses override autoexec only for the %s layer",
    async (layer) => {
      const { render, writeManagedCfg } = fixture(
        {
          "tf/cfg/config.cfg": "r_drawviewmodel 0\n",
          "tf/cfg/autoexec.cfg": "r_drawviewmodel 1\n",
          "tf/cfg/overrides/autoexec.cfg": "exec overrides/selected\n",
          "tf/cfg/overrides/selected.cfg": "r_drawviewmodel 0\n",
        },
        layer,
      );
      await render("home");
      await act(async () => control(MINIMIZED).click());
      await act(async () => vi.advanceTimersByTimeAsync(701));
      expect(writeManagedCfg.mock.calls[0][1]).toContain(
        `r_drawviewmodel ${layer === "comfig" ? 0 : 1}\n`,
      );
    },
  );

  it("blocks derived settings after incomplete execution while keeping Files available", async () => {
    const { render, writeManagedCfg, onNavigate } = fixture({
      "tf/cfg/autoexec.cfg": "r_drawviewmodel 1\nexec missing\n",
    });
    await render();
    expect(autoReload().disabled).toBe(true);
    expect(node.textContent).toContain(
      "Cannot derive startup settings after tf/cfg/autoexec.cfg:2",
    );
    await act(async () => control<HTMLButtonElement>('[data-testid="review-startup-cfg"]').click());
    expect(onNavigate).toHaveBeenCalledWith("files");
    await act(async () => autoReload().click());
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(writeManagedCfg).not.toHaveBeenCalled();
    await render("files");
    expect(control('[data-testid="settings-surface-files"]').hasAttribute("inert")).toBe(false);
    expect(node.textContent).toContain("Files remain available");
  });
});

describe("coming back to execs", () => {
  const MANAGED = "tf/cfg/execs_gameplay.cfg";
  const start = () => ({
    "tf/cfg/config.cfg": "viewmodel_fov 54\n",
    "tf/cfg/autoexec.cfg": "exec execs_gameplay\n",
    [MANAGED]: "viewmodel_fov 70\n",
  });
  const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const comeBack = () => act(async () => void window.dispatchEvent(new Event("focus")));
  const distance = () => control<HTMLInputElement>(DISTANCE).value;
  const locked = () => node.querySelector("[inert]") !== null;

  /** Holds the next read of the profile's files until it is let go. */
  function hold(readProfileFile: ReturnType<typeof fixture>["readProfileFile"]) {
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    const read = readProfileFile.getMockImplementation();
    readProfileFile.mockImplementationOnce(async (path) => {
      await gate;
      if (!read) throw new Error("No fixture");
      return read(path);
    });
    return () => act(async () => go());
  }

  it("shows a cfg changed outside, and saves a click made meanwhile on top of it", async () => {
    const files: Record<string, string> = start();
    const { render, readProfileFile, writeManagedCfg } = fixture(files);
    await render("home");
    await wait(5000);
    expect(distance()).toBe("70");
    files[MANAGED] = "viewmodel_fov 90\n";
    const go = hold(readProfileFile);
    await comeBack();
    expect(locked()).toBe(false);
    await act(async () => control(MINIMIZED).click());
    // The save is due before the read is done.
    await wait(701);
    expect(writeManagedCfg).not.toHaveBeenCalled();
    expect(control(MINIMIZED).getAttribute("aria-pressed")).toBe("true");
    await go();
    await wait(0);
    expect(distance()).toBe("90");
    expect(writeManagedCfg).toHaveBeenCalledOnce();
    expect(files[MANAGED]).toContain("viewmodel_fov 90");
    expect(files[MANAGED]).toContain("tf_use_min_viewmodels 1");
  });

  it("keeps the player's own change of a value that also changed outside", async () => {
    const files: Record<string, string> = start();
    const { render } = fixture(files);
    await render("home");
    await wait(5000);
    await act(async () => control(MINIMIZED).click());
    files[MANAGED] = "viewmodel_fov 90\ntf_use_min_viewmodels 0\n";
    await comeBack();
    expect(distance()).toBe("90");
    expect(control(MINIMIZED).getAttribute("aria-pressed")).toBe("true");
    await wait(701);
    expect(files[MANAGED]).toContain("viewmodel_fov 90");
    expect(files[MANAGED]).toContain("tf_use_min_viewmodels 1");
  });

  it("changes nothing on the page when nothing changed outside", async () => {
    const { render, readProfileFile } = fixture(start());
    await render("home");
    await wait(5000);
    readProfileFile.mockClear();
    const seen: MutationRecord[] = [];
    const observer = new MutationObserver((records) => seen.push(...records));
    observer.observe(document.body, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    const go = hold(readProfileFile);
    await comeBack();
    await go();
    await wait(0);
    seen.push(...observer.takeRecords());
    observer.disconnect();
    expect(readProfileFile).toHaveBeenCalledTimes(3);
    expect(seen).toEqual([]);
  });

  it("reads at most once in five seconds, and not while TF2 runs", async () => {
    const files: Record<string, string> = start();
    const { render, readProfileFile } = fixture(files);
    await render("home");
    readProfileFile.mockClear();
    files[MANAGED] = "viewmodel_fov 90\n";
    await comeBack();
    await comeBack();
    await wait(4000);
    expect(readProfileFile).not.toHaveBeenCalled();
    await wait(1000);
    expect(readProfileFile).toHaveBeenCalledTimes(3);
    expect(distance()).toBe("90");

    await render("home", 1, true);
    readProfileFile.mockClear();
    await wait(5000);
    await comeBack();
    await wait(5000);
    expect(readProfileFile).not.toHaveBeenCalled();
  });

  it("waits for a save, whose own read is enough", async () => {
    const files: Record<string, string> = start();
    const { render, readProfileFile, writeManagedCfg } = fixture(files);
    await render("home");
    await wait(5000);
    let finish = () => {};
    const written = new Promise<void>((resolve) => (finish = resolve));
    writeManagedCfg.mockImplementationOnce(async (path, text) => {
      await written;
      files[path] = text;
    });
    await act(async () => control(MINIMIZED).click());
    await wait(701);
    readProfileFile.mockClear();
    await comeBack();
    await wait(5000);
    expect(readProfileFile).not.toHaveBeenCalled();
    await act(async () => finish());
    await wait(10_000);
    expect(readProfileFile).toHaveBeenCalledTimes(3);
  });

  it("keeps what it shows when the profile can't be read", async () => {
    const { render, api } = fixture(start());
    await render("home");
    await wait(5000);
    const before = node.innerHTML;
    vi.mocked(api.getActiveProfileDetail).mockRejectedValueOnce(new Error("Busy."));
    await comeBack();
    await wait(0);
    expect(node.innerHTML).toBe(before);
  });
});
