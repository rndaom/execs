import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutosavePending } from "./hooks/useAutosave";
import type { Api } from "./lib/api";
import {
  PREVIEW_MODS_CATALOG,
  PREVIEW_MODS_STATUS,
  PREVIEW_PROFILE_MODS,
  REPAIR_POLL_MS,
} from "./lib/mods-ui";
import { forgetPackPictures } from "./lib/pack-pictures";
import { ModsPane, type ModsPaneProps } from "./ModsPane";

const appState = vi.hoisted(() => ({ running: false, busy: false }));
vi.mock("./hooks/useAppStatus", () => ({
  useAppStatus: () => appState,
  useCanWrite: () => !appState.running && !appState.busy,
}));

let dom: JSDOM;
let root: Root;

beforeEach(() => {
  appState.running = false;
  appState.busy = false;
  dom = new JSDOM("<!doctype html><div id='root'></div>", { url: "http://localhost" });
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("HTMLElement", dom.window.HTMLElement);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run));
  root = createRoot(document.getElementById("root") as HTMLElement);
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function props(overrides: Partial<ModsPaneProps> = {}): ModsPaneProps {
  return {
    api: {} as Api,
    active: false,
    profileId: "mvm",
    payload: PREVIEW_MODS_STATUS,
    catalog: PREVIEW_MODS_CATALOG,
    mods: PREVIEW_PROFILE_MODS,
    loading: false,
    report: null,
    onApply: vi.fn(),
    onShowInCasual: vi.fn(),
    onRetryPreload: vi.fn(),
    onPutGameinfoBack: vi.fn(),
    onRevert: vi.fn(),
    onRecover: vi.fn(),
    onRepair: vi.fn(async () => {}),
    onCompleteRepair: vi.fn(async () => true),
    onCancelRepair: vi.fn(async () => true),
    onRefreshStatus: vi.fn(async () => {}),
    onOpenRepo: vi.fn(),
    onImportArchive: vi.fn(),
    onImportFolder: vi.fn(),
    onRemoveMod: vi.fn(),
    onInstallGameBananaMod: vi.fn(async () => true),
    ...overrides,
  };
}

function button(id: string): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
  expect(found).not.toBeNull();
  return found as HTMLButtonElement;
}

function task(name: string): HTMLButtonElement {
  const words = document.querySelectorAll<HTMLButtonElement>(".panel-tabs button");
  const found = [...words].find((entry) => entry.textContent?.startsWith(name));
  expect(found).toBeDefined();
  return found as HTMLButtonElement;
}

describe("ModsPane profile particle containment", () => {
  it("says when a TF2 update turned part of it off and puts it back only when asked", async () => {
    const onShowInCasual = vi.fn();
    const payload = {
      ...PREVIEW_MODS_STATUS,
      status: {
        ...PREVIEW_MODS_STATUS.status,
        gameinfoFound: true,
        gameinfoBypassed: false,
        gameinfoBypassWanted: true,
      },
    };
    await act(async () => root.render(createElement(ModsPane, props({ payload, onShowInCasual }))));
    expect(document.body.textContent).toContain("A TF2 update turned off part of");
    expect(onShowInCasual).not.toHaveBeenCalled();
    await act(async () => task("Casual setup").click());
    const restore = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (entry) => entry.textContent === "Turn it back on",
    );
    expect(restore?.disabled).toBe(false);
    await act(async () => restore?.click());
    expect(onShowInCasual).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("explains unsupported particles before selection and still lets a saved choice be removed", async () => {
    const mod = { ...PREVIEW_PROFILE_MODS[1], id: "gory-gibbing", name: "Gory Gibbing" };
    const unavailableReason = "blood_trail_new.pcf has no supported stock particle carrier.";
    const payload = {
      ...PREVIEW_MODS_STATUS,
      status: { ...PREVIEW_MODS_STATUS.status, profileParticleMods: [] as string[] },
      profileParticleSources: [
        { modId: mod.id, name: mod.name, pcfFiles: ["blood_trail_new.pcf"], unavailableReason },
      ],
    };
    const onApply = vi.fn();
    await act(async () =>
      root.render(createElement(ModsPane, props({ payload, mods: [mod], onApply }))),
    );
    await act(async () => task("Casual setup").click());
    expect(button("mods-profile-particle-gory-gibbing").disabled).toBe(true);
    expect(document.body.textContent).toContain(unavailableReason);
    const savedPayload = {
      ...payload,
      status: { ...payload.status, profileParticleMods: [mod.id] },
    };
    await act(async () =>
      root.render(createElement(ModsPane, props({ payload: savedPayload, mods: [mod], onApply }))),
    );
    expect(button("mods-profile-particle-gory-gibbing").disabled).toBe(false);
    await act(async () => button("mods-profile-particle-gory-gibbing").click());
    expect(button("mods-profile-particle-gory-gibbing").disabled).toBe(true);
    await act(async () => button("mods-apply").click());
    expect(onApply).toHaveBeenCalledWith(expect.any(Array), expect.any(Array), []);
  });

  it("shows only saved library choices and lets an uncached legacy choice be removed", async () => {
    const onApply = vi.fn();
    const initial = props({
      payload: { ...PREVIEW_MODS_STATUS, modsCached: false },
      onApply,
    });
    await act(async () => root.render(createElement(ModsPane, initial)));
    await act(async () => task("Casual setup").click());

    expect(document.querySelector('[data-testid="mods-particle-tf2-classic"]')).toBeNull();
    expect(
      document.querySelector('[data-testid="mods-addon-ultimate-visual-fix-pack"]'),
    ).toBeNull();
    const saved = button("mods-particle-square-series");
    expect(saved.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("Once off, it can't be turned on again");

    await act(async () => saved.click());
    expect(saved.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("Applying removes it for good.");
    expect(button("mods-apply").disabled).toBe(false);
    await act(async () => button("mods-apply").click());
    expect(onApply).toHaveBeenCalledWith(["No Burning Overlay"], [], []);

    await act(async () => saved.click());
    expect(saved.getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector('[data-testid="mods-apply"]')).toBeNull();
  });

  it("routes a refused HUD payload to explicit HUD review without retrying an install", async () => {
    const onReviewHudImport = vi.fn();
    const onDismissHudImport = vi.fn();
    const initial = props({
      hudImportRequired: "Nothing was installed. Extract this HUD VPK and import its folder.",
      onReviewHudImport,
      onDismissHudImport,
    });
    await act(async () => root.render(createElement(ModsPane, initial)));
    const alert = document.querySelector('[data-testid="mods-hud-import-required"]');
    expect(alert?.textContent).toContain("Extract this HUD VPK and import its folder.");
    expect(alert?.textContent).toContain("Import it again from HUD");
    const buttons = [...(alert?.querySelectorAll("button") ?? [])];
    await act(async () => buttons.find((item) => item.textContent === "Review in HUD")?.click());
    expect(onReviewHudImport).toHaveBeenCalledOnce();
    expect(initial.onImportArchive).not.toHaveBeenCalled();
    expect(initial.onImportFolder).not.toHaveBeenCalled();
    expect(initial.onInstallGameBananaMod).not.toHaveBeenCalled();
    await act(async () => buttons.find((item) => item.textContent === "Dismiss")?.click());
    expect(onDismissHudImport).toHaveBeenCalledOnce();
  });

  it("registers unapplied selection without an implicit heavy save and clears it after Apply", async () => {
    const reportPending = vi.fn();
    const initial = props();
    const render = (next: ModsPaneProps) =>
      createElement(
        AutosavePending.Provider,
        { value: reportPending },
        createElement(ModsPane, next),
      );
    await act(async () => root.render(render(initial)));
    await act(async () => button("mods-particle-square-series").click());
    expect(reportPending).toHaveBeenLastCalledWith(expect.any(String), true);
    expect(initial.onApply).not.toHaveBeenCalled();

    const payload = {
      ...PREVIEW_MODS_STATUS,
      status: { ...PREVIEW_MODS_STATUS.status, particleMods: [] },
    };
    await act(async () => root.render(render({ ...initial, payload })));
    expect(reportPending).toHaveBeenLastCalledWith(expect.any(String), false);
  });

  it("defaults to Browse, keeps task state mounted, and routes stale work to Casual setup", async () => {
    const payload = {
      ...PREVIEW_MODS_STATUS,
      status: { ...PREVIEW_MODS_STATUS.status, stale: true },
    };
    await act(async () => root.render(createElement(ModsPane, props({ payload }))));

    const browse = task("Browse");
    const installed = task("Custom packs");
    expect(installed.textContent).toContain("Custom packs");
    const casual = task("Casual setup");
    expect(browse.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-testid="mods-yours-list"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mods-stale"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mods-apply"]')).not.toBeNull();

    await act(async () => installed.click());
    expect(installed.getAttribute("aria-pressed")).toBe("true");
    await act(async () => casual.click());
    expect(casual.getAttribute("aria-pressed")).toBe("true");
    expect(button("mods-apply").disabled).toBe(false);
  });

  it("opens the shared Casual preload setting from Viewmodels", async () => {
    const initial = props({ casualOpenRequest: 0 });
    await act(async () => root.render(createElement(ModsPane, initial)));
    expect(task("Browse").getAttribute("aria-pressed")).toBe("true");
    await act(async () =>
      root.render(createElement(ModsPane, { ...initial, casualOpenRequest: 1 })),
    );
    expect(task("Casual setup").getAttribute("aria-pressed")).toBe("true");
  });

  it("never applies a previous profile's hidden particle ID even with stale status", async () => {
    const id = "high-vis-mvm-cash-particles-gigantic";
    const cash = { ...PREVIEW_PROFILE_MODS[1], id, name: "High vis MvM cash particles" };
    const payload = {
      ...PREVIEW_MODS_STATUS,
      status: { ...PREVIEW_MODS_STATUS.status, profileParticleMods: [id] },
      profileParticleSources: [{ modId: id, name: cash.name, pcfFiles: ["mvm_cash.pcf"] }],
    };
    const onApply = vi.fn();
    await act(async () => root.render(createElement(ModsPane, props({ payload, mods: [cash] }))));
    expect(document.body.textContent).toContain(cash.name);

    // Profile details arrive first; the old preloader payload is still mounted.
    await act(async () =>
      root.render(
        createElement(ModsPane, props({ profileId: "colly", mods: [], payload, onApply })),
      ),
    );
    expect(document.body.textContent).not.toContain(cash.name);
    expect(button("mods-apply").disabled).toBe(false);
    await act(async () => button("mods-apply").click());
    expect(onApply).toHaveBeenCalledWith(["No Burning Overlay"], ["Square_Series"], []);
  });

  it("discards dirty picks when profiles change even if their installed bytes match", async () => {
    const initial = props();
    await act(async () => root.render(createElement(ModsPane, initial)));
    await act(async () => button("mods-particle-square-series").click());
    expect(button("mods-apply").disabled).toBe(false);

    await act(async () => root.render(createElement(ModsPane, { ...initial, profileId: "other" })));
    expect(button("mods-particle-square-series").getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector('[data-testid="mods-apply"]')).toBeNull();
  });

  it("resumes repair with only the current profile's available particle sources", async () => {
    const onCompleteRepair = vi.fn(async () => true);
    const payload = {
      ...PREVIEW_MODS_STATUS,
      repairInProgress: true,
      profileParticleSources: [],
      status: {
        ...PREVIEW_MODS_STATUS.status,
        profileParticleMods: ["removed-cash-mod"],
        untrackedModified: [],
      },
    };
    await act(async () =>
      root.render(createElement(ModsPane, props({ payload, mods: [], onCompleteRepair }))),
    );
    await act(async () => task("Casual setup").click());
    const confirm = [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
      item.textContent?.includes("Steam says it’s finished"),
    );
    expect(confirm).toBeDefined();
    await act(async () => confirm?.click());
    expect(onCompleteRepair).toHaveBeenCalledWith({
      addons: ["No Burning Overlay"],
      particleMods: ["Square_Series"],
      profileParticleMods: [],
    });
  });

  it("keeps checking on a repair after one status read fails", async () => {
    let tick = () => {};
    vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, delay?: number) => {
      if (delay === REPAIR_POLL_MS) tick = run;
      return 1;
    }) as typeof window.setTimeout);
    const onRefreshStatus = vi.fn(async () => {});
    onRefreshStatus.mockRejectedValueOnce(new Error("file is locked"));
    const payload = {
      ...PREVIEW_MODS_STATUS,
      repairInProgress: true,
      status: { ...PREVIEW_MODS_STATUS.status, untrackedModified: ["tf2_misc_dir.vpk"] },
    };
    await act(async () =>
      root.render(createElement(ModsPane, props({ payload, onRefreshStatus }))),
    );
    for (let count = 1; count <= 2; count += 1) {
      const run = tick;
      tick = () => {};
      await act(async () => run());
      expect(onRefreshStatus).toHaveBeenCalledTimes(count);
    }
  });

  it("keeps the launch-hook retry available even when no selection is dirty", async () => {
    const onRetryPreload = vi.fn();
    const payload = { ...PREVIEW_MODS_STATUS, preloadLaunchInSteam: false };
    await act(async () => root.render(createElement(ModsPane, props({ payload, onRetryPreload }))));
    await act(async () => task("Casual setup").click());
    expect(document.querySelector('[data-testid="mods-apply"]')).toBeNull();
    const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Try again",
    );
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(onRetryPreload).toHaveBeenCalledOnce();
  });

  it("keeps a Casual selection editable while TF2 runs but refuses Apply", async () => {
    appState.running = true;
    const onApply = vi.fn();
    await act(async () => root.render(createElement(ModsPane, props({ onApply }))));
    await act(async () => task("Casual setup").click());
    const choice = button("mods-particle-square-series");
    expect(choice.disabled).toBe(false);
    await act(async () => choice.click());
    expect(choice.getAttribute("aria-checked")).toBe("false");
    expect(button("mods-apply").disabled).toBe(true);
    await act(async () => button("mods-apply").click());
    expect(onApply).not.toHaveBeenCalled();
  });

  it("reviews restoration with Cancel focused and rechecks the write lock", async () => {
    const onRevert = vi.fn();
    const initial = props({ onRevert, active: true });
    await act(async () => root.render(createElement(ModsPane, initial)));
    await act(async () => task("Casual setup").click());
    await act(async () => button("mods-casual-more").click());
    await act(async () => button("mods-revert").click());
    expect(document.activeElement?.textContent).toBe("Cancel");
    appState.running = true;
    await act(async () => root.render(createElement(ModsPane, { ...initial })));
    expect(button("mods-restore-confirm-yes").disabled).toBe(true);
    await act(async () => button("mods-restore-confirm-yes").click());
    expect(onRevert).not.toHaveBeenCalled();
  });
});

describe("ModsPane Casual tiles", () => {
  const listed = { ...PREVIEW_PROFILE_MODS[1], id: "gb-7", name: "Trails" };
  const own = { ...PREVIEW_PROFILE_MODS[0], id: "my-rockets", name: "my_rockets" };
  const mixed = { ...PREVIEW_PROFILE_MODS[0], id: "mixed", name: "Mixed" };
  const payload = {
    ...PREVIEW_MODS_STATUS,
    status: { ...PREVIEW_MODS_STATUS.status, particleMods: [] },
    profileParticleSources: [
      { modId: "gb-7", name: "Trails", pcfFiles: ["rockettrail.pcf"] },
      { modId: "my-rockets", name: "my_rockets", pcfFiles: ["rockettrail.pcf"] },
      { modId: "mixed", name: "Mixed", pcfFiles: ["water.pcf", "muzzle_flash.pcf"] },
    ],
  };
  const about = (tile: HTMLElement) =>
    document.getElementById(tile.getAttribute("aria-describedby") ?? "")?.textContent;

  afterEach(() => forgetPackPictures());

  it("shows each add-on with its picture, normal TF2 and its author", async () => {
    await act(async () => root.render(createElement(ModsPane, props())));
    await act(async () => task("Casual setup").click());
    const flat = button("mods-addon-flat-textures-v1");
    expect(flat.textContent).toContain("Flat textures");
    expect(flat.querySelectorAll("img")).toHaveLength(2);
    expect(about(flat)).toContain("By flewvar, with textures by JarateKing");
    expect(button("mods-addon-no-burning-overlay").getAttribute("aria-pressed")).toBe("true");
  });

  it("lists a mod without a picture of its own below the others, by name", async () => {
    const kept: Record<string, string> = { "|wide": "wide.jpg", "": "small.jpg" };
    const api = {
      packPictures: async (keys: string[]) =>
        keys.map((key) =>
          key.startsWith("gb-7|") ? kept[key.endsWith("|wide") ? "|wide" : ""] : null,
        ),
    } as Partial<Api> as Api;
    await act(async () =>
      root.render(createElement(ModsPane, props({ api, payload, mods: [listed, own, mixed] }))),
    );
    await act(async () => task("Casual setup").click());
    const row = (id: string) => button(`mods-profile-particle-${id}`).closest(".casual-row");
    const picture = () => button("mods-profile-particle-gb-7").querySelector("img");
    const fail = () =>
      act(async () => {
        picture()?.dispatchEvent(new window.Event("error"));
      });
    expect(picture()?.getAttribute("src")).toBe("wide.jpg");
    expect(row("gb-7")).toBeNull();
    expect(row("my-rockets")?.textContent).toContain("my_rockets");
    expect(row("mixed")?.querySelector("img, svg")).toBeNull();
    expect(about(button("mods-profile-particle-my-rockets"))).toBe("Rocket trails");

    // One whose picture can't be shown is listed as well.
    await fail();
    expect(row("gb-7")).not.toBeNull();
    const toggle = button("mods-profile-particle-my-rockets");
    const before = toggle.getAttribute("aria-checked");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-checked")).not.toBe(before);
  });

  it("credits the authors and says which of TF2's files change", async () => {
    const onOpenRepo = vi.fn();
    await act(async () =>
      root.render(createElement(ModsPane, props({ active: true, onOpenRepo }))),
    );
    await act(async () => task("Casual setup").click());
    expect(document.querySelector('[data-testid="mods-files"]')?.textContent).toContain(
      "3 of TF2's particle files and gameinfo.txt are changed.",
    );
    await act(async () => button("mods-casual-more").click());
    await act(async () => button("mods-credits").click());
    const credits = document.querySelector('[data-testid="mods-credits-modal"]');
    expect(credits?.textContent).toContain("Flat Textures v1 by flewvar");
    expect(credits?.textContent).toContain("casual-pre-loader by cueki");
    await act(async () => credits?.querySelector<HTMLButtonElement>(".panel-link")?.click());
    expect(onOpenRepo).toHaveBeenCalledOnce();
  });
});

describe("ModsPane Show mods in Casual", () => {
  const part = (preload: boolean, bypassed: boolean, found = true) => ({
    ...PREVIEW_MODS_STATUS,
    profilePreload: preload,
    status: {
      ...PREVIEW_MODS_STATUS.status,
      gameinfoFound: found,
      gameinfoBypassed: bypassed,
      gameinfoBypassWanted: bypassed,
    },
  });
  const toggle = () => button("mods-show-in-casual");
  const half = () => document.querySelector<HTMLElement>('[data-testid="mods-half-on"]');
  const files = () => document.querySelector<HTMLElement>('[data-testid="mods-files"]');

  async function show(overrides: Partial<ModsPaneProps>) {
    const initial = props(overrides);
    await act(async () => root.render(createElement(ModsPane, initial)));
    await act(async () => task("Casual setup").click());
    return initial;
  }

  it("is one switch for both parts", async () => {
    const { onShowInCasual } = await show({ payload: part(true, true) });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(half()).toBeNull();
    await act(async () => toggle().click());
    expect(onShowInCasual).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("says when only half of it is on, and finishes it when asked", async () => {
    const { onShowInCasual } = await show({ payload: part(true, false) });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(half()?.textContent).toContain("textures");
    expect(half()?.textContent).not.toContain("update");
    await act(async () => half()?.querySelector("button")?.click());
    expect(onShowInCasual).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("is off for a profile that doesn't load mods, and offers to put gameinfo.txt back", async () => {
    const { onPutGameinfoBack } = await show({ payload: part(false, true) });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(half()).toBeNull();
    expect(files()?.textContent).toContain("gameinfo.txt are changed");
    await act(async () => files()?.querySelector("button")?.click());
    expect(onPutGameinfoBack).toHaveBeenCalledOnce();
  });

  it("can be turned off, but not on, without gameinfo.txt", async () => {
    await show({ payload: part(false, false, false) });
    expect(document.querySelector('[data-testid="mods-no-gameinfo"]')).not.toBeNull();
    expect(toggle().disabled).toBe(true);
    await act(async () =>
      root.render(createElement(ModsPane, props({ payload: part(true, false, false) }))),
    );
    expect(toggle().disabled).toBe(false);
  });
});

describe("ModsPane particle overlaps", () => {
  it("names the winning mod for each shared file and changes it only through the draft", async () => {
    const first = { ...PREVIEW_PROFILE_MODS[1], id: "trails-a", name: "Trails A" };
    const second = { ...PREVIEW_PROFILE_MODS[1], id: "trails-b", name: "Trails B" };
    const payload = {
      ...PREVIEW_MODS_STATUS,
      status: {
        ...PREVIEW_MODS_STATUS.status,
        particleMods: [],
        profileParticleMods: ["trails-a", "trails-b"],
      },
      profileParticleSources: [
        { modId: "trails-a", name: "Trails A", pcfFiles: ["RocketTrail.pcf", "explosion.pcf"] },
        { modId: "trails-b", name: "Trails B", pcfFiles: ["rockettrail.pcf"] },
      ],
    };
    const onApply = vi.fn();
    await act(async () =>
      root.render(createElement(ModsPane, props({ payload, mods: [first, second], onApply }))),
    );
    await act(async () => task("Casual setup").click());

    const conflict = () =>
      document.querySelector('[data-testid="mods-particle-conflict-rockettrail.pcf"]');
    expect(conflict()?.textContent).toContain("Trails B wins over Trails A");
    expect(
      document.querySelector('[data-testid="mods-particle-conflict-explosion.pcf"]'),
    ).toBeNull();

    const use = [...(conflict()?.querySelectorAll("button") ?? [])].find(
      (candidate) => candidate.textContent === "Use Trails A",
    );
    expect(use?.getAttribute("aria-label")).toBe("Use Trails A for rockettrail.pcf");
    await act(async () => use?.click());
    expect(conflict()?.textContent).toContain("Trails A wins over Trails B");
    expect(onApply).not.toHaveBeenCalled();
    await act(async () => button("mods-apply").click());
    expect(onApply).toHaveBeenCalledWith(expect.any(Array), [], ["trails-b", "trails-a"]);
  });
});
