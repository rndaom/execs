// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockProfileMenu } from "./DeadlockProfileMenu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;
const onRename = vi.fn(async () => true);

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pressEscape(target: Element) {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
}

function menu() {
  const details = box.querySelector("details");
  if (!details) throw new Error("expected the profile menu");
  return details;
}

function renameInput() {
  return box.querySelector<HTMLInputElement>('input[aria-label="New profile name"]');
}

async function openRename() {
  await act(async () => {
    menu().open = true;
    box
      .querySelector("li")
      ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((item) => item.textContent === "Rename…")
      ?.click(),
  );
  const input = renameInput();
  if (!input) throw new Error("expected the rename field");
  return input;
}

beforeEach(async () => {
  onRename.mockClear();
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
  const library = await createPreviewApi("deadlock-ready").getDeadlockLibrary();
  await act(async () =>
    root.render(
      <DeadlockProfileMenu
        library={library}
        running={false}
        busy={false}
        onSwitch={async () => {}}
        onCapture={async () => true}
        onCreate={async () => true}
        onRename={onRename}
        onDelete={async () => true}
        onChangeInstall={() => {}}
      />,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

describe("DeadlockProfileMenu", () => {
  it("closes only the rename form, then the menu, on Escape", async () => {
    const input = await openRename();
    expect((await pressEscape(input)).defaultPrevented).toBe(true);
    expect(renameInput()).toBeNull();
    expect(menu().open).toBe(true);

    expect((await pressEscape(menu())).defaultPrevented).toBe(true);
    expect(menu().open).toBe(false);

    expect((await pressEscape(document.body)).defaultPrevented).toBe(false);
  });

  it("does not rename a profile to a blank name", async () => {
    const input = await openRename();
    await type(input, "   ");
    await act(async () => input.form?.requestSubmit());
    expect(onRename).not.toHaveBeenCalled();

    await type(input, " Ranked ");
    await act(async () => input.form?.requestSubmit());
    expect(onRename).toHaveBeenCalledWith(expect.any(String), "Ranked");
  });
});
