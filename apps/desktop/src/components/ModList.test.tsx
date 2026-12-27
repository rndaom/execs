// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModRecord } from "../lib/bridge";
import { forgetPackPictures, keepDrawnPicture, keepListedPicture } from "../lib/pack-pictures";
import { ModImport } from "./ModImport";
import { ModList } from "./ModList";

const mod: ModRecord = {
  id: "long-mod",
  name: "A long installed mod name that must remain available to every user",
  source: { kind: "local" },
  pack: "long-mod.vpk",
  files: 2,
  bytes: 100,
  installedAt: "2026-09-01T00:00:00Z",
};

const packs = (count: number): ModRecord[] =>
  Array.from({ length: count }, (_, index) => ({
    ...mod,
    id: `pack-${index}`,
    name: `Pack ${String.fromCharCode(65 + ((index * 5) % count))}`,
    pack: `pack-${index}.vpk`,
    bytes: 1000 * ((index * 7) % count),
    installedAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString(),
  }));

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

const line = (id: string) =>
  box.querySelector(`[data-testid="mods-row-${id}"] small`)?.textContent ?? "";
const open = (id: string) =>
  act(async () =>
    box.querySelector<HTMLButtonElement>(`[data-testid="mods-row-${id}"] .panel-row`)?.click(),
  );

afterEach(async () => {
  await act(async () => root.unmount());
  forgetPackPictures();
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ModList", () => {
  it("marks the pack another pane asked to show, or says it isn't a custom pack", async () => {
    const render = (pack: string) =>
      root.render(
        <ModList
          mods={[mod, { ...mod, id: "other", pack: "other.vpk" }]}
          locked={false}
          running={false}
          onRemove={vi.fn()}
          focus={{ pack, key: 1 }}
        />,
      );
    await act(async () => render("Long-Mod.vpk"));
    expect(
      box.querySelector('[data-testid="mods-row-long-mod"]')?.getAttribute("data-focused"),
    ).toBe("true");
    expect(box.querySelector('[data-testid="mods-row-other"]')?.hasAttribute("data-focused")).toBe(
      false,
    );
    expect(box.querySelector('[data-testid="mods-focus-missing"]')).toBeNull();
    await act(async () => render("execs-crosshairs"));
    expect(box.querySelector('[data-testid="mods-focus-missing"]')?.textContent).toContain(
      "tf/custom/execs-crosshairs",
    );
    expect(box.querySelector("[data-focused]")).toBeNull();
  });

  it("counts the packs in the profile", async () => {
    const render = (mods: ModRecord[]) =>
      root.render(<ModList mods={mods} locked={false} running={false} onRemove={vi.fn()} />);
    await act(async () => render([]));
    expect(box.textContent).toContain("0 packs in this profile");
    await act(async () => render([mod]));
    expect(box.textContent).toContain("1 pack in this profile");
    expect(box.textContent).not.toContain("custom folder");
  });

  it("toggles saved packs and protects selected particle sources", async () => {
    const onSetEnabled = vi.fn();
    const render = (selected: string[], inactive = false) =>
      root.render(
        <ModList
          mods={[{ ...mod, ...(inactive ? { inactivePack: mod.pack } : {}) }]}
          locked={false}
          running={false}
          onRemove={vi.fn()}
          onSetEnabled={onSetEnabled}
          selectedParticleMods={selected}
        />,
      );
    await act(async () => render([]));
    await act(async () => box.querySelector<HTMLButtonElement>('[role="switch"]')?.click());
    expect(onSetEnabled).toHaveBeenCalledWith(mod.id, false);
    await act(async () => render([mod.id]));
    expect(box.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    expect(line("long-mod")).toBe("Used by Casual setup");
    await act(async () => render([], true));
    expect(box.querySelector('[data-testid="mods-row-long-mod"]')?.hasAttribute("data-off")).toBe(
      true,
    );
    await open("long-mod");
    expect(box.textContent).toContain("Off · saved");
    await act(async () => box.querySelector<HTMLButtonElement>('[role="switch"]')?.click());
    expect(onSetEnabled).toHaveBeenLastCalledWith(mod.id, true);
  });

  it("reviews destination and keeps the copy dialog after a refused write", async () => {
    const onCopy = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await act(async () =>
      root.render(
        <ModList
          mods={[mod]}
          locked={false}
          running={false}
          onRemove={vi.fn()}
          onCopy={onCopy}
          profiles={[{ id: "other", name: "Other profile", createdAt: "", updatedAt: "" }]}
          updates={[{ id: mod.id, updatedAt: 123, updateAvailable: true, error: null }]}
        />,
      ),
    );
    expect(line("long-mod")).toBe("Update available");
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[aria-label^="Add A long"]')?.click(),
    );
    expect(onCopy).not.toHaveBeenCalled();
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[aria-label="Add to Other profile"]')?.click(),
    );
    expect(onCopy).toHaveBeenCalledWith(mod.id, "other");
    expect(box.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[aria-label="Add to Other profile"]')?.click(),
    );
    expect(box.querySelector('[role="dialog"]')).toBeNull();
  });

  it("uses one accessible import choice for archive, VPK, and folder paths", async () => {
    const onImportArchive = vi.fn();
    const onImportFolder = vi.fn();
    await act(async () =>
      root.render(
        <ModImport
          locked={false}
          onImportArchive={onImportArchive}
          onImportFolder={onImportFolder}
        />,
      ),
    );

    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-import"]')?.click(),
    );
    const modal = box.querySelector('[data-testid="mods-import-modal"]');
    expect(modal?.getAttribute("role")).toBe("dialog");
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(modal?.textContent).toContain("Choose extracted folder");
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-import-archive"]')?.click(),
    );
    expect(onImportArchive).toHaveBeenCalledTimes(1);

    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-import"]')?.click(),
    );
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-import-folder"]')?.click(),
    );
    expect(onImportFolder).toHaveBeenCalledTimes(1);
  });

  it("keeps full names in the row and gives remove a mod-specific name", async () => {
    await act(async () =>
      root.render(<ModList mods={[mod]} locked={false} running={false} onRemove={vi.fn()} />),
    );
    expect(box.textContent).toContain(mod.name);
    expect(
      box.querySelector(
        '[aria-label="Remove A long installed mod name that must remain available to every user"]',
      ),
    ).not.toBeNull();
  });

  it("reviews even a small local pack and focuses Cancel before any destructive action", async () => {
    const onRemove = vi.fn();
    await act(async () =>
      root.render(<ModList mods={[mod]} locked={false} running={false} onRemove={onRemove} />),
    );
    const opener = box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-long-mod"]');
    opener?.focus();
    await act(async () => opener?.click());
    const cancel = box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-confirm-no"]');
    expect(document.activeElement).toBe(cancel);
    expect(onRemove).not.toHaveBeenCalled();
    expect(box.querySelector('[data-testid="mods-remove-confirm"]')?.textContent).toContain(
      "Keep the original file",
    );
    await act(async () => cancel?.click());
    expect(onRemove).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
    await act(async () => opener?.click());
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-confirm-yes"]')?.click(),
    );
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(mod.id);
  });

  it("warns that a pack execs did not install may be the only copy", async () => {
    await act(async () =>
      root.render(
        <ModList
          mods={[{ ...mod, source: { kind: "external" } }]}
          locked={false}
          running={false}
          onRemove={vi.fn()}
        />,
      ),
    );
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-long-mod"]')?.click(),
    );
    const dialog = box.querySelector('[data-testid="mods-remove-confirm"]')?.textContent;
    expect(dialog).toContain("This may be your only copy.");
    expect(dialog).not.toContain("Keep the original file");
  });

  it("refuses removal when a refreshed status selects the pack for Casual", async () => {
    const onRemove = vi.fn();
    const onManageParticles = vi.fn();
    const render = (selectedParticleMods: string[]) =>
      root.render(
        <ModList
          mods={[mod]}
          locked={false}
          running={false}
          selectedParticleMods={selectedParticleMods}
          onManageParticles={onManageParticles}
          onRemove={onRemove}
        />,
      );
    await act(async () => render([]));
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-long-mod"]')?.click(),
    );
    await act(async () => render([mod.id]));
    const confirm = box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-confirm-yes"]');
    expect(confirm?.disabled).toBe(true);
    await act(async () => confirm?.click());
    expect(onRemove).not.toHaveBeenCalled();
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-confirm-no"]')?.click(),
    );
    expect(
      box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-long-mod"]')?.disabled,
    ).toBe(true);
    await open("long-mod");
    const manage = [...box.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Change selection",
    );
    await act(async () => manage?.click());
    expect(onManageParticles).toHaveBeenCalledOnce();
  });

  it("releases an open removal dialog when the retained Installed task becomes hidden", async () => {
    const onRemove = vi.fn();
    const render = (active: boolean) =>
      root.render(
        <ModList active={active} mods={[mod]} locked={false} running={false} onRemove={onRemove} />,
      );
    await act(async () => render(true));
    await act(async () =>
      box.querySelector<HTMLButtonElement>('[data-testid="mods-remove-long-mod"]')?.click(),
    );
    expect(box.querySelector('[role="alertdialog"]')).not.toBeNull();
    await act(async () => render(false));
    expect(box.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => render(true));
    expect(box.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("says one thing per pack, a problem before an update, and the rest when it is opened", async () => {
    const mods = packs(3);
    await act(async () =>
      root.render(
        <ModList
          mods={mods}
          locked={false}
          running={false}
          onRemove={vi.fn()}
          onCopy={vi.fn()}
          casualState="unchecked"
          casualNotes={{
            "pack-0": { problem: "Sounds don't load on Casual", note: "Its custom sounds." },
            "pack-1": { problem: null, note: null },
          }}
          updates={mods.map(({ id }) => ({
            id,
            updatedAt: 1,
            updateAvailable: id !== "pack-2",
            error: null,
          }))}
        />,
      ),
    );
    expect(line("pack-0")).toBe("Sounds don't load on Casual");
    expect(line("pack-1")).toBe("Update available");
    expect(line("pack-2")).toContain("KB");
    expect(box.textContent?.match(/Casual check unavailable\./g)).toHaveLength(1);

    const row = box.querySelector<HTMLButtonElement>('[data-testid="mods-row-pack-0"] .panel-row');
    expect(row?.title).toContain("Its custom sounds.");
    expect(row?.getAttribute("aria-expanded")).toBe("false");
    await open("pack-0");
    expect(row?.getAttribute("aria-expanded")).toBe("true");
    const opened = box.querySelector(`[id="${row?.getAttribute("aria-controls")}"]`);
    expect(opened?.textContent).toContain("Its custom sounds.");
    expect(opened?.textContent).toContain("Update available on GameBanana");
    expect([...(opened?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
      "Add to another profile…",
      "Remove…",
    ]);
    // The actions are there once, in the opened part.
    expect(box.querySelectorAll('[data-testid="mods-remove-pack-0"]')).toHaveLength(1);
  });

  it("offers only removal for a damaged pack", async () => {
    await act(async () =>
      root.render(
        <ModList
          mods={[mod]}
          locked={false}
          running={false}
          onRemove={vi.fn()}
          onSetEnabled={vi.fn()}
          onCopy={vi.fn()}
          casualNotes={{ [mod.id]: { unusable: true, problem: "Damaged", note: "Remove it." } }}
        />,
      ),
    );
    expect(line(mod.id)).toBe("Damaged");
    const button = (name: string) =>
      box.querySelector<HTMLButtonElement>(`[aria-label^="${name}"]`);
    expect(box.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    expect(button("Add ")).toBeNull();
    expect(button("Remove")?.disabled).toBe(false);
  });

  it("can be searched and sorted from twelve packs on", async () => {
    const render = (mods: ModRecord[], focus?: { pack: string; key: number }) =>
      root.render(
        <ModList mods={mods} locked={false} running={false} onRemove={vi.fn()} focus={focus} />,
      );
    const names = () => [...box.querySelectorAll(".pack b")].map((name) => name.textContent);
    await act(async () => render(packs(11)));
    expect(box.querySelector('input[type="search"]')).toBeNull();
    const twelve = packs(12);
    await act(async () => render(twelve));
    expect(names()).toEqual(twelve.map(({ name }) => name).reverse());

    const sort = (label: string) =>
      act(async () =>
        [...box.querySelectorAll("button")].find((b) => b.textContent === label)?.click(),
      );
    await sort("A to Z");
    expect(names()).toEqual(twelve.map(({ name }) => name).sort());
    await sort("Size");
    expect(names()[0]).toBe([...twelve].sort((a, b) => b.bytes - a.bytes)[0].name);

    const search = async (text: string) => {
      const field = box.querySelector<HTMLInputElement>('input[type="search"]');
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          field,
          text,
        );
        field?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await search("PACK-3.vpk");
    expect(names()).toEqual([twelve[3].name]);
    await search("nothing");
    expect(box.textContent).toContain("Nothing found for");
    await act(async () => render(twelve, { pack: "pack-7.vpk", key: 1 }));
    expect(names()).toHaveLength(12);
  });

  it("uses pictures the app already has, and a stand-in beside them", async () => {
    const listed: ModRecord = {
      ...mod,
      id: "gb-5",
      source: { kind: "gamebanana", id: 5, url: "https://gamebanana.com/mods/5" },
    };
    const sound: ModRecord = {
      ...mod,
      id: "gb-sound-5",
      source: { kind: "gamebanana", id: 5, url: "https://gamebanana.com/sounds/5" },
    };
    await act(async () =>
      root.render(
        <ModList mods={[mod, listed, sound]} locked={false} running={false} onRemove={vi.fn()} />,
      ),
    );
    expect(box.querySelector(".panel-row-picture")).toBeNull();
    await act(async () => keepListedPicture({ section: "mod", id: 5, thumb: "listed.jpg" }));
    const pictures = () =>
      [...box.querySelectorAll(".panel-row-picture")].map(
        (picture) => picture.querySelector("img")?.getAttribute("src") ?? null,
      );
    expect(pictures()).toEqual([null, "listed.jpg", null]);
    await act(async () => keepDrawnPicture("gb-5", "drawn.png"));
    expect(pictures()).toEqual([null, "drawn.png", null]);
  });
});
