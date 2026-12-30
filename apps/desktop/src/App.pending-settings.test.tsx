// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { createPreviewApi } from "./lib/preview-bridge";
import { pick } from "./scene/panel/choices-test-helpers";

const native = vi.hoisted(() => ({ listen: vi.fn(), destroy: vi.fn() }));
vi.mock("./lib/bridge", async (original) => ({
  ...(await original<typeof import("./lib/bridge")>()),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: native.listen, destroy: native.destroy }),
}));
let root: Root;
let box: HTMLDivElement;
let api: ReturnType<typeof createPreviewApi>;
let applyHud: typeof api.applyHudOptions;
let close: (event: { preventDefault: () => void }) => void;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  native.destroy.mockReset().mockResolvedValue(undefined);
  native.listen.mockReset().mockImplementation(async (handler) => {
    close = handler;
    return () => {};
  });
  window.matchMedia = vi
    .fn()
    .mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  api = createPreviewApi("settings-hud-installed");
  applyHud = api.applyHudOptions;
  vi.spyOn(api, "launchTf2").mockResolvedValue(undefined);
  vi.spyOn(api, "getLaunchSyncStatus").mockResolvedValue({
    profileOptions: "-novid",
    steamOptions: "-novid",
    inSync: true,
    steamRunning: true,
  });
  const library = await api.getProfileLibrary();
  vi.spyOn(api, "getProfileLibrary").mockResolvedValue({
    ...library,
    profiles: [...library.profiles, { ...library.profiles[0], id: "second", name: "Second" }],
  });
  const absorb = api.absorbOwned;
  api.absorbOwned = async () => ({ ...(await absorb()), library: await api.getProfileLibrary() });
  await act(async () => root.render(<App api={api} preview="settings-hud-installed" />));
  await act(async () => vi.dynamicImportSettled());
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function element<T extends HTMLElement>(selector: string): T {
  const found = box.querySelector<T>(selector);
  if (!found) throw Error(`Missing ${selector}`);
  return found;
}
function button(label: string) {
  const found = [...box.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!found) throw Error(`Missing ${label}`);
  return found;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function clickId(id: string) {
  await act(async () => element(`[data-testid="${id}"]`).click());
}
/** An option of the installed HUD that is on or off. */
const minimal = () =>
  element('[data-testid="hud-options"] button.panel-choice-line:not([aria-expanded])');
/** The switch that plays the hit sound. */
const hitSound = () => element('[data-testid="sounds-hit"] [role="switch"]');
const clickHitSound = () => act(async () => hitSound().click());
async function clickMinimal() {
  if (!box.querySelector('[data-testid="hud-options"]')) await click("Options");
  await act(async () => minimal().click());
}
async function debounce() {
  await act(async () => vi.advanceTimersByTimeAsync(701));
}
function launch() {
  return element<HTMLButtonElement>('[data-testid="launch-tf2"]');
}
function reason() {
  return document.getElementById(launch().getAttribute("aria-describedby") ?? "")?.textContent;
}

it("identifies a failed HUD save after navigating to Sounds and retries the retained edit", async () => {
  const apply = vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("expected VDF string"));
  await clickMinimal();
  await debounce();
  await clickId("settings-tab-sounds");
  expect(launch().disabled).toBe(true);
  expect(reason()).toContain("HUD: save failed");
  expect(button("Review changes").disabled).toBe(false);
  await click("Review changes");
  await click("Open HUD");
  expect(element('[data-testid="settings-tab-hud"]').getAttribute("aria-current")).toBe("page");
  expect(minimal().getAttribute("aria-label")).toMatch(/: On$/);
  await click("Review changes");
  const attempts = apply.mock.calls.length;
  await click("Save and continue");
  expect(apply).toHaveBeenCalledTimes(attempts + 1);
  expect(launch().disabled).toBe(true);
  apply.mockImplementation(applyHud);
  await click("Save and continue");
  expect(launch().disabled).toBe(false);
  await click("Launch TF2");
  expect(api.launchTf2).toHaveBeenCalledOnce();
});

it("focuses the reviewed pane while Cancel restores the original control and retains drafts", async () => {
  vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  vi.spyOn(api, "writeManagedCfg").mockRejectedValue(Error("sounds refused"));
  await clickMinimal();
  await debounce();
  await clickId("settings-tab-sounds");
  await clickHitSound();
  await debounce();
  await clickId("settings-tab-hud");
  const opener = minimal();
  expect(opener.closest("[hidden], [inert]")).toBeNull();
  opener.focus();

  await act(async () => close({ preventDefault: vi.fn() }));
  await click("Cancel");
  expect(document.activeElement === opener).toBe(true);

  await act(async () => close({ preventDefault: vi.fn() }));
  await click("Open Sounds");
  const heading = element('[data-testid="settings-surface-sounds"] h1');
  expect(document.activeElement === heading).toBe(true);
  expect(heading.closest("[hidden], [inert]")).toBeNull();
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
  expect(hitSound().getAttribute("aria-checked")).toBe("true");
  expect(opener.getAttribute("aria-label")).toMatch(/: On$/);
  expect(reason()).toContain("HUD");
  expect(reason()).toContain("Sounds");
  expect(native.destroy).not.toHaveBeenCalled();

  await clickId("settings-tab-hud");
  expect(document.activeElement).toBe(element('[data-panel="hud"]'));
});

it("keeps multiple panes protected until each resolves, and explicit discard restores persisted controls", async () => {
  vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  const write = vi.spyOn(api, "writeManagedCfg").mockRejectedValue(Error("sound refused"));
  await clickMinimal();
  await debounce();
  await clickId("settings-tab-sounds");
  await clickHitSound();
  await debounce();
  expect(reason()).toContain("HUD, Sounds");
  await clickId("settings-tab-hud");
  await clickMinimal();
  expect(reason()).toContain("Sounds");
  expect(reason()).not.toContain("HUD");
  await click("Review changes");
  await click("Discard and continue");
  expect(launch().disabled).toBe(false);
  await clickId("settings-tab-sounds");
  expect(hitSound().getAttribute("aria-checked")).toBe("false");
  const count = write.mock.calls.length;
  await debounce();
  expect(write).toHaveBeenCalledTimes(count);
});

it("offers no review during a save", async () => {
  let finish!: () => void;
  vi.spyOn(api, "applyHudOptions").mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return applyHud(...args);
  });
  await clickMinimal();
  await debounce();
  expect(launch().disabled).toBe(false);
  expect(box.textContent).not.toContain("Review changes");
  expect(api.launchTf2).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(launch().disabled).toBe(false);
});

/** An option of the HUD whose save ends when told. */
async function heldOption() {
  let finish!: () => void;
  const saved = vi.fn();
  vi.spyOn(api, "applyHudOptions").mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    const result = await applyHud(...args);
    saved();
    return result;
  });
  await clickMinimal();
  return { finish: () => act(async () => finish()), saved };
}

it("switches the profile right after a click only once that is saved, without a question", async () => {
  const change = vi.spyOn(api, "switchProfile");
  const option = await heldOption();
  const target = [...box.querySelectorAll<HTMLButtonElement>('[data-testid="profile-name"]')].find(
    (item) => item.textContent?.includes("Second"),
  );
  await act(async () => target?.click());
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
  expect(api.applyHudOptions).toHaveBeenCalledOnce();
  expect(change).not.toHaveBeenCalled();
  await option.finish();
  expect(change).toHaveBeenCalledExactlyOnceWith("second");
  expect(option.saved.mock.invocationCallOrder[0]).toBeLessThan(change.mock.invocationCallOrder[0]);
  await debounce();
  expect(api.applyHudOptions).toHaveBeenCalledOnce();
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
});

it("launches right after a click once that is saved", async () => {
  const option = await heldOption();
  expect(launch().disabled).toBe(false);
  await click("Launch TF2");
  expect(api.launchTf2).not.toHaveBeenCalled();
  await option.finish();
  expect(option.saved).toHaveBeenCalledOnce();
  expect(api.launchTf2).toHaveBeenCalledOnce();
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
});

const seconds = (work: () => unknown) => async () => {
  await new Promise((done) => setTimeout(done, 4000));
  return work();
};
const line = () => box.querySelector(".save-status")?.textContent ?? "";

it.each([
  [
    "a HUD option",
    async () => {
      vi.spyOn(api, "applyHudOptions").mockImplementation(
        (...args) => seconds(() => applyHud(...args))() as ReturnType<typeof applyHud>,
      );
      await clickMinimal();
    },
  ],
  [
    "a hidden weapon",
    async () => {
      const build = api.buildSelectedViewmodelPack;
      vi.spyOn(api, "buildSelectedViewmodelPack").mockImplementation(
        (...args) => seconds(() => build(...args))() as ReturnType<typeof build>,
      );
      await clickId("settings-tab-viewmodels");
      await act(async () => vi.advanceTimersByTimeAsync(1));
      await pick("In your hands", "Hidden");
    },
  ],
  [
    "a sound",
    async () => {
      const managed = api.writeManagedCfg;
      vi.spyOn(api, "writeManagedCfg").mockImplementation(
        (...args) => seconds(() => managed(...args))() as ReturnType<typeof managed>,
      );
      await clickId("settings-tab-sounds");
      await clickHitSound();
    },
  ],
])("says Saving… while %s takes long to save, and Launch TF2 waits for it", async (_, change) => {
  await change();
  expect(launch().disabled).toBe(false);
  expect(box.textContent).not.toContain("Review changes");
  await debounce();
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(line()).toBe("Saving…");
  expect(launch().disabled).toBe(false);
  expect(box.textContent).not.toContain("Review changes");
  await click("Launch TF2");
  expect(api.launchTf2).not.toHaveBeenCalled();
  expect(launch().disabled).toBe(true);
  expect(reason()).toBe("Saving…");
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(api.launchTf2).toHaveBeenCalledOnce();
  expect(line()).not.toContain("Saving…");
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
});

it("frees Launch TF2 when the save it waited for fails", async () => {
  vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  await clickMinimal();
  await click("Launch TF2");
  expect(api.launchTf2).not.toHaveBeenCalled();
  expect(box.querySelector('[data-testid="files-exit-guard"]')).not.toBeNull();
  await click("Cancel");
  expect(reason()).toContain("HUD: save failed");
  expect(button("Review changes").disabled).toBe(false);
});

it("only says Saving… while something that is no setting is written", async () => {
  const preload = api.setProfilePreload;
  vi.spyOn(api, "setProfilePreload").mockImplementation(
    (...args) => seconds(() => preload(...args))() as ReturnType<typeof preload>,
  );
  await clickId("settings-tab-mods");
  await act(async () => vi.advanceTimersByTimeAsync(1));
  await click("Casual setup");
  const preloads = [...box.querySelectorAll<HTMLElement>('[role="switch"]')].find((item) =>
    item.textContent?.includes("Show mods in Casual"),
  );
  await act(async () => preloads?.click());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(api.setProfilePreload).toHaveBeenCalledOnce();
  expect(launch().disabled).toBe(true);
  expect(reason()).toBe("Saving…");
  expect(box.textContent).not.toContain("Review changes");
  await act(async () => vi.advanceTimersByTimeAsync(4000));
  expect(launch().disabled).toBe(false);
});

it("releases failed draft gating for a later profile change only after explicit discard", async () => {
  vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  const change = vi.spyOn(api, "switchProfile");
  await clickMinimal();
  await debounce();
  const target = [...box.querySelectorAll<HTMLButtonElement>('[data-testid="profile-name"]')].find(
    (item) => item.textContent?.includes("Second"),
  );
  expect(target?.disabled).toBe(false);
  await act(async () => target?.click());
  expect(change).not.toHaveBeenCalled();
  expect(box.querySelector('[data-testid="files-exit-guard"]')).not.toBeNull();
  await click("Discard and continue");
  expect(change).toHaveBeenCalledWith("second");
});

it("explains Steam verification separately and opens its recovery pane", async () => {
  vi.spyOn(api, "getLifecycleStatus").mockResolvedValue({
    launchingTf2: false,
    launchingDeadlock: false,
    installingUpdate: false,
    steamVerification: true,
  });
  await act(async () => vi.advanceTimersByTimeAsync(5001));
  expect(launch().disabled).toBe(true);
  expect(reason()).toContain("Steam verification in Mods");
  await click("Open Mods");
  expect(element('[data-testid="settings-tab-mods"]').getAttribute("aria-current")).toBe("page");
  expect(api.launchTf2).not.toHaveBeenCalled();
});

it("keeps a failed HUD option while its panel is closed, and nothing once it is saved", async () => {
  const apply = vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  await clickMinimal();
  await act(async () => element('[data-panel="hud"]').click());
  await debounce();
  expect(apply).toHaveBeenCalled();
  expect(box.querySelector('[data-testid="hud-options"]')).toBeNull();
  expect(reason()).toContain("HUD: save failed");
  apply.mockImplementation(applyHud);
  await click("Review changes");
  expect(launch().disabled).toBe(false);
  expect((await api.getHudState()).installed?.options).toMatchObject({ minmode: "true" });
});

it("wires native close through the actual App settings registry before debounce expires", async () => {
  const apply = vi.spyOn(api, "applyHudOptions");
  await clickMinimal();
  expect(apply).not.toHaveBeenCalled();
  const event = { preventDefault: vi.fn() };
  await act(async () => close(event));
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledOnce();
  expect(native.destroy).toHaveBeenCalledOnce();
});

it("saves two retained pane drafts through the native write queue before releasing launch", async () => {
  const apply = vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  const managed = api.writeManagedCfg;
  const write = vi.spyOn(api, "writeManagedCfg").mockRejectedValue(Error("sounds refused"));
  await clickMinimal();
  await debounce();
  await clickId("settings-tab-sounds");
  await clickHitSound();
  await debounce();
  expect(reason()).toContain("HUD, Sounds");
  apply.mockImplementation(applyHud);
  write.mockImplementation(managed);
  await click("Review changes");
  expect(launch().disabled).toBe(false);
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
});

it("clears a discarded draft's failure while preserving an unrelated pane's failure", async () => {
  vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  vi.spyOn(api, "writeManagedCfg").mockRejectedValue(Error("sounds refused"));
  await clickMinimal();
  await debounce();
  await clickId("settings-tab-sounds");
  await clickHitSound();
  await debounce();
  await clickHitSound();
  expect(reason()).toContain("HUD: save failed");
  await click("Review changes");
  await click("Discard and continue");
  expect(launch().disabled).toBe(false);
  const feedback = element('[data-testid="toast"]');
  expect(feedback.textContent).toContain("sounds refused");
  await act(async () => element('[data-testid="toast-dismiss"]').click());
  expect(box.querySelector('[data-testid="toast"]')).toBeNull();
});

it("joins an actual in-flight autosave on native close and waits for its queue release", async () => {
  let finish!: () => void;
  const apply = vi.spyOn(api, "applyHudOptions").mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return applyHud(...args);
  });
  await clickMinimal();
  await debounce();
  const event = { preventDefault: vi.fn() };
  await act(async () => close(event));
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(native.destroy).not.toHaveBeenCalled();
  expect(box.querySelector('[data-testid="files-exit-guard"]')).toBeNull();
  await act(async () => finish());
  expect(apply).toHaveBeenCalledOnce();
  expect(native.destroy).toHaveBeenCalledOnce();
});

const answer = (choice: string) =>
  act(async () => element(`[data-testid="launch-sync-review"] [data-choice="${choice}"]`).click());

it("asks before restarting Steam to write a profile's missing launch options", async () => {
  vi.mocked(api.getLaunchSyncStatus).mockResolvedValue({
    profileOptions: "-novid +exec overrides/execs_preload",
    steamOptions: "",
    inSync: false,
    steamRunning: true,
    reviewToken: "review",
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  await clickId("to-check");
  expect([...box.querySelectorAll("[data-check] h2")].map((e) => e.textContent)).toEqual([
    "Which launch options?",
  ]);
  await click("Launch TF2");
  expect(api.launchTf2).not.toHaveBeenCalled();
  expect(element('[data-testid="launch-sync-review"]').textContent).toContain(
    "+exec overrides/execs_preload",
  );
  expect(element('[data-choice="profile"]').textContent).toContain("Restarts Steam");
  await answer("profile");
  expect(api.launchTf2).toHaveBeenCalledExactlyOnceWith(true, "review", false);
});

it("reviews missing launch options when Steam is closed", async () => {
  vi.mocked(api.getLaunchSyncStatus).mockResolvedValue({
    profileOptions: "-novid",
    steamOptions: "",
    inSync: false,
    steamRunning: false,
    reviewToken: "closed-review",
  });
  await click("Launch TF2");
  expect(box.querySelector('[data-testid="launch-sync-review"]')).not.toBeNull();
  expect(api.launchTf2).not.toHaveBeenCalled();
  await answer("profile");
  expect(api.launchTf2).toHaveBeenCalledExactlyOnceWith(true, "closed-review", false);
});

it("can adopt Steam options without replacing them", async () => {
  vi.mocked(api.getLaunchSyncStatus).mockResolvedValue({
    profileOptions: "-novid",
    steamOptions: "-console",
    inSync: false,
    steamRunning: true,
    reviewToken: "adopt-review",
  });
  await click("Launch TF2");
  await answer("steam");
  // The choice stays lit for a moment.
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(box.querySelector('[data-testid="launch-sync-review"]')).toBeNull();
  expect(api.launchTf2).toHaveBeenCalledExactlyOnceWith(false, "adopt-review", true);
});

it("keeps execs open while an update installs or TF2 is being launched", async () => {
  const lifecycle = vi.spyOn(api, "getLifecycleStatus");
  lifecycle.mockResolvedValue({
    launchingTf2: false,
    launchingDeadlock: false,
    installingUpdate: true,
    steamVerification: false,
  });
  await act(async () => vi.advanceTimersByTimeAsync(5001));
  await act(async () => close({ preventDefault: vi.fn() }));
  expect(button("Continue").disabled).toBe(true);
  await click("Cancel");

  lifecycle.mockResolvedValue({
    launchingTf2: false,
    launchingDeadlock: false,
    installingUpdate: false,
    steamVerification: false,
  });
  await act(async () => vi.advanceTimersByTimeAsync(5001));
  vi.mocked(api.launchTf2).mockReturnValue(new Promise(() => {}));
  await click("Launch TF2");
  await act(async () => close({ preventDefault: vi.fn() }));
  expect(button("Continue").disabled).toBe(true);
  expect(native.destroy).not.toHaveBeenCalled();
});

it("frees the uninstall controls when the pending changes review is cancelled", async () => {
  const uninstall = vi.spyOn(api, "uninstallExecs");
  vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  await clickMinimal();
  await clickId("app-settings-open");
  await clickId("uninstall-start");
  await clickId("uninstall-confirm");
  expect(button("Uninstalling…").disabled).toBe(true);
  await click("Cancel");
  expect(element<HTMLButtonElement>('[data-testid="uninstall-start"]').disabled).toBe(false);
  expect(box.textContent).not.toContain("Uninstalling…");
  expect(uninstall).not.toHaveBeenCalled();
});

it("asks about unsaved changes before tidying up again, then reloads the profiles", async () => {
  const tidyUp = vi.spyOn(api, "tidyUpAgain");
  vi.spyOn(api, "applyHudOptions").mockRejectedValue(Error("HUD refused"));
  await clickMinimal();
  await clickId("app-settings-open");
  await clickId("storage-tidy-up");
  expect(tidyUp).not.toHaveBeenCalled();

  vi.mocked(api.getProfileLibrary).mockClear();
  await click("Discard and continue");
  expect(tidyUp).toHaveBeenCalledOnce();
  expect(api.getProfileLibrary).toHaveBeenCalled();
});

it("reports a guide page the system cannot open", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {
    invoke: vi.fn().mockRejectedValue("No browser found"),
  });
  await clickId("guide-open");
  expect(box.textContent).toContain("No browser found");
});
