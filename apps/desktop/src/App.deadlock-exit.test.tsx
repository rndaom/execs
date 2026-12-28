// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { pass } from "./clock-test-helpers";
import { createPreviewApi } from "./lib/preview-bridge";

const native = vi.hoisted(() => ({ listen: vi.fn(), destroy: vi.fn() }));
vi.mock("./lib/bridge", async (original) => ({
  ...(await original<typeof import("./lib/bridge")>()),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: native.listen, destroy: native.destroy }),
}));

const FIRST = "dl-main";
const SECOND = "dl-vanilla";
let root: Root;
let box: HTMLDivElement;
let api: ReturnType<typeof createPreviewApi>;
let tellRunning: (running: boolean) => void;
let close: (event: { preventDefault: () => void }) => void;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  native.destroy.mockReset().mockResolvedValue(undefined);
  native.listen.mockReset().mockImplementation(async (handler) => {
    close = handler;
    return () => {};
  });
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  window.sessionStorage.clear();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  api = createPreviewApi("deadlock-ready");
  vi.spyOn(api, "onDeadlockRunning").mockImplementation(async (handler) => {
    tellRunning = handler;
    return () => {};
  });
  vi.spyOn(api, "launchDeadlock").mockResolvedValue(undefined);
  await act(async () => root.render(<App api={api} preview="deadlock-ready" />));
  await act(async () => vi.dynamicImportSettled());
  await pass(40);
  await clickId("deadlock-tab-gameplay");
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  delete document.documentElement.dataset.game;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const byId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
async function clickId(id: string) {
  const found = byId(id);
  if (!found) throw Error(`Missing ${id}`);
  await act(async () => found.click());
  await pass(20);
}
const question = () => byId("files-exit-guard");
const invert = () =>
  [...box.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((item) =>
    item.textContent?.includes("Invert up and down"),
  );
const flip = () => act(async () => invert()?.click());
const active = async () => (await api.getDeadlockLibrary()).activeProfileId;

/** Holds the next save back until told. */
function holdSave() {
  const save = api.setDeadlockGameplayConfig.bind(api);
  let go = () => {};
  const spy = vi.spyOn(api, "setDeadlockGameplayConfig").mockImplementationOnce(async (...args) => {
    await new Promise<void>((done) => {
      go = done;
    });
    return save(...args);
  });
  return {
    spy,
    finish: async () => {
      go();
      await pass(60);
    },
  };
}

type Exit = { leave: () => Promise<void>; left: () => Promise<boolean> };
const exits: [string, () => Exit][] = [
  [
    "switching the profile",
    () => ({
      leave: () => clickId(`deadlock-profile-switch-${SECOND}`),
      left: async () => (await active()) === SECOND,
    }),
  ],
  [
    "switching to TF2",
    () => {
      const change = vi.spyOn(api, "setActiveGame");
      return {
        leave: async () => {
          await clickId("game-switch-trigger");
          await clickId("game-switch-tf2");
        },
        left: async () => {
          await pass(300);
          return change.mock.calls.some(([game]) => game === "tf2");
        },
      };
    },
  ],
  [
    "launching",
    () => ({
      leave: () => clickId("launch-deadlock"),
      left: async () => vi.mocked(api.launchDeadlock).mock.calls.length > 0,
    }),
  ],
  [
    "closing the window",
    () => ({
      leave: async () => {
        await act(async () => close({ preventDefault: vi.fn() }));
        await pass(20);
      },
      left: async () => native.destroy.mock.calls.length > 0,
    }),
  ],
];

it.each(exits)("saves what was just clicked before %s, without a question", async (_, exit) => {
  const before = (await api.getDeadlockProfileDetail())?.gameplay.invertY;
  const { spy, finish } = holdSave();
  const { leave, left } = exit();
  await flip();
  await leave();
  expect(spy).toHaveBeenCalledOnce();
  expect(spy.mock.calls[0]).toEqual([expect.objectContaining({ invertY: !before }), FIRST]);
  expect(question()).toBeNull();
  expect(await left()).toBe(false);
  await finish();
  expect(await left()).toBe(true);
  expect(question()).toBeNull();
  expect(spy).toHaveBeenCalledOnce();
});

it.each(exits)("asks before %s when the change can't be saved", async (_, exit) => {
  vi.spyOn(api, "setDeadlockGameplayConfig").mockRejectedValue(Error("The disk is full."));
  const { leave, left } = exit();
  await flip();
  await leave();
  await pass(40);
  expect(question()).not.toBeNull();
  expect(await left()).toBe(false);
});

it.each(exits)("asks before %s when Files has unsaved text", async (_, exit) => {
  await clickId("deadlock-tab-files");
  const { path } = (await api.getDeadlockCfgFiles())[0];
  await clickId(`deadlock-file-${path}`);
  const view = EditorView.findFromDOM(box.querySelector<HTMLElement>(".cm-editor") as HTMLElement);
  await act(async () => view?.dispatch({ changes: { from: 0, insert: "// new\n" } }));
  const { leave, left } = exit();
  if (_ === "launching") {
    // Launch itself is closed then and offers the same question.
    expect(byId("launch-deadlock")?.disabled).toBe(true);
    const review = [...box.querySelectorAll("button")].find(
      (item) => item.textContent === "Review changes",
    );
    await act(async () => review?.click());
  } else await leave();
  expect(question()).not.toBeNull();
  expect(await left()).toBe(false);
});

it.each(exits.filter(([name]) => name === "switching to TF2" || name === "closing the window"))(
  "asks before %s when Deadlock was started right after the click",
  async (_, exit) => {
    const save = vi.spyOn(api, "setDeadlockGameplayConfig");
    const { leave, left } = exit();
    await flip();
    await act(async () => tellRunning(true));
    await leave();
    expect(question()).not.toBeNull();
    expect(await left()).toBe(false);
    expect(save).not.toHaveBeenCalled();
  },
);

it("doesn't ask before a launch while the change is being saved, and says Saving…", async () => {
  const { finish } = holdSave();
  await flip();
  await pass(750);
  expect(byId("launch-deadlock")?.disabled).toBe(false);
  expect(box.textContent).not.toContain("Review changes");
  await clickId("launch-deadlock");
  expect(byId("launch-deadlock")?.disabled).toBe(true);
  expect(byId("launch-deadlock")?.title).toBe("Saving…");
  expect(question()).toBeNull();
  await finish();
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
  expect(byId("launch-deadlock")?.disabled).toBe(false);
});
