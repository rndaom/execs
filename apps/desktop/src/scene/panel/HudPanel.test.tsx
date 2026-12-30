// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppStatusProvider } from "../../hooks/useAppStatus";
import {
  BridgeError,
  type HudBackup,
  type HudCatalogEntry,
  type HudInstallProgress,
} from "../../lib/bridge";
import {
  emptyHudState,
  PREVIEW_HUD_CATALOG,
  PREVIEW_HUD_SCHEMA,
  previewInstalledState,
  previewUnfitHudSchema,
} from "../../lib/hud-ui";
import { TestUndo } from "../undo-test-helpers";
import { field, line } from "./choices-test-helpers";
import { HudPanel, type HudPanelPane } from "./HudPanel";
import type { PanelHost } from "./host";
import { useHudOptions } from "./useHudOptions";

const [rayshud, toonhud] = PREVIEW_HUD_CATALOG;
const hud = (id: string): HudCatalogEntry => ({ ...rayshud, id, name: id, author: "somebody" });
const CATALOG = [rayshud, toonhud, hud("budhud"), hud("flawhud")];
const STATS = {
  rayshud: { downloads: 400, views: 10, updated: "2026-01-11" },
  budhud: { downloads: 900, views: 5 },
  flawhud: { downloads: 100, views: 20 },
};
const COPY: HudBackup = {
  id: "live/edited/7hud",
  name: "7hud",
  location: "TF2 folder",
  modifiedAt: null,
  bytes: 1024,
  files: 3,
  revision: "r1",
};

/** A download that ends when the test says so. */
type Download = { id: string; finish: () => void; fail: (error: Error) => void };

let root: Root;
let box: HTMLDivElement;
let downloads: Download[];
let progress: ((event: HudInstallProgress) => void) | null;
let aside: unknown;
let closeAside: (() => void) | undefined;
let undo: TestUndo;
/** The options of each save. */
let sent: unknown[];
let running: boolean;
let pane: HudPanelPane;
let host: PanelHost;
let backups: HudBackup[];

const api = {
  previewHud: vi.fn(
    (id: string) =>
      new Promise<{ id: string; bytes: number }>((resolve, reject) =>
        downloads.push({ id, finish: () => resolve({ id, bytes: 1 }), fail: reject }),
      ),
  ),
  cancelHudDownload: vi.fn(async (_id: string) => {}),
  listHudPreviews: vi.fn(async () => [{ id: "flawhud", bytes: 1 }]),
  onHudInstallProgress: vi.fn(async (handler: (event: HudInstallProgress) => void) => {
    progress = handler;
    return () => {};
  }),
  getHudBackups: vi.fn(async () => ({ backups, unreadable: [] as string[] })),
  deleteHudBackup: vi.fn(async (id: string, _revision: string) => {
    backups = backups.filter((backup) => backup.id !== id);
  }),
  restoreHudBackup: vi.fn(async () => null),
  getHudAlbum: vi.fn(async () => []),
  openExternal: vi.fn(async (_url: string) => {}),
};
const show = vi.fn(async (_look: unknown) => {});

/** Home, as far as this panel needs it. */
function Home() {
  const { state, schema, profileId } = pane;
  const hudOptions = useHudOptions(profileId ?? "", state.installed, schema, pane.onApplyOptions);
  return <HudPanel host={{ ...host, hudOptions, undo: undo.add }} pane={pane} />;
}

async function render(changes: Partial<HudPanelPane> = {}) {
  pane = { ...pane, ...changes };
  host = { ...host, blocked: running ? "Close TF2 to change this." : null };
  await act(async () =>
    root.render(
      <AppStatusProvider value={{ error: null, setError: vi.fn(), busy: false, running }}>
        <undo.Provider profileId={pane.profileId}>
          <Home />
        </undo.Provider>
      </AppStatusProvider>,
    ),
  );
}

const buttons = () => [...box.querySelectorAll("button")];
function button(name: string): HTMLButtonElement {
  const found = buttons().find(
    (entry) => entry.getAttribute("aria-label") === name || entry.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button ${name}: ${box.textContent}`);
  return found;
}
const card = (name: string) =>
  [...box.querySelectorAll<HTMLButtonElement>(".panel-cards > button")].find((entry) =>
    entry.querySelector("b")?.textContent?.startsWith(name),
  ) as HTMLButtonElement;
const row = (name: string) =>
  [...box.querySelectorAll<HTMLButtonElement>("button.panel-row")].find(
    (entry) => entry.querySelector("b")?.textContent === name,
  ) as HTMLButtonElement;
const cards = () =>
  [...box.querySelectorAll(".panel-cards > button b")].map((name) => name.textContent);
const foot = () => box.querySelector(".panel-foot");
const click = (target: HTMLElement) => act(async () => target.click());
const finish = (at: number) => act(async () => downloads[at].finish());
const key = (name: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true }),
    );
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  downloads = [];
  progress = null;
  aside = null;
  undo = new TestUndo();
  sent = [];
  running = false;
  backups = [];
  pane = {
    profileId: "profile-a",
    catalog: CATALOG,
    catalogLoading: false,
    catalogError: null,
    stats: STATS,
    state: { ...previewInstalledState(), updateAvailable: false },
    saving: null,
    schema: PREVIEW_HUD_SCHEMA,
    onRetryLocal: vi.fn(),
    onRefresh: vi.fn(),
    onUse: vi.fn(async (_id: string | null) => true),
    onUseCopy: vi.fn(async (_copy: HudBackup) => true),
    onUpdate: vi.fn(async () => true),
    onMatch: vi.fn(),
    onApplyOptions: vi.fn(async (take) => {
      sent.push(take());
      return true;
    }),
    onImportArchive: vi.fn(async () => true),
    onImportFolder: vi.fn(async () => false),
  };
  host = {
    api,
    hud: { show },
    blocked: null,
    write: vi.fn(async (action: () => Promise<void>) => {
      await action();
      return true;
    }),
    onBack: vi.fn(),
    onAside: (next: unknown, onClose?: () => void) => {
      aside = next;
      closeAside = onClose;
    },
  } as unknown as PanelHost;
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("looking at HUDs", () => {
  it("downloads a clicked HUD, shows it live and changes nothing", async () => {
    await render();
    await click(card("budhud"));
    expect(card("budhud").textContent).toContain("Downloading");
    await act(async () => progress?.({ id: "budhud", step: "checking" }));
    expect(card("budhud").textContent).toContain("Checking");
    expect(show).not.toHaveBeenCalledWith({ kind: "hud", id: "budhud" });
    await finish(0);
    expect(show).toHaveBeenLastCalledWith({ kind: "hud", id: "budhud" });
    expect(foot()?.textContent).toContain("budhud");
    expect(foot()?.textContent).toContain("by somebody");
    expect(pane.onUse).not.toHaveBeenCalled();
  });

  it("goes straight on to the next one; the last click wins", async () => {
    await render();
    await click(card("budhud"));
    await click(card("flawhud"));
    await finish(1);
    await finish(0);
    expect(show).toHaveBeenLastCalledWith({ kind: "hud", id: "flawhud" });
    expect(show).not.toHaveBeenCalledWith({ kind: "hud", id: "budhud" });
    expect(card("flawhud").getAttribute("aria-pressed")).toBe("true");
  });

  it("puts the profile's own back when a download is cancelled", async () => {
    await render();
    await click(card("budhud"));
    await click(button("Cancel"));
    expect(api.cancelHudDownload).toHaveBeenCalledWith("budhud");
    expect(foot()).toBeNull();
    await act(async () => downloads[0].fail(new BridgeError("Cancelled.", "DownloadCancelled")));
    expect(foot()).toBeNull();
    expect(show).toHaveBeenLastCalledWith(null);
  });

  it("says why a HUD could not be downloaded and tries again", async () => {
    await render();
    await click(card("budhud"));
    await act(async () => downloads[0].fail(new Error("GitHub didn't answer.")));
    expect(foot()?.querySelector('[role="alert"]')?.textContent).toBe("GitHub didn't answer.");
    await click(button("Try again"));
    expect(downloads).toHaveLength(2);
    await finish(1);
    expect(button("Use this HUD")).toBeTruthy();
  });

  it("can still use a HUD that can't be drawn", async () => {
    await render();
    show.mockImplementation(async (look) => {
      if (look) throw new Error("This HUD can't be drawn.");
    });
    await click(card("budhud"));
    await finish(0);
    expect(foot()?.textContent).toContain("This HUD can't be drawn.");
    expect(button("Use this HUD").disabled).toBe(false);
    show.mockImplementation(async () => {});
  });

  it("opens the author's page where there is nothing to download", async () => {
    await render();
    await click(button("A to Z"));
    await click(card("ToonHUD"));
    expect(downloads).toHaveLength(0);
    expect(buttons().some((entry) => entry.textContent === "Use this HUD")).toBe(false);
    await click(button("Author's page"));
    expect(api.openExternal).toHaveBeenCalledWith("https://toonhud.com/");
  });

  it("shows a row while the pointer rests on it and puts the choice back after", async () => {
    await render();
    const item = row("TF2's own").parentElement as HTMLElement;
    const pointer = (type: string) =>
      act(async () => {
        item.dispatchEvent(new MouseEvent(type, { bubbles: true }));
        await vi.advanceTimersByTimeAsync(130);
      });
    await pointer("pointerover");
    expect(show).toHaveBeenLastCalledWith({ kind: "stock" });
    await pointer("pointerout");
    expect(show).toHaveBeenLastCalledWith(null);
    expect(foot()).toBeNull();
  });

  it("offers what was seen before without another look at the list", async () => {
    await render();
    await click(row("flawhud"));
    await finish(0);
    expect(show).toHaveBeenLastCalledWith({ kind: "hud", id: "flawhud" });
    expect(row("flawhud").getAttribute("aria-current")).toBe("true");
  });

  it("puts the profile's HUD back when the panel closes, and stops the download", async () => {
    await render();
    await click(card("budhud"));
    await act(async () => root.render(null));
    expect(api.cancelHudDownload).toHaveBeenCalledWith("budhud");
    expect(show).toHaveBeenLastCalledWith(null);
  });

  it("steps through the list with the arrow keys and downloads only where it stops", async () => {
    await render();
    card("budhud").focus();
    await key("ArrowDown");
    expect(document.activeElement).toBe(card("rayshud"));
    await key("ArrowDown");
    expect(document.activeElement).toBe(card("flawhud"));
    await key("ArrowUp");
    await key("ArrowUp");
    expect(downloads).toHaveLength(0);
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(downloads.map(({ id }) => id)).toEqual(["budhud"]);
  });
});

describe("using a HUD", () => {
  it("saves with one click", async () => {
    await render();
    await click(card("budhud"));
    await finish(0);
    await click(button("Use this HUD"));
    expect(pane.onUse).toHaveBeenCalledWith("budhud");
    expect(foot()).toBeNull();
  });

  it("only shows TF2's own on a click; the profile keeps its HUD until it is used", async () => {
    await render();
    await click(row("TF2's own"));
    expect(show).toHaveBeenLastCalledWith({ kind: "stock" });
    expect(pane.onUse).not.toHaveBeenCalled();
    await click(row("rayshud"));
    expect(show).toHaveBeenLastCalledWith(null);
    await click(row("TF2's own"));
    await click(button("Use this HUD"));
    expect(pane.onUse).toHaveBeenCalledWith(null);
  });

  it("stays where it was when nothing was saved", async () => {
    await render({ onUse: vi.fn(async () => false) });
    await click(row("TF2's own"));
    await click(button("Use this HUD"));
    expect(foot()?.textContent).toContain("TF2's own");
  });

  it("lets you look while TF2 runs, but not use", async () => {
    running = true;
    await render();
    await click(card("budhud"));
    await finish(0);
    expect(show).toHaveBeenLastCalledWith({ kind: "hud", id: "budhud" });
    expect(button("Use this HUD").disabled).toBe(true);
    expect(foot()?.textContent).toContain("Close TF2 to change this.");
  });

  it("waits until the profile's HUD could be read", async () => {
    await render({ stateError: "The folder is locked." });
    expect(box.textContent).toContain("The folder is locked.");
    await click(card("budhud"));
    await finish(0);
    expect(button("Use this HUD").disabled).toBe(true);
  });
});

describe("while a HUD is being saved", () => {
  const saving = (choice: HudPanelPane["saving"]) => render({ saving: choice });
  const cardCover = (name: string) => card(name).querySelector(".scene-cover")?.textContent;

  it("says so on its row, card and button, and lets you look at others", async () => {
    await render();
    await click(row("flawhud"));
    await finish(0);
    await saving({ kind: "hud", id: "flawhud" });
    expect(row("flawhud").textContent).toContain("Saving…");
    expect(cardCover("flawhud")).toBe("Saving");
    expect(button("Saving…").disabled).toBe(true);

    await click(card("budhud"));
    await finish(1);
    expect(show).toHaveBeenLastCalledWith({ kind: "hud", id: "budhud" });
    expect(foot()?.textContent).toContain("Wait for flawhud to be saved.");
    expect(button("Use this HUD").disabled).toBe(true);
    expect(row("flawhud").textContent).toContain("Saving…");

    await saving(null);
    expect(row("flawhud").textContent).toContain("Seen before");
    expect(button("Use this HUD").disabled).toBe(false);
  });

  it("shows how far it is, and Cancel only with the HUD it stops", async () => {
    await render();
    await click(row("flawhud"));
    await finish(0);
    await saving({ kind: "hud", id: "flawhud" });
    await act(async () => progress?.({ id: "flawhud", step: "downloading" }));
    expect(row("flawhud").textContent).toContain("Downloading…");
    expect(button("Cancel")).toBeTruthy();
    await click(row("TF2's own"));
    expect(buttons().some((entry) => entry.textContent === "Cancel")).toBe(false);
    // Looking at it again and leaving stops no download of the HUD being saved.
    await click(row("flawhud"));
    await click(row("TF2's own"));
    expect(api.cancelHudDownload).not.toHaveBeenCalled();
  });

  it("marks TF2's own, a kept copy and an update too", async () => {
    backups = [COPY];
    await saving({ kind: "stock" });
    expect(row("TF2's own").textContent).toContain("Saving…");
    await saving({ kind: "copy", id: COPY.id });
    expect(row("Your edited 7hud").textContent).toContain("Saving…");
    await saving({ kind: "hud", id: "rayshud" });
    expect(row("rayshud").textContent).toContain("Saving…");
  });
});

describe("a click while the profile's HUD is read again", () => {
  it("waits for it", async () => {
    await render();
    await click(row("flawhud"));
    await finish(0);
    await render({ stateLoading: true });
    await click(button("Use this HUD"));
    expect(pane.onUse).not.toHaveBeenCalled();
    expect(button("Saving…").disabled).toBe(true);
    await render({ stateLoading: false });
    expect(pane.onUse).toHaveBeenCalledExactlyOnceWith("flawhud");
  });

  it("is forgotten when another HUD is chosen or it can't be read", async () => {
    await render();
    await click(row("flawhud"));
    await finish(0);
    await render({ stateLoading: true });
    await click(button("Use this HUD"));
    await click(row("TF2's own"));
    await render({ stateLoading: false });
    expect(pane.onUse).not.toHaveBeenCalled();

    await render({ stateLoading: true });
    await click(button("Use this HUD"));
    await render({ stateLoading: false, stateError: "The folder is locked." });
    expect(pane.onUse).not.toHaveBeenCalled();
    expect(button("Use this HUD").disabled).toBe(true);
    expect(box.textContent).toContain("The folder is locked.");
  });
});

describe("kept copies", () => {
  beforeEach(() => {
    backups = [COPY];
  });

  it("shows one, and uses it", async () => {
    await render();
    await click(row("Your edited 7hud"));
    expect(show).toHaveBeenLastCalledWith({ kind: "hudCopy", id: COPY.id });
    await click(button("Use this HUD"));
    expect(pane.onUseCopy).toHaveBeenCalledWith(COPY);
  });

  it("deletes one only after a question, and stops showing it", async () => {
    await render();
    await click(row("Your edited 7hud"));
    await click(button("Delete Your edited 7hud"));
    expect(api.deleteHudBackup).not.toHaveBeenCalled();
    expect(box.textContent).toContain("This cannot be undone.");
    await click(button("Delete"));
    expect(api.deleteHudBackup).toHaveBeenCalledWith(COPY.id, COPY.revision);
    expect(row("Your edited 7hud")).toBeUndefined();
    expect(foot()).toBeNull();
  });

  it("can be looked at but not deleted while TF2 runs", async () => {
    running = true;
    await render();
    expect(row("Your edited 7hud").disabled).toBe(false);
    expect(button("Delete Your edited 7hud").disabled).toBe(true);
  });
});

describe("the list", () => {
  it("sorts by downloads first and says what has no count", async () => {
    await render();
    expect(cards()).toEqual(["budhud", "rayshud (in use)", "flawhud"]);
    expect(card("budhud").textContent).toContain("900 downloads");
    expect(box.textContent).toContain("1 HUD has no count of downloads.");
    await click(button("Show A to Z"));
    expect(cards()).toHaveLength(4);
    await click(button("Views"));
    expect(cards()).toEqual(["flawhud", "rayshud (in use)", "budhud"]);
  });

  it("finds a HUD by name or author", async () => {
    await render();
    const input = box.querySelector('input[type="search"]') as HTMLInputElement;
    expect(input.placeholder).toBe("Search HUDs");
    const type = (text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          text,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("raysfire");
    expect(cards()).toEqual(["rayshud (in use)"]);
    await type("nothing like it");
    expect(box.textContent).toContain('Nothing found for "nothing like it".');
  });

  it("starts with part of a long list and loads the rest while scrolling", async () => {
    let reach: (() => void) | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          reach = () => callback([{ isIntersecting: true }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    await render({
      catalog: Array.from({ length: 60 }, (_, at) => hud(`hud-${at}`)),
      state: emptyHudState(),
    });
    await click(button("A to Z"));
    expect(cards()).toHaveLength(24);
    await act(async () => reach?.());
    expect(cards()).toHaveLength(48);
  });

  it("keeps a list it has when reading it again fails", async () => {
    await render({ catalogError: "The request timed out." });
    expect(cards()).toHaveLength(3);
    await click(button("Try again"));
    expect(pane.onRefresh).toHaveBeenCalled();
  });

  it("waits for the numbers instead of showing an order that changes", async () => {
    await render({ stats: {}, statsLoading: true });
    expect(box.querySelectorAll(".panel-card-wait")).not.toHaveLength(0);
    expect(cards()).toHaveLength(0);
    await click(button("A to Z"));
    expect(cards()).toHaveLength(4);
  });
});

describe("the author's pictures", () => {
  it("go beside the panel and close with the HUD", async () => {
    await render();
    await click(card("budhud"));
    await finish(0);
    expect(aside).toBeNull();
    await click(button("Pictures"));
    expect(aside).not.toBeNull();
    await click(row("rayshud"));
    expect(aside).toBeNull();
  });

  it("close on their own, and the HUD being looked at stays", async () => {
    await render();
    await click(card("budhud"));
    await finish(0);
    await click(button("Pictures"));
    show.mockClear();
    await act(async () => closeAside?.());
    expect(aside).toBeNull();
    expect(show).not.toHaveBeenCalled();
    expect(foot()?.textContent).toContain("budhud");
  });
});

describe("options", () => {
  const options = async (changes: Partial<HudPanelPane> = {}) => {
    await render(changes);
    await click(button("Options"));
  };
  const number = () => field("Ubercharge flash");
  const type = (input: HTMLInputElement, text: string) =>
    act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(701);
    });

  it("save by themselves and stop another HUD from taking over before that", async () => {
    await options();
    await click(button("Minmode"));
    await click(button("HUDs"));
    await click(row("TF2's own"));
    expect(button("Use this HUD").disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(800));
    expect(sent).toEqual([expect.objectContaining({ minmode: "true" })]);
  });

  it("are taken back one by one, only the one that was changed", async () => {
    await options();
    await click(button("Minmode"));
    expect(undo.label).toBe("HUD option");
    await type(number(), "20");
    await act(async () => number().blur());
    await act(async () => void undo.press());
    expect(number().value).toBe("10");
    await act(async () => vi.advanceTimersByTimeAsync(800));
    // The others are not the player's choice, so they are not saved.
    expect(sent.at(-1)).toEqual({ HealthBuff: "0 153 255 255", minmode: "true" });
    await act(async () => void undo.press());
    await act(async () => vi.advanceTimersByTimeAsync(800));
    expect(sent.at(-1)).toEqual({ HealthBuff: "0 153 255 255", minmode: "false" });
  });

  it("belong to the profile's HUD, so that one shows with them", async () => {
    await render();
    await click(row("TF2's own"));
    await click(button("Options"));
    expect(show).toHaveBeenLastCalledWith(null);
  });

  it("take only whole numbers within their bounds", async () => {
    await options();
    await type(number(), "");
    expect(pane.onApplyOptions).not.toHaveBeenCalled();
    await act(async () => number().blur());
    expect(number().value).toBe("10");
    for (const wrong of ["99", "12.5"]) await type(number(), wrong);
    expect(number().getAttribute("aria-invalid")).toBe("true");
    expect(pane.onApplyOptions).not.toHaveBeenCalled();
    await type(number(), "30");
    expect(sent.at(-1)).toEqual(expect.objectContaining({ Ubercharge: "30" }));
  });

  it("change a color without its opacity, and the other way round", async () => {
    await options();
    await type(box.querySelector('input[type="color"]') as HTMLInputElement, "#ff0000");
    expect(sent.at(-1)).toEqual(expect.objectContaining({ HealthBuff: "255 0 0 255" }));
    await type(field("Opacity"), "20");
    expect(sent.at(-1)).toEqual(expect.objectContaining({ HealthBuff: "255 0 0 51" }));
  });

  it("fold away what doesn't fit this version of the HUD, with the reason", async () => {
    await options();
    expect(box.textContent).not.toContain("Streamer mode");
    await click(button("1 option isn’t available for this version"));
    expect(box.textContent).toContain("Streamer mode");
    expect(box.textContent).toContain("resource/ui/streamer.res: not in this HUD.");
  });

  it("offer a HUD's own crosshair shapes and say that they come on top", async () => {
    await options({
      schema: {
        author: "raysfire",
        sections: [
          {
            name: "Crosshair",
            controls: [
              {
                name: "style",
                label: "Style",
                controlType: "crosshair",
                value: "<",
                choices: [
                  { label: "Glyph <", value: "<" },
                  { label: "Glyph Z", value: "Z" },
                ],
              },
              // An empty list of choices is left out of what the app sends.
              { name: "empty", label: "No choices", controlType: "combo", value: "0" },
            ],
          },
        ],
      },
    });
    expect(box.textContent).toContain("This HUD draws its own crosshair");
    // The line shows the one in use, and opens the others.
    expect(box.querySelector('[data-setting="Style"] .hud-character')?.textContent).toBe("<");
    await click(line("Style"));
    const style = () => box.querySelector<HTMLButtonElement>('[aria-label="Glyph Z"]');
    // Without its font, a character stands for itself.
    expect(style()?.querySelector(".hud-character")?.textContent).toBe("Z");
    await act(async () => style()?.click());
    expect(style()?.getAttribute("aria-pressed")).toBe("true");
    expect(box.querySelector('[data-setting="Style"] .hud-character')?.textContent).toBe("Z");
  });

  it("have no tab when a HUD has none, or none that fit", async () => {
    await render({ state: { ...previewInstalledState(), schemaSupported: false }, schema: null });
    expect(buttons().some((entry) => entry.textContent === "Options")).toBe(false);
    await render({ state: previewInstalledState(), schema: previewUnfitHudSchema(0) });
    expect(buttons().some((entry) => entry.textContent === "Options")).toBe(false);
  });

  it("have an update of the HUD with them, and so has the list", async () => {
    await options({ state: previewInstalledState() });
    await click(button("Update"));
    expect(pane.onUpdate).toHaveBeenCalledOnce();
    await render({ schema: null, state: { ...previewInstalledState(), schemaSupported: false } });
    expect(foot()?.textContent).toContain("Update available");
    await click(button("Update"));
    expect(pane.onUpdate).toHaveBeenCalledTimes(2);
  });

  it("pair an imported HUD with the one in the list", async () => {
    const state = previewInstalledState();
    if (state.installed)
      state.installed = { ...state.installed, id: "rayshud-master", source: "local" };
    await render({ state: { ...state, updateAvailable: false } });
    expect(foot()?.textContent).toContain("Looks like rayshud from the list");
    await click(button("Get updates"));
    expect(pane.onMatch).toHaveBeenCalledWith("rayshud");
  });
});

describe("importing", () => {
  it("offers a file or a folder", async () => {
    await render();
    await click(button("Import…"));
    expect(box.textContent).toContain("In place of rayshud");
    await click(button("Folder"));
    expect(pane.onImportFolder).toHaveBeenCalledOnce();
    expect(buttons().some((entry) => entry.textContent === "Folder")).toBe(false);
    await click(button("Import…"));
    await click(button("ZIP, 7z or RAR"));
    expect(pane.onImportArchive).toHaveBeenCalledOnce();
  });

  it("waits while TF2 runs", async () => {
    running = true;
    await render();
    await click(button("Import…"));
    expect(button("Folder").disabled).toBe(true);
  });

  it("sends a mod that was picked as a HUD to Mods", async () => {
    const onOpenMods = vi.fn();
    await render({ modsImportHint: "It has no info.vdf.", onOpenMods });
    await click(button("Open Mods"));
    expect(onOpenMods).toHaveBeenCalledOnce();
  });
});
