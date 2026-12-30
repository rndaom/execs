// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BindsPane, type BindsPaneProps } from "./BindsPane";
import {
  clearKey,
  clickOn,
  drawn,
  keysOf,
  moveFrom,
  savesText,
  searchFor,
  setKey,
  waitFor,
} from "./lib/binds-test-helpers";
import { BIND_ACTIONS, bindActionById, bindKeyLabel, MANAGED_BINDS_HEADER } from "./lib/binds-ui";

const status = vi.hoisted(() => ({ running: false, busy: false }));
vi.mock("./hooks/useAppStatus", () => ({ useAppStatus: () => status }));

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  status.running = false;
  status.busy = false;
  box = document.createElement("div");
  document.body.append(box);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (props: Partial<BindsPaneProps>) =>
  act(async () =>
    root.render(
      createElement(BindsPane, {
        profileId: "profile-a",
        layer: "vanilla",
        effectiveBinds: {},
        managedText: "",
        onSave: async () => undefined,
        ...props,
      }),
    ),
  );

async function pressKey(key: string, code: string) {
  await act(async () => {
    window.dispatchEvent(
      new window.KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }),
    );
  });
}

/** The keys of an action, as the player reads them. */
const caps = (actionId: string) =>
  keysOf(bindActionById(actionId)?.label ?? actionId)
    .map((key) => bindKeyLabel(key ?? ""))
    .sort();
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
/** Whether the page waits for a key. */
const waits = () => byId("bind-waiting") !== null;

describe("BindsPane autosave", () => {
  it.each([
    [1, "mouse3", "Mouse 3"],
    [2, "mouse2", "Mouse 2"],
    [3, "mouse4", "Mouse 4"],
    [4, "mouse5", "Mouse 5"],
  ])(
    "records DOM button %s and consumes its release after rendering",
    async (button, key, label) => {
      const save = vi.fn(async (_text: string) => undefined);
      await act(async () =>
        root.render(
          createElement(BindsPane, {
            profileId: "profile-a",
            layer: "vanilla",
            effectiveBinds: {},
            managedText: "",
            onSave: savesText(save),
          }),
        ),
      );
      await waitFor("jump", "jump");
      await act(async () => vi.advanceTimersByTimeAsync(1));
      const down = new window.MouseEvent("mousedown", {
        button: Number(button),
        cancelable: true,
        bubbles: true,
      });
      await act(async () => window.dispatchEvent(down));
      expect(down.defaultPrevented).toBe(true);
      expect(caps("jump")).toEqual([label]);
      // React has already closed recording; holding the button must not let the
      // later release trigger history navigation or activate another control.
      await act(async () => vi.advanceTimersByTimeAsync(100));
      for (const type of ["mouseup", "auxclick", "contextmenu"]) {
        const event = new window.MouseEvent(type, {
          button: Number(button),
          cancelable: true,
          bubbles: true,
        });
        await act(async () => window.dispatchEvent(event));
        expect(event.defaultPrevented).toBe(true);
      }
      await act(async () => vi.advanceTimersByTimeAsync(700));
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][0]).toContain(`bind ${key} +jump`);
      const later = new window.MouseEvent("mouseup", {
        button: Number(button),
        cancelable: true,
      });
      window.dispatchEvent(later);
      expect(later.defaultPrevented).toBe(false);
    },
  );

  it.each([3, 4])("records a side-button release fallback for button %s", async (button) => {
    const save = vi.fn(async (_text: string) => undefined);
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: {},
          managedText: "",
          onSave: savesText(save),
        }),
      ),
    );
    await waitFor("jump", "jump");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    const event = new window.MouseEvent("mouseup", { button, cancelable: true });
    await act(async () => window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(caps("jump")).toEqual([`Mouse ${button + 1}`]);
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("records a side button over a key and rejects unsupported buttons", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await show({ onSave: savesText(save) });
    await waitFor("jump", "jump");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () =>
      window.dispatchEvent(new window.MouseEvent("mousedown", { button: 5, cancelable: true })),
    );
    expect(byId("bind-waiting")?.textContent).toContain("can't be bound");
    expect(save).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () =>
      drawn("g").dispatchEvent(
        new window.MouseEvent("mousedown", { button: 3, bubbles: true, cancelable: true }),
      ),
    );
    expect(caps("jump")).toEqual(["Mouse 4"]);
  });

  it("takes a left click for the key it is on, and for nothing beside the keys", async () => {
    await show({});
    await waitFor("jump", "jump");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    const down = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => box.querySelector("h1")?.dispatchEvent(down));
    expect(down.defaultPrevented).toBe(false);
    expect(waits()).toBe(true);
    await clickOn(drawn("mouse1"));
    expect(caps("jump")).toEqual(["Mouse 1"]);
    expect(waits()).toBe(false);
  });

  it("stops waiting once the player is elsewhere, by mouse or keyboard", async () => {
    await show({ effectiveBinds: { e: "+jump" } });
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    const typed = new window.KeyboardEvent("keydown", { key: "k", code: "KeyK", cancelable: true });
    await moveFrom("e");
    await act(async () =>
      elsewhere.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })),
    );
    expect(waits()).toBe(false);
    await moveFrom("e");
    await act(async () => elsewhere.focus());
    expect(waits()).toBe(false);
    await act(async () => void elsewhere.dispatchEvent(typed));
    expect(typed.defaultPrevented).toBe(false);
    expect(caps("jump")).toEqual(["E"]);
    elsewhere.remove();
  });

  it("cancels capture on blur and leaves a later side click alone", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: {},
          managedText: "",
          onSave: savesText(save),
        }),
      ),
    );
    await waitFor("jump", "jump");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await act(async () => window.dispatchEvent(new window.Event("blur")));
    const event = new window.MouseEvent("mouseup", { button: 3, cancelable: true });
    await act(async () => window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(caps("jump")).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });

  it("lists two startup keys with their sources, then adds and removes only an execs key", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const managedText = `${MANAGED_BINDS_HEADER}\nbind x +jump\n`;
    const startupFiles = [
      { path: "tf/cfg/config.cfg", text: "bind space +jump\n" },
      { path: "tf/cfg/autoexec.cfg", text: "exec execs_binds\n" },
      { path: "tf/cfg/execs_binds.cfg", text: managedText },
    ];
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: { space: "+jump", x: "+jump" },
          startupFiles,
          managedText,
          onSave: savesText(save),
        }),
      ),
    );
    expect(caps("jump")).toEqual(["Space", "X"]);
    expect(drawn("space").title).toBe("Jump\nSet in tf/cfg/config.cfg, line 1");
    expect(drawn("x").title).toBe("Jump\nAdded in execs (tf/cfg/execs_binds.cfg, line 2)");

    await setKey("y", "jump", "jump");
    expect(caps("jump")).toEqual(["Space", "X", "Y"]);
    expect(drawn("y").title).toContain("Added in execs (tf/cfg/execs_binds.cfg, line 3)");
    await clearKey("x");
    expect(caps("jump")).toEqual(["Space", "Y"]);
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save.mock.calls.at(-1)?.[0]).toContain("bind y +jump");
    expect(save.mock.calls.at(-1)?.[0]).not.toContain("bind x +jump");
  });

  it("clears an inherited key with an unbind and never brings an old binding back", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    // Shift crouches in config.cfg; the player moved it to Jump in execs.
    const managedText = `${MANAGED_BINDS_HEADER}\nbind shift +jump\n`;
    const startupFiles = [
      { path: "tf/cfg/config.cfg", text: "bind space +jump\nbind shift +duck\n" },
      { path: "tf/cfg/autoexec.cfg", text: "exec execs_binds\n" },
      { path: "tf/cfg/execs_binds.cfg", text: managedText },
    ];
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: { space: "+jump", shift: "+jump" },
          startupFiles,
          managedText,
          onSave: savesText(save),
        }),
      ),
    );
    expect(caps("jump")).toEqual(["Shift", "Space"]);
    expect(caps("duck")).toEqual([]);

    // Removing the execs key does not hand Shift back to Duck.
    await clearKey("shift");
    expect(caps("jump")).toEqual(["Space"]);
    expect(caps("duck")).toEqual([]);

    // Removing the config.cfg key adds an unbind instead of editing config.cfg.
    await clearKey("space");
    expect(caps("jump")).toEqual([]);
    await act(async () => vi.advanceTimersByTimeAsync(700));
    const saved = save.mock.calls.at(-1)?.[0] ?? "";
    expect(saved).toBe(`${MANAGED_BINDS_HEADER}\nunbind shift\nunbind space\n`);
    expect(saved).not.toContain("unbindall");

    // Recording the key again replaces the pane's own unbind.
    await waitFor("jump", "jump");
    await pressKey(" ", "Space");
    expect(caps("jump")).toEqual(["Space"]);
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save.mock.calls.at(-1)?.[0]).toBe(
      `${MANAGED_BINDS_HEADER}\nunbind shift\nbind space +jump\n`,
    );
  });

  it("explains a key a later startup cfg binds again instead of pretending to clear it", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const startupFiles = [
      { path: "tf/cfg/config.cfg", text: "" },
      { path: "tf/cfg/autoexec.cfg", text: "exec execs_binds\nbind space +jump\n" },
      { path: "tf/cfg/execs_binds.cfg", text: "" },
    ];
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: { space: "+jump" },
          startupFiles,
          managedText: "",
          onSave: savesText(save),
        }),
      ),
    );
    await clearKey("space");
    expect(caps("jump")).toEqual(["Space"]);
    expect(byId("bind-notice")?.textContent).toBe(
      "Space is bound again later by tf/cfg/autoexec.cfg, line 2. Change it in Files.",
    );
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save).not.toHaveBeenCalled();
  });

  it("reviews a conflicting startup key before overriding its command", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const startupFiles = [
      { path: "tf/cfg/config.cfg", text: "bind r +reload\n" },
      { path: "tf/cfg/autoexec.cfg", text: "exec execs_binds\n" },
      { path: "tf/cfg/execs_binds.cfg", text: "" },
    ];
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: { r: "+reload" },
          startupFiles,
          managedText: "",
          onSave: savesText(save),
        }),
      ),
    );
    await waitFor("jump", "jump");
    await pressKey("r", "KeyR");
    const question = byId("bind-menu");
    expect(question?.getAttribute("aria-label")).toBe("R, Reload");
    expect(question?.querySelector("header b")?.getAttribute("title")).toContain(
      "Set in tf/cfg/config.cfg, line 1",
    );
    expect(document.activeElement).toBe(question);
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save).not.toHaveBeenCalled();
    await clickOn(document.querySelector<HTMLElement>('[data-testid="bind-taken"] button'));
    expect(startupFiles[0].text).toBe("bind r +reload\n");
    expect(caps("jump")).toEqual(["R"]);
    expect(drawn("r").title).toBe("Jump\nAdded in execs (tf/cfg/execs_binds.cfg, line 2)");
  });

  it("drops an unfinished key conflict when the profile changes", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const render = (profileId: string) =>
      root.render(
        createElement(BindsPane, {
          profileId,
          layer: "vanilla",
          effectiveBinds: { r: "+reload" },
          startupFiles: [
            { path: "tf/cfg/config.cfg", text: "bind r +reload\n" },
            { path: "tf/cfg/autoexec.cfg", text: "exec execs_binds\n" },
            { path: "tf/cfg/execs_binds.cfg", text: "" },
          ],
          managedText: "",
          onSave: savesText(save),
        }),
      );
    await act(async () => render("profile-a"));
    await waitFor("jump", "jump");
    await pressKey("r", "KeyR");
    expect(byId("bind-taken")).not.toBeNull();
    await act(async () => render("profile-b"));
    expect(byId("bind-taken")).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it("lists every action without a search, and writes nothing for it", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await show({ onSave: savesText(save) });
    await searchFor("");
    const listed = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((option) =>
      option.dataset.testid?.replace("bind-choice-", ""),
    );
    expect(listed.sort()).toEqual(BIND_ACTIONS.map((action) => action.id).sort());
    expect(save).not.toHaveBeenCalled();
  });

  it("stops waiting with its own button, for good", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await show({ effectiveBinds: { space: "+jump" }, onSave: savesText(save) });
    await moveFrom("space");
    expect(waits()).toBe(true);
    expect(drawn("space").dataset.lit).toBe("true");
    await clickOn(document.querySelector<HTMLElement>('[data-testid="bind-waiting"] button'));
    expect(waits()).toBe(false);
    expect(document.activeElement).toBe(drawn("space"));
    await pressKey("x", "KeyX");
    await act(async () => vi.runAllTimersAsync());
    expect(caps("jump")).toEqual(["Space"]);
    expect(save).not.toHaveBeenCalled();
  });

  it("says a key can't be bound where it waits, and Escape leaves the binding intact", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: { space: "+jump" },
          managedText: "",
          onSave: savesText(save),
        }),
      ),
    );
    await moveFrom("space");
    await pressKey("F13", "F13");
    expect(byId("bind-waiting")?.textContent).toContain("can't be bound");
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(byId("bind-waiting")?.textContent).toContain("Press or click a key");
    await pressKey("Escape", "Escape");
    expect(waits()).toBe(false);
    expect(caps("jump")).toEqual(["Space"]);
    expect(save).not.toHaveBeenCalled();
  });

  it("records while TF2 runs, writes nothing, then saves the draft on unlock", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const render = () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "comfig",
          effectiveBinds: {},
          managedText: "",
          onSave: savesText(save),
        }),
      );

    status.running = true;
    await act(async () => render());
    expect(drawn("x").disabled).toBe(false);
    await setKey("x", "jump", "jump");
    expect(caps("jump")).toEqual(["X"]);
    await act(async () => vi.runAllTimersAsync());
    expect(save).not.toHaveBeenCalled();

    status.running = false;
    await act(async () => render());
    await act(async () => Promise.resolve());
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toContain("bind x +jump");
  });

  it("keeps busy safety even though the write lock alone permits drafts", async () => {
    status.running = true;
    status.busy = true;
    await act(async () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: {},
          managedText: "",
          onSave: async () => undefined,
        }),
      ),
    );

    expect(drawn("w").disabled).toBe(true);
    await waitFor("jump", "jump");
    expect(waits()).toBe(false);
    expect(document.body.textContent).not.toContain("Close TF2 to change binds");
  });

  it("accepts another key immediately while the previous bind is saving", async () => {
    let finishFirstSave: (() => void) | undefined;
    const firstSave = new Promise<void>((resolve) => {
      finishFirstSave = resolve;
    });
    const save = vi
      .fn<(text: string) => Promise<void>>()
      .mockImplementationOnce(() => firstSave)
      .mockResolvedValue(undefined);
    const render = () =>
      root.render(
        createElement(BindsPane, {
          profileId: "profile-a",
          layer: "vanilla",
          effectiveBinds: {},
          managedText: "",
          blocked: false,
          onSave: savesText(save),
        }),
      );

    await act(async () => render());
    await waitFor("jump", "jump");
    await pressKey("x", "KeyX");
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save).toHaveBeenCalledTimes(1);

    status.busy = true;
    await act(async () => render());
    expect(document.body.textContent).not.toContain("Finish the current task first");
    expect(drawn("r").disabled).toBe(false);
    await setKey("r", "reload", "reload");
    expect(caps("reload")).toEqual(["R"]);
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(save).toHaveBeenCalledTimes(1);

    await act(async () => finishFirstSave?.());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toContain("bind r +reload");
  });

  it("discards one profile's draft when the profile key changes", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const render = (profileId: string, managedText: string) =>
      root.render(
        createElement(BindsPane, {
          profileId,
          layer: "vanilla",
          effectiveBinds: {},
          managedText,
          onSave: savesText(save),
        }),
      );

    status.running = true;
    await act(async () => render("profile-a", ""));
    await waitFor("jump", "jump");
    await pressKey("x", "KeyX");
    expect(caps("jump")).toEqual(["X"]);

    await act(async () => render("profile-b", "bind space +jump\n"));
    expect(caps("jump")).toEqual(["Space"]);
    expect(save).not.toHaveBeenCalled();
  });
});
