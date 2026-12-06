// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Tf2FovPreview } from "../components/Tf2FovPreview";
import { ViewmodelPreviewStage } from "../components/ViewmodelPreviewStage";
import {
  CASUAL_ADDON_PREVIEWS,
  COMFIG_MODULE_PREVIEWS,
  COMFIG_PRESET_PREVIEWS,
  TF2_COMBAT_PREVIEWS,
  TF2_VIEWMODEL_FRAMES,
} from "./tf2-previews";
import {
  defaultPresetComparePair,
  nearestViewmodelStop,
  tf2ActualHorizontalFov,
  tf2FovGainPct,
  tf2FovZoomScale,
  tf2StockFramePct,
} from "./tf2-previews-math";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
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

describe("tf2-previews optical math and catalog", () => {
  it("computes TF2 World FOV zoom, 75° stock frame, and 16:9 horizontal FOV accurately", () => {
    expect(tf2FovZoomScale(90)).toBeCloseTo(1.0, 3);
    expect(tf2FovZoomScale(75)).toBeCloseTo(1.303, 2);
    expect(tf2StockFramePct(75)).toBeCloseTo(100, 1);
    expect(tf2StockFramePct(90)).toBeCloseTo(76.7, 0);
    expect(tf2FovGainPct(75)).toBe(0);
    expect(tf2FovGainPct(90)).toBe(30);
    expect(tf2ActualHorizontalFov(75)).toBe(91);
    expect(tf2ActualHorizontalFov(90)).toBe(106);
  });

  it("snaps viewmodel FOV to the nearest captured stop", () => {
    expect(nearestViewmodelStop(54)).toBe(54);
    expect(nearestViewmodelStop(60)).toBe(54);
    expect(nearestViewmodelStop(70)).toBe(70);
    expect(nearestViewmodelStop(82)).toBe(90);
    expect(nearestViewmodelStop(105)).toBe(110);
    expect(nearestViewmodelStop(140)).toBe(110);
  });

  it("pairs Comfig preset comparison against Ultra or Low cleanly", () => {
    expect(defaultPresetComparePair("low")).toEqual({ left: "ultra", right: "low" });
    expect(defaultPresetComparePair("medium")).toEqual({ left: "ultra", right: "medium" });
    expect(defaultPresetComparePair("ultra")).toEqual({ left: "low", right: "ultra" });
    expect(defaultPresetComparePair("none")).toEqual({ left: "low", right: "ultra" });
  });

  it("registers real capture assets for Comfig, Combat feedback, Viewmodels, and Casual addons", () => {
    expect(Object.keys(COMFIG_PRESET_PREVIEWS)).toEqual(["ultra", "high", "medium", "low"]);
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("shadows");
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("phong");
    expect(Object.keys(COMFIG_MODULE_PREVIEWS)).toContain("water");
    expect(Object.keys(CASUAL_ADDON_PREVIEWS)).toHaveLength(4);
    expect(Object.keys(TF2_COMBAT_PREVIEWS)).toEqual(["damage", "batching"]);
  });
});

describe("Tf2FovPreview and ViewmodelPreviewStage", () => {
  it("zooms Tf2FovPreview and hides the 75° stock frame when at stock FOV", async () => {
    await act(async () =>
      root.render(<Tf2FovPreview worldFov={90} weaponFov={70} imageSrc="fov.webp" />),
    );
    expect(box.querySelector('[data-testid="tf2-fov-stock-frame"]')).not.toBeNull();
    expect(box.textContent).toContain("+30% wider");
    expect(box.textContent).toContain("90°");
    expect(box.textContent).toContain("70°");

    await act(async () =>
      root.render(<Tf2FovPreview worldFov={75} weaponFov={70} imageSrc="fov.webp" />),
    );
    expect(box.querySelector('[data-testid="tf2-fov-stock-frame"]')).toBeNull();
    expect(box.textContent).toContain("Stock");
  });

  it("updates ViewmodelPreviewStage for FOV, minmode, left-handed, transparent, and hidden", async () => {
    await act(async () =>
      root.render(
        <ViewmodelPreviewStage
          viewmodelFov={90}
          draw
          minmode
          flip
          transparent
          frames={TF2_VIEWMODEL_FRAMES}
        />,
      ),
    );
    const weapon = box.querySelector<HTMLImageElement>('[data-testid="viewmodel-preview-weapon"]');
    expect(weapon).not.toBeNull();
    expect(weapon?.dataset.stop).toBe("90");
    expect(weapon?.dataset.minmode).toBe("true");
    expect(weapon?.dataset.flip).toBe("true");
    expect(weapon?.dataset.transparent).toBe("true");
    expect(weapon?.style.opacity).toBe("0.56");

    await act(async () =>
      root.render(
        <ViewmodelPreviewStage
          viewmodelFov={90}
          draw={false}
          minmode={false}
          flip={false}
          transparent={false}
          frames={TF2_VIEWMODEL_FRAMES}
        />,
      ),
    );
    expect(box.querySelector('[data-testid="viewmodel-preview-weapon"]')).toBeNull();
    expect(box.querySelector('[data-testid="viewmodel-preview-tag"]')?.textContent).toBe("Hidden");
  });
});
