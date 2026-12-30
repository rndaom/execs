// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppStatusProvider } from "./hooks/useAppStatus";
import { AutosaveActivity, AutosaveDiscard, AutosavePending } from "./hooks/useAutosave";
import { LaunchPane } from "./LaunchPane";
import { LAUNCH_PRESETS, type LaunchSteamSync, type SteamWriteStatus } from "./lib/launch-ui";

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
/** An option's pill, by its name. */
function pill(name: string): HTMLButtonElement | undefined {
  return [...box.querySelectorAll<HTMLButtonElement>(".panel-pill")].find(
    (entry) => entry.dataset.setting === name,
  );
}
function needPill(name: string): HTMLButtonElement {
  const found = pill(name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}
const isOn = (name: string) => needPill(name).getAttribute("aria-pressed") === "true";
async function toggle(name: string) {
  await act(async () => {
    needPill(name).focus();
    needPill(name).click();
  });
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
  it("turns the player's own option off with its quoted value and on again", async () => {
    await render();
    await toggle('+exec "my config.cfg"');
    expect(draft).toBe("-novid -particles 1");
    expect(isOn('+exec "my config.cfg"')).toBe(false);
    expect(document.activeElement).toBe(needPill('+exec "my config.cfg"'));
    expect(save).not.toHaveBeenCalled();
    await debounce();
    expect(save).toHaveBeenCalledTimes(1);
    await toggle('+exec "my config.cfg"');
    expect(draft).toBe('-novid -particles 1 +exec "my config.cfg"');
    profileId = "profile-b";
    draft = saved = "-novid";
    await render();
    expect(pill('+exec "my config.cfg"')).toBeUndefined();
  });

  it("keeps a half-filled number while hidden and only autosaves after Add", async () => {
    await render();
    await click('[data-testid="launch-more"]');
    await toggle("Refresh rate");
    expect(document.activeElement).toBe(element('[data-testid="launch-value-refresh"]'));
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
    expect(needPill("Refresh rate").textContent).toBe("Refresh rate144 Hz");
    expect(document.activeElement).toBe(needPill("Refresh rate"));
    await debounce();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("closes a number with Escape and never carries it into another profile", async () => {
    await render();
    await click('[data-testid="launch-more"]');
    await toggle("Monitor");
    await act(async () =>
      element('[data-testid="launch-value-displayindex"]').dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(box.querySelector(".launch-values")).toBeNull();
    expect(document.activeElement).toBe(needPill("Monitor"));
    expect([...pending.values()].some(Boolean)).toBe(false);
    await toggle("Monitor");
    profileId = "profile-b";
    await render();
    expect(box.querySelector(".launch-values")).toBeNull();
    expect(draft).toBe(saved);
    expect([...pending.values()].some(Boolean)).toBe(false);
  });

  it("keeps the string and the pills live while TF2 runs, then saves the retained draft on unlock", async () => {
    running = true;
    await render();
    await input("textarea", '-novid +exec "my config.cfg" -console');
    expect(isOn("Console")).toBe(true);
    await toggle("Skip intro");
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
      "Steam has different options. Close it",
    );
    sync = { ...sync, inSync: true, steamRunning: false };
    status = "written";
    await render();
    expect(element('[data-testid="launch-steam-status"]').textContent).toBe("In Steam");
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
  });

  it("reports an unsaved draft and ignores a comparison made for other options", async () => {
    sync = { profileOptions: saved, steamOptions: saved, inSync: true, steamRunning: false };
    running = true;
    await render();
    await input("textarea", "-novid");
    expect(element('[data-testid="launch-steam-status"]').textContent).toBe(
      "Saves after TF2 closes.",
    );
    saved = "-novid";
    await render();
    expect(element('[data-testid="launch-steam-status"]').textContent).not.toContain("In Steam");
  });

  it("copies the exact raw sequence and leaves ambiguous commands to raw editing", async () => {
    draft = '+exec "cfg;name.cfg"; +echo "-an argument"';
    saved = draft;
    await render();
    expect(needPill("Console").disabled).toBe(true);
    expect(element('[data-testid="launch-text-only"]')).toBeTruthy();
    await click('[data-testid="launch-copy"]');
    expect(clipboard).toHaveBeenCalledWith(draft);
    expect(element('[data-testid="launch-copy"]').textContent).toContain("Copied");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the pills as they were while a quoted text is half typed", async () => {
    await render();
    await input("textarea", '-novid -console +exec "my');
    expect(isOn("Skip intro")).toBe(true);
    expect(needPill("Skip intro").disabled).toBe(true);
    await input("textarea", '-novid -console +exec "my config.cfg"');
    expect(isOn("Console")).toBe(true);
    expect(needPill("Skip intro").disabled).toBe(false);
  });

  it("says to paste the options into Steam when execs can't write them", async () => {
    sync = { profileOptions: saved, steamOptions: null, inSync: false, steamRunning: false };
    await render();
    expect(element('[data-testid="launch-steam-status"]').textContent).toContain(
      "Paste them into Steam yourself",
    );
    expect(box.querySelector('[data-testid="launch-steam-retry"]')).toBeNull();
  });

  it("adds and removes width and height together", async () => {
    await render();
    await click('[data-testid="launch-more"]');
    await toggle("Resolution");
    await input('[data-testid="launch-value-width"]', "1920");
    expect(element<HTMLButtonElement>('[data-testid="launch-add-submit"]').disabled).toBe(true);
    await input('[data-testid="launch-value-height"]', "1080");
    await click('[data-testid="launch-add-submit"]');
    expect(draft).toBe('-novid +exec "my config.cfg" -particles 1 -w 1920 -h 1080');
    expect(needPill("Resolution").textContent).toBe("Resolution1920 × 1080");
    await toggle("Resolution");
    expect(draft).toBe('-novid +exec "my config.cfg" -particles 1');
    await toggle("Resolution");
    expect(element<HTMLInputElement>('[data-testid="launch-value-width"]').value).toBe("1920");
    expect(element<HTMLInputElement>('[data-testid="launch-value-height"]').value).toBe("1080");
  });

  it("gives an option back as it was", async () => {
    draft = "-particles 512";
    saved = draft;
    await render();
    await toggle("Fewer beams");
    expect(draft).toBe("");
    await toggle("Fewer beams");
    expect(draft).toBe("-particles 512");
  });

  it("shows the common options first, any one in use, and all of them after More", async () => {
    draft = saved = "-novid -condebug";
    await render();
    expect(pill("Monitor")).toBeUndefined();
    expect(isOn("Console log")).toBe(true);
    await toggle("Console log");
    expect(isOn("Console log")).toBe(false);
    await click('[data-testid="launch-more"]');
    expect(box.querySelectorAll(".panel-pill")).toHaveLength(LAUNCH_PRESETS.length);
    expect(isOn("Monitor")).toBe(false);
  });

  it("puts one display mode in place of the other", async () => {
    draft = saved = "-sw -novid";
    await render();
    expect(isOn("Windowed")).toBe(true);
    await toggle("Fullscreen");
    expect(draft).toBe("-novid -fullscreen");
    expect(isOn("Windowed")).toBe(false);
    expect(box.querySelector('[data-testid="launch-remembered"]')).toBeNull();
  });

  it("says what TF2 keeps once such an option is off", async () => {
    draft = saved = "-novid -console";
    await render();
    expect(box.querySelector('[data-testid="launch-remembered"]')).toBeNull();
    await toggle("Skip intro");
    expect(box.querySelector('[data-testid="launch-remembered"]')).toBeNull();
    await toggle("Console");
    expect(element('[data-testid="launch-remembered"]').textContent).toBe(
      "TF2 keeps the console on. Turn it off in its Advanced options.",
    );
    await toggle("Console");
    expect(box.querySelector('[data-testid="launch-remembered"]')).toBeNull();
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
