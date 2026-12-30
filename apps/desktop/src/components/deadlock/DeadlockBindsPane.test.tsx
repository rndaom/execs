// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConfigDraft } from "../../deadlock-scene/useConfigDraft";
import { AUTOSAVE_DELAY_MS } from "../../hooks/useAutosave";
import {
  choose,
  clearKey,
  clickOn,
  does,
  drawn,
  moveFrom,
  press,
  searchFor,
  setKey,
  waitFor,
} from "../../lib/binds-test-helpers";
import type { DeadlockBindsConfig, DeadlockProfileDetail } from "../../lib/bridge";
import {
  DEADLOCK_BIND_ACTIONS,
  deadlockBindParts,
  deadlockBindsFromParts,
  emptyDeadlockBindsConfig,
} from "../../lib/deadlock-binds-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { type FoundSetting, FoundSettingContext } from "../../scene/panel/found";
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

type Look = { busy?: boolean; found?: FoundSetting | null };

function Shown({
  detail: given,
  busy = false,
  found = null,
}: Look & { detail: DeadlockProfileDetail }) {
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
  const [seen, setSeen] = useState<FoundSetting | null>(null);
  return (
    <FoundSettingContext.Provider
      value={{ found: found === seen ? null : found, onShown: () => setSeen(found) }}
    >
      <DeadlockBindsPane detail={detail} draft={draft} active busy={busy} />
    </FoundSettingContext.Provider>
  );
}

const show = (detail: DeadlockProfileDetail, look: Look = {}) =>
  act(async () => root.render(<Shown detail={detail} {...look} />));
const autosave = () => act(async () => vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS));
const at = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const named = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
/** A button, or something in a menu, by its text. */
const word = (text: string) =>
  clickOn(
    [...document.querySelectorAll<HTMLElement>("button, [role^=menuitem]")].find(
      (entry) => entry.textContent?.trim() === text,
    ) ?? null,
  );
const title = () => at("bind-menu")?.querySelector("header b")?.textContent;
const wrote = (config: DeadlockBindsConfig) =>
  expect(saved).toHaveBeenLastCalledWith({ actions: {}, consoleBinds: {}, ...config });

/** Everything on one key, with a second key and a held one. */
const CROWDED: DeadlockBindsConfig = {
  actions: {
    Reload: { key: "K", key2: "MOUSE4" },
    DownDash: { key: "K", modifier: "ALT" },
  },
  consoleBinds: { K: "disconnect" },
};

describe("DeadlockBindsPane", () => {
  it("shows both keys of an action, and what a key does with another one held", async () => {
    await show(await makeDetail(CROWDED));
    expect(does("k")).toBe("Reload, disconnect, Alt + Down dash");
    expect(does("mouse4")).toContain("Reload");
    expect(drawn("k").querySelector("small")?.textContent).toBe("KAlt");
    // With one thing it does by itself, there is room for the other as well.
    expect(drawn("1").querySelector("em")?.textContent).toBe("Upgrade");
    expect(does("escape")).toBe("Menu");

    await clickOn(drawn("k"));
    expect(title()).toBe("Reload");
    await clickOn(named("Alt + Down dash"));
    expect(title()).toBe("Alt + Down dash");
  });

  it("shows a console bind made in the game, and leaves it there", async () => {
    const detail = await makeDetail();
    // The app leaves empty maps out of what it sends.
    detail.binds = {};
    detail.bindsStatus.live = { consoleBinds: { F8: "disconnect" } };
    await show(detail);
    expect(does("f8")).toBe("disconnect");
    expect(drawn("f8").title).toBe("disconnect (set in Deadlock)");
    await clickOn(drawn("f8"));
    expect(at("bind-choice-nothing")).toBeNull();
    expect(at("bind-choice-move")).toBeNull();
  });

  it("names what the game has on a key and never writes it", async () => {
    const detail = await makeDetail();
    detail.bindsStatus.live = { actions: { HideoutPhotoMode: { key: "F9" } }, consoleBinds: {} };
    await show(detail);
    expect(does("f9")).toBe("not bound");
    expect(drawn("f9").title).toBe("Also hideout photo mode");
    await setKey("f9", "down dash", "DownDash");
    await autosave();
    wrote({ actions: { DownDash: { key: "F9" } } });
  });

  it("keeps unsaved binds when another save refreshes the profile", async () => {
    const detail = await makeDetail({
      actions: { DownDash: { key: "K" }, AbilityMelee: { key: "O" } },
      consoleBinds: {},
    });
    await show(detail);
    await moveFrom("k");
    await press("l", "KeyL");
    expect(does("l")).toBe("Down dash");
    expect(does("k")).toBe("not bound");

    await show(structuredClone(detail));
    expect(does("l")).toBe("Down dash");

    await show({
      ...structuredClone(detail),
      binds: { actions: { AbilityMelee: { key: "U" } }, consoleBinds: {} },
    });
    expect(does("l")).toBe("Down dash");
    expect(does("u")).toBe("Melee");

    await show({ ...structuredClone(detail), id: "another-profile" });
    expect(does("k")).toBe("Down dash");
  });

  it("waits for a key with a modifier and saves it without a button", async () => {
    await show(await makeDetail());
    await waitFor("down dash", "DownDash");
    expect(at("bind-waiting")?.textContent).toContain("Down dash");
    await press("k", "KeyK", { shiftKey: true });
    expect(does("k")).toBe("Shift + Down dash");
    expect(saved).not.toHaveBeenCalled();
    await autosave();
    wrote({ actions: { DownDash: { key: "K", modifier: "SHIFT" } } });
  });

  it("adds a second key, takes one away and goes back to the game's own", async () => {
    await show(await makeDetail());
    await setKey("f9", "reload", "Reload");
    await autosave();
    expect(does("r")).toContain("Reload");
    wrote({ actions: { Reload: { key: "R", key2: "F9" } } });

    await clearKey("f9");
    expect(does("f9")).toBe("not bound");
    await autosave();
    wrote({ actions: { Reload: { key: "R" } } });

    await clickOn(drawn("r"));
    await choose("reset");
    await autosave();
    wrote({});
    expect(does("r")).toContain("Reload");
  });

  it("adds a key from the menu, while the action has room for one", async () => {
    await show(await makeDetail());
    await clickOn(drawn("r"));
    await choose("also");
    await press("r", "KeyR");
    await autosave();
    expect(saved).not.toHaveBeenCalled();
    await clickOn(drawn("r"));
    await choose("also");
    await press("F9");
    await autosave();
    wrote({ actions: { Reload: { key: "R", key2: "F9" } } });
    await clickOn(drawn("r"));
    expect(at("bind-choice-also")).toBeNull();
  });

  it("asks which key gives way when an action has two", async () => {
    await show(await makeDetail(CROWDED));
    await setKey("l", "reload", "Reload");
    expect(at("bind-taken")?.textContent).toBe("Instead of KInstead of Mouse 4");
    await word("Instead of Mouse 4");
    await autosave();
    wrote({ ...CROWDED, actions: { ...CROWDED.actions, Reload: { key: "K", key2: "L" } } });
  });

  it("changes one of the things a key does, or adds another", async () => {
    await show(await makeDetail(CROWDED));
    await clickOn(drawn("k"));
    await clickOn(named("Alt + Down dash"));
    await searchFor("upgrade ability wheel");
    // A command can't wait for a held key.
    expect(at("bind-choice-typed")).toBeNull();
    await choose("AbilityUpgradeRadial");
    await autosave();
    const wheel = { key: "K", modifier: "ALT" };
    wrote({
      ...CROWDED,
      actions: {
        Reload: { key: "K", key2: "MOUSE4" },
        DownDash: { key: "NONE" },
        AbilityUpgradeRadial: wheel,
      },
    });

    await clickOn(drawn("k"));
    await clickOn(named("Add an action"));
    expect(title()).toBe("Add an action");
    await searchFor("noclip");
    await choose("Noclip");
    expect(does("k")).toContain("Reload");
    expect(does("k")).toContain("Noclip");
  });

  it("asks before a key that something else uses is taken", async () => {
    await show(await makeDetail());
    await moveFrom("1");
    await press("r", "KeyR");
    expect(title()).toContain("Reload");
    await word("Keep");
    expect(at("bind-waiting")).not.toBeNull();
    await press("Escape");
    expect(at("bind-waiting")).toBeNull();
    await autosave();
    expect(saved).not.toHaveBeenCalled();

    await moveFrom("1");
    await press("r", "KeyR");
    await word("Use anyway");
    await autosave();
    wrote({ actions: { Ability1: { key: "R" } } });

    await moveFrom("2");
    await clickOn(drawn("f"));
    expect(title()).toBe("Parry / throw held item");
    await word("Use for both");
    expect(does("f")).toContain("Ability 2");
    expect(does("f")).toContain("Parry");
  });

  it("gives a command a key, and resets everything at once", async () => {
    await show(await makeDetail());
    expect(named("More")).toBeNull();
    await waitFor("disconnect");
    await press("F8");
    await autosave();
    wrote({ consoleBinds: { F8: "disconnect" } });

    await clickOn(named("More"));
    expect(at("deadlock-binds-reset-all")?.textContent).toBe("Reset all (1)");
    await clickOn("deadlock-binds-reset-all");
    expect(named("More")).toBeNull();
    expect(does("f8")).toBe("not bound");
    await autosave();
    wrote({});
  });

  it("moves, edits and removes a command", async () => {
    await show(await makeDetail({ actions: {}, consoleBinds: { F8: "disconnect" } }));
    await moveFrom("f8");
    await press("F9");
    await autosave();
    wrote({ consoleBinds: { F9: "disconnect" } });

    await clickOn(drawn("f9"));
    await clickOn(named("Edit command"));
    await searchFor("toggleconsole");
    await choose("command:toggleconsole");
    await autosave();
    wrote({ consoleBinds: { F9: "toggleconsole" } });

    await clearKey("f9");
    await autosave();
    wrote({});
  });

  it("explains keys it cannot use, and asks when a key runs another command", async () => {
    await show(await makeDetail());
    await waitFor("disconnect");
    await press("MediaPlayPause");
    expect(at("bind-waiting")?.textContent).toContain("That key cannot be bound in Deadlock.");
    await press("\\", "Backslash");
    expect(at("bind-waiting")?.textContent).toContain("That key cannot be bound in Deadlock.");
    await press("r", "KeyR");
    expect(title()).toContain("Reload");
    await word("Use anyway");
    await autosave();
    wrote({ consoleBinds: { R: "disconnect" } });

    await waitFor("stopsound");
    await press("r", "KeyR");
    expect(title()).toContain("disconnect");
    // The key runs one command, so this one takes it.
    await word("Use for stopsound");
    await autosave();
    wrote({ consoleBinds: { R: "stopsound" } });
  });

  it("only shows the keys it has no name of its own for", async () => {
    await show(await makeDetail());
    for (const key of ["escape", "rshift", "rctrl", "ralt", "\\"]) {
      await clickOn(drawn(key));
      expect(at("bind-menu")).toBeNull();
    }
    await waitFor("down dash", "DownDash");
    await press("Shift", "ShiftRight");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", code: "ShiftRight" }));
    });
    expect(at("bind-menu")?.getAttribute("aria-label")).toBe("Shift, Dash, Fly up");
    await word("Use anyway");
    await autosave();
    wrote({ actions: { DownDash: { key: "SHIFT" } } });
  });

  it("goes back to the game's own for an action that lost its key", async () => {
    await show(await makeDetail({ actions: { Reload: { key: "NONE" } }, consoleBinds: {} }));
    expect(does("r")).not.toContain("Reload,");
    await waitFor("reload", "Reload");
    await clickOn(named("Back to Deadlock's own"));
    expect(at("bind-waiting")).toBeNull();
    await autosave();
    wrote({});
  });

  it("finds an action by its name or its key", async () => {
    await show(await makeDetail());
    await searchFor("reload");
    expect(at("bind-choice-Reload")?.textContent).toContain("R");
    expect(at("bind-choice-DownDash")).toBeNull();
    await choose("Reload");
    expect(document.activeElement).toBe(drawn("r"));
  });

  it("goes to what was found in All settings", async () => {
    const detail = await makeDetail();
    const found = (name: string) => ({ found: { page: "Binds", part: null, name } });
    await show(detail, found("Upgrade ability 1"));
    expect(document.activeElement).toBe(drawn("1"));
    await clickOn(drawn("1"));
    expect(title()).toBe("Alt + Upgrade ability 1");

    await show(detail, found("Ability 2 quick cast"));
    expect(document.activeElement?.getAttribute("data-setting")).toBe("Ability 2 quick cast");
    await show(detail, found("Custom commands"));
    expect(document.activeElement?.closest(".action-finder")).not.toBeNull();
  });

  it("goes to the key, or the search, of every action in All settings", async () => {
    const detail = await makeDetail();
    for (const { label } of DEADLOCK_BIND_ACTIONS) {
      await show(detail, { found: { page: "Binds", part: null, name: label } });
      const reached = document.activeElement;
      expect(
        reached instanceof HTMLInputElement ? reached.value : reached?.getAttribute("aria-label"),
      ).toContain(label);
    }
  });

  it("sets how one ability is cast and goes back", async () => {
    await show(await makeDetail());
    const pill = () => document.querySelector<HTMLElement>('[data-setting="Ability 1 quick cast"]');
    await clickOn(pill());
    await word("Instant");
    expect(pill()?.textContent).toBe("Ability 1 Instant");
    await autosave();
    wrote({ abilityQuickCast1: 1 });
    await clickOn(pill());
    await word("Back to Deadlock's own");
    await autosave();
    wrote({});
    await clickOn(pill());
    expect(document.body.textContent).not.toContain("Back to Deadlock's own");
  });

  it("changes nothing while something else is done", async () => {
    await show(await makeDetail(), { busy: true });
    await clickOn(drawn("r"));
    expect(at("bind-menu")).toBeNull();
    const pill = document.querySelector<HTMLButtonElement>('[data-setting="Ability 1 quick cast"]');
    expect(pill?.disabled).toBe(true);
  });
});
