// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeadlockProfileDetail } from "../../lib/bridge";
import { createPreviewApi } from "../../lib/preview-bridge";
import { type FoundSetting, FoundSettingContext } from "../../scene/panel/found";
import { DeadlockFilesPane } from "./DeadlockFilesPane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;
let detail: DeadlockProfileDetail;
const save = vi.fn<(path: string, text: string) => Promise<boolean>>();
const dirty = vi.fn();
const repair = vi.fn(async () => {});

beforeEach(async () => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  save.mockReset().mockResolvedValue(true);
  dirty.mockReset();
  const read = await createPreviewApi("deadlock-files").getDeadlockProfileDetail();
  if (!read) throw new Error("no profile in the preview");
  detail = read;
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

const show = (running = false, found: FoundSetting | null = null) =>
  act(async () =>
    root.render(
      <FoundSettingContext.Provider value={{ found, onShown: () => {} }}>
        <DeadlockFilesPane
          detail={detail}
          active
          running={running}
          busy={false}
          onSaveFile={save}
          onDeleteFile={vi.fn(async () => true)}
          onDirtyChange={dirty}
          onRepairGameinfo={repair}
          onResetGameinfo={vi.fn(async () => {})}
        />
      </FoundSettingContext.Provider>,
    ),
  );
const at = <T extends HTMLElement>(id: string) => box.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string) => act(async () => at(id)?.click());
const write = (insert: string) =>
  act(async () => {
    const element = box.querySelector<HTMLElement>(".cm-editor");
    const view = element && EditorView.findFromDOM(element);
    if (!view) throw new Error("no editor");
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
  });
const row = () => at("deadlock-file-autoexec.cfg");
const saveButton = () => at<HTMLButtonElement>("deadlock-file-save");

describe("DeadlockFilesPane", () => {
  it("marks an unsaved file in words, and saves or discards it", async () => {
    await show();
    expect(row()?.getAttribute("aria-current")).toBe("true");
    expect(saveButton()?.disabled).toBe(true);

    await write("fps_max 240\n");
    expect(row()?.textContent).toContain("Unsaved");
    expect(dirty).toHaveBeenLastCalledWith(true);
    await click("deadlock-file-save");
    expect(save).toHaveBeenCalledWith("autoexec.cfg", "fps_max 240\n");

    await write("fps_max 60\n");
    await act(async () =>
      box.querySelector<HTMLButtonElement>('button[aria-label="Discard file"]')?.click(),
    );
    expect(row()?.textContent).not.toContain("Unsaved");
    expect(dirty).toHaveBeenLastCalledWith(false);
  });

  it("goes on taking text while Deadlock runs, and saves none of it", async () => {
    await show(true);
    await write("fps_max 240\n");
    expect(row()?.textContent).toContain("Unsaved");
    expect(saveButton()?.disabled).toBe(true);
    expect(box.textContent).toContain("Deadlock running · Save locked");
    await show();
    expect(saveButton()?.disabled).toBe(false);
  });

  it("checks gameinfo.gi as Deadlock reads it, and saves it with the button", async () => {
    await show();
    await click("deadlock-file-gameinfo.gi");
    expect(at("deadlock-file-delete")).toBeNull();
    const text = detail.cfgFiles.find(({ path }) => path === "gameinfo.gi")?.text ?? "";

    await write(text.replace("ConVars\n\t{", "ConVars\n\t{\n\t\tr_example"));
    expect(saveButton()?.disabled).toBe(true);
    await click("deadlock-files-problems-toggle");
    expect(at("deadlock-files-findings")?.textContent).toContain("r_example has no value.");

    const edited = text.replace("ConVars\n\t{", "ConVars\n\t{\n\t\tr_example 0");
    await write(edited);
    await click("deadlock-file-save");
    expect(save).toHaveBeenCalledWith("gameinfo.gi", edited);
  });

  it("opens gameinfo.gi when it was found in All settings", async () => {
    const file = { page: "Files", part: null, name: "gameinfo.gi" };
    await show(false, file);
    const found = at("deadlock-file-gameinfo.gi");
    expect(found?.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(found);
  });

  it("opens the next file with the arrow keys", async () => {
    await show();
    const files = [...box.querySelectorAll<HTMLElement>(".files-row")];
    const from = files.findIndex((entry) => entry.getAttribute("aria-current"));
    await act(async () =>
      files[from].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    const next = box.querySelectorAll<HTMLElement>(".files-row")[from + 1];
    expect(next.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(next);
  });
});
