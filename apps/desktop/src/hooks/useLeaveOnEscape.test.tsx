// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Modal } from "../components/ui/Modal";
import { useLeaveOnEscape } from "./useLeaveOnEscape";

let box: HTMLDivElement;
let root: Root;
const leave = vi.fn();

function Page({ open = true }: { open?: boolean }) {
  const [asking, setAsking] = useState(false);
  useLeaveOnEscape(open, leave);
  return (
    <>
      <input type="text" />
      <input type="checkbox" />
      <div contentEditable="true" suppressContentEditableWarning>
        <span>line</span>
      </div>
      <button type="button" onClick={() => setAsking(true)}>
        Ask
      </button>
      <button type="button" data-own="" onKeyDown={(event) => event.preventDefault()}>
        Recording
      </button>
      <Modal open={asking} title="Sure?" onClose={() => setAsking(false)}>
        <button type="button">No</button>
      </Modal>
    </>
  );
}

const show = (open = true) => act(async () => root.render(<Page open={open} />));
const pressEscape = (selector: string) =>
  act(async () => {
    box
      .querySelector(selector)
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
  });

beforeEach(() => {
  vi.clearAllMocks();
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

it("leaves the open page", async () => {
  await show(false);
  await pressEscape("button");
  expect(leave).not.toHaveBeenCalled();
  await show();
  await pressEscape("button");
  await pressEscape('[type="checkbox"]');
  expect(leave).toHaveBeenCalledTimes(2);
});

it("stays while the player types or something else uses the key", async () => {
  await show();
  await pressEscape('[type="text"]');
  await pressEscape("span");
  await pressEscape("[data-own]");
  expect(leave).not.toHaveBeenCalled();
});

it("closes only the dialog that is open", async () => {
  await show();
  await act(async () => box.querySelector<HTMLButtonElement>("button")?.click());
  await pressEscape('[role="dialog"] button');
  expect(leave).not.toHaveBeenCalled();
  expect(box.querySelector('[role="dialog"]')).toBeNull();
  await pressEscape("button");
  expect(leave).toHaveBeenCalledOnce();
});
