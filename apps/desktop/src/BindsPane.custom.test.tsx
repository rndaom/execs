// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BindsPane, type BindsPaneProps } from "./BindsPane";
import { savesText } from "./lib/binds-test-helpers";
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
function button(id: string) {
  const found = box.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  if (!found) throw new Error(id);
  return found;
}
async function tab(name: string) {
  const found = [...box.querySelectorAll<HTMLButtonElement>(".panel-tabs button")].find(
    (button) => button.textContent === name,
  );
  await act(async () => found?.click());
}
async function command(value: string) {
  await tab("Custom");
  const input = box.querySelector<HTMLInputElement>('[data-testid="bind-custom-command"]');
  if (!input) throw new Error("command");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function record(key: string, code: string) {
  await act(async () => button("bind-record-custom").click());
  await act(async () => vi.advanceTimersByTimeAsync(1));
  await act(async () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }),
    ),
  );
}

describe("Custom Binds", () => {
  it("reviews an inherited conflict, saves a custom command, reloads and removes it", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const props = {
      onSave: savesText(save),
      effectiveBinds: { f6: "+jump" },
      bindSources: { f6: { file: "tf/cfg/config.cfg", line: 3 } },
    };
    await render(props);
    await command("say gg; explode");
    await record("F6", "F6");
    expect(box.querySelector('[data-testid="bind-row-custom"]')?.textContent).toContain("Jump");
    expect(save).not.toHaveBeenCalled();
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="bind-conflict-custom"] button')?.click(),
    );
    await act(async () => vi.advanceTimersByTimeAsync(701));
    const text = save.mock.calls.at(-1)?.[0] ?? "";
    expect(ownedCustomBinds(text)).toEqual([{ key: "f6", command: "say gg; explode" }]);
    await render({
      ...props,
      managedText: text,
      effectiveBinds: { f6: "say gg; explode" },
      bindSources: { f6: { file: "tf/cfg/execs_binds.cfg", line: 2 } },
    });
    expect(box.querySelector('[data-testid="bind-row-custom-f6"]')?.textContent).toContain(
      "say gg; explode",
    );
    await act(async () => button("bind-remove-custom-f6-f6").click());
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(ownedCustomBinds(save.mock.calls.at(-1)?.[0] ?? "")).toEqual([]);
  });
  it("defers custom saves while TF2 runs and resets command text for another profile", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    status.running = true;
    await render({ onSave: savesText(save) });
    await command("say gg");
    await record("F7", "F7");
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save).not.toHaveBeenCalled();
    status.running = false;
    await render({ onSave: savesText(save) });
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(ownedCustomBinds(save.mock.calls.at(-1)?.[0] ?? "")).toEqual([
      { key: "f7", command: "say gg" },
    ]);
    await render({ profileId: "B", onSave: savesText(save) });
    expect(box.querySelector<HTMLInputElement>('[data-testid="bind-custom-command"]')?.value).toBe(
      "",
    );
    expect(box.querySelector('[data-testid="bind-row-custom-f7"]')).toBeNull();
  });
  it("refuses cfglint blocks and payload quote escapes before recording", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({ onSave: savesText(save) });
    for (const text of ['say "gg"', "con_enable 0", "alias bind nope"]) {
      await command(text);
      expect(button("bind-record-custom").disabled).toBe(true);
      expect(box.querySelector('[aria-invalid="true"]')).not.toBeNull();
    }
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save).not.toHaveBeenCalled();
  });
  it("uses the same conflict review when assigning a fixed action over a custom key", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    await render({
      onSave: savesText(save),
      managedText: 'bind f6 "say gg" // execs:custom-bind\n',
      effectiveBinds: { f6: "say gg" },
    });
    await act(async () => button("bind-record-jump").click());
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F6", code: "F6", bubbles: true, cancelable: true }),
      ),
    );
    expect(box.querySelector('[data-testid="bind-row-jump"]')?.textContent).toContain("say gg");
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="bind-conflict-jump"] button')?.click(),
    );
    await act(async () => vi.advanceTimersByTimeAsync(701));
    expect(save.mock.calls.at(-1)?.[0]).toContain("bind f6 +jump\n");
    expect(save.mock.calls.at(-1)?.[0]).not.toContain("execs:custom-bind");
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
  async function press(action: string, key: string) {
    await act(async () => button(`bind-record-${action}`).click());
    await act(async () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }),
      ),
    );
  }
  beforeEach(async () => {
    steps = new TestUndo();
    text = "bind space +jump\n";
    onSave.mockClear();
    await show();
  });

  it("names the action, saves the file as it was and leaves no step for it", async () => {
    await press("duck", "F6");
    await saved();
    expect(text).toContain("bind f6 +duck");
    expect(steps.label).toBe("Duck");
    await act(async () => void steps.press());
    await saved();
    expect(text).toBe("bind space +jump\n");
    expect(steps.label).toBeNull();
  });

  it("takes back a key that is not saved yet before the step ahead of it", async () => {
    await press("duck", "F6");
    await saved();
    await press("reload", "F7");
    await act(async () => void steps.press());
    await saved();
    expect(onSave).toHaveBeenCalledOnce();
    expect(text).toContain("bind f6 +duck");
    expect(steps.label).toBe("Duck");
  });

  it("gives up a step once something else changed the file", async () => {
    await press("duck", "F6");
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
    await press("duck", "F6");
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
    await act(async () => button("bind-remove-duck-f6").click());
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
  const keys = (row: string) =>
    [...box.querySelectorAll(`[data-testid="bind-key-${row}"] .bind-change`)].map(
      (cap) => cap.textContent,
    );
  const click = (id: string) => act(async () => button(id).click());
  const press = (key: string) =>
    act(async () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }),
      ),
    );
  const hint = (row: string) => document.getElementById(`bind-hint-${row}`)?.textContent;

  it("replaces the key of the row, and one Undo brings it back", async () => {
    const saved = await open("bind f6 +jump\n");
    await click("bind-record-jump");
    expect(hint("jump")).toBe("Press a key instead of F6 · Esc cancels");
    await press("F7");
    expect(keys("jump")).toEqual(["F7"]);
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
    await click("bind-change-jump-f6");
    await press("F7");
    await saved();
    expect(managed).toContain("bind f7 +jump\nunbind f6\n");
    expect(keys("jump")).toEqual(["F7"]);
  });

  it("does not hand the old key back to another action", async () => {
    const saved = await open("bind f6 +jump\n", { config: "bind f6 +duck\n" });
    await click("bind-record-jump");
    await press("F7");
    await saved();
    expect(managed).toBe("bind f7 +jump\nunbind f6\n");
    expect(keys("duck")).toEqual([]);
  });

  it("leaves the player's own command on the old key alone", async () => {
    const saved = await open("bind f6 +jump\n", { before: 'bind f6 "say gg"\n' });
    await click("bind-record-jump");
    await press("F7");
    await saved();
    expect(managed).toBe("bind f7 +jump\n");
    expect(box.querySelector('[data-testid="bind-row-custom-f6"]')).not.toBeNull();
  });

  it("says which key stays when a later cfg binds it", async () => {
    const saved = await open("", { later: "bind f6 +jump\n" });
    await click("bind-record-jump");
    await press("F7");
    expect(box.querySelector('[data-testid="bind-key-notice-jump"]')?.textContent).toBe(
      "F6 is bound again later by tf/cfg/autoexec.cfg, line 2. Change it in Files.",
    );
    await saved();
    expect(managed).toContain("bind f7 +jump\n");
    expect(managed).not.toContain("unbind");
    expect(keys("jump").sort()).toEqual(["F6", "F7"]);
  });

  it("adds a key only with the plus", async () => {
    const saved = await open("bind f6 +jump\n");
    await click("bind-add-jump");
    expect(hint("jump")).toBe("Press a key · Esc cancels");
    await press("F7");
    await saved();
    expect(managed).toBe("bind f6 +jump\nbind f7 +jump\n");
  });

  it("replaces the key that was clicked, and the first one from the row", async () => {
    const saved = await open("bind f6 +jump\nbind f7 +jump\n");
    await click("bind-change-jump-f7");
    await press("F8");
    expect(keys("jump")).toEqual(["F6", "F8"]);
    await click("bind-record-jump");
    await press("F9");
    await saved();
    expect(managed).toBe("bind f8 +jump\nbind f9 +jump\n");
  });

  it("changes nothing for the same key, and drops a key for one already there", async () => {
    const saved = await open("bind f6 +jump\nbind f7 +jump\n");
    await click("bind-record-jump");
    await press("F6");
    await saved();
    expect(onSave).not.toHaveBeenCalled();
    await click("bind-record-jump");
    await press("F7");
    await saved();
    expect(managed).toBe("bind f7 +jump\n");
  });

  it("asks about a taken key before it lets go of the old one", async () => {
    const saved = await open("bind f6 +jump\nbind f7 +duck\n");
    await click("bind-record-jump");
    await press("F7");
    expect(hint("jump")).toBe("F7 is bound to Duck.");
    await saved();
    expect(onSave).not.toHaveBeenCalled();
    const here = box.querySelector<HTMLButtonElement>('[data-testid="bind-conflict-jump"] button');
    here?.focus();
    await act(async () => here?.click());
    expect(document.activeElement).toBe(button("bind-record-jump"));
    await saved();
    expect(managed).toBe("bind f7 +jump\n");
    await act(async () => void steps.press());
    await saved();
    expect(managed).toBe("bind f6 +jump\nbind f7 +duck\n");
  });

  it("moves a custom command to another key", async () => {
    const saved = await open('bind f6 "say gg" // execs:custom-bind\n');
    await click("bind-record-custom-f6");
    await press("F7");
    await saved();
    expect(ownedCustomBinds(managed)).toEqual([{ key: "f7", command: "say gg" }]);
    expect(managed).not.toContain("f6");
    expect(document.activeElement).toBe(button("bind-record-custom-f7"));
  });

  it("keeps the focus in the row whose key is gone, and Escape for itself", async () => {
    await open("bind f6 +jump\n");
    button("bind-change-jump-f6").focus();
    await click("bind-change-jump-f6");
    const cancel = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    await act(async () => window.dispatchEvent(cancel));
    expect(cancel.defaultPrevented).toBe(true);
    expect(keys("jump")).toEqual(["F6"]);
    await click("bind-change-jump-f6");
    await press("F7");
    expect(document.activeElement).toBe(button("bind-record-jump"));
  });
});
