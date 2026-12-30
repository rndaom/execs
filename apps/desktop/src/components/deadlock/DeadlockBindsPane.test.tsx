// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConfigDraft } from "../../deadlock-scene/useConfigDraft";
import { AUTOSAVE_DELAY_MS } from "../../hooks/useAutosave";
import type { DeadlockBindsConfig, DeadlockProfileDetail } from "../../lib/bridge";
import {
  deadlockBindParts,
  deadlockBindsFromParts,
  emptyDeadlockBindsConfig,
} from "../../lib/deadlock-binds-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockBindsPane } from "./DeadlockBindsPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;
const saved = vi.fn<(config: DeadlockBindsConfig) => void>();

beforeEach(() => {
  vi.useFakeTimers();
  saved.mockReset();
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
});

async function makeDetail(binds: DeadlockBindsConfig = emptyDeadlockBindsConfig()) {
  const api = createPreviewApi("deadlock-binds");
  const active = await api.getDeadlockProfileDetail();
  return api.setDeadlockBindsConfig(binds, active?.id ?? "");
}

function Shown({ detail: given, busy }: { detail: DeadlockProfileDetail; busy: boolean }) {
  const [written, setWritten] = useState({ over: given, detail: given });
  const detail = written.over === given ? written.detail : given;
  const draft = useConfigDraft<DeadlockBindsConfig>({
    profileId: detail.id,
    tab: "binds",
    seed: detail.binds,
    split: deadlockBindParts,
    join: deadlockBindsFromParts,
    locked: false,
    save: async (action) => Boolean(await action()),
    write: async (config) => {
      saved(config);
      const next = { ...detail, binds: config };
      setWritten({ over: given, detail: next });
      return next;
    },
    name: () => "bind",
  });
  return <DeadlockBindsPane detail={detail} draft={draft} active busy={busy} />;
}

const show = (detail: DeadlockProfileDetail, busy = false) =>
  act(async () => root.render(<Shown detail={detail} busy={busy} />));
const autosave = () => act(async () => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS));
const at = (id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (id: string) =>
  act(async () => {
    const target = at(id);
    if (!target) throw new Error(`no ${id}`);
    target.click();
  });
const named = (label: string) =>
  box.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const word = (text: string, within = "") =>
  act(async () => {
    const button = [...box.querySelectorAll<HTMLButtonElement>(`${within} button`)].find(
      (entry) => entry.textContent?.trim() === text,
    );
    if (!button) throw new Error(`no button ${text}`);
    button.click();
  });
const press = (key: string, code: string, more: KeyboardEventInit = {}) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, ...more }));
  });
const type = (selector: string, value: string) =>
  act(async () => {
    const input = box.querySelector<HTMLInputElement>(selector);
    if (!input) throw new Error(`no ${selector}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const command = (value: string) => type('[data-testid="bind-custom-command"]', value);

describe("DeadlockBindsPane", () => {
  it("shows a console bind made in the game when the profile has no binds", async () => {
    const detail = await makeDetail();
    // The app leaves empty maps out of what it sends.
    detail.binds = {};
    detail.bindsStatus.live = { consoleBinds: { F8: "disconnect" } };
    await show(detail);
    expect(box.textContent).toContain("disconnect");
    expect(box.textContent).toContain("Set in Deadlock");
  });

  it("keeps unsaved binds when another save refreshes the profile", async () => {
    const detail = await makeDetail({
      actions: { DownDash: { key: "K" }, AbilityMelee: { key: "Q" } },
      consoleBinds: {},
    });
    const keys = () => at("bind-key-DownDash")?.textContent;

    await show(detail);
    await click("bind-record-DownDash");
    await press("l", "KeyL");
    expect(keys()).toContain("L");

    await show(structuredClone(detail));
    expect(keys()).toContain("L");

    await show({
      ...structuredClone(detail),
      binds: { actions: { AbilityMelee: { key: "U" } }, consoleBinds: {} },
    });
    expect(keys()).toContain("L");
    expect(at("bind-key-AbilityMelee")?.textContent).toContain("U");

    await show({ ...structuredClone(detail), id: "another-profile" });
    expect(keys()).toContain("K");
  });

  it("records a key with a modifier and saves it without a button", async () => {
    await show(await makeDetail());
    expect(at("bind-row-DownDash")).toBeNull();
    await word("Movement", ".panel-tabs");
    await click("bind-record-DownDash");
    await press("k", "KeyK", { shiftKey: true });
    expect(at("bind-key-DownDash")?.textContent).toContain("Shift + K");
    expect(saved).not.toHaveBeenCalled();
    await autosave();
    expect(saved).toHaveBeenLastCalledWith({
      actions: { DownDash: { key: "K", modifier: "SHIFT" } },
      consoleBinds: {},
    });
  });

  it("adds a second key, takes one away and goes back to the game's own", async () => {
    await show(await makeDetail());
    await click("bind-add-Reload");
    await press("F9", "F9");
    expect(at("bind-key-Reload")?.textContent).toContain("F9");
    expect(at("bind-add-Reload")).toBeNull();

    await act(async () => named("Remove F9 from Reload")?.click());
    expect(at("bind-key-Reload")?.textContent).not.toContain("F9");

    await click("bind-reset-Reload");
    expect(at("bind-reset-Reload")).toBeNull();
    await autosave();
    expect(at("bind-key-Reload")?.textContent).toContain("R");
  });

  it("asks before a key that something else uses is taken", async () => {
    await show(await makeDetail());
    await click("bind-record-Ability1");
    await press("r", "KeyR");
    expect(at("bind-row-Ability1")?.textContent).toContain("R is bound to Reload");
    await word("Cancel", '[data-testid="bind-conflict-Ability1"]');
    expect(at("bind-conflict-Ability1")).toBeNull();
    await autosave();
    expect(saved).not.toHaveBeenCalled();

    await click("bind-record-Ability1");
    await press("r", "KeyR");
    await word("Use anyway", '[data-testid="bind-conflict-Ability1"]');
    await autosave();
    expect(saved).toHaveBeenLastCalledWith({
      actions: { Ability1: { key: "R" } },
      consoleBinds: {},
    });

    await click("bind-record-Ability2");
    await press("f", "KeyF");
    expect(at("bind-row-Ability2")?.textContent).toContain("F is bound to Parry");
    await word("Use for both", '[data-testid="bind-conflict-Ability2"]');
    expect(at("bind-key-Ability2")?.textContent).toContain("F");
  });

  it("records a key for a command, and resets everything at once", async () => {
    await show(await makeDetail());
    expect(at("deadlock-binds-reset-all")).toBeNull();
    await word("Custom", ".panel-tabs");
    await command("disconnect");
    await click("bind-record-command");
    await press("F8", "F8");
    await autosave();
    expect(saved).toHaveBeenLastCalledWith({ actions: {}, consoleBinds: { F8: "disconnect" } });
    expect(at("deadlock-binds-reset-all")?.textContent).toBe("Reset all (1)");

    await click("deadlock-binds-reset-all");
    expect(at("deadlock-binds-reset-all")).toBeNull();
    expect(at("bind-row-command-F8")).toBeNull();
  });

  it("checks a command's key and explains keys it cannot use", async () => {
    await show(await makeDetail());
    await command("disconnect");
    await click("bind-record-command");
    const row = () => at("bind-row-command")?.textContent;
    expect(row()).toContain("Press a key · Esc cancels");
    await press("MediaPlayPause", "MediaPlayPause");
    expect(row()).toContain("That key cannot be bound in Deadlock.");

    await press("r", "KeyR");
    expect(row()).toContain("R is bound to Reload");
    await word("Use anyway", '[data-testid="bind-conflict-command"]');
    await autosave();
    expect(saved).toHaveBeenLastCalledWith({ actions: {}, consoleBinds: { R: "disconnect" } });

    await command("toggleconsole");
    await click("bind-record-command");
    await press("r", "KeyR");
    expect(row()).toContain("disconnect");
    // The key runs one command, so this one takes it.
    expect(row()).toContain("Use here");
  });

  it("finds an action by its name or its key", async () => {
    await show(await makeDetail());
    const search = 'input[placeholder="Search actions or keys"]';
    await type(search, "reload");
    expect(at("bind-row-Reload")).not.toBeNull();
    expect(at("bind-row-DownDash")).toBeNull();
    await type(search, "no such thing");
    expect(at("deadlock-binds-empty")?.textContent).toBe('Nothing found for "no such thing".');
  });

  it("sets how one ability is cast and goes back", async () => {
    await show(await makeDetail());
    await word("Casting");
    const [first] = box.querySelectorAll(
      'fieldset[aria-label="Ability 1"] button:not([aria-pressed="true"])',
    );
    await act(async () => (first as HTMLButtonElement).click());
    await autosave();
    expect(Object.keys(saved.mock.lastCall?.[0] ?? {})).toContain("abilityQuickCast1");
    await act(async () => named("Reset Ability 1 quick cast")?.click());
    expect(named("Reset Ability 1 quick cast")).toBeNull();
  });

  it("names the action on every key, and records nothing while something else is done", async () => {
    const detail = await makeDetail();
    await show(detail);
    expect(at("bind-record-Reload")?.getAttribute("aria-label")).toBe("Change R for Reload");
    expect(at("bind-add-Reload")?.getAttribute("aria-label")).toBe("Add a key for Reload");
    await show(detail, true);
    expect((at("bind-record-Reload") as HTMLButtonElement).disabled).toBe(true);
  });
});
