// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { pass } from "./clock-test-helpers";
import { BridgeError, type DeadlockGameinfo } from "./lib/bridge";
import type { PreviewState } from "./lib/preview";
import { createPreviewApi } from "./lib/preview-bridge";

let root: Root;
let box: HTMLDivElement;
let api: ReturnType<typeof createPreviewApi>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  window.sessionStorage.clear();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  api = createPreviewApi("deadlock-gameinfo-mismatch");
  vi.spyOn(api, "launchDeadlock").mockResolvedValue(undefined);
  vi.spyOn(api, "repairDeadlockGameinfo");
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  delete document.documentElement.dataset.game;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function open(preview: PreviewState = "deadlock-gameinfo-mismatch") {
  await act(async () => root.render(<App api={api} preview={preview} />));
  await act(async () => vi.dynamicImportSettled());
  await pass(40);
}
const byId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
async function clickId(id: string) {
  const found = byId(id);
  if (!found) throw Error(`Missing ${id}`);
  await act(async () => found.click());
  await pass(30);
}
const asked = () =>
  [...box.querySelectorAll('[data-check]:not([data-check^="clash:"]) h2')].map(
    (title) => title.textContent,
  );
async function choose(check: string, choice: string) {
  const found = box.querySelector<HTMLButtonElement>(
    `[data-check="${check}"] [data-choice="${choice}"]`,
  );
  if (!found) throw Error(`Missing ${check} ${choice}`);
  await act(async () => found.click());
  await pass(30);
}
const message = () => byId("toast")?.textContent;

const FINE: DeadlockGameinfo = {
  state: "game",
  changes: [],
  sure: true,
  checked: [],
  modsOff: false,
  replaced: false,
  updating: false,
};
/** Only what every update does: the game's own file, without the line for mods. */
async function neverEdited(updating = false) {
  const detail = api.getDeadlockProfileDetail.bind(api);
  let off = true;
  const read = async () => {
    const now = await detail();
    if (now) now.gameinfo = { ...FINE, modsOff: off, replaced: off, updating };
    return now;
  };
  vi.spyOn(api, "getDeadlockProfileDetail").mockImplementation(read);
  vi.mocked(api.repairDeadlockGameinfo).mockImplementation(async () => {
    off = false;
    const now = await read();
    if (!now) throw new Error("no profile");
    return now;
  });
}

it("lists that mods are off before anything about Steam's options", async () => {
  await neverEdited();
  await open();
  expect((await api.getDeadlockLaunchSyncStatus())?.inSync).toBe(false);
  await clickId("to-check");
  expect(asked()).toEqual(["Your mods are off", "Which launch options?"]);
  await choose("gameinfo:off", "repair");
  expect(api.repairDeadlockGameinfo).toHaveBeenCalledExactlyOnceWith("dl-main");
  expect(byId("check-said")?.textContent).toBe("Mods are on");
  expect(asked()).toEqual(["Which launch options?"]);
  expect(api.launchDeadlock).not.toHaveBeenCalled();
});

it("settles which launch options to use", async () => {
  await neverEdited();
  await open();
  await clickId("to-check");
  await choose("launch", "steam");
  expect(byId("check-said")?.textContent).toBe("Main has Steam's options");
  expect(asked()).toEqual(["Your mods are off"]);
  expect((await api.getDeadlockLaunchSyncStatus())?.inSync).toBe(true);
});

it("brings the mods back before it launches, without a question", async () => {
  await neverEdited();
  await open();
  await clickId("launch-deadlock");
  expect(message()).toBe("Your mods are back on");
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
  expect(vi.mocked(api.repairDeadlockGameinfo).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(api.launchDeadlock).mock.invocationCallOrder[0],
  );
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
});

it("launches right away while nothing is wrong", async () => {
  await neverEdited();
  await open();
  await clickId("launch-deadlock");
  await clickId("launch-deadlock");
  expect(api.repairDeadlockGameinfo).toHaveBeenCalledOnce();
  expect(api.launchDeadlock).toHaveBeenCalledTimes(2);
});

it("starts nothing before the repair is done, and says Saving…", async () => {
  await neverEdited();
  const repair = vi.mocked(api.repairDeadlockGameinfo).getMockImplementation();
  let go = () => {};
  vi.mocked(api.repairDeadlockGameinfo).mockImplementation(async (id) => {
    await new Promise<void>((done) => {
      go = done;
    });
    if (!repair) throw new Error("no repair");
    return repair(id);
  });
  await open();
  await clickId("launch-deadlock");
  await pass(450);
  expect(message()).toBe("Saving…");
  expect(byId("launch-deadlock")?.disabled).toBe(true);
  expect(byId("launch-deadlock")?.title).toBe("Saving…");
  expect(api.launchDeadlock).not.toHaveBeenCalled();
  go();
  await pass(40);
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
});

it("does not start the game when the repair fails, and says why", async () => {
  await open();
  vi.mocked(api.repairDeadlockGameinfo).mockRejectedValue(new Error("The disk is full."));
  await clickId("launch-deadlock");
  expect(api.launchDeadlock).not.toHaveBeenCalled();
  expect(box.textContent).toContain(
    "Deadlock wasn't started: its gameinfo.gi can't be updated — The disk is full",
  );
  await clickId("to-check");
  expect(asked()).toContain("Your mods are off");
  expect(byId("launch-deadlock")?.disabled).toBe(false);
});

it("leaves the start to Steam while it updates Deadlock", async () => {
  await neverEdited(true);
  await open();
  await clickId("to-check");
  const turnOn = box.querySelector<HTMLButtonElement>('[data-choice="repair"]');
  expect(turnOn?.textContent).toContain("Steam is updating Deadlock");
  expect(turnOn?.disabled).toBe(true);
  await clickId("launch-deadlock");
  expect(api.repairDeadlockGameinfo).not.toHaveBeenCalled();
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
  expect(message()).toBe("Deadlock is being updated by Steam");
});

it("launches all the same when Steam began its update just now, but tells it in the list", async () => {
  await open();
  vi.mocked(api.repairDeadlockGameinfo).mockRejectedValue(
    new BridgeError(
      "Deadlock is being updated by Steam. Try again when it is done.",
      "DeadlockUpdating",
    ),
  );
  await clickId("launch-deadlock");
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
  expect(message()).toBe("Deadlock is being updated by Steam");
  await clickId("to-check");
  await choose("gameinfo:off", "repair");
  expect(asked()).toContain("Your mods are off");
  expect(box.textContent).toContain("Try again when it is done");
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
});

it("starts with the mods, and leads to Files for what did not fit", async () => {
  await open();
  await clickId("launch-deadlock");
  expect(message()).toBe("Your mods are back on");
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
  await clickId("to-check");
  expect(asked()).toContain("1 line of yours doesn't fit gameinfo.gi");
  await clickId("launch-deadlock");
  expect(api.repairDeadlockGameinfo).toHaveBeenCalledOnce();
  expect(api.launchDeadlock).toHaveBeenCalledTimes(2);

  await choose("gameinfo:misfit", "open");
  expect(box.querySelector(".files-open h2")?.textContent).toBe("gameinfo.gi");
});

it("turns the mods of a first profile back on the same way once it is saved", async () => {
  api = createPreviewApi("deadlock-first-profile");
  vi.spyOn(api, "launchDeadlock").mockResolvedValue(undefined);
  vi.spyOn(api, "repairDeadlockGameinfo");
  await neverEdited();
  await open("deadlock-first-profile");
  expect(box.textContent).toContain("Save your first profile");
  expect(box.textContent).not.toContain("gameinfo.gi");
  await clickId("deadlock-first-capture");
  expect(byId("deadlock-first-capture")).toBeNull();
  await clickId("launch-deadlock");
  expect(api.repairDeadlockGameinfo).toHaveBeenCalledOnce();
  expect(message()).toBe("Your mods are back on");
  expect(api.launchDeadlock).toHaveBeenCalledOnce();
});
