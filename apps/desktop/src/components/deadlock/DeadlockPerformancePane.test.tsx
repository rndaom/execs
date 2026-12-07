// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEADLOCK_FOV_PREVIEW_SRC } from "../../lib/deadlock-perf-ui";
import { createPreviewApi } from "../../lib/preview-bridge";
import { DeadlockPerformancePane } from "./DeadlockPerformancePane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

async function flushUi() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });
}

describe("DeadlockPerformancePane", () => {
  it("switches sub-tabs, zooms FOV image without wing bars, expands previews, cleans dead keys, and imports config", async () => {
    const api = createPreviewApi("deadlock-performance");
    const detail = await api.getDeadlockProfileDetail();
    expect(detail).not.toBeNull();
    if (!detail) return;
    const saveSpy = vi.fn(async () => true);
    const cleanSpy = vi.fn(async () => ["setting.mem_level"]);
    const importSpy = vi.fn(async () => api.importDeadlockConfigDialog());
    const applyImportSpy = vi.fn(async () => true);
    const dirtySpy = vi.fn();

    await act(async () =>
      root.render(
        <DeadlockPerformancePane
          detail={detail}
          active
          running={false}
          busy={false}
          onSavePerfConfig={saveSpy}
          onCleanDeadVideoKeys={cleanSpy}
          onImportConfigDialog={importSpy}
          onApplyConfigImport={applyImportSpy}
          onDirtyChange={dirtySpy}
        />,
      ),
    );
    await flushUi();

    expect(box.querySelector('[data-testid="deadlock-perf-apply"]')).toBeNull();
    expect(box.querySelector('[data-testid="deadlock-fov-gain"]')?.textContent).toContain(
      "Stock 16:9",
    );
    expect(box.querySelector(".fov-wing")).toBeNull();
    expect(box.querySelector('[data-testid="deadlock-fov-stock-frame"]')).toBeNull();

    const fovImg = box.querySelector<HTMLImageElement>('[data-testid="deadlock-fov-image"]');
    expect(fovImg).not.toBeNull();
    expect(fovImg?.getAttribute("src")).toBe(DEADLOCK_FOV_PREVIEW_SRC);
    const stockZoom = Number(fovImg?.dataset.zoom);
    expect(stockZoom).toBeGreaterThan(1.4);
    expect(fovImg?.style.transform).toContain("scale(");

    // Quick FOV wide button zooms out the image, shows dashed 16:9 guide, and shows ApplyBar.
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-fov-wide"]')?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-fov-gain"]')?.textContent).toContain("+21%");
    expect(box.querySelector('[data-testid="deadlock-fov-stock-frame"]')).not.toBeNull();
    expect(Number(fovImg?.dataset.zoom)).toBeLessThan(stockZoom);
    expect(box.querySelector('[data-testid="deadlock-perf-apply"]')).not.toBeNull();
    expect(dirtySpy).toHaveBeenLastCalledWith(true);

    // Switch to Engine & pacing tab and expand inline before/after preview for cloth simulation.
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-engine")?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-perf-preview-clothSimulation"]')).toBeNull();
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>(
          '[data-testid="deadlock-perf-preview-toggle-clothSimulation"]',
        )
        ?.click();
    });
    const clothPreview = box.querySelector('[data-testid="deadlock-perf-preview-clothSimulation"]');
    expect(clothPreview).not.toBeNull();
    expect(clothPreview?.querySelectorAll("video")).toHaveLength(2);

    // Switching to Visuals closes open preview from the previous tab.
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-visuals")?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-perf-preview-clothSimulation"]')).toBeNull();

    // Apply settings calls onSavePerfConfig with updated aspectRatio.
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-apply"]')?.click();
    });
    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        preset: "competitive_plus",
        overrides: expect.objectContaining({ aspectRatio: 2.15 }),
      }),
    );

    // Switch to Import & cleanup tab, clean dead keys, and review community config import.
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-tools")?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-clean-dead-video"]')?.click();
    });
    expect(cleanSpy).toHaveBeenCalledOnce();

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-import-config"]')?.click();
    });
    await flushUi();
    const modal = document.querySelector('[data-testid="deadlock-import-review-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain("SceneSystem");
    expect(modal?.textContent).toContain("r_shadows");

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="deadlock-import-confirm"]')?.click();
    });
    expect(applyImportSpy).toHaveBeenCalledWith(
      { aspectRatio: 2.15, ragdollDuration: 2 },
      {},
      undefined,
      undefined,
    );
  });

  it("toggles the four built-in performance mods, contextual DLSS/FSR controls, and health tick Off", async () => {
    const api = createPreviewApi("deadlock-performance");
    const detail = await api.getDeadlockProfileDetail();
    expect(detail).not.toBeNull();
    if (!detail) return;
    const saveSpy = vi.fn(async () => true);

    await act(async () =>
      root.render(
        <DeadlockPerformancePane
          detail={detail}
          active
          running={false}
          busy={false}
          onSavePerfConfig={saveSpy}
          onCleanDeadVideoKeys={vi.fn(async () => [])}
          onImportConfigDialog={vi.fn(async () => null)}
          onApplyConfigImport={vi.fn(async () => true)}
        />,
      ),
    );
    await flushUi();

    // Open Performance mods tab and toggle Sound update cap + Particle pruning + Brighter lighting + Low detail map.
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-mods")?.click();
    });
    expect(box.querySelector("#deadlock-perf-mods")).not.toBeNull();
    // Strictly non-HUD packs only.
    expect(box.querySelector("#deadlock-perf-mods")?.textContent).not.toContain("HUD++");

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-mod-sound-cap"]')?.click();
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-mod-particles-standard"]')
        ?.click();
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-mod-brighter-lighting"]')
        ?.click();
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-mod-low-detail-map"]')
        ?.click();
    });

    // Visuals tab: DLSS controls hidden when Upscaling=Off, shown when DLSS is clicked.
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-visuals")?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-perf-dlss-mode-0"]')).toBeNull();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-upscaling-4"]')?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-perf-dlss-mode-3"]')).not.toBeNull();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-dlss-mode-3"]')?.click();
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-color-correction"]')
        ?.click();
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-light-sensitivity"]')
        ?.click();
    });

    // Engine & pacing tab: Health bar ticks Off (1000000).
    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-engine")?.click();
    });
    await act(async () => {
      box
        .querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-hpticks-1000000"]')
        ?.click();
    });

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-apply"]')?.click();
    });
    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mods: {
          soundUpdateCap: true,
          particlePruning: "standard",
          brighterLighting: true,
          lowDetailMap: true,
        },
        overrides: expect.objectContaining({
          upscaling: 4,
          dlssSettingsMode: 3,
          colorCorrection: false,
          lightSensitivityMode: true,
          healthBarTickAmount: 1_000_000,
        }),
      }),
    );
  });

  it("cancels staged zip pack temp dirs on dismiss and preserves unsaved draft across unrelated detail updates", async () => {
    const api = createPreviewApi("deadlock-performance");
    const detail = await api.getDeadlockProfileDetail();
    expect(detail).not.toBeNull();
    if (!detail) return;

    const cancelSpy = vi.fn(async () => {});
    const importSpy = vi.fn(async () => ({
      fileName: "complock.zip",
      fileKind: "pack_zip",
      matchedSettings: [],
      overridesPatch: {},
      extraConvars: {},
      pgiSectionWarnings: [],
      blockedConvars: [],
      ignoredKeys: [],
      skippedHardwareKeys: [],
      skippedLineCount: 0,
      packStagingId: "stage-abc123",
      packVpks: [
        {
          archivePath: "addons/hud.vpk",
          title: "HUD++",
          bytes: 800_000,
          filesCount: 24,
          builtForClient: "6897",
        },
      ],
    }));

    const renderPane = (nextDetail: typeof detail) => (
      <DeadlockPerformancePane
        detail={nextDetail}
        active
        running={false}
        busy={false}
        onSavePerfConfig={vi.fn(async () => true)}
        onCleanDeadVideoKeys={vi.fn(async () => [])}
        onImportConfigDialog={importSpy}
        onApplyConfigImport={vi.fn(async () => true)}
        onCancelConfigImport={cancelSpy}
      />
    );

    await act(async () => root.render(renderPane(detail)));
    await flushUi();

    await act(async () => {
      box.querySelector<HTMLButtonElement>("#deadlock-perf-view-mods")?.click();
    });
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-mod-sound-cap"]')?.click();
    });
    expect(box.querySelector('[data-testid="deadlock-perf-apply"]')).not.toBeNull();

    // Unrelated detail refresh (equal saved performance object, new reference) must keep unsaved draft.
    const refreshed = {
      ...detail,
      performance: {
        preset: detail.performance.preset,
        overrides: { ...detail.performance.overrides },
      },
    };
    await act(async () => root.render(renderPane(refreshed)));
    await flushUi();
    expect(box.querySelector('[data-testid="deadlock-perf-apply"]')).not.toBeNull();

    // Opening and cancelling a zip pack import review modal must clean up the staged archive.
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="deadlock-perf-import-pack"]')?.click();
    });
    await flushUi();
    const cancelBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Cancel",
    );
    expect(cancelBtn).toBeDefined();
    await act(async () => {
      cancelBtn?.click();
    });
    expect(cancelSpy).toHaveBeenCalledWith("stage-abc123");
  });
});
