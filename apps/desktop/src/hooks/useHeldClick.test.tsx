// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HOLD_CLICK_MS, useHeldClick } from "./useHeldClick";

let root: Root;
let box: HTMLDivElement;
const onClick = vi.fn();
const onLate = vi.fn();

function Page({
  blocked,
  words,
  active,
  record,
}: {
  blocked: boolean;
  words: string;
  active: boolean;
  record?: string;
}) {
  const surface = useRef<HTMLDivElement>(null);
  useHeldClick(surface, { active, blocked, onLate, record });
  return (
    <div ref={surface} inert={blocked}>
      <button type="button" onClick={onClick}>
        {words}
      </button>
    </div>
  );
}
const render = (
  blocked: boolean,
  {
    words = "Use this HUD",
    active = true,
    record,
  }: { words?: string; active?: boolean; record?: string } = {},
) =>
  act(async () =>
    root.render(<Page blocked={blocked} words={words} active={active} record={record} />),
  );
const button = () => box.querySelector("button") as HTMLElement;
/** What the pointer is over, which skips whatever is inert. */
const over = () => (button().closest("[inert]") ? box : button());
const down = (target = over()) =>
  act(async () => {
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, detail: 1 }));
  });
const up = (target = over()) =>
  act(async () => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onClick.mockClear();
  onLate.mockClear();
  box = document.createElement("div");
  document.body.append(box);
  document.elementFromPoint = over;
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("makes a click on a blocked surface once it is free again", async () => {
  await render(true);
  await down();
  await up();
  expect(onClick).not.toHaveBeenCalled();
  expect(button().closest("[inert]")).not.toBeNull();
  await render(false);
  expect(onClick).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(HOLD_CLICK_MS));
  expect(onLate).not.toHaveBeenCalled();
});

it("keeps a click that was blocked between down and up, or freed between them", async () => {
  await render(false);
  await down();
  await render(true);
  await up();
  await render(false);
  expect(onClick).toHaveBeenCalledOnce();

  await render(true);
  await down();
  await render(false);
  // The browser gives such a click to what both have in common.
  await up(box);
  expect(onClick).toHaveBeenCalledTimes(2);
});

it("leaves ordinary clicks and drags from elsewhere alone", async () => {
  await render(false);
  await down();
  await up();
  expect(onClick).toHaveBeenCalledOnce();
  document.elementFromPoint = () => box;
  await down(box);
  document.elementFromPoint = over;
  await up(box);
  expect(onClick).toHaveBeenCalledOnce();
});

it("does not click what has become something else, or a page that was left", async () => {
  await render(true);
  await down();
  await up();
  await render(false, { words: "Cancel" });
  expect(onClick).not.toHaveBeenCalled();

  await render(true);
  await down();
  await up();
  await render(true, { active: false });
  await render(false);
  expect(onClick).not.toHaveBeenCalled();
});

it("says so when it takes too long, and forgets the click", async () => {
  await render(true);
  await down();
  await up();
  await act(async () => vi.advanceTimersByTimeAsync(HOLD_CLICK_MS));
  expect(onLate).toHaveBeenCalledOnce();
  await render(false);
  expect(onClick).not.toHaveBeenCalled();
});

it("makes a held click in the same profile, but drops it once another is shown", async () => {
  await render(false, { record: "main" });
  await render(true, { record: "main" });
  await down();
  await up();
  await render(false, { record: "main" });
  expect(onClick).toHaveBeenCalledOnce();
  expect(onLate).not.toHaveBeenCalled();

  await render(true, { record: "main" });
  await down();
  await up();
  // The other profile and its free controls arrive together.
  await render(false, { record: "second" });
  expect(onClick).toHaveBeenCalledOnce();
  expect(onLate).toHaveBeenCalledOnce();

  await render(true, { record: "second" });
  await down();
  await render(false, { record: "main" });
  await up(box);
  expect(onClick).toHaveBeenCalledOnce();
  expect(onLate).toHaveBeenCalledTimes(2);
});
