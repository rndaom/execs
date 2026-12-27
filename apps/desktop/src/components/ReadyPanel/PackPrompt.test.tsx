// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyAbsorbDelta } from "../../lib/library-ui";
import { PackPrompt } from "./PackPrompt";

let root: Root;
let box: HTMLDivElement;
const onChoice = vi.fn();
const onDefer = vi.fn();
const onRefresh = vi.fn();
const delta = { ...emptyAbsorbDelta(), packsAdded: ["new.vpk"], packsRemoved: ["missing.vpk"] };
async function render(busy = false, current = delta, name = "Tournament") {
  await act(async () =>
    root.render(
      <PackPrompt
        delta={current}
        profileName={name}
        busy={busy}
        onChoice={onChoice}
        onDefer={onDefer}
        onRefresh={onRefresh}
      />,
    ),
  );
}
function choice(index: number, label: string): HTMLButtonElement | undefined {
  return [
    ...box.querySelectorAll<HTMLButtonElement>(`[data-testid="pack-choice-${index}"] button`),
  ].find((entry) => entry.textContent === label);
}
const apply = () => box.querySelector<HTMLButtonElement>('[data-testid="absorb-pack-update"]');
beforeEach(() => {
  vi.clearAllMocks();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});
it("names the profile and submits independent mixed pack choices", async () => {
  await render();
  expect(box.textContent).toContain("Tournament");
  expect(apply()?.disabled).toBe(true);
  await act(async () => choice(1, "Restore")?.click());
  await act(async () =>
    box.querySelector<HTMLButtonElement>('[data-testid="absorb-pack-update"]')?.click(),
  );
  expect(onChoice).toHaveBeenCalledWith([
    { pack: "new.vpk", choice: "add" },
    { pack: "missing.vpk", choice: "restore" },
  ]);
});
it("never deletes a saved copy with Enter alone", async () => {
  await render();
  const enter = () =>
    act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  await enter();
  expect(onChoice).not.toHaveBeenCalled();
  expect(box.querySelector('[data-danger][aria-pressed="true"]')).toBeNull();
  await act(async () => choice(1, "Delete saved copy")?.click());
  expect(choice(1, "Delete saved copy")?.dataset.danger).toBe("true");
  await act(async () => apply()?.click());
  expect(onChoice).toHaveBeenCalledExactlyOnceWith([
    { pack: "new.vpk", choice: "add" },
    { pack: "missing.vpk", choice: "remove" },
  ]);
});
it("lists missing cfgs once and restores them unless told otherwise", async () => {
  await render(false, {
    ...emptyAbsorbDelta(),
    cfgsMissing: ["tf/cfg/autoexec.cfg", "tf/cfg/overrides/scout.cfg"],
  });
  expect(box.textContent).toContain("Missing from TF2: autoexec.cfg, overrides/scout.cfg");
  expect(choice(0, "Keep saved")).toBeUndefined();
  await act(async () =>
    box.querySelector<HTMLButtonElement>('[data-testid="absorb-pack-update"]')?.click(),
  );
  expect(onChoice).toHaveBeenCalledWith([{ pack: "tf/cfg", choice: "restore" }]);
});
it("explains both Keep choices and the next-switch restriction", async () => {
  await render();
  await act(async () => choice(0, "Leave in TF2")?.click());
  await act(async () => choice(1, "Keep saved")?.click());
  expect(box.textContent).toContain("You can't switch profiles until you add it");
  expect(box.textContent).toContain("Switching away and back restores it");
});
it("resets choices for a new complete snapshot", async () => {
  await render();
  await act(async () => choice(0, "Leave in TF2")?.click());
  const long = "a-very-long-custom-pack-name".repeat(8);
  await render(false, { ...delta, packsAdded: [long] }, "Practice");
  expect(choice(0, "Add to profile")?.getAttribute("aria-pressed")).toBe("true");
  expect(box.querySelector(".panel-item b")?.textContent).toBe(long);
  expect(box.textContent).toContain("Practice");
});
it("blocks submission, deferral and editing while applying", async () => {
  await render(true);
  await act(async () => {
    box.querySelector<HTMLButtonElement>('[data-testid="absorb-pack-update"]')?.click();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(onChoice).not.toHaveBeenCalled();
  expect(onDefer).not.toHaveBeenCalled();
  expect(
    [...box.querySelectorAll<HTMLInputElement>("input")].every((input) => input.disabled),
  ).toBe(true);
});
