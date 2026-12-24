// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HudPane } from "./HudPane";
import { AppStatusProvider } from "./hooks/useAppStatus";
import type { Api } from "./lib/api";
import { PREVIEW_HUD_CATALOG, PREVIEW_HUD_SCHEMA, previewInstalledState } from "./lib/hud-ui";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("only saves complete numbers within an option's bounds", async () => {
  const apply = vi.fn(async (_options: Record<string, string>) => true);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const done = vi.fn(async () => true);
  await act(async () =>
    root.render(
      <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running: false }}>
        <HudPane
          api={{ onHudInstallProgress: async () => () => {} } as unknown as Api}
          profileId="profile-a"
          catalogLoading={false}
          catalogError={null}
          catalog={PREVIEW_HUD_CATALOG}
          stats={{}}
          state={previewInstalledState()}
          schema={PREVIEW_HUD_SCHEMA}
          onRefresh={vi.fn()}
          onRetryLocal={vi.fn()}
          onInstall={done}
          onUpdate={vi.fn()}
          onReturnToStock={done}
          onMatch={vi.fn()}
          onApplyOptions={apply}
          onImportArchive={done}
          onImportFolder={done}
        />
      </AppStatusProvider>,
    ),
  );
  await act(async () => document.getElementById("hud-surface-installed")?.click());
  const input = box.querySelector('[data-testid="hud-opt-Ubercharge"]') as HTMLInputElement;
  const type = async (text: string) => {
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(701));
  };

  await type("");
  expect(input.value).toBe("");
  expect(apply).not.toHaveBeenCalled();
  await act(async () => input.blur());
  expect(input.value).toBe("10");

  await type("99");
  expect(input.value).toBe("99");
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ Ubercharge: "30" }));
  await act(async () => input.blur());
  expect(input.value).toBe("30");
  await act(async () => root.unmount());
  box.remove();
});
