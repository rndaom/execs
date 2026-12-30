// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TestHome } from "../../deadlock-scene/panel/panel-test-helpers";
import type { DeadlockGameplayConfig } from "../../lib/bridge";
import { GAMEPLAY_SETTINGS } from "../../lib/deadlock-gameplay-ui";
import { DeadlockGameplayPage } from "./DeadlockGameplayPage";

let home: TestHome;

async function open(gameplay: DeadlockGameplayConfig = {}) {
  home = await TestHome.open(DeadlockGameplayPage, (detail) => ({
    ...detail,
    gameplay,
    gameplayStatus: {
      ...detail.gameplayStatus,
      live: { mouseSensitivity: 1.4, damageTextMode: 1, telemetryFpsShow: 2 },
    },
  }));
  await home.api.setDeadlockGameplayConfig(gameplay, home.detail.id);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});

afterEach(async () => {
  await home.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BACK = "Back to Deadlock's own";
/** What the way back offers; a choice from it goes back. */
const menu = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
async function goBack(name: string) {
  await home.press(BACK);
  const item = menu().find((entry) => entry.textContent === name);
  if (!item) throw new Error(`No ${name} in the menu`);
  await act(async () => item.click());
}

it("has every setting that search leads to", async () => {
  await open();
  const names = [...home.box.querySelectorAll<HTMLElement>("[data-setting]")].map(
    (element) => element.dataset.setting,
  );
  for (const name of GAMEPLAY_SETTINGS) expect(names).toContain(name);
});

it("shows what the game is set to until the profile has a value", async () => {
  await open();
  expect(home.field("Sensitivity").value).toBe("1.4");
  const lit = home.box.querySelector('[aria-label="Damage numbers"] [aria-pressed="true"]');
  expect(lit?.textContent).toBe("Running total");
  expect(home.has(BACK)).toBe(false);
});

it("adds a setting only once the profile changed it, and keeps it after going back", async () => {
  await open({ speedometerEnabled: true });
  expect(home.has("Speedometer")).toBe(true);
  expect(home.has("Quickbuy")).toBe(false);
  expect(home.box.textContent).not.toContain("Alternate cast");
  await goBack("Speedometer");
  await home.settle();
  expect(home.detail.gameplay).toEqual({});
  expect(home.has("Speedometer")).toBe(true);
});

it("saves only what was changed, and each change can be undone", async () => {
  await open();
  await home.type("Sensitivity", "1.85");
  await home.press("Toggle crouch");
  await home.settle();
  expect(home.detail.gameplay).toEqual({ mouseSensitivity: 1.85, crouchIsToggle: true });
  expect(home.undo.label).toBe("Toggle crouch");
  await home.takeBack();
  expect(home.detail.gameplay).toStrictEqual({ mouseSensitivity: 1.85 });
});

it("keeps a change that waits when the profile is read again", async () => {
  await open();
  await home.press("Toggle crouch");
  await home.reread({ gameplay: { autoFire: true } });
  expect(home.button("Toggle crouch").getAttribute("aria-pressed")).toBe("true");
  await home.settle();
  expect(home.detail.gameplay).toEqual({ autoFire: true, crouchIsToggle: true });
});

it("changes nothing while Deadlock runs", async () => {
  await open({ autoFire: true });
  await home.block("Close Deadlock first");
  expect(home.field("Sensitivity").disabled).toBe(true);
  expect(home.button("Toggle crouch").disabled).toBe(true);
  expect(home.button(BACK).disabled).toBe(true);
});

it("changes nothing when a number is only visited or half typed", async () => {
  await open();
  for (const input of home.box.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')) {
    await act(async () => input.focus());
    await act(async () => input.blur());
  }
  await home.type("Sensitivity", "");
  await home.settle();
  expect(home.detail.gameplay).toEqual({});
  await act(async () => home.field("Sensitivity").focus());
  await act(async () => home.field("Sensitivity").blur());
  expect(home.field("Sensitivity").value).toBe("1.4");
});

it("goes back to Deadlock's own all at once, without the camera", async () => {
  await open({ mouseSensitivity: 2, autoFire: true, cameraFov: 105 });
  await goBack("Everything here");
  await home.settle();
  expect(home.detail.gameplay).toEqual({ cameraFov: 105 });
  await home.takeBack();
  expect(home.detail.gameplay).toEqual({ mouseSensitivity: 2, autoFire: true, cameraFov: 105 });
});

it("takes one setting back and leaves the others", async () => {
  await open({ mouseSensitivity: 2, autoFire: true, cameraFov: 105 });
  await home.press(BACK);
  expect(menu().map(({ textContent }) => textContent)).toEqual([
    "Sensitivity",
    "Auto-fire",
    "Everything here",
  ]);
  await act(async () => menu()[1].click());
  await home.settle();
  expect(home.detail.gameplay).toEqual({ mouseSensitivity: 2, cameraFov: 105 });
});

it("steps a number with the arrow keys, within its limits", async () => {
  await open({ mouseSensitivity: 0.05 });
  const key = (name: string) =>
    act(async () =>
      home
        .field("Sensitivity")
        .dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })),
    );
  await key("ArrowDown");
  expect(home.field("Sensitivity").value).toBe("0.05");
  await key("ArrowUp");
  await key("ArrowUp");
  expect(home.field("Sensitivity").value).toBe("0.15");
  await home.settle();
  expect(home.detail.gameplay).toEqual({ mouseSensitivity: 0.15 });
});
