// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../lib/api";
import type { GameBananaInstallProgress, GameBananaMod, GameBananaPage } from "../lib/bridge";
import type { ModInstallResult } from "../lib/mods-ui";
import { GameBananaBrowser } from "./GameBananaBrowser";

/** One of the author's files, as the open pictures list them. */
function file(name: string): HTMLButtonElement {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-testid="scene-files"] button'),
  ].find((entry) => entry.textContent?.includes(name));
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}
const pictures = () => document.querySelector('[data-testid="mods-gb-pictures"]');

const records: GameBananaMod[] = [
  {
    id: 11,
    section: "mod",
    name: "A very descriptive rocket trail",
    author: "Rocket Author",
    category: "Effects",
    categoryId: 1090,
    subCategory: null,
    route: "mod",
    likes: 42,
    views: 3_200,
    downloads: 800,
    addedAt: 1_700_000_000,
    updatedAt: null,
    modifiedAt: 1_700_000_000,
    thumb: "https://images.gamebanana.com/broken.jpg",
    url: "https://gamebanana.com/mods/11",
    mature: false,
  },
  {
    id: 12,
    section: "mod",
    name: "Second page skin",
    author: "Skin Author",
    category: "Skins",
    categoryId: 7951,
    subCategory: null,
    route: "mod",
    likes: null,
    views: null,
    downloads: null,
    addedAt: null,
    updatedAt: null,
    modifiedAt: null,
    thumb: null,
    url: "https://gamebanana.com/mods/12",
    mature: false,
  },
];

function page(number: number): GameBananaPage {
  return {
    records: [records[number - 1]],
    total: { kind: "exact", value: 2 },
    perPage: 1,
    complete: number === 2,
    ordering: "server",
    filters: {
      query: "global",
      category: "global",
      contentRating: "global",
      installability: "global",
    },
    cache: { source: "network", freshForMs: 600_000 },
  };
}

let root: Root;
let box: HTMLDivElement;
let search: ReturnType<typeof vi.fn<Api["searchGameBananaMods"]>>;
let variants: ReturnType<typeof vi.fn<Api["gameBananaDownloadVariants"]>>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  search = vi.fn(async (_query, _sort, _category, number) => page(number));
  variants = vi.fn(async () => [
    {
      id: 111,
      fileName: "main.zip",
      description: "Main version",
      sizeBytes: 1_000,
      addedAt: 100,
      supported: true,
      splitPart: false,
    },
    {
      id: 112,
      fileName: "optional.7z",
      description: "Optional class menu",
      sizeBytes: 2_000,
      addedAt: 90,
      supported: true,
      splitPart: false,
    },
  ]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function api(): Api {
  return {
    searchGameBananaMods: search,
    gameBananaModCategories: vi.fn(async () => []),
    gameBananaDownloadVariants: variants,
    onGameBananaInstallProgress: vi.fn(async () => () => {}),
  } as unknown as Api;
}

async function render(
  onInstall: (id: number, fileId: number) => Promise<ModInstallResult> = vi.fn(async () => true),
  locked = false,
) {
  await act(async () => {
    root.render(
      <GameBananaBrowser
        api={api()}
        active
        installed={[]}
        locked={locked}
        running={false}
        onInstall={onInstall}
      />,
    );
  });
  await act(async () => Promise.resolve());
}

describe("GameBananaBrowser presentation", () => {
  it("shows explicit card facts and keeps browsing available under the write lock", async () => {
    await render(
      vi.fn(async () => true),
      true,
    );

    expect(box.textContent).toContain("Effects");
    expect(box.textContent).toContain("by Rocket Author");
    expect(box.textContent).toContain("800 downloads");
    expect(
      box.querySelector('button[aria-label="Pictures of A very descriptive rocket trail"]'),
    ).not.toBeNull();
    expect(box.querySelector<HTMLInputElement>('[data-testid="mods-gb-search"]')?.disabled).toBe(
      false,
    );
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]')?.disabled,
    ).toBe(true);

    const image = box.querySelector<HTMLImageElement>("img");
    expect(image).not.toBeNull();
    await act(async () => image?.dispatchEvent(new Event("error")));
    expect(box.textContent).toContain("No preview");
  });

  it("shows no number on a card that has none", async () => {
    const list = page(1);
    const without: Partial<GameBananaMod> = { ...list.records[0] };
    delete without.downloads;
    search.mockResolvedValue({ ...list, records: [without as GameBananaMod] });
    await render();
    expect(box.textContent).toContain("by Rocket Author");
    expect(box.textContent).not.toMatch(/undefined|NaN|\d downloads/);
  });

  it("asks which file to install when the author uploaded several", async () => {
    const onInstall = vi.fn(async () => false);
    await render(onInstall);
    const install = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]');
    await act(async () => install?.click());
    await act(async () => Promise.resolve());

    expect(variants).toHaveBeenCalledWith(11, "mod", "pack");
    expect(box.textContent).toContain("Optional class menu");
    expect(onInstall).not.toHaveBeenCalled();
    await act(async () => file("Optional class menu").click());

    expect(onInstall).toHaveBeenCalledWith(11, 112, "mod", "A very descriptive rocket trail");
    expect(box.querySelector('[role="alert"]')?.textContent).toContain("Install failed");
    expect(install?.getAttribute("aria-label")).toBe("Try again A very descriptive rocket trail");
    expect(pictures()?.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("keeps the failure reason on the card after the header notice fades", async () => {
    const onInstall = vi.fn(async () => ({ failed: "That archive is damaged." }));
    await render(onInstall);
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]')?.click(),
    );
    await act(async () => Promise.resolve());
    await act(async () => file("Optional class menu").click());
    await act(async () => Promise.resolve());
    expect(box.querySelector('[role="alert"]')?.textContent).toBe(
      "Install failed: That archive is damaged.",
    );
  });

  it("explains split uploads and chooses nothing for the player next to them", async () => {
    variants.mockResolvedValue([
      {
        id: 121,
        fileName: "bot_overhaul_-_part_1.zip",
        description: "PART 1",
        sizeBytes: 529,
        addedAt: 1_762_905_600,
        supported: false,
        splitPart: true,
      },
      {
        id: 122,
        fileName: "bot_mod_workshop_navs_.7z",
        description: "Community Map Navigation Meshes",
        sizeBytes: 3_687_356,
        addedAt: 1_624_406_400,
        supported: true,
        splitPart: false,
      },
    ]);
    const onInstall = vi.fn(async () => false);
    await render(onInstall);
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]')?.click(),
    );
    await act(async () => Promise.resolve());

    expect(box.querySelector('[data-testid="mods-gb-split-notice"]')?.textContent).toContain(
      "split into parts",
    );
    expect(box.textContent).toContain("Part of a split download");
    expect(file("PART 1").disabled).toBe(true);
    expect(file("Community Map").disabled).toBe(false);
    expect(onInstall).not.toHaveBeenCalled();
  });

  it("installs the only usable file without asking", async () => {
    const onInstall = vi.fn(async () => false);
    variants.mockResolvedValue([
      {
        id: 131,
        fileName: "engy.zip",
        description: "V.4b",
        sizeBytes: 1_028_292,
        addedAt: 1_665_100_800,
        supported: true,
        splitPart: false,
      },
      {
        id: 132,
        fileName: "engineer-old.rar",
        description: "OLD V.3.1 Version",
        sizeBytes: 2_055_449,
        addedAt: 1_520_121_600,
        supported: false,
        splitPart: false,
      },
    ]);
    await render(onInstall);
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]')?.click(),
    );
    await act(async () => Promise.resolve());

    expect(pictures()).toBeNull();
    expect(onInstall).toHaveBeenCalledWith(11, 131, "mod", "A very descriptive rocket trail");
  });

  it("opens the author's pictures in the app and installs from there", async () => {
    variants.mockResolvedValue([
      {
        id: 131,
        fileName: "trail.zip",
        description: "",
        sizeBytes: 1_000,
        addedAt: 1_665_100_800,
        supported: true,
        splitPart: false,
      },
    ]);
    const onInstall = vi.fn(async () => true);
    await render(onInstall);
    const open = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-card-11"] button');
    await act(async () => open?.click());
    expect(pictures()?.textContent).toContain("A very descriptive rocket trail");
    expect(variants).not.toHaveBeenCalled();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Close pictures"]')?.click(),
    );
    expect(pictures()).toBeNull();

    await act(async () => open?.click());
    const install = document.querySelector<HTMLButtonElement>('[data-testid="scene-get"]');
    expect(install?.textContent).toBe("Install");
    await act(async () => install?.click());
    await act(async () => Promise.resolve());
    expect(onInstall).toHaveBeenCalledWith(11, 131, "mod", "A very descriptive rocket trail");
    expect(pictures()).toBeNull();
  });

  it("installs GUI HUDs as the HUD and other GUI mods like any mod", async () => {
    const onInstall = vi.fn(async () => true);
    const onInstallHud = vi.fn(async () => true as const);
    const onOpenHud = vi.fn();
    const hudListing: GameBananaMod = {
      ...records[0],
      id: 21,
      name: "Pure HUD",
      category: "GUIs",
      subCategory: "HUDs",
      route: "hud",
    };
    search.mockResolvedValue({
      ...page(1),
      records: [
        hudListing,
        { ...records[0], id: 22, category: "GUIs", subCategory: "Menus", route: "mod" },
      ],
    });
    const show = (installedHud: { id: string; name: string } | null) =>
      act(async () => {
        root.render(
          <GameBananaBrowser
            api={api()}
            active
            installed={[]}
            locked={false}
            running={false}
            onInstall={onInstall}
            onInstallHud={onInstallHud}
            installedHud={installedHud}
            onOpenHud={onOpenHud}
          />,
        );
      });
    await show({ id: "budhud", name: "budhud" });
    await act(async () => Promise.resolve());
    expect(box.querySelector('[data-testid="mods-gb-route-21"]')).toBeNull();
    expect(box.querySelector('[data-testid="mods-gb-route-22"]')).toBeNull();
    expect(box.querySelector('[data-testid="mods-gb-install-22"]')).not.toBeNull();
    const install = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-21"]');
    expect(install?.textContent).toBe("Install");

    await act(async () => install?.click());
    expect(pictures()?.textContent).toContain("This replaces budhud, your current HUD.");
    expect(onInstallHud).not.toHaveBeenCalled();
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[data-testid="scene-get"]')?.click(),
    );
    await act(async () => Promise.resolve());
    expect(variants).toHaveBeenCalledWith(21, "mod", "hud");
    await act(async () => file("Main version").click());
    expect(onInstallHud).toHaveBeenCalledWith(hudListing, 111);
    expect(onInstall).not.toHaveBeenCalled();

    // Once it is the profile's HUD the card says so and leads to the HUD pane.
    await show({ id: "pure-hud", name: "pure-hud" });
    expect(box.querySelector('[data-testid="mods-gb-install-21"]')).toBeNull();
    expect(box.querySelector('[data-testid="mods-gb-installed-21"]')).not.toBeNull();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-route-21"]')?.click();
    });
    expect(onOpenHud).toHaveBeenCalledOnce();
  });

  it("keeps a HUD's install failure on its card", async () => {
    const onInstallHud = vi.fn(async () => ({ failed: "No HUD folder was found." }));
    search.mockResolvedValue({
      ...page(1),
      records: [{ ...records[0], id: 21, category: "GUIs", subCategory: "HUDs", route: "hud" }],
    });
    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={api()}
          active
          installed={[]}
          locked={false}
          running={false}
          onInstall={vi.fn(async () => true)}
          onInstallHud={onInstallHud}
        />,
      );
    });
    await act(async () => Promise.resolve());
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-21"]')?.click(),
    );
    await act(async () => Promise.resolve());
    await act(async () => file("Main version").click());
    expect(box.textContent).toContain("Install failed: No HUD folder was found.");
    expect(box.querySelector('[data-testid="mods-gb-install-21"]')?.textContent).toBe("Try again");
  });

  it("browses GameBanana's Sounds section and sends hit sounds to Sounds, not Install", async () => {
    const hitSound: GameBananaMod = {
      ...records[0],
      id: 21865,
      section: "sound",
      name: "Quake hit",
      category: "Hitsound",
      categoryId: 381,
      route: "hitSound",
      url: "https://gamebanana.com/sounds/21865",
    };
    search.mockImplementation(
      async (_query, _sort, _category, _number, _mature, _refresh, section) =>
        section === "sound" ? { ...page(1), records: [hitSound] } : page(1),
    );
    const categories = vi.fn(async () => []);
    const onInstall = vi.fn(async () => true);
    const onUseInSounds = vi.fn(async () => true as const);
    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={
            {
              searchGameBananaMods: search,
              gameBananaModCategories: categories,
              gameBananaDownloadVariants: variants,
            } as unknown as Api
          }
          active
          // Preparing a sound writes nothing, so the write lock does not block it.
          locked
          running
          installed={[]}
          onInstall={onInstall}
          onUseInSounds={onUseInSounds}
        />,
      );
    });
    await act(async () => Promise.resolve());
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-section-sound"]')?.click(),
    );
    await act(async () => Promise.resolve());

    expect(search).toHaveBeenLastCalledWith("", "downloads", null, 1, false, false, "sound");
    expect(categories).toHaveBeenLastCalledWith(false, "sound");
    const use = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-21865"]');
    expect(use?.textContent).toBe("Open in Sounds");
    expect(use?.disabled).toBe(false);

    await act(async () => use?.click());
    await act(async () => Promise.resolve());
    expect(variants).toHaveBeenCalledWith(21865, "sound", "sound");
    await act(async () => file("Main version").click());
    await act(async () => Promise.resolve());
    expect(onUseInSounds).toHaveBeenCalledWith(hitSound, 111);
    expect(onInstall).not.toHaveBeenCalled();
  });

  it("runs one download at a time and keeps its progress when the pane is hidden", async () => {
    const hitSound: GameBananaMod = {
      ...records[0],
      id: 21,
      section: "sound",
      name: "Quake hit",
      route: "hitSound",
    };
    const other: GameBananaMod = { ...hitSound, id: 22, name: "Other hit" };
    search.mockImplementation(async () => ({ ...page(1), records: [hitSound, other] }));
    let finish: (value: true) => void = () => {};
    const onUseInSounds = vi.fn(
      () =>
        new Promise<true>((resolve) => {
          finish = resolve;
        }),
    );
    const client = api();
    const show = async (active: boolean) => {
      await act(async () =>
        root.render(
          <GameBananaBrowser
            api={client}
            active={active}
            installed={[]}
            locked={false}
            running={false}
            onInstall={vi.fn(async () => true as const)}
            onUseInSounds={onUseInSounds}
          />,
        ),
      );
    };
    const card = (id: number) =>
      box.querySelector<HTMLButtonElement>(`[data-testid="mods-gb-install-${id}"]`);
    await show(true);
    await act(async () => card(21)?.click());
    await act(async () => file("Main version").click());
    expect(onUseInSounds).toHaveBeenCalledTimes(1);
    const label = card(21)?.textContent;
    expect(card(21)?.disabled).toBe(true);
    expect(card(22)?.disabled).toBe(true);

    await show(false);
    await show(true);
    expect(card(21)?.textContent).toBe(label);
    expect(card(21)?.disabled).toBe(true);
    expect(card(22)?.disabled).toBe(true);

    await act(async () => finish(true));
    expect(card(22)?.disabled).toBe(false);
  });

  it("paginates above and below, then focuses results without stealing search focus", async () => {
    await render();
    expect(box.querySelector('[data-testid="mods-gb-page-next-top"]')).not.toBeNull();
    expect(box.querySelector('[data-testid="mods-gb-page-next"]')).not.toBeNull();
    expect(
      box.querySelector('[data-testid="mods-gb-page-label-top"]')?.getAttribute("aria-live"),
    ).toBe("polite");

    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-page-next-top"]')?.click();
    });
    await act(async () => Promise.resolve());
    const results = box.querySelector<HTMLElement>('[data-testid="mods-gb-results-heading"]');
    expect(box.textContent).toContain("Second page skin");
    expect(document.activeElement).toBe(results);

    const input = box.querySelector<HTMLInputElement>('[data-testid="mods-gb-search"]');
    input?.focus();
    await act(async () => {
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-refresh"]')?.click();
    });
    await act(async () => Promise.resolve());
    expect(document.activeElement).toBe(input);
  });

  it("installs several files of a Deadlock listing, also after it is installed", async () => {
    const onInstall = vi.fn(async () => true as const);
    const onInstallMany = vi.fn(async () => true as const);
    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={api()}
          active
          game="deadlock"
          installed={[
            {
              id: "dl-1",
              name: "A very descriptive rocket trail",
              source: { kind: "gamebanana", id: 11, url: "https://gamebanana.com/mods/11" },
              pack: "pak01_dir.vpk",
              files: 1,
              bytes: 1_000,
              installedAt: "2026-12-04T00:00:00Z",
            },
          ]}
          installedFileIds={new Map([["mod:11", new Set([111])]])}
          locked={false}
          running={false}
          onInstall={onInstall}
          onInstallMany={onInstallMany}
        />,
      );
    });
    await act(async () => Promise.resolve());

    const filesBtn = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-files-11"]');
    expect(filesBtn?.textContent).toBe("Files");
    expect(box.querySelector('[data-testid="mods-gb-manage-11"]')).not.toBeNull();

    await act(async () => filesBtn?.click());
    await act(async () => Promise.resolve());

    const file = (id: number) =>
      document.querySelector<HTMLButtonElement>(`[data-testid="scene-file-${id}"]`);
    const submit = () =>
      document.querySelector<HTMLButtonElement>('[data-testid="scene-get-several"]');
    expect(file(111)?.textContent).toContain("Installed");
    expect(file(112)?.textContent).not.toContain("Installed");
    expect(submit()?.disabled).toBe(true);

    await act(async () => file(112)?.click());
    expect(file(112)?.getAttribute("aria-pressed")).toBe("true");
    expect(submit()?.textContent).toBe("Install");
    await act(async () => file(111)?.click());
    expect(submit()?.textContent).toBe("Install 2 files");
    await act(async () => submit()?.click());
    await act(async () => Promise.resolve());
    expect(onInstallMany).toHaveBeenCalledWith(
      11,
      [112, 111],
      "mod",
      "A very descriptive rocket trail",
    );
  });

  it("allows 710.8 MB files and shows Deadlock 4 GB instructions for files above 4 GB", async () => {
    variants.mockResolvedValue([
      {
        id: 211,
        fileName: "respawn_dances_dir_32ee0.rar",
        description: "",
        sizeBytes: 710.8 * 1024 * 1024,
        addedAt: 1_764_201_600,
        supported: true,
        splitPart: false,
      },
      {
        id: 213,
        fileName: "portraits.rar",
        description: "",
        sizeBytes: 1_000,
        addedAt: 1_764_201_600,
        supported: true,
        splitPart: false,
      },
      {
        id: 212,
        fileName: "huge_overhaul.rar",
        description: "",
        sizeBytes: 4.5 * 1024 * 1024 * 1024,
        addedAt: 1_764_201_600,
        supported: false,
        splitPart: false,
      },
    ]);
    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={api()}
          active
          game="deadlock"
          installed={[]}
          locked={false}
          running={false}
          onInstall={vi.fn(async () => true as const)}
        />,
      );
    });
    await act(async () => Promise.resolve());
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]')?.click(),
    );
    await act(async () => Promise.resolve());

    expect(variants).toHaveBeenCalledWith(11, "mod", "pack", "deadlock");
    const files = [...document.querySelectorAll<HTMLButtonElement>(".scene-files button")];
    expect(files.map(({ disabled }) => disabled)).toEqual([false, false, true]);

    const notice =
      document.querySelector('[data-testid="mods-gb-oversized-notice"]')?.textContent ?? "";
    expect(notice).toContain("execs installs mods up to 4 GB.");
    expect(notice).toContain("Deadlock");
    expect(notice).toContain("game/citadel/addons");
    expect(notice).not.toContain("TF2");
    expect(notice).not.toContain("tf/custom");
  });

  it.each([
    // Deadlock can bring several files; the one on its way is stopped, also while it is unpacked.
    { game: "deadlock" as const, running: 112, whileUnpacked: true },
    { game: "tf2" as const, running: 111, whileUnpacked: false },
  ])("stops the download that runs for $game", async ({ game, running, whileUnpacked }) => {
    let report: (progress: GameBananaInstallProgress) => void = () => {};
    let finish: (result: ModInstallResult) => void = () => {};
    const stops = { deadlock: vi.fn(async () => {}), tf2: vi.fn(async () => {}) };
    const customApi = {
      ...api(),
      cancelDeadlockDownload: stops.deadlock,
      cancelGameBananaDownload: stops.tf2,
      onGameBananaInstallProgress: vi.fn(async (handler: typeof report) => {
        report = handler;
        return () => {};
      }),
    } as unknown as Api;
    const install = () =>
      new Promise<ModInstallResult>((resolve) => {
        finish = resolve;
      });
    await act(async () =>
      root.render(
        <GameBananaBrowser
          api={customApi}
          active
          game={game}
          installed={[]}
          locked={false}
          running={false}
          onInstall={install}
          onInstallMany={game === "deadlock" ? install : undefined}
        />,
      ),
    );
    await act(async () => Promise.resolve());
    const button = (id: string) =>
      document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    const press = (id: string) => act(async () => button(id)?.click());
    const card = document.querySelector('[data-testid="mods-gb-card-11"]');
    await act(async () => card?.querySelector("img")?.dispatchEvent(new Event("error")));
    expect(card?.textContent).toContain("No preview");
    await press("mods-gb-install-11");
    await act(async () => Promise.resolve());
    if (game === "deadlock") {
      await press("scene-file-111");
      await press("scene-file-112");
      await press("scene-get-several");
    } else {
      await act(async () =>
        document.querySelector<HTMLButtonElement>(".scene-files button")?.click(),
      );
    }
    expect(button("mods-gb-cancel-11")).toBeNull();
    const at = (stage: GameBananaInstallProgress["stage"]) =>
      act(async () =>
        report({
          section: "mod",
          id: 11,
          fileId: running,
          stage,
          downloadedBytes: 1,
          totalBytes: 2,
        }),
      );
    await at("extracting");
    expect(button("mods-gb-cancel-11") !== null).toBe(whileUnpacked);
    await at("downloading");
    expect(card?.textContent).not.toContain("No preview");
    await press("mods-gb-cancel-11");
    expect(stops[game]).toHaveBeenCalledExactlyOnceWith(11, running, "mod");
    expect(stops[game === "tf2" ? "deadlock" : "tf2"]).not.toHaveBeenCalled();
    await at("installing");
    expect(button("mods-gb-cancel-11")).toBeNull();
    await act(async () => finish("superseded"));
    expect(button("mods-gb-install-11")?.textContent).toBe("Install");
  });

  it("shows live downloading, extracting, and installing progress on the card", async () => {
    let emitProgress: ((progress: GameBananaInstallProgress) => void) | null = null;
    let resolveInstall: ((result: ModInstallResult) => void) | null = null;
    const customApi = {
      ...api(),
      onGameBananaInstallProgress: vi.fn(
        async (handler: (progress: GameBananaInstallProgress) => void) => {
          emitProgress = handler;
          return () => {
            emitProgress = null;
          };
        },
      ),
    } as unknown as Api;
    const onInstall = vi.fn(
      () =>
        new Promise<ModInstallResult>((resolve) => {
          resolveInstall = resolve;
        }),
    );

    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={customApi}
          active
          game="deadlock"
          installed={[]}
          locked={false}
          running={false}
          onInstall={onInstall}
        />,
      );
    });
    await act(async () => Promise.resolve());
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]')?.click(),
    );
    await act(async () => Promise.resolve());
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>(".scene-files button")]
        .find((button) => button.textContent?.includes("Main version"))
        ?.click(),
    );
    await act(async () => Promise.resolve());

    const overlay = () =>
      box.querySelector('[data-testid="mods-gb-working-11"]')?.textContent ?? "";
    const button = () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-install-11"]')?.textContent ?? "";

    expect(overlay()).toContain("Installing");
    expect(button()).toBe("Installing…");

    const totalBytes = Math.round(710.9 * 1024 * 1024);
    const downloadedBytes = 450 * 1024 * 1024;
    await act(async () => {
      emitProgress?.({
        section: "mod",
        id: 11,
        fileId: 111,
        stage: "downloading",
        downloadedBytes,
        totalBytes,
      });
    });
    expect(overlay()).toContain("Downloading");
    expect(overlay()).toContain("450.0 MB / 710.9 MB");
    expect(button()).toBe("Downloading 63%");

    await act(async () => {
      emitProgress?.({
        section: "mod",
        id: 11,
        fileId: 111,
        stage: "extracting",
        downloadedBytes: totalBytes,
        totalBytes,
      });
    });
    expect(overlay()).toContain("Extracting");
    expect(button()).toBe("Extracting…");

    await act(async () => {
      emitProgress?.({
        section: "mod",
        id: 11,
        fileId: 111,
        stage: "installing",
        downloadedBytes: totalBytes,
        totalBytes,
      });
    });
    expect(overlay()).toContain("Installing");
    expect(button()).toBe("Installing…");

    await act(async () => {
      resolveInstall?.(true);
    });
  });

  it("shows the Mods | Sounds switcher for Deadlock and supports lockedSection='sound'", async () => {
    const customApi = api();
    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={customApi}
          active
          game="deadlock"
          installed={[]}
          locked={false}
          running={false}
          onInstall={vi.fn(async () => true)}
        />,
      );
    });
    await act(async () => Promise.resolve());

    const soundsBtn = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-section-sound"]');
    expect(soundsBtn).not.toBeNull();
    await act(async () => soundsBtn?.click());
    await act(async () => Promise.resolve());

    expect(search).toHaveBeenLastCalledWith("", "new", null, 1, false, false, "sound", "deadlock");

    // When lockedSection="sound" is passed, the switcher is hidden and sound section is queried immediately.
    search.mockClear();
    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={customApi}
          active
          game="deadlock"
          lockedSection="sound"
          installed={[]}
          locked={false}
          running={false}
          onInstall={vi.fn(async () => true)}
        />,
      );
    });
    await act(async () => Promise.resolve());

    expect(box.querySelector('[data-testid="mods-gb-section-sound"]')).toBeNull();
    expect(box.querySelector('[data-testid="mods-gb-section-mod"]')).toBeNull();
  });

  it("scopes All and subcategory pills to rootCategory when set", async () => {
    const search = vi.fn(async () => ({
      ...page(1),
      records: [
        {
          ...records[0],
          id: 900_001,
          name: "HUD++",
          category: "HUD",
          categoryId: 31713,
          subCategory: "Gameplay",
          subCategoryId: 44748,
          route: "mod" as const,
          url: "https://gamebanana.com/mods/900001",
        },
      ],
      total: { kind: "exact" as const, value: 1 },
      complete: true,
    }));
    const categories = vi.fn(async () => [
      { id: 44745, name: "Character HUD" },
      { id: 44748, name: "Gameplay" },
    ]);
    const customApi = {
      ...api(),
      searchGameBananaMods: search,
      gameBananaModCategories: categories,
    } as unknown as Api;

    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={customApi}
          active
          game="deadlock"
          lockedSection="mod"
          rootCategory={31713}
          searchPlaceholder="Search HUD mods on GameBanana…"
          installed={[]}
          locked={false}
          running={false}
          onInstall={vi.fn(async () => true)}
        />,
      );
    });
    await act(async () => Promise.resolve());

    expect(categories).toHaveBeenCalledWith(false, "mod", "deadlock", 31713);
    expect(search).toHaveBeenLastCalledWith("", "new", 31713, 1, false, false, "mod", "deadlock");
    expect(box.querySelector<HTMLInputElement>('[data-testid="mods-gb-search"]')?.placeholder).toBe(
      "Search HUD mods on GameBanana…",
    );

    const charHudBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="mods-gb-category-44745"]',
    );
    expect(charHudBtn).not.toBeNull();
    await act(async () => charHudBtn?.click());
    await act(async () => Promise.resolve());
    expect(search).toHaveBeenLastCalledWith("", "new", 44745, 1, false, false, "mod", "deadlock");

    // Returning to All restores the cached rootCategory scope (31713), never null.
    const allBtn = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-category-all"]');
    await act(async () => allBtn?.click());
    await act(async () => Promise.resolve());
    expect(search).toHaveBeenCalledTimes(2);
    expect(allBtn?.getAttribute("aria-pressed")).toBe("true");

    const refreshBtn = box.querySelector<HTMLButtonElement>('[data-testid="mods-gb-refresh"]');
    await act(async () => refreshBtn?.click());
    await act(async () => Promise.resolve());
    expect(search).toHaveBeenLastCalledWith("", "new", 31713, 1, false, true, "mod", "deadlock");
  });

  it("plays GameBanana sound previews inline on the card without opening a browser", async () => {
    const soundRecords: GameBananaMod[] = [
      {
        ...records[0],
        id: 83198,
        section: "sound",
        name: "Drifter Flow",
        category: "Killsounds",
        categoryId: 5843,
        thumb: null,
        audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/drifter_flow_sample.mp3",
        url: "https://gamebanana.com/sounds/83198",
      },
      {
        ...records[1],
        id: 85733,
        section: "sound",
        name: "Silver Ult SFX",
        category: "Abilities",
        categoryId: 6270,
        thumb: null,
        audioPreviewUrl: "https://files.gamebanana.com/preview/sounds/silver_ult.ogg",
        url: "https://gamebanana.com/sounds/85733",
      },
    ];
    const previewAudio = vi.fn(async (url: string) =>
      url.endsWith(".ogg")
        ? new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 1]).buffer
        : new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0]).buffer,
    );
    const createdAudios: FakeAudio[] = [];
    class FakeAudio {
      src: string;
      preload = "";
      volume = 1;
      paused = true;
      ended = false;
      currentTime = 0;
      duration = 12;
      onloadedmetadata: (() => void) | null = null;
      ontimeupdate: (() => void) | null = null;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      pause = vi.fn(() => {
        this.paused = true;
      });
      play = vi.fn(async () => {
        this.paused = false;
      });
      constructor(src: string) {
        this.src = src;
        createdAudios.push(this);
      }
    }
    vi.stubGlobal("Audio", FakeAudio);
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview-1");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const customApi = {
      ...api(),
      searchGameBananaMods: vi.fn(async () => ({
        ...page(1),
        records: soundRecords,
        total: { kind: "exact" as const, value: 2 },
        complete: true,
      })),
      gameBananaPreviewAudio: previewAudio,
    } as unknown as Api;

    await act(async () => {
      root.render(
        <GameBananaBrowser
          api={customApi}
          active
          game="deadlock"
          lockedSection="sound"
          installed={[]}
          locked={false}
          running={false}
          onInstall={vi.fn(async () => true)}
        />,
      );
    });
    await act(async () => Promise.resolve());

    expect(box.querySelector('[data-testid="mods-gb-audio-volume-control"]')).not.toBeNull();
    const firstBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="mods-gb-audio-toggle-83198"]',
    );
    expect(firstBtn).not.toBeNull();
    expect(box.textContent).not.toContain("No preview");

    await act(async () => firstBtn?.click());
    await act(async () => Promise.resolve());

    expect(previewAudio).toHaveBeenCalledWith(
      "https://files.gamebanana.com/preview/sounds/drifter_flow_sample.mp3",
    );
    expect(createdAudios).toHaveLength(1);
    expect(createdAudios[0].play).toHaveBeenCalledTimes(1);
    expect(createdAudios[0].volume).toBe(0.5);

    // Clicking the second card pauses the first, shows a load error, and retries on a single click.
    previewAudio.mockRejectedValueOnce(new Error("Temporary error"));
    const secondBtn = box.querySelector<HTMLButtonElement>(
      '[data-testid="mods-gb-audio-toggle-85733"]',
    );
    await act(async () => secondBtn?.click());
    await act(async () => Promise.resolve());

    expect(createdAudios[0].pause).toHaveBeenCalled();
    expect(box.textContent).toContain("Temporary error");

    await act(async () => secondBtn?.click());
    await act(async () => Promise.resolve());

    expect(previewAudio).toHaveBeenLastCalledWith(
      "https://files.gamebanana.com/preview/sounds/silver_ult.ogg",
    );
    expect(createdAudios).toHaveLength(2);
    expect(createdAudios[1].play).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
    expect(revokeObjectUrlSpy).toHaveBeenCalled();
  });
});
