// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BindsPane, type BindsPaneProps } from "./BindsPane";
import {
  choose,
  clearKey,
  clickOn,
  does,
  drawn,
  keysOf,
  moveFrom,
  press,
  savesText,
  searchFor,
  setKey,
  waitFor,
} from "./lib/binds-test-helpers";
import { ownedCustomBinds } from "./lib/binds-ui";
import { TestUndo } from "./scene/undo-test-helpers";

const status = vi.hoisted(() => ({ running: false, busy: false }));
vi.mock("./hooks/useAppStatus", () => ({ useAppStatus: () => status }));
let root: Root;
let box: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  status.running = false;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function render(overrides: Partial<BindsPaneProps> = {}) {
  await act(async () =>
    root.render(
      <BindsPane
        profileId="A"
        layer="vanilla"
        effectiveBinds={{}}
        managedText=""
        onSave={async () => undefined}
        {...overrides}
      />,
    ),
  );
}
const byId = (id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settled = () => act(async () => vi.advanceTimersByTimeAsync(701));

describe("Custom Binds", () => {
  it("reviews an inherited conflict, saves a custom command, reloads and removes it", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const props = {
      onSave: savesText(save),
      effectiveBinds: { f6: "+jump" },
      bindSources: { f6: { file: "tf/cfg/config.cfg", line: 3 } },
    };
    await render(props);
    await waitFor("say gg; explode");
    expect(byId("bind-waiting")?.textContent).toContain("say gg; explode");
    await press("F6");
    expect(byId("bind-menu")?.getAttribute("aria-label")).toBe("F6, Jump");
    expect(save).not.toHaveBeenCalled();
    await clickOn(box.querySelector<HTMLElement>('[data-testid="bind-taken"] button'));
    await settled();
    const text = save.mock.calls.at(-1)?.[0] ?? "";
    expect(ownedCustomBinds(text)).toEqual([{ key: "f6", command: "say gg; explode" }]);
    await render({
      ...props,
      managedText: text,
      effectiveBinds: { f6: "say gg; explode" },
      bindSources: { f6: { file: "tf/cfg/execs_binds.cfg", line: 2 } },
    });
    expect(does("f6")).toBe("say gg; explode");
    await clearKey("f6");
    await settled();
    expect(ownedCustomBinds(save.mock.calls.at(-1)?.[0] ?? "")).toEqual([]);
  });
  it("defers custom saves while TF2 runs and resets command text for another profile", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    status.running = true;
    await render({ onSave: savesText(save) });
    await setKey("f7", "say gg");
    await settled();
    expect(save).not.toHaveBeenCalled();
    expect(does("f7")).toBe("say gg");
    status.running = false;
    await render({ onSave: savesText(save) });
    await settled();
    expect(ownedCustomBinds(save.mock.calls.at(-1)?.[0] ?? "")).toEqual([
      { key: "f7", command: "say gg" },
    ]);
    await searchFor("say hi");
    await render({ profileId: "B", onSave: savesText(save) });
    expect(box.querySelector<HTMLInputElement>(".action-finder input")?.value).toBe("");
    expect(does("f7")).toBe("not bound");
  });
  it("refuses cfglint blocks and payload quote escapes", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({ onSave: savesText(save) });
    await clickOn(drawn("f7"));
    for (const text of ['say "gg"', "con_enable 0", "alias bind nope"]) {
      await searchFor(text);
      expect(byId("bind-choice-typed")).toBeNull();
      expect(box.querySelector('[aria-invalid="true"]')).not.toBeNull();
      expect(box.querySelector(".choice-note")?.textContent).toBeTruthy();
      await press("Enter");
    }
    expect(does("f7")).toBe("not bound");
    await settled();
    expect(save).not.toHaveBeenCalled();
  });
  it("uses the same conflict review when assigning a fixed action over a custom key", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({
      onSave: savesText(save),
      managedText: 'bind f6 "say gg" // execs:custom-bind\n',
      effectiveBinds: { f6: "say gg" },
    });
    await waitFor("jump", "jump");
    await press("F6");
    expect(byId("bind-menu")?.textContent).toContain("say gg");
    await clickOn(box.querySelector<HTMLElement>('[data-testid="bind-taken"] button'));
    await settled();
    expect(save.mock.calls.at(-1)?.[0]).toContain("bind f6 +jump\n");
    expect(save.mock.calls.at(-1)?.[0]).not.toContain("execs:custom-bind");
  });
  it("opens the command of a key to change it, and keeps the key", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({
      onSave: savesText(save),
      managedText: 'bind f6 "say gg" // execs:custom-bind\n',
      effectiveBinds: { f6: "say gg" },
    });
    await clickOn(drawn("f6"));
    await clickOn(box.querySelector<HTMLElement>('[aria-label="Edit command"]'));
    const input = box.querySelector<HTMLInputElement>('[data-testid="bind-menu"] input');
    expect(input?.value).toBe("say gg");
    expect(document.activeElement).toBe(input);
    // The command it already has is a longer one's beginning, not another choice.
    await searchFor("say gg wp");
    await press("Enter");
    await settled();
    expect(ownedCustomBinds(save.mock.calls.at(-1)?.[0] ?? "")).toEqual([
      { key: "f6", command: "say gg wp" },
    ]);
  });
  it("takes a command nobody knows only when it is chosen, with a word about it", async () => {
    await render();
    await clickOn(drawn("f7"));
    await searchFor("my_alias");
    expect(box.querySelector(".choice-note")?.textContent).toContain("not in this offline catalog");
    await press("Enter");
    expect(does("f7")).toBe("not bound");
    await press("ArrowDown");
    await press("Enter");
    expect(does("f7")).toBe("my_alias");
  });

  it("offers an alias last when an action has a name like it", async () => {
    await render();
    await clickOn(drawn("f7"));
    await searchFor("uber");
    const offered = [...box.querySelectorAll<HTMLElement>('.choice-scroll [role="option"]')];
    expect(offered.length).toBeGreaterThan(1);
    expect(offered.at(-1)?.dataset.testid).toBe("bind-choice-typed");
    expect(box.querySelector(".choice-note")).toBeNull();
    await choose("typed");
    expect(does("f7")).toBe("uber");
  });
});

describe("Undo for a bind", () => {
  let steps: TestUndo;
  let text = "";
  const onSave = vi.fn(async (next: string) => {
    text = next;
  });
  const show = () =>
    act(async () =>
      root.render(
        <steps.Provider>
          <BindsPane
            profileId="A"
            layer="vanilla"
            effectiveBinds={{}}
            managedText={text}
            onSave={savesText(onSave)}
          />
        </steps.Provider>,
      ),
    );
  const saved = async () => {
    await act(async () => vi.advanceTimersByTimeAsync(701));
    await show();
  };
  async function bindTo(action: string, key: string) {
    await waitFor(action, action);
    await press(key);
  }
  beforeEach(async () => {
    steps = new TestUndo();
    text = "bind space +jump\n";
    onSave.mockClear();
    await show();
  });

  it("names the action, saves the file as it was and leaves no step for it", async () => {
    await bindTo("duck", "F6");
    await saved();
    expect(text).toContain("bind f6 +duck");
    expect(steps.label).toBe("Duck");
    await act(async () => void steps.press());
    await saved();
    expect(text).toBe("bind space +jump\n");
    expect(steps.label).toBeNull();
  });

  it("takes back a key that is not saved yet before the step ahead of it", async () => {
    await bindTo("duck", "F6");
    await saved();
    await bindTo("reload", "F7");
    await act(async () => void steps.press());
    await saved();
    expect(onSave).toHaveBeenCalledOnce();
    expect(text).toContain("bind f6 +duck");
    expect(steps.label).toBe("Duck");
  });

  it("gives up a step once something else changed the file", async () => {
    await bindTo("duck", "F6");
    await saved();
    text = "bind x +jump\n";
    await show();
    await act(async () => void steps.press());
    await saved();
    expect(text).toBe("bind x +jump\n");
    expect(steps.label).toBeNull();
    expect(steps.gone).toEqual(["Duck: It was changed again since."]);
  });

  it("takes back only the keys of the step when another one changed elsewhere", async () => {
    await bindTo("duck", "F6");
    await saved();
    text = `${text}bind x +reload\n`;
    await show();
    await act(async () => void steps.press());
    await saved();
    expect(text).toBe("bind space +jump\nbind x +reload\n");
  });

  it("puts a key back in its place among the lines of the file", async () => {
    text = "// mine\nbind space +jump\nbind f6 +duck\necho hello\n";
    await show();
    await clearKey("f6");
    await saved();
    expect(text).not.toContain("bind f6 +duck");
    await act(async () => void steps.press());
    await saved();
    expect(text).toBe("// mine\nbind space +jump\nbind f6 +duck\necho hello\n");
  });
});

describe("Changing a key", () => {
  const PATH = "tf/cfg/execs_binds.cfg";
  let steps: TestUndo;
  let managed = "";
  const onSave = vi.fn(async (next: string) => {
    managed = next;
  });
  /** `config` runs before the pane's own file and `later` after it. */
  async function open(own: string, { config = "", before = "", later = "" } = {}) {
    managed = own;
    onSave.mockClear();
    steps = new TestUndo();
    const show = () =>
      act(async () =>
        root.render(
          <steps.Provider>
            <BindsPane
              profileId="A"
              layer="vanilla"
              effectiveBinds={{}}
              startupFiles={[
                { path: "tf/cfg/config.cfg", text: config },
                { path: "tf/cfg/autoexec.cfg", text: `${before}exec execs_binds\n${later}` },
                { path: PATH, text: managed },
              ]}
              managedText={managed}
              onSave={savesText(onSave)}
            />
          </steps.Provider>,
        ),
      );
    await show();
    return async () => {
      await act(async () => vi.advanceTimersByTimeAsync(701));
      await show();
    };
  }
  const notice = () => byId("bind-notice")?.textContent;

  it("moves an action to another key, and one Undo brings it back", async () => {
    const saved = await open("bind f6 +jump\n");
    await moveFrom("f6");
    expect(byId("bind-waiting")?.textContent).toBe("JumpPress or click a key");
    await press("F7");
    expect(keysOf("Jump")).toEqual(["f7"]);
    await saved();
    expect(managed).toBe("bind f7 +jump\n");
    expect(steps.label).toBe("Jump");
    await act(async () => void steps.press());
    await saved();
    expect(managed).toBe("bind f6 +jump\n");
    expect(steps.label).toBeNull();
  });

  it("frees a key that config.cfg binds", async () => {
    const saved = await open("", { config: "bind f6 +jump\n" });
    await moveFrom("f6");
    await clickOn(drawn("f7"));
    await saved();
    expect(managed).toContain("bind f7 +jump\nunbind f6\n");
    expect(keysOf("Jump")).toEqual(["f7"]);
  });

  it("does not hand the old key back to another action", async () => {
    const saved = await open("bind f6 +jump\n", { config: "bind f6 +duck\n" });
    await moveFrom("f6");
    await press("F7");
    await saved();
    expect(managed).toBe("bind f7 +jump\nunbind f6\n");
    expect(keysOf("Duck")).toEqual([]);
  });

  it("leaves the player's own command on the old key alone", async () => {
    const saved = await open("bind f6 +jump\n", { before: 'bind f6 "say gg"\n' });
    await moveFrom("f6");
    await press("F7");
    await saved();
    expect(managed).toBe("bind f7 +jump\n");
    expect(does("f6")).toBe("say gg");
  });

  it("says which key stays when a later cfg binds it", async () => {
    const saved = await open("", { later: "bind f6 +jump\n" });
    await moveFrom("f6");
    await press("F7");
    expect(notice()).toBe(
      "F6 is bound again later by tf/cfg/autoexec.cfg, line 2. Change it in Files.",
    );
    await saved();
    expect(managed).toContain("bind f7 +jump\n");
    expect(managed).not.toContain("unbind");
    expect(keysOf("Jump")).toEqual(["f6", "f7"]);
  });

  it("changes nothing on a key that a later cfg binds, and says so", async () => {
    const saved = await open("", { later: "bind f6 +jump\n" });
    await setKey("f6", "duck", "duck");
    expect(notice()).toBe(
      "F6 is bound again later by tf/cfg/autoexec.cfg, line 2. Change it in Files.",
    );
    expect(does("f6")).toBe("Jump");
    await saved();
    expect(onSave).not.toHaveBeenCalled();
    await clickOn(drawn("f7"));
    expect(notice()).toBeUndefined();
  });

  it("gives an action a second key from the menu of that key", async () => {
    const saved = await open("bind f6 +jump\n");
    await setKey("f7", "jump", "jump");
    await saved();
    expect(managed).toBe("bind f6 +jump\nbind f7 +jump\n");
    await moveFrom("f7");
    await press("F8");
    expect(keysOf("Jump")).toEqual(["f6", "f8"]);
  });

  it("adds a key to an action from the key it has, also one that isn't drawn", async () => {
    const saved = await open("bind f6 +jump\n");
    await clickOn(drawn("f6"));
    await choose("also");
    await press("5", "Numpad5");
    await saved();
    expect(managed).toBe("bind f6 +jump\nbind kp_5 +jump\n");
  });

  it("replaces what a key does without a question, since its menu says it", async () => {
    const saved = await open("bind f6 +jump\n");
    await setKey("f6", "duck", "duck");
    expect(byId("bind-taken")).toBeNull();
    await saved();
    expect(managed).toContain("bind f6 +duck\n");
    expect(managed).not.toContain("+jump");
    expect(steps.label).toBe("Duck");
    onSave.mockClear();
    await setKey("f6", "duck", "duck");
    await saved();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("changes nothing for the same key, and drops a key for one already there", async () => {
    const saved = await open("bind f6 +jump\nbind f7 +jump\n");
    await moveFrom("f6");
    await press("F6");
    await saved();
    expect(onSave).not.toHaveBeenCalled();
    await moveFrom("f6");
    await press("F7");
    await saved();
    expect(managed).toBe("bind f7 +jump\n");
  });

  it("asks about a taken key before it lets go of the old one", async () => {
    const saved = await open("bind f6 +jump\nbind f7 +duck\n");
    await moveFrom("f6");
    await press("F7");
    expect(byId("bind-menu")?.getAttribute("aria-label")).toBe("F7, Duck");
    await saved();
    expect(onSave).not.toHaveBeenCalled();
    const here = byId("bind-taken")?.querySelector("button") ?? null;
    expect(here?.textContent).toBe("Use for Jump");
    await clickOn(here);
    expect(document.activeElement).toBe(drawn("f7"));
    await saved();
    expect(managed).toBe("bind f7 +jump\n");
    await act(async () => void steps.press());
    await saved();
    expect(managed).toBe("bind f6 +jump\nbind f7 +duck\n");
  });

  it("waits for another key when the taken one keeps what it does", async () => {
    const saved = await open("bind f6 +jump\nbind f7 +duck\n");
    await moveFrom("f6");
    await press("F7");
    await clickOn(byId("bind-taken")?.querySelectorAll("button")[1] ?? null);
    expect(byId("bind-taken")).toBeNull();
    await press("F8");
    await saved();
    expect(managed).toBe("bind f7 +duck\nbind f8 +jump\n");
  });

  it("moves a custom command to another key", async () => {
    const saved = await open('bind f6 "say gg" // execs:custom-bind\n');
    await moveFrom("f6");
    await press("F7");
    await saved();
    expect(ownedCustomBinds(managed)).toEqual([{ key: "f7", command: "say gg" }]);
    expect(managed).not.toContain("f6");
    expect(document.activeElement).toBe(drawn("f7"));
  });

  it("gives the keyboard back to the key, and Escape for itself", async () => {
    await open("bind f6 +jump\n");
    await clickOn(drawn("f6"));
    const closing = await press("Escape");
    expect(closing.defaultPrevented).toBe(true);
    expect(byId("bind-menu")).toBeNull();
    expect(document.activeElement).toBe(drawn("f6"));
    await moveFrom("f6");
    const cancel = await press("Escape");
    expect(cancel.defaultPrevented).toBe(true);
    expect(keysOf("Jump")).toEqual(["f6"]);
    expect(document.activeElement).toBe(drawn("f6"));
    await clickOn(drawn("f6"));
    await choose("nothing");
    expect(does("f6")).toBe("not bound");
    expect(document.activeElement).toBe(drawn("f6"));
  });
});
