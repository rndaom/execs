// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { createPreviewApi } from "../lib/preview-bridge";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  delete document.documentElement.dataset.game;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openGameMenu() {
  const trigger = box.querySelector<HTMLButtonElement>('[data-testid="game-switch-trigger"]');
  expect(trigger).not.toBeNull();
  await act(async () => trigger?.click());
  const menu = box.querySelector<HTMLElement>('[data-testid="game-switch-menu"]');
  expect(menu).not.toBeNull();
  return { trigger, menu };
}

it("switches between TF2 and Deadlock via the logo dropdown and toggles the document theme", async () => {
  const api = createPreviewApi("settings-comfig");
  const setActiveGame = vi.spyOn(api, "setActiveGame");

  await act(async () => root.render(<App api={api} preview="settings-comfig" />));
  await act(async () => vi.dynamicImportSettled());

  expect(document.documentElement.dataset.game).toBeUndefined();
  expect(box.querySelector('[data-testid="settings-pane-home"]')).not.toBeNull();

  const { menu } = await openGameMenu();
  const options = menu?.querySelectorAll('[role="menuitemradio"]');
  expect(options?.length).toBe(2);
  expect(menu?.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);
  expect(box.querySelector('[data-testid="game-switch-tf2"] svg')).not.toBeNull();
  expect(box.querySelector('[data-testid="game-switch-deadlock"] svg')).not.toBeNull();
  expect(menu?.textContent).toContain("Team Fortress 2");
  expect(menu?.textContent).toContain("Deadlock");

  const toDeadlock = box.querySelector<HTMLButtonElement>('[data-testid="game-switch-deadlock"]');
  expect(toDeadlock).not.toBeNull();
  await act(async () => toDeadlock?.click());

  expect(setActiveGame).toHaveBeenCalledWith("deadlock");
  expect(document.documentElement.dataset.game).toBe("deadlock");
  expect(box.textContent).toContain("Find Deadlock");
  expect(box.querySelector('[data-testid="game-switch-menu"]')).toBeNull();

  await openGameMenu();
  const toTf2 = box.querySelector<HTMLButtonElement>('[data-testid="game-switch-tf2"]');
  expect(toTf2).not.toBeNull();
  await act(async () => toTf2?.click());

  expect(setActiveGame).toHaveBeenLastCalledWith("tf2");
  expect(document.documentElement.dataset.game).toBeUndefined();
  expect(box.querySelector('[data-testid="settings-pane-home"]')).not.toBeNull();
});

it("closes the game switcher dropdown on Escape", async () => {
  await act(async () =>
    root.render(<App api={createPreviewApi("deadlock-ready")} preview="deadlock-ready" />),
  );
  await act(async () => vi.dynamicImportSettled());

  await openGameMenu();
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(box.querySelector('[data-testid="game-switch-menu"]')).toBeNull();
});

it("starts from the last game on ArrowUp when no game has focus", async () => {
  await act(async () =>
    root.render(<App api={createPreviewApi("settings-comfig")} preview="settings-comfig" />),
  );
  await act(async () => vi.dynamicImportSettled());

  const { menu } = await openGameMenu();
  if (!menu) return;
  menu.tabIndex = -1;
  menu.focus();
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  });
  expect(document.activeElement).toBe([...menu.querySelectorAll("button")].at(-1));
});

it("shows Deadlock's Home with every page in All settings, the build version, Guide, App settings and launch", async () => {
  const api = createPreviewApi("deadlock-ready");
  const launchDeadlock = vi.spyOn(api, "launchDeadlock");

  await act(async () => root.render(<App api={api} preview="deadlock-ready" />));
  await act(async () => vi.dynamicImportSettled());

  expect(document.documentElement.dataset.game).toBe("deadlock");
  expect(box.querySelector('[data-testid="deadlock-workspace"]')).not.toBeNull();
  expect(box.querySelector('[data-testid="deadlock-tab-mods"]')).not.toBeNull();
  expect(box.querySelector('[data-testid="deadlock-tab-files"]')).not.toBeNull();
  expect(box.querySelector('[data-testid="deadlock-tab-launch"]')).not.toBeNull();
  expect(box.querySelector('[data-testid="deadlock-guide-open"]')).not.toBeNull();
  expect(box.querySelector('[data-testid="deadlock-write-lock"]')).toBeNull();

  expect(box.querySelector('[data-testid="deadlock-scene"]')).not.toBeNull();

  await act(async () =>
    box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-mods"]')?.click(),
  );
  await act(async () =>
    [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.startsWith("Installed"))
      ?.click(),
  );
  expect(box.querySelector('[data-testid="deadlock-client-version"]')?.textContent).toBe("6895");

  const launch = box.querySelector<HTMLButtonElement>('[data-testid="launch-deadlock"]');
  expect(launch).not.toBeNull();
  await act(async () => launch?.click());
  expect(launchDeadlock).toHaveBeenCalledOnce();

  const appSettings = box.querySelector<HTMLButtonElement>('[data-testid="deadlock-app-settings"]');
  expect(appSettings).not.toBeNull();
  await act(async () => appSettings?.click());
  expect(box.querySelector('[data-testid="app-settings"]')).not.toBeNull();
  expect(box.querySelector('[data-testid="deadlock-tab-mods"]')).not.toBeNull();

  await act(async () =>
    box.querySelector<HTMLButtonElement>('[data-testid="deadlock-tab-mods"]')?.click(),
  );
  expect(box.querySelector('[data-testid="app-settings"]')).toBeNull();
  expect(box.querySelector('[data-testid="deadlock-install-path"]')).not.toBeNull();
});

it("shows a teal write-lock banner and hides launch while Deadlock is running", async () => {
  const api = createPreviewApi("deadlock-locked");

  await act(async () => root.render(<App api={api} preview="deadlock-locked" />));
  await act(async () => vi.dynamicImportSettled());

  expect(document.documentElement.dataset.game).toBe("deadlock");
  expect(box.querySelector('[data-testid="deadlock-workspace"]')).not.toBeNull();
  const banner = box.querySelector('[data-testid="deadlock-write-lock"]');
  expect(banner?.textContent).toContain("Deadlock is running");
  expect(banner?.className).toContain("border-brand/50");
  expect(banner?.className).toContain("bg-brand/10");
  expect(banner?.className).not.toContain("border-warn/50");
  expect(box.querySelector('[data-testid="launch-deadlock"]')).toBeNull();
  expect(box.textContent).toContain("Game running");
});

it("holds back Deadlock changes while Steam starts it, until the wait is released", async () => {
  vi.useFakeTimers();
  const api = createPreviewApi("deadlock-ready");
  const idle = await api.getLifecycleStatus();
  const status = vi
    .spyOn(api, "getLifecycleStatus")
    .mockResolvedValue({ ...idle, launchingDeadlock: true });
  const cancel = vi.spyOn(api, "cancelDeadlockLaunch");

  await act(async () => root.render(<App api={api} preview="deadlock-ready" />));
  await act(async () => vi.dynamicImportSettled());

  const banner = () => box.querySelector('[data-testid="maintenance-write-lock"]');
  const launch = () => box.querySelector<HTMLButtonElement>('[data-testid="launch-deadlock"]');
  expect(banner()?.textContent).toContain("Steam is still starting Deadlock");
  expect(launch()?.textContent).toContain("Release launch wait");

  status.mockResolvedValue(idle);
  await act(async () => launch()?.click());
  expect(cancel).toHaveBeenCalledOnce();
  expect(banner()).toBeNull();
  expect(launch()?.textContent).toContain("Launch Deadlock");
  expect(launch()?.disabled).toBe(false);
});

it.each([
  ["saves a waiting change", true],
  ["asks when a change can't be saved", false],
])("%s before switching to Deadlock", async (_, works) => {
  vi.useFakeTimers();
  const api = createPreviewApi("settings-gameplay");
  const setActiveGame = vi.spyOn(api, "setActiveGame");
  const write = vi.spyOn(api, "writeManagedCfg");
  if (!works) write.mockRejectedValue(Error("disk full"));

  await act(async () => root.render(<App api={api} preview="settings-gameplay" />));
  await act(async () => vi.dynamicImportSettled());

  const toggle = [...box.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((item) =>
    item.textContent?.includes("Auto reload"),
  );
  expect(toggle).toBeDefined();
  await act(async () => toggle?.click());

  await openGameMenu();
  const toDeadlock = box.querySelector<HTMLButtonElement>('[data-testid="game-switch-deadlock"]');
  expect(toDeadlock).not.toBeNull();
  await act(async () => toDeadlock?.click());

  const modal = box.querySelector('[data-testid="files-exit-guard"]');
  expect(write).toHaveBeenCalledOnce();
  if (works) {
    expect(modal).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(setActiveGame).toHaveBeenCalledExactlyOnceWith("deadlock");
    expect(write.mock.invocationCallOrder[0]).toBeLessThan(
      setActiveGame.mock.invocationCallOrder[0],
    );
    return;
  }
  expect(setActiveGame).not.toHaveBeenCalled();
  expect(modal).not.toBeNull();
  const cancel = [...box.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === "Cancel",
  );
  expect(cancel).not.toBeNull();
  await act(async () => cancel?.click());

  expect(setActiveGame).not.toHaveBeenCalled();
  expect(document.documentElement.dataset.game).toBeUndefined();
});
