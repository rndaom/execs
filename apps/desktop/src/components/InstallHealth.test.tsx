// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { InstallHealth } from "../lib/health-ui";
import { InstallHealthPanel } from "./InstallHealth";

const WELL: InstallHealth = {
  tf2Root: "/tf2",
  libraryUsable: true,
  rootMismatch: false,
  activeLayer: "vanilla",
  profiles: [],
  recovery: { pendingSwitch: null, profileUpdate: false, casual: false, unknown: false },
  steamAccountFound: true,
  cloudConfigPresent: true,
  hudCatalogAgeSeconds: null,
  legacyLibraryPresent: false,
  gameRunning: false,
};

it("lists only what is wrong", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const box = document.createElement("div");
  const root = createRoot(box);
  const getInstallHealth = vi
    .fn()
    .mockResolvedValueOnce(WELL)
    .mockResolvedValueOnce({ ...WELL, steamAccountFound: false })
    .mockResolvedValueOnce({ ...WELL, rootMismatch: true });
  await act(async () => root.render(<InstallHealthPanel api={{ getInstallHealth }} />));
  expect(box.textContent).toContain("No problems found");
  expect(box.querySelector<HTMLElement>(".app-details")?.hidden).toBe(true);
  expect(box.querySelectorAll('[data-testid^="health-"].panel-item')).toHaveLength(0);
  const again = () =>
    act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="health-refresh"]')?.click(),
    );
  await again();
  expect(box.querySelector(".app-open")?.textContent).toContain("Not everything is known");
  await again();
  expect(box.textContent).not.toContain("No problems found");
  expect(box.querySelector(".app-open")?.textContent).toContain("1 problem");
  expect(box.querySelector<HTMLElement>(".app-details")?.hidden).toBe(false);
  expect(box.querySelector('[data-testid="health-install"]')?.textContent).toContain(
    "Needs attention",
  );
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
