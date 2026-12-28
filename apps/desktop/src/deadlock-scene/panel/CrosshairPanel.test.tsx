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
  const { slide, click, changes, played } = await open();
  await slide("Line length", 10);
  await click("Spread while shooting");
  await slide("Hitmarker", 0);
  await click("#3CF2FF", '[aria-label="Color"]');
  expect(changes.at(-1)?.next).toEqual({
    ...stockDeadlockCrosshairConfig(),
    enabled: true,
    pipHeight: 10,
    pipGapStatic: true,
    hitMarkerDurationMs: 0,
    color: "#3CF2FF",
  });
  expect(played).toEqual(["fire", "fire"]);
});

it("hides what lines and a dot that aren't there have no use for", async () => {
  const { box } = await open({ crosshair: dot.config });
  expect(box.querySelector('[data-setting="Spread while shooting"]')).toBeNull();
  expect(box.querySelectorAll('[data-setting="Line outline"]')).toHaveLength(0);
  expect(box.querySelectorAll('[data-setting="Dot outline"]')).toHaveLength(1);
});

it("copies its code and takes one that is pasted", async () => {
  const copy = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  const { box, click, changes } = await open();
  await click("Copy code");
  expect(copy).toHaveBeenCalledWith(encodeDeadlockCrosshairCode(stockDeadlockCrosshairConfig()));

  await click("Paste code");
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
  const { box, button, click, changes } = await open({}, "Close Deadlock first.");
  await click("Green dot");
  expect(changes).toEqual([]);
  expect(button("Paste code").disabled).toBe(true);
  const inputs = box.querySelectorAll<HTMLInputElement>(".panel-list input");
  expect([...inputs].every(({ disabled }) => disabled)).toBe(true);
});
