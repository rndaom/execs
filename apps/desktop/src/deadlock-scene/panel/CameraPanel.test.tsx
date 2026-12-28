// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeadlockGameplayConfig, DeadlockPerfOverrides } from "../../lib/bridge";
import { CAMERA_SETTINGS } from "../../lib/deadlock-gameplay-ui";
import { CHANGED_SINCE } from "../../scene/useSceneUndo";
import { CameraPanel } from "./CameraPanel";
import { TestHome } from "./panel-test-helpers";

let home: TestHome;

async function open(gameplay: DeadlockGameplayConfig = {}, overrides: DeadlockPerfOverrides = {}) {
  home = await TestHome.open(CameraPanel, (detail) => ({
    ...detail,
    gameplay,
    gameplayStatus: { ...detail.gameplayStatus, live: { cameraFov: 95 } },
    performance: { preset: "stock", overrides },
  }));
  await home.api.setDeadlockGameplayConfig(gameplay, home.detail.id);
  await home.api.setDeadlockPerfConfig({ preset: "stock", overrides }, home.detail.id);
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
  for (const name of CAMERA_SETTINGS) expect(names).toContain(name);
});

it("shows a change at once and saves it a moment later", async () => {
  await open();
  expect(home.field("Field of view").value).toBe("95");
  await home.type("Field of view", "104");
  expect(home.field("Field of view").value).toBe("104");
  expect(home.detail.gameplay).toEqual({});
  await home.settle();
  expect(home.detail.gameplay).toEqual({ cameraFov: 104 });

  await home.press("Back to Deadlock's own");
  await home.settle();
  expect(home.detail.gameplay).toEqual({});
});

it("leaves nothing behind when a change is taken back", async () => {
  await open();
  const save = vi.spyOn(home.api, "setDeadlockGameplayConfig");
  const written = () => JSON.parse(JSON.stringify(save.mock.lastCall?.[0]));
  await home.type("Field of view", "104");
  await home.settle();
  expect(written()).toStrictEqual({ cameraFov: 104 });
  await home.takeBack();
  expect(written()).toStrictEqual({});

  await home.press("2.35");
  await home.settle();
  await home.takeBack();
  expect(home.detail.performance.overrides).toStrictEqual({});
});

it("widens the view, down to no line of its own", async () => {
  await open();
  await home.press("2.35");
  await home.settle();
  expect(home.detail.performance.overrides).toEqual({ aspectRatio: 2.35 });
  await home.type("Aspect ratio", "1.78");
  await home.settle();
  expect(home.detail.performance.overrides).toEqual({});
});

it("keeps an imported flash setting the same in both files", async () => {
  await open({}, { lightSensitivityMode: true });
  expect(home.button("Reduce flashing effects").getAttribute("aria-checked")).toBe("true");
  await home.press("Reduce flashing effects");
  await home.settle();
  expect(home.detail.gameplay.lightSensitivityMode).toBe(false);
  expect(home.detail.performance.overrides.lightSensitivityMode).toBe(false);

  await home.takeBack();
  expect(home.button("Reduce flashing effects").getAttribute("aria-checked")).toBe("true");
  expect(home.detail.gameplay.lightSensitivityMode).toBeUndefined();
  expect(home.detail.performance.overrides.lightSensitivityMode).toBe(true);
  expect(home.undo.label).toBeNull();
});

it("takes the flash setting back only in the file where it is still the same", async () => {
  await open({}, { lightSensitivityMode: true });
  const { id } = home.detail;
  const saveInVideo = (lightSensitivityMode: boolean) =>
    home.api.setDeadlockPerfConfig({ preset: "stock", overrides: { lightSensitivityMode } }, id);

  await home.press("Reduce flashing effects");
  await home.settle();
  await home.api.setDeadlockGameplayConfig({ lightSensitivityMode: true }, id);
  await home.takeBack();
  expect(home.detail.gameplay.lightSensitivityMode).toBe(true);
  expect(home.detail.performance.overrides.lightSensitivityMode).toBe(true);
  expect(home.undo.gone).toEqual([]);

  await home.press("Reduce flashing effects");
  await home.settle();
  await saveInVideo(true);
  await home.api.setDeadlockGameplayConfig({ lightSensitivityMode: true }, id);
  const saves = [
    vi.spyOn(home.api, "setDeadlockGameplayConfig"),
    vi.spyOn(home.api, "setDeadlockPerfConfig"),
  ];
  await home.takeBack();
  for (const save of saves) expect(save).not.toHaveBeenCalled();
  expect(home.undo.gone).toEqual([`Reduce flashing effects: ${CHANGED_SINCE}`]);
  expect(home.undo.label).toBeNull();
});

it("does not count a file that a change of the flash setting left as it was", async () => {
  await open({}, { lightSensitivityMode: true });
  await home.press("Back to Deadlock's own");
  await home.settle();
  expect(home.detail.performance.overrides.lightSensitivityMode).toBeUndefined();
  await home.api.setDeadlockPerfConfig(
    { preset: "stock", overrides: { lightSensitivityMode: false } },
    home.detail.id,
  );
  await home.takeBack();
  expect((await home.api.getDeadlockProfileDetail())?.performance.overrides).toEqual({
    lightSensitivityMode: false,
  });
  expect(home.undo.gone).toEqual([`Reduce flashing effects: ${CHANGED_SINCE}`]);
});
