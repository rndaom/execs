// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BindsPane } from "./BindsPane";
import {
  choose,
  clearKey,
  clickOn,
  does,
  drawn,
  press,
  searchFor,
  setKey,
} from "./lib/binds-test-helpers";
import { BIND_ACTIONS, TF2_KEY_NAMES } from "./lib/binds-ui";

vi.mock("./hooks/useAppStatus", () => ({ useAppStatus: () => ({ running: false, busy: false }) }));

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

const show = (binds: Record<string, string>, profileId = "a") =>
  act(async () =>
    root.render(
      <BindsPane
        profileId={profileId}
        layer="vanilla"
        effectiveBinds={binds}
        managedText=""
        onSave={async () => undefined}
      />,
    ),
  );
const options = () =>
  [...box.querySelectorAll<HTMLElement>('[role="option"]')].map(
    (option) => option.dataset.testid?.replace("bind-choice-", "") ?? "",
  );
const keysWith = (mark: string) =>
  [...box.querySelectorAll<HTMLElement>(`[data-key][data-${mark}="true"]`)].map(
    (key) => key.dataset.key,
  );
const input = () => box.querySelector<HTMLInputElement>('.action-finder input[role="combobox"]');

describe("Find an action", () => {
  it("finds actions by name, hint, command and bound key", async () => {
    await show({ mouse4: "voicemenu 1 1", f7: "say gg" });
    await searchFor("spy");
    expect([...options()].sort()).toEqual(
      [
        "lastdisguise",
        "spy",
        ...BIND_ACTIONS.filter((action) => action.id.startsWith("disguise")).map(
          (action) => action.id,
        ),
      ].sort(),
    );
    expect(options()[0]).toBe("spy");
    await searchFor("mouse 4");
    expect(options()).toEqual(["spy"]);
    expect(box.querySelector('[data-testid="bind-choice-spy"]')?.textContent).toBe("Spy!Mouse 4");
    await searchFor("f7");
    expect(options()).toEqual(["command:say gg"]);
    await searchFor("use");
    expect(options()[0]).toBe("use");
  });

  it("lights the keys of what it finds and goes to the one that is chosen", async () => {
    await show({ q: "lastinv", b: "lastdisguise", x: "lastinv", w: "+forward" });
    await searchFor("last");
    expect(keysWith("lit")).toEqual(["q", "x"]);
    expect(keysWith("dim")).toContain("w");
    expect(keysWith("dim")).not.toContain("b");
    await press("ArrowDown");
    expect(keysWith("lit")).toEqual(["b"]);
    await press("ArrowUp");
    await press("Enter");
    expect(input()?.value).toBe("");
    expect(options()).toEqual([]);
    expect(document.activeElement).toBe(drawn("q"));
    expect(keysWith("lit")).toEqual(["q", "x"]);
    expect(keysWith("dim")).toEqual([]);
    expect(does("q")).toBe("Last weapon");
  });

  it("closes with Escape and stays on the page", async () => {
    await show({});
    await searchFor("jump");
    expect((await press("Escape")).defaultPrevented).toBe(true);
    expect(input()?.value).toBe("");
    expect(options()).toEqual([]);
    expect(document.activeElement).toBe(input());
  });
});

describe("The drawing", () => {
  it("shows whatever is bound, also on keys that are not drawn", async () => {
    const binds = Object.fromEntries([...TF2_KEY_NAMES, "joy1"].map((key) => [key, `say ${key}`]));
    await show(binds);
    for (const [key, command] of Object.entries(binds)) {
      expect(does(key)).toBe(command);
      expect(drawn(key).querySelector("b")?.textContent).toBe(command);
    }
    expect(box.querySelectorAll("[data-key]")).toHaveLength(Object.keys(binds).length);
  });

  it("names every key and what it does, and has one of them in the tab order", async () => {
    await show({ w: "+forward", semicolon: "say hi", mwheelup: "invprev", kp_end: "slot7" });
    const name = (key: string) => drawn(key).getAttribute("aria-label");
    expect(name("w")).toBe("W, Forward");
    expect(name("t")).toBe("T, not bound");
    expect(name("semicolon")).toBe(";, say hi");
    expect(name("mwheelup")).toBe("Wheel up, Previous weapon");
    expect(name("rshift")).toBe("Right Shift, not bound");
    expect(name("kp_end")).toBe("Num 1, Weapon slot 7");
    const reachable = () =>
      [...box.querySelectorAll<HTMLButtonElement>("[data-key]")]
        .filter((key) => key.tabIndex === 0)
        .map((key) => key.dataset.key);
    expect(reachable()).toEqual(["w"]);
    await act(async () => drawn("w").focus());
    await press("End");
    expect(document.activeElement).toBe(drawn("kp_end"));
    expect(reachable()).toEqual(["kp_end"]);
  });

  it("keeps a key that is not drawn until the page is left, to give it something else", async () => {
    await show({ kp_end: "+jump" });
    await clearKey("kp_end");
    expect(does("kp_end")).toBe("not bound");
    await setKey("kp_end", "reload", "reload");
    expect(does("kp_end")).toBe("Reload");
    await show({}, "b");
    expect(() => drawn("kp_end")).toThrow();
  });

  it("leaves Esc to TF2's menu", async () => {
    await show({ escape: "cancelselect" });
    expect(drawn("escape").textContent).toBe("EscMenu");
    await clickOn(drawn("escape"));
    expect(box.querySelector('[data-testid="bind-menu"]')).toBeNull();
    await searchFor("menu");
    expect(options().some((id) => id.includes("cancelselect"))).toBe(false);
  });

  it("does not open the menu again while the Enter that chose is held", async () => {
    await show({});
    await clickOn(drawn("g"));
    await searchFor("taunt");
    await press("Enter");
    expect(does("g")).toBe("Taunt");
    const held = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => void drawn("g").dispatchEvent(held));
    expect(held.defaultPrevented).toBe(true);
  });

  it("closes the menu of a key with a press elsewhere", async () => {
    await show({});
    await clickOn(drawn("g"));
    expect(drawn("g").getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(box.querySelector('[data-testid="bind-menu"]')).toBeNull();
    await clickOn(drawn("g"));
    // A real click gives the key the keyboard first.
    await act(async () => drawn("g").focus());
    await clickOn(drawn("g"));
    expect(box.querySelector('[data-testid="bind-menu"]')).toBeNull();
    await clickOn(drawn("h"));
    await searchFor("taunt");
    await choose("taunt");
    expect(does("h")).toBe("Taunt");
  });
});
