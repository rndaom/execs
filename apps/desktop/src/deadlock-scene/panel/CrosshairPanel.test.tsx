// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DeadlockProfileDetail } from "../../lib/bridge";
import {
  CROSSHAIR_SETTINGS,
  DEADLOCK_CROSSHAIR_PRESETS,
  encodeDeadlockCrosshairCode,
  stockDeadlockCrosshairConfig,
} from "../../lib/deadlock-crosshair-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { CrosshairPanel } from "./CrosshairPanel";
import { mountPanel } from "./fake-host";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let panel: Awaited<ReturnType<typeof mountPanel>> | null = null;
afterEach(async () => {
  await panel?.close();
  panel = null;
  vi.unstubAllGlobals();
});

async function open(update: Partial<DeadlockProfileDetail> = {}, blocked: string | null = null) {
  const api = createPreviewApi("deadlock-crosshair");
  const detail = await api.getDeadlockProfileDetail();
  if (!detail) throw new Error("expected a Deadlock profile");
  panel = await mountPanel(
    api,
    { ...detail, crosshair: stockDeadlockCrosshairConfig(), ...update },
    CrosshairPanel,
    { blocked },
  );
  return panel;
}
const dot = DEADLOCK_CROSSHAIR_PRESETS.find(({ id }) => id === "green-dot");
if (!dot) throw new Error("expected the green dot");

it("uses a preset with one click and goes back to the game's own", async () => {
  const { click, changes } = await open();
  await click("Green dot");
  await click("Deadlock's own", '[data-testid="crosshair-presets"]');
  expect(changes.map(({ name, next }) => [name, next])).toEqual([
    ["Green dot", dot.config],
    ["Deadlock's own", stockDeadlockCrosshairConfig()],
  ]);
});

it("saves each change with the rest as it shows", async () => {
  const { slide, color, changes } = await open();
  await slide("Line length", 10);
  await slide("Dot size", 0);
  await color("Color", "#3CF2FF");
  expect(changes.at(-1)?.next).toEqual({
    ...stockDeadlockCrosshairConfig(),
    enabled: true,
    pipHeight: 10,
    dotSize: 0,
    color: "#3CF2FF",
  });
});

it("copies its code and takes one that is pasted", async () => {
  const copy = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  const { box, click, changes } = await open();
  const choose = (name: string) =>
    act(async () => {
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      items.find(({ textContent }) => textContent === name)?.click();
    });
  await click("More");
  await choose("Copy code");
  expect(copy).toHaveBeenCalledWith(encodeDeadlockCrosshairCode(stockDeadlockCrosshairConfig()));

  expect(document.querySelector('[role="menu"]')?.textContent).toContain("Copied");
  await choose("Paste code…");
  const paste = async (text: string) => {
    const field = box.querySelector("textarea");
    if (!field) throw new Error("expected the field");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        field,
        text,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  // Another window has the keyboard while the code is copied there.
  await act(async () => {
    box.querySelector("textarea")?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await paste("hello");
  expect(box.textContent).toContain("That is not a Deadlock crosshair.");
  expect(changes).toHaveLength(0);
  await paste(encodeDeadlockCrosshairCode(dot.config));
  expect(changes[0].next).toEqual(dot.config);
  expect(box.querySelector("textarea")).toBeNull();
});

it("says when the game has no settings to write yet", async () => {
  const status = { heroSettingsFound: false, machineConvarsFound: false, hasBaselineBackup: false };
  const { box, click } = await open({ crosshairStatus: status });
  expect(box.querySelector('[data-testid="crosshair-note-settings"]')).toBeNull();
  await click("Green dot");
  expect(box.querySelector('[data-testid="crosshair-note-settings"]')).not.toBeNull();
});

it("has every setting the search knows", async () => {
  const { box } = await open();
  const there = [...box.querySelectorAll<HTMLElement>("[data-setting]")].map(
    ({ dataset }) => dataset.setting,
  );
  for (const { name } of CROSSHAIR_SETTINGS)
    expect(there.filter((entry) => entry === name)).toEqual([name]);
});

it("changes nothing while Deadlock runs", async () => {
  const { box, click, changes } = await open({}, "Close Deadlock first.");
  await click("Green dot");
  expect(changes).toEqual([]);
  await click("More");
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(items.map(({ disabled }) => disabled)).toEqual([false, true]);
  const inputs = box.querySelectorAll<HTMLInputElement>(".panel-list input");
  expect([...inputs].every(({ disabled }) => disabled)).toBe(true);
});
