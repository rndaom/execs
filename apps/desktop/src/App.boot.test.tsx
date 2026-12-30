// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { createPreviewApi } from "./lib/preview-bridge";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("holds the startup screen over an inert app until the first pane has loaded", async () => {
  // Startup caps its hold at BOOT_MAX_MS from page start, which performance.now()
  // measures in a webview. Here it counts from the worker's start instead, so a
  // slow cold import would already be past the cap; start the page clock now.
  const pageStart = performance.now();
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() - pageStart);
  const api = createPreviewApi("settings-binds");
  const read = api.getActiveProfileDetail.bind(api);
  const waiting: (() => void)[] = [];
  let released = false;
  const finishRead = () => {
    released = true;
    for (const resume of waiting.splice(0)) resume();
  };
  vi.spyOn(api, "getActiveProfileDetail").mockImplementation(() =>
    released ? read() : new Promise((resolve) => waiting.push(() => resolve(read()))),
  );

  await act(async () => root.render(<App api={api} preview="settings-binds" bootSplash />));

  const splash = box.querySelector('[data-testid="boot-splash"]');
  expect(splash?.textContent).toContain("Loading Binds…");
  expect(splash?.nextElementSibling?.hasAttribute("inert")).toBe(true);

  await act(async () => finishRead());
  // Under test the minimum hold is zero; the screen leaves on the next timer.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

  expect(box.querySelector('[data-testid="boot-splash"]')).toBeNull();
  expect(box.querySelector("[inert]")).toBeNull();
  expect(box.querySelector('[data-testid="settings-pane-binds"]')?.textContent).toContain(
    "Movement",
  );
});

it("names no game before the settings say which one to open", async () => {
  const pageStart = performance.now();
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() - pageStart);
  const api = createPreviewApi("home");
  const settings = { ...(await api.getAppSettings()), activeGame: "deadlock" as const };
  let read = () => {};
  vi.spyOn(api, "getAppSettings").mockImplementation(
    () =>
      new Promise((resolve) => {
        read = () => resolve(settings);
      }),
  );
  vi.spyOn(api, "getDeadlockRoot").mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(<App api={api} preview="home" bootSplash />));
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));

  const splash = box.querySelector('[data-testid="boot-splash"]');
  const told = [splash?.textContent];
  const watch = new MutationObserver(() => told.push(splash?.textContent));
  if (splash) watch.observe(splash, { childList: true, subtree: true, characterData: true });
  await act(async () => read());
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  watch.disconnect();
  expect([...new Set(told)]).toEqual(["execs", "execsLooking for Deadlock…"]);
});

it("shows the banner of a launch wait instead of loading behind the startup screen", async () => {
  const api = createPreviewApi("home");
  const idle = await api.getLifecycleStatus();
  vi.spyOn(api, "getLifecycleStatus").mockResolvedValue({ ...idle, launchingTf2: true });
  await act(async () => root.render(<App api={api} preview="home" bootSplash />));
  for (let turn = 0; turn < 20 && box.querySelector('[data-testid="boot-splash"]'); turn += 1)
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(box.querySelector('[data-testid="boot-splash"]')).toBeNull();
  expect(box.textContent).toContain("Release launch wait");
});

it("renders no startup screen unless asked", async () => {
  await act(async () =>
    root.render(<App api={createPreviewApi("settings-binds")} preview="settings-binds" />),
  );
  expect(box.querySelector('[data-testid="boot-splash"]')).toBeNull();
});

it("opens Home with every class and panel when the scene cannot be drawn", async () => {
  await act(async () => root.render(<App api={createPreviewApi("home")} preview="home" />));
  const problem = () => box.querySelector('[data-testid="scene-problem"]');
  for (let turn = 0; turn < 100 && !problem(); turn += 1)
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(problem()?.textContent).toContain("can't draw the scene");
  expect(problem()?.closest("[hidden]")).toBeNull();
  await act(async () =>
    box.querySelector<HTMLElement>('[data-testid="settings-tab-comfig"]')?.click(),
  );
  expect(box.querySelector(".panel h1")?.textContent).toBe("Graphics");
});

it("names the file that stopped the first install check and checks again", async () => {
  const api = createPreviewApi("first-existing");
  const problem =
    "Could not update the profile library: Could not inspect the cfg loader in tf/custom/broken-download.vpk: VPK directory tree is truncated. Replace or remove this file.";
  const classify = vi.spyOn(api, "classifyFirstRun").mockRejectedValueOnce(new Error(problem));

  await act(async () => root.render(<App api={api} preview="first-existing" bootSplash />));
  // The startup screen would hide the message.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

  expect(box.querySelector('[data-testid="boot-splash"]')).toBeNull();
  expect(box.querySelector('[role="alert"]')?.textContent).toBe(problem);
  expect(box.textContent).not.toContain("Looking at what is in TF2…");
  expect(box.textContent).toContain("Change TF2 folder");

  const retry = [...box.querySelectorAll("button")].find(
    (item) => item.textContent === "Try again",
  );
  await act(async () => retry?.click());

  expect(classify).toHaveBeenCalledTimes(2);
  expect(box.querySelector('[role="alert"]')).toBeNull();
  expect(box.querySelector('[data-testid="first-run-existing"]')).not.toBeNull();
});

async function saveCurrentAs() {
  const field = [...box.querySelectorAll("input")].find((input) =>
    ["My setup", "Save current as…"].includes(input.placeholder),
  );
  const type = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    type?.call(field, "Spare");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = [...box.querySelectorAll("button")].find((button) =>
    ["Save", "Save profile"].includes(button.textContent ?? ""),
  );
  await act(async () => save?.click());
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

it.each([["first-existing", true] as const, ["home", false] as const])(
  "opens the welcome tour only for the first profile (%s)",
  async (preview, opens) => {
    const api = createPreviewApi(preview);
    const save = vi.spyOn(api, "saveCurrentAs");
    await act(async () => root.render(<App api={api} preview={preview} />));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await saveCurrentAs();
    expect(save).toHaveBeenCalledWith("Spare");
    expect(box.querySelector('[data-testid="welcome-tour"]') !== null).toBe(opens);
  },
);
