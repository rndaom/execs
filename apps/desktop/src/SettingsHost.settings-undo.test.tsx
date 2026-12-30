// @vitest-environment jsdom
// Every page, the save queue, the settings and Undo are the real ones.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "./components/ui/Toast";
import { AppStatusProvider } from "./hooks/useAppStatus";
import { BridgeError } from "./lib/bridge";
import type { PreviewState } from "./lib/preview";
import { createPreviewApi } from "./lib/preview-bridge";
import type { SettingsTab } from "./lib/settings-ui";
import { resetViewmodelCatalogCache } from "./lib/viewmodel-catalog-cache";
import { SettingsHost } from "./SettingsHost";
import { pick } from "./scene/panel/choices-test-helpers";

type State = { tab: SettingsTab; running: boolean; externalBusy: boolean };
let root: Root;
let box: HTMLDivElement;
let api: ReturnType<typeof createPreviewApi>;
let state: State;
let pending: boolean;
let refresh: () => void;

function Page() {
  const [, render] = useState(0);
  refresh = () => render((count) => count + 1);
  return (
    <ToastProvider>
      <AppStatusProvider
        value={{ error: null, setError: () => {}, busy: false, running: state.running }}
      >
        <div data-header-action />
        <SettingsHost
          api={api}
          tab={state.tab}
          homeView={{ at: "eye" }}
          running={state.running}
          externalBusy={state.externalBusy}
          refreshKey={1}
          bindSyncRequest={null}
          onBindSyncHandled={() => {}}
          onBusyChange={() => {}}
          onError={() => {}}
          onNavigate={(tab) => void set({ tab })}
          onPendingChange={(next) => {
            pending = next;
          }}
        />
      </AppStatusProvider>
    </ToastProvider>
  );
}
const set = async (next: Partial<State>) => {
  await act(async () => {
    state = { ...state, ...next };
    refresh();
  });
  await act(async () => vi.dynamicImportSettled());
};
const open = async (preview: PreviewState, tab: SettingsTab) => {
  api = createPreviewApi(preview);
  state = { tab, running: false, externalBusy: false };
  await act(async () => root.render(<Page />));
  await act(async () => vi.dynamicImportSettled());
  await wait(1);
};
const wait = (ms = 701) => act(async () => vi.advanceTimersByTimeAsync(ms));
/** Long enough for a move and every save after it. */
const settle = async () => {
  for (let turn = 0; turn < 6; turn += 1) await wait();
};

function inSight(selector: string, label: string): HTMLElement {
  const found = [...box.querySelectorAll<HTMLElement>(selector)].find(
    (item) =>
      !item.closest("[hidden]") &&
      (item.textContent?.trim() === label ||
        item.getAttribute("aria-label") === label ||
        item.querySelector(".row-name")?.textContent === label),
  );
  if (!found) throw new Error(`Missing ${label}: ${box.textContent}`);
  return found;
}
const click = (label: string, selector = "button") =>
  act(async () => inSight(selector, label).click());
const byId = (id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const undo = () => byId("scene-undo")?.textContent ?? null;
const pressUndo = () => act(async () => byId("scene-undo")?.click());
const toast = () => byId("toast")?.textContent ?? "";
/** What a setting's line says. */
const word = (setting: string) =>
  inSight(".panel-choice-line", setting).parentElement?.querySelector(".panel-choice-value")
    ?.textContent;
const isOn = (label: string) => word(label) === "On";
const text = async (path: string) => {
  const { files } = (await api.getActiveProfileDetail()) ?? { files: [] };
  return files.some((file) => file.path === path) ? (await api.readProfileFile(path)).text : null;
};
const layer = async () => (await api.getActiveProfileDetail())?.layer;
/** Chooses TF2's own graphics, or a preset of mastercomfig. */
const quality = (label: string) =>
  act(async () => {
    if (label === "TF2's own") {
      byId("graphics-comfig")?.click();
      return;
    }
    const row = [...box.querySelectorAll<HTMLElement>('[data-testid="graphics-quality"] button')];
    const found = row.find((item) => item.textContent?.startsWith(label));
    if (!found) throw new Error(`Missing ${label}`);
    found.click();
  });
/** Holds an answer of the app back until the test lets it go. */
function hold<K extends keyof typeof api>(name: K) {
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  const work = api[name] as (...args: unknown[]) => Promise<unknown>;
  api[name] = (async (...args: unknown[]) => {
    await gate;
    return work(...args);
  }) as (typeof api)[K];
  return () =>
    act(async () => {
      api[name] = work as (typeof api)[K];
      go();
    });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  window.localStorage.clear();
  resetViewmodelCatalogCache();
  pending = false;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function addBind(command: string, key: string) {
  const input = byId("bind-custom-command");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, command);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => byId("bind-record-custom")?.click());
  await wait(1);
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }),
    ),
  );
}

it("keeps a bind that is made while mastercomfig is removed", async () => {
  await open("settings-comfig", "comfig");
  await quality("TF2's own");
  await wait(100);
  await set({ tab: "binds" });
  await click("Custom");
  await addBind("say gg", "F11");
  await settle();
  expect(await layer()).toBe("vanilla");
  expect(await text("tf/cfg/execs_binds.cfg")).toContain('"say gg"');
  expect(await text("tf/cfg/overrides/execs_binds.cfg")).toBeNull();
  expect(undo()).toContain("custom");
  await pressUndo();
  await settle();
  expect(await text("tf/cfg/execs_binds.cfg")).not.toContain("say gg");
  expect(undo()).toBe("Undo graphics");
});

it("writes a setting that is changed while mastercomfig is removed to where its cfg is then", async () => {
  await open("settings-comfig", "comfig");
  await quality("TF2's own");
  await wait(100);
  await set({ tab: "gameplay" });
  const before = isOn("Auto reload");
  await click("Auto reload");
  await settle();
  expect(toast()).not.toContain("Could not save");
  expect(isOn("Auto reload")).toBe(!before);
  expect(await text("tf/cfg/execs_gameplay.cfg")).toContain(`cl_autoreload "${before ? 0 : 1}"`);
  expect(pending).toBe(false);
});

it("saves a module that was set just before mastercomfig is removed", async () => {
  await open("settings-comfig", "comfig");
  const saved = vi.spyOn(api, "setComfigModules");
  const leave = vi.spyOn(api, "leaveComfig");
  await act(async () =>
    box.querySelector<HTMLElement>('[data-setting="Shadows"] [aria-label="Next"]')?.click(),
  );
  await wait(100);
  await quality("TF2's own");
  await settle();
  expect(saved).toHaveBeenCalledOnce();
  expect(saved.mock.invocationCallOrder[0]).toBeLessThan(leave.mock.invocationCallOrder[0]);
  await pressUndo();
  await settle();
  expect((await api.getComfigState())?.modules).toEqual(saved.mock.calls[0][0]);
  expect(undo()).toBe("Undo graphics");
});

it.each(["slowly", "quickly"])(
  "takes back a setting and the move before it when Undo is pressed twice %s",
  async (how) => {
    await open("settings-comfig", "comfig");
    const before = await text("tf/cfg/overrides/execs_gameplay.cfg");
    await quality("TF2's own");
    await settle();
    await set({ tab: "gameplay" });
    await click("Auto reload");
    await settle();
    await pressUndo();
    if (how === "slowly") await settle();
    await pressUndo();
    await settle();
    expect(toast()).not.toContain("Could not undo");
    expect(await layer()).toBe("comfig");
    expect(await text("tf/cfg/overrides/execs_gameplay.cfg")).toBe(before);
    expect(undo()).toBeNull();
  },
);

it("builds the hidden weapon although Mods is opened at once", async () => {
  await open("settings-gameplay", "viewmodels");
  const build = vi.spyOn(api, "buildSelectedViewmodelPack");
  await pick("In your hands", "Hidden");
  const go = hold("getPreloaderStatus");
  await set({ tab: "mods" });
  await go();
  await settle();
  expect(build).toHaveBeenCalledOnce();
  expect(toast()).not.toContain("Could not");
  await set({ tab: "viewmodels" });
  expect(word("In your hands")).toBe("Hidden");
  expect(undo()).toContain("Undo");
});

it("keeps a hidden weapon and an add-on that could not be tried, and saves them later", async () => {
  await open("settings-comfig", "viewmodels");
  const build = vi.spyOn(api, "buildSelectedViewmodelPack");
  const addons = vi.spyOn(api, "setComfigAddons");
  await pick("In your hands", "Hidden");
  await set({ externalBusy: true });
  await settle();
  expect(build).not.toHaveBeenCalled();
  expect(word("In your hands")).toBe("Hidden");
  await click("Transparent");
  await settle();
  expect(addons).not.toHaveBeenCalled();
  expect(isOn("Transparent")).toBe(true);
  await set({ externalBusy: false });
  await settle();
  expect(build).toHaveBeenCalledOnce();
  expect(addons).toHaveBeenCalledOnce();
  expect(isOn("Transparent")).toBe(true);
});

it("keeps an add-on that TF2 refused because it had just started", async () => {
  await open("settings-comfig", "viewmodels");
  const set_ = vi
    .spyOn(api, "setComfigAddons")
    .mockRejectedValueOnce(new BridgeError("Close TF2 first.", "GameRunning"));
  await click("Transparent");
  await settle();
  expect(isOn("Transparent")).toBe(true);
  expect(undo()).toContain("Undo");
  await set({ running: true });
  await set({ running: false });
  await settle();
  expect(set_).toHaveBeenCalledTimes(2);
  expect((await api.getComfigState())?.addons).toContain("transparent-viewmodels");
});

it("goes back to the saved add-ons when one can't be saved, and Undo to what was there before", async () => {
  await open("settings-comfig", "comfig");
  await act(async () => box.querySelector<HTMLElement>('[data-setting="Add-ons"]')?.click());
  const [first, second] = ["Low memory", "Flat mouse"];
  const isOn = (label: string) => inSight("button", label).getAttribute("aria-pressed") === "true";
  const was = [isOn(first), isOn(second)];
  const work = api.setComfigAddons;
  await click(first);
  await settle();
  api.setComfigAddons = async () => {
    throw new Error("Disk full.");
  };
  await click(second);
  await settle();
  expect([isOn(first), isOn(second)]).toEqual([!was[0], was[1]]);
  api.setComfigAddons = work;
  await click(second);
  await settle();
  await pressUndo();
  await settle();
  expect([isOn(first), isOn(second)]).toEqual([!was[0], was[1]]);
  await pressUndo();
  await settle();
  expect([isOn(first), isOn(second)]).toEqual(was);
  expect(undo()).toBeNull();
});

it("tells that a deleted sound can't come back, and leaves what is there", async () => {
  await open("settings-sounds", "sounds");
  await act(async () =>
    box
      .querySelector<HTMLElement>('[data-testid="sounds-row-stock:1"] [aria-label^="Use"]')
      ?.click(),
  );
  await settle();
  expect((await api.getActiveProfileDetail())?.hitsound?.hit?.name).toBe("quack");
  const written = await text("tf/cfg/overrides/execs_gameplay.cfg");
  await act(async () => box.querySelector<HTMLElement>('button[aria-label="More"]')?.click());
  for (const id of ["sounds-remove", "sounds-remove-confirm"])
    await act(async () => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click());
  await settle();
  await pressUndo();
  await settle();
  expect(toast()).toContain("Its sound file was deleted");
  expect(await text("tf/cfg/overrides/execs_gameplay.cfg")).toBe(written);
  expect(undo()).toBeNull();
});

it("takes a setting back with Ctrl+Z from a colour field, and leaves a text field alone", async () => {
  await open("settings-comfig", "gameplay");
  await click("Auto reload");
  const press = (type: string) =>
    act(async () => {
      const input = document.createElement("input");
      input.type = type;
      box.append(input);
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }),
      );
      input.remove();
    });
  await press("text");
  expect(undo()).toContain("Undo");
  await press("color");
  expect(undo()).toBeNull();
});

it("saves a choice over a value that was changed outside meanwhile, and Undo leads to that one", async () => {
  await open("settings-comfig", "gameplay");
  const path = "tf/cfg/overrides/execs_gameplay.cfg";
  const id = (await api.getActiveProfileDetail())?.id as string;
  const field = () => box.querySelector('[data-setting="Sensitivity"] input') as HTMLInputElement;
  await wait(6000);
  await api.writeManagedCfg(path, `${await text(path)}sensitivity "5"\n`, id);
  const write = vi.spyOn(api, "writeManagedCfg");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), "4");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(write).not.toHaveBeenCalled();
  expect(field().value).toBe("4");
  await settle();
  expect(await text(path)).toContain('sensitivity "4"');
  await pressUndo();
  await settle();
  expect(field().value).toBe("5");
  expect(await text(path)).toContain('sensitivity "5"');
  expect(undo()).toBeNull();
});
