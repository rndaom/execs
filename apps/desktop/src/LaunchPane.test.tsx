// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppStatusProvider } from "./hooks/useAppStatus";
import { AutosaveActivity, AutosaveDiscard, AutosavePending } from "./hooks/useAutosave";
import { LaunchPane } from "./LaunchPane";
import type { LaunchSteamSync, SteamWriteStatus } from "./lib/launch-ui";

let root: Root;
let box: HTMLDivElement;
let draft: string;
let saved: string;
let profileId: string;
let running: boolean;
let active: boolean;
let status: SteamWriteStatus | null;
let sync: LaunchSteamSync | null;
let discard: { current: boolean };
const pending = new Map<string, boolean>();
const reportPending = (id: string, value: boolean) => {
  pending.set(id, value);
};
const save = vi.fn<() => Promise<boolean>>();
const adopt = vi.fn<(token: string) => Promise<boolean>>();
const writeSteam = vi.fn<(token: string) => Promise<boolean>>();
let reviewedActions = false;
const clipboard = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("navigator", { clipboard: { writeText: clipboard } });
  clipboard.mockReset().mockResolvedValue(undefined);
  save.mockReset().mockResolvedValue(true);
  adopt.mockReset().mockResolvedValue(true);
  writeSteam.mockReset().mockResolvedValue(true);
  reviewedActions = false;
  draft = '-novid +exec "my config.cfg" -particles 1';
  saved = draft;
  profileId = "profile-a";
  running = false;
  active = true;
  status = null;
  sync = null;
  discard = { current: false };
  pending.clear();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  discard.current = true;
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderPane() {
  root.render(
    <AppStatusProvider value={{ running, busy: false, error: null, setError: () => {} }}>
      <AutosaveDiscard.Provider value={discard}>
        <AutosaveActivity.Provider value={active}>
          <AutosavePending.Provider value={reportPending}>
            <LaunchPane
              profileId={profileId}
              active={active}
              onAdoptSteam={reviewedActions ? adopt : undefined}
              onWriteSteam={reviewedActions ? writeSteam : undefined}
              value={draft}
              saved={saved}
              steamWrite={status}
              steamSync={sync}
              onChange={(next) => {
                draft = next;
                renderPane();
              }}
              onSave={save}
            />
          </AutosavePending.Provider>
        </AutosaveActivity.Provider>
      </AutosaveDiscard.Provider>
    </AppStatusProvider>,
  );
}
async function render() {
  await act(async () => renderPane());
}
function element<T extends HTMLElement>(selector: string): T {
  const value = box.querySelector<T>(selector);
  if (!value) throw new Error(`Missing ${selector}`);
  return value;
}
/** A choice of the open catalog, by its name. */
function preset(label: string): HTMLButtonElement | undefined {
  return [
    ...box.querySelectorAll<HTMLButtonElement>('[data-testid="launch-catalog"] .panel-row'),
  ].find((entry) => entry.textContent?.startsWith(label));
}
function needPreset(label: string): HTMLButtonElement {
  const found = preset(label);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}
async function click(selector: string) {
  await act(async () => element(selector).click());
}
async function input(selector: string, value: string) {
  await act(async () => {
    const target = element<HTMLInputElement | HTMLTextAreaElement>(selector);
    const prototype =
      target instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(target, value);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function debounce() {
  await act(async () => vi.advanceTimersByTimeAsync(701));
}

describe("Launch workspace", () => {
  it("removes an option with its quoted value, retains neighbors, and preserves keyboard focus", async () => {
    await render();
    await click("button[aria-label='Remove +exec \"my config.cfg\"']");
    expect(draft).toBe("-novid -particles 1");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove Reduce beam count");
    expect(save).not.toHaveBeenCalled();
    await debounce();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("retains a guided value while hidden and only autosaves after Add", async () => {
    await render();
    await click('[data-testid="launch-add-open"]');
    expect(document.activeElement).toBe(needPreset("Disable joystick"));
    await act(async () => needPreset("Refresh rate").click());
    await input('[data-testid="launch-value-refresh"]', "144");
    expect(element<HTMLButtonElement>('[data-testid="launch-steam-retry"]').disabled).toBe(true);
    await debounce();
    expect(save).not.toHaveBeenCalled();
    expect([...pending.values()].some(Boolean)).toBe(true);
    active = false;
    await render();
    active = true;
    await render();
    expect(element<HTMLInputElement>('[data-testid="launch-value-refresh"]').value).toBe("144");
    await click('[data-testid="launch-add-submit"]');
    expect(draft).toBe('-novid +exec "my config.cfg" -particles 1 -freq 144');
    expect(document.activeElement).toBe(element('[data-testid="launch-add-open"]'));
    await debounce();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("cancels an addition with Escape and never carries it into another profile", async () => {
    await render();
    await click('[data-testid="launch-add-open"]');
    await act(async () => needPreset("Open developer console").click());
    await act(async () =>
      needPreset("Open developer console").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(preset("Open developer console")).toBeUndefined();
    expect(document.activeElement).toBe(element('[data-testid="launch-add-open"]'));
    expect([...pending.values()].some(Boolean)).toBe(false);
    await click('[data-testid="launch-add-open"]');
    await act(async () => needPreset("Open developer console").click());
    profileId = "profile-b";
    await render();
    expect(preset("Open developer console")).toBeUndefined();
    expect(draft).toBe(saved);
    expect([...pending.values()].some(Boolean)).toBe(false);
  });

  it("keeps raw editing and chip edits live while TF2 runs, then saves the retained draft on unlock", async () => {
    running = true;
    await render();
    await input("textarea", '-novid +exec "my config.cfg" -console');
    await click('button[aria-label="Remove Skip intro video"]');
    expect(element<HTMLTextAreaElement>("textarea").disabled).toBe(false);
    expect(element<HTMLButtonElement>('[data-testid="launch-steam-retry"]').disabled).toBe(true);
    await debounce();
    expect(save).not.toHaveBeenCalled();
    expect(draft).toBe('+exec "my config.cfg" -console');
    running = false;
    await render();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("awaits retry, handles false outcomes, and uses the same save path without duplicate requests", async () => {
    let settle: ((outcome: boolean) => void) | undefined;
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    sync = { profileOptions: saved, steamOptions: "-novid", inSync: false, steamRunning: false };
    await render();
    expect(element('[data-testid="launch-steam-status"]').textContent).toContain(
      "different options",
    );
    await click('[data-testid="launch-steam-retry"]');
    expect(save).toHaveBeenCalledTimes(1);
    expect(element<HTMLButtonElement>('[data-testid="launch-steam-retry"]').disabled).toBe(true);
    expect(element('[data-testid="launch-steam-status"]').textContent).toContain("Checking");
    await click('[data-testid="launch-steam-retry"]');
    await debounce();
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => settle?.(false));
    expect(element('[data-testid="launch-steam-status"]').textContent).toContain(
      "Could not confirm",
    );
    expect(box.querySelector('[role="alert"]')).toBeNull();
    sync = { ...sync, steamRunning: true };
    status = "steam_open";
    await render();
    await click('[data-testid="launch-steam-retry"]');
    expect(save).toHaveBeenCalledTimes(2);
    expect(element('[data-testid="launch-steam-status"]').textContent).toContain(
      "Steam has different options and is open",
    );
    sync = { ...sync, inSync: true, steamRunning: false };
    status = "written";
    await render();
    expect(element('[data-testid="launch-steam-status"]').textContent).toBe(
      "Saved to this profile and in Steam.",
    );
    expect(box.querySelector('[data-testid="launch-steam-retry"]')).toBeNull();
  });

  it("never reports Steam as updated because the options were copied", async () => {
    sync = { profileOptions: saved, steamOptions: "-novid", inSync: false, steamRunning: true };
    await render();
    await click('[data-testid="launch-copy"]');
    expect(element('[data-testid="launch-copy"]').textContent).toContain("Copied");
    expect(element('[data-testid="launch-steam-status"]').textContent).toContain(
      "different options",
    );
    expect(element('[data-testid="launch-steps"]').textContent).toContain("Steam");
  });

  it("reports an unsaved draft and ignores a comparison made for other options", async () => {
    sync = { profileOptions: saved, steamOptions: saved, inSync: true, steamRunning: false };
    running = true;
    await render();
    await input("textarea", "-novid");
    expect(element('[data-testid="launch-steam-status"]').textContent).toBe(
      "Not saved yet. Saves to this profile after TF2 closes.",
    );
    saved = "-novid";
    await render();
    expect(element('[data-testid="launch-steam-status"]').textContent).not.toContain("in Steam");
  });

  it("copies the exact raw sequence and leaves ambiguous commands to raw editing", async () => {
    draft = '+exec "cfg;name.cfg"; +echo "-an argument"';
    saved = draft;
    await render();
    expect(box.querySelector('[data-testid="launch-current"]')).toBeNull();
    expect(element<HTMLButtonElement>('[data-testid="launch-add-open"]').disabled).toBe(true);
    await click('[data-testid="launch-copy"]');
    expect(clipboard).toHaveBeenCalledWith(draft);
    expect(element('[data-testid="launch-copy"]').textContent).toContain("Copied");
    expect(save).not.toHaveBeenCalled();
  });

  it("shows manual Steam steps only when its write did not complete", async () => {
    await render();
    expect(box.querySelector('[data-testid="launch-steps"]')).toBeNull();
    status = "steam_open";
    await render();
    expect(element('[data-testid="launch-steps"]').textContent).toContain("Steam");
    status = null;
    sync = { profileOptions: saved, steamOptions: null, inSync: false, steamRunning: false };
    await render();
    expect(element('[data-testid="launch-steps"]').textContent).toContain("Steam");
    expect(box.querySelector('[data-testid="launch-steam-retry"]')).toBeNull();
    sync = null;
    status = "written";
    await render();
    expect(box.querySelector('[data-testid="launch-steps"]')).toBeNull();
  });

  it("adds width and height together and prevents duplicate guided options", async () => {
    await render();
    await click('[data-testid="launch-add-open"]');
    expect(preset("Skip intro video")).toBeUndefined();
    await act(async () => needPreset("Resolution").click());
    await input('[data-testid="launch-value-width"]', "1920");
    await input('[data-testid="launch-value-height"]', "1080");
    await click('[data-testid="launch-add-submit"]');
    expect(draft).toBe('-novid +exec "my config.cfg" -particles 1 -w 1920 -h 1080');
    await click('[data-testid="launch-add-open"]');
    expect(preset("Resolution")).toBeUndefined();
  });

  it("lists every option, searches by documented purpose, and guards conflicting display modes", async () => {
    await render();
    await click('[data-testid="launch-add-open"]');
    expect(preset("Display index")).toBeDefined();
    await input(".panel-find input", "display index");
    expect(needPreset("Display index").textContent).toContain("Linux");
    expect(preset("Resolution")).toBeUndefined();
    await act(async () => needPreset("Display index").click());
    await input('[data-testid="launch-value-displayindex"]', "0");
    await click('[data-testid="launch-add-submit"]');
    expect(draft).toContain("-displayindex 0");

    draft = `${draft} -windowed`;
    saved = draft;
    await render();
    await click('[data-testid="launch-add-open"]');
    await input(".panel-find input", "fullscreen");
    expect(needPreset("Fullscreen mode").disabled).toBe(true);
    expect(needPreset("Fullscreen mode").textContent).toContain("Remove -windowed first");
  });
});

it("adopts the reviewed Steam options with one action and never uses the autosave writer", async () => {
  reviewedActions = true;
  sync = {
    profileOptions: saved,
    steamOptions: "-console",
    inSync: false,
    steamRunning: true,
    reviewToken: "review-a",
  };
  await render();
  await click('[data-testid="launch-steam-adopt"]');
  expect(adopt).toHaveBeenCalledExactlyOnceWith("review-a");
  expect(save).not.toHaveBeenCalled();
  expect(writeSteam).not.toHaveBeenCalled();
});

it("closes Steam replacement review when the pane hides or the profile changes", async () => {
  reviewedActions = true;
  sync = {
    profileOptions: saved,
    steamOptions: "-console",
    inSync: false,
    steamRunning: false,
    reviewToken: "review-a",
  };
  await render();
  await click('[data-testid="launch-steam-retry"]');
  expect(document.body.textContent).toContain("Replace Steam launch options?");
  active = false;
  await render();
  expect(document.body.textContent).not.toContain("Replace Steam launch options?");
  active = true;
  await render();
  await click('[data-testid="launch-steam-retry"]');
  profileId = "profile-b";
  await render();
  expect(document.body.textContent).not.toContain("Replace Steam launch options?");
  expect(writeSteam).not.toHaveBeenCalled();
});

it("offers only a fresh check while Steam is open, because execs never writes then", async () => {
  reviewedActions = true;
  sync = {
    profileOptions: saved,
    steamOptions: "-console",
    inSync: false,
    steamRunning: true,
    reviewToken: "review-a",
  };
  await render();
  expect(element('[data-testid="launch-steam-retry"]').textContent).toBe("Refresh");
  await click('[data-testid="launch-steam-retry"]');
  expect(document.body.textContent).not.toContain("Replace Steam launch options?");
  expect(save).toHaveBeenCalledTimes(1);
  expect(writeSteam).not.toHaveBeenCalled();
  sync = { ...sync, steamRunning: false };
  await render();
  expect(element('[data-testid="launch-steam-retry"]').textContent).toBe(
    "Use this profile's options",
  );
  expect(element('[data-testid="launch-steam-compare"]').textContent).toContain("-console");
});
