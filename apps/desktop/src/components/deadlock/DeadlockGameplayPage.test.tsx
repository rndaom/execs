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

it("has every setting that search leads to", async () => {
  await open();
  const names = [...home.box.querySelectorAll<HTMLElement>("[data-setting]")].map(
    (element) => element.dataset.setting,
  );
  for (const name of GAMEPLAY_SETTINGS) expect(names).toContain(name);
});

it("shows what the game is set to until the profile has a value", async () => {
  await open();
  expect(home.field("Mouse sensitivity").value).toBe("1.4");
  expect(home.picked("Damage numbers")).toBe("Running total");
  expect(home.has("All back to Deadlock's own")).toBe(false);
});

it("adds a setting only once the profile changed it, and keeps it after going back", async () => {
  await open({ speedometerEnabled: true });
  expect(home.has("Speedometer")).toBe(true);
  expect(home.has("Quickbuy")).toBe(false);
  expect(home.box.textContent).not.toContain("Alternate cast");
  await home.press("All back to Deadlock's own");
  await home.settle();
  expect(home.detail.gameplay).toEqual({});
  expect(home.has("Speedometer")).toBe(true);
});

it("saves only what was changed, and each change can be undone", async () => {
  await open();
  await home.type("Mouse sensitivity", "1.85");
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
  expect(home.button("Toggle crouch").getAttribute("aria-checked")).toBe("true");
  await home.settle();
  expect(home.detail.gameplay).toEqual({ autoFire: true, crouchIsToggle: true });
});

it("changes nothing while Deadlock runs", async () => {
  await open({ autoFire: true });
  await home.block("Close Deadlock first");
  expect(home.field("Mouse sensitivity").disabled).toBe(true);
  expect(home.button("Toggle crouch").disabled).toBe(true);
  expect(home.button("All back to Deadlock's own").disabled).toBe(true);
});

it("changes nothing when a number is only visited or half typed", async () => {
  await open();
  for (const input of home.box.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')) {
    await act(async () => input.focus());
    await act(async () => input.blur());
  }
  await home.type("Mouse sensitivity", "");
  await home.settle();
  expect(home.detail.gameplay).toEqual({});
  await act(async () => home.field("Mouse sensitivity").focus());
  await act(async () => home.field("Mouse sensitivity").blur());
  expect(home.field("Mouse sensitivity").value).toBe("1.4");
});

it("goes back to Deadlock's own all at once, without the camera", async () => {
  await open({ mouseSensitivity: 2, autoFire: true, cameraFov: 105 });
  await home.press("All back to Deadlock's own");
  await home.settle();
  expect(home.detail.gameplay).toEqual({ cameraFov: 105 });
  await home.takeBack();
  expect(home.detail.gameplay).toEqual({ mouseSensitivity: 2, autoFire: true, cameraFov: 105 });
});
