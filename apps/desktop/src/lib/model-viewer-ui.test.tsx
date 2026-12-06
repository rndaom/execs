// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { ModInspectModal } from "../components/ModInspectModal";
import { ViewmodelPreviewStage } from "../components/ViewmodelPreviewStage";
import type { ModRecord } from "./bridge";
import {
  buildPreviewModInventory,
  buildPreviewSourceModel,
  computeModelFraming,
  decodeFloat32Base64,
  decodeUint32Base64,
  skinFamilyLabel,
  TF2_VIEWMODEL_PRESETS,
} from "./model-viewer-ui";
import { createPreviewApi } from "./preview-bridge";
import { TF2_VIEWMODEL_FRAMES } from "./tf2-previews";

vi.mock("../components/SourceModelCanvas", () => ({
  default: ({
    model,
    skinIndex,
    wireframe,
    viewmodelMode,
    testId,
  }: {
    model: { modelPath: string; triangleCount: number };
    skinIndex?: number;
    wireframe?: boolean;
    viewmodelMode?: {
      firstPerson: boolean;
      fov: number;
      minmode: boolean;
      flip: boolean;
      transparent: boolean;
      visibility: string;
    } | null;
    testId?: string;
  }) => (
    <div
      data-testid={testId ?? "source-model-canvas"}
      data-model={model.modelPath}
      data-tris={model.triangleCount}
      data-skin={skinIndex ?? 0}
      data-wireframe={wireframe ? "true" : "false"}
      data-visibility={viewmodelMode?.visibility ?? ""}
      data-fov={viewmodelMode?.fov ?? ""}
      data-minmode={viewmodelMode?.minmode ? "true" : "false"}
      data-flip={viewmodelMode?.flip ? "true" : "false"}
      data-transparent={viewmodelMode?.transparent ? "true" : "false"}
      data-camera={viewmodelMode?.firstPerson ? "firstPerson" : "orbit"}
    />
  ),
}));

const mounts: Array<{ unmount: () => void; host: HTMLElement }> = [];

function mount(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  const entry = {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
  mounts.push(entry);
  return host;
}

afterEach(() => {
  while (mounts.length > 0) {
    mounts.pop()?.unmount();
  }
});

describe("model-viewer-ui helpers", () => {
  it("lists curated stock viewmodels across all nine TF2 classes", () => {
    const classes = new Set(TF2_VIEWMODEL_PRESETS.map((p) => p.classLabel));
    expect(classes.size).toBe(9);
    for (const preset of TF2_VIEWMODEL_PRESETS) {
      expect(preset.modelPath.startsWith("models/weapons/v_models/")).toBe(true);
      expect(preset.modelPath.endsWith(".mdl")).toBe(true);
    }
  });

  it("computes bounding framing and decodes preview typed arrays cleanly", () => {
    const model = buildPreviewSourceModel("models/weapons/v_models/v_rocketlauncher_soldier.mdl");
    const pos = decodeFloat32Base64(model.positionsB64);
    const idx = decodeUint32Base64(model.indicesB64);
    expect(pos.length).toBe(model.vertexCount * 3);
    expect(idx.length).toBe(model.triangleCount * 3);

    const framing = computeModelFraming(model.boundsMin, model.boundsMax, 45);
    expect(framing.radius).toBeGreaterThan(5);
    expect(framing.distance).toBeGreaterThan(framing.radius);

    expect(skinFamilyLabel(0, 2)).toBe("RED");
    expect(skinFamilyLabel(1, 2)).toBe("BLU");
    expect(skinFamilyLabel(2, 4)).toBe("Skin 3");
    expect(skinFamilyLabel(0, 1)).toBe("Skin 1");
  });

  it("builds a complete preview mod inventory", () => {
    const inv = buildPreviewModInventory("my-mod", "My Mod", "my-mod.vpk");
    expect(inv.models.length).toBeGreaterThan(0);
    expect(inv.textures.length).toBeGreaterThan(0);
    expect(inv.sounds.length).toBeGreaterThan(0);
  });
});

describe("ViewmodelPreviewStage 3D mode", () => {
  it("switches to interactive 3D viewmodel mode and forwards live settings", async () => {
    const loadStockModel = vi.fn(async (path: string) => buildPreviewSourceModel(path, "stock"));
    const host = mount(
      <ViewmodelPreviewStage
        viewmodelFov={90}
        draw
        minmode
        flip
        transparent
        frames={TF2_VIEWMODEL_FRAMES}
        loadStockModel={loadStockModel}
      />,
    );

    // Must not introduce button.btn inside ViewmodelSettings
    expect(host.querySelectorAll("button.btn")).toHaveLength(0);

    const toggle3d = host.querySelector<HTMLButtonElement>(
      '[data-testid="viewmodel-stage-mode-model3d"]',
    );
    expect(toggle3d).not.toBeNull();
    await act(async () => {
      toggle3d?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(loadStockModel).toHaveBeenCalledWith(TF2_VIEWMODEL_PRESETS[0].modelPath);
    const canvas = host.querySelector('[data-testid="viewmodel-3d-canvas"]');
    expect(canvas).not.toBeNull();
    expect(canvas?.getAttribute("data-fov")).toBe("90");
    expect(canvas?.getAttribute("data-minmode")).toBe("true");
    expect(canvas?.getAttribute("data-flip")).toBe("true");
    expect(canvas?.getAttribute("data-transparent")).toBe("true");
    expect(canvas?.getAttribute("data-visibility")).toBe("shown");

    const handsBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="viewmodel-3d-parts-hands"]',
    );
    await act(async () => {
      handsBtn?.click();
    });
    expect(canvas?.getAttribute("data-visibility")).toBe("hands");
    expect(host.querySelectorAll("button.btn")).toHaveLength(0);
  });
});

describe("ModInspectModal", () => {
  it("loads models, switches between Mod and Stock TF2, and switches asset tabs", async () => {
    const api = createPreviewApi("settings-mods");
    const mod: ModRecord = {
      id: "custom-launcher",
      name: "Custom Launcher",
      source: { kind: "local" },
      pack: "custom-launcher.vpk",
      files: 6,
      bytes: 1_250_000,
      installedAt: "2026-01-01T00:00:00Z",
    };
    const onClose = vi.fn();

    const host = mount(<ModInspectModal api={api} mod={mod} onClose={onClose} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(host.querySelector('[data-testid="mod-inspect-model-list"]')).not.toBeNull();
    const canvas = host.querySelector('[data-testid="mod-inspect-canvas"]');
    expect(canvas).not.toBeNull();

    // Switch to Stock TF2 comparison
    const stockBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="mod-inspect-source-stock"]',
    );
    expect(stockBtn).not.toBeNull();
    await act(async () => {
      stockBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(host.querySelector('[data-testid="mod-inspect-canvas"]')).not.toBeNull();

    // Switch to Textures and Sounds tabs
    const texTab = host.querySelector<HTMLButtonElement>("#mod-inspect-tab-textures");
    await act(async () => {
      texTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(host.querySelector('[data-testid="mod-inspect-texture-list"]')).not.toBeNull();

    const sndTab = host.querySelector<HTMLButtonElement>("#mod-inspect-tab-sounds");
    await act(async () => {
      sndTab?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(host.querySelector('[data-testid="mod-inspect-sound-list"]')).not.toBeNull();
  });
});
