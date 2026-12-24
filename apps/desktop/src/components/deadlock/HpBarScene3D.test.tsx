// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Api } from "../../lib/api";
import { stockHpBarConfig } from "../../lib/deadlock-hpbars-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import HpBarScene3D from "./HpBarScene3D";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("three", async (original) => ({
  ...(await original<typeof import("three")>()),
  WebGLRenderer: class {
    domElement = document.createElement("canvas");
    shadowMap = { enabled: false };
    setPixelRatio() {}
    dispose() {}
  },
}));

function scene(api: Api, active: boolean, onWebglUnavailable: () => void) {
  return (
    <HpBarScene3D
      api={api}
      config={stockHpBarConfig()}
      units={[
        {
          id: "near-enemy",
          team: "enemy",
          playerName: "Kestrel",
          heroName: "Wraith",
          distanceLabel: "10m",
          hp: 700,
          trailHp: 700,
          shield: 0,
          healAmt: 0,
          wiggling: false,
          wiggleEpoch: 0,
          recentlyHit: false,
        },
      ]}
      hpPool={900}
      backdropId="bright"
      viewMode="lineup"
      selectedUnitId="near-enemy"
      active={active}
      cameraResetSeq={0}
      onSelectAndHit={() => {}}
      onWebglUnavailable={onWebglUnavailable}
    />
  );
}

it("asks the app for the Hideout and falls back when it is empty", async () => {
  const api = createPreviewApi("deadlock-hud");
  const load = vi.spyOn(api, "getDeadlockHideoutPreview").mockResolvedValue(new ArrayBuffer(0));
  const onWebglUnavailable = vi.fn();
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(scene(api, true, onWebglUnavailable)));
  expect(load).toHaveBeenCalledOnce();
  expect(onWebglUnavailable).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});

it("falls back when the graphics context is lost", async () => {
  const onWebglUnavailable = vi.fn();
  const box = document.createElement("div");
  const root = createRoot(box);
  await act(async () =>
    root.render(scene(createPreviewApi("deadlock-hud"), false, onWebglUnavailable)),
  );
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(box.querySelector("canvas")).not.toBeNull();
  });
  expect(onWebglUnavailable).not.toHaveBeenCalled();
  box.querySelector("canvas")?.dispatchEvent(new Event("webglcontextlost"));
  expect(onWebglUnavailable).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
