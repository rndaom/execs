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
    expect(applyImportSpy).toHaveBeenCalledWith({ aspectRatio: 2.15, ragdollDuration: 2 }, {});
  });
});
