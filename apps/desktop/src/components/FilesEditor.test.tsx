// @vitest-environment jsdom

import { acceptCompletion, completionStatus, startCompletion } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { searchPanelOpen } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorLanguageKind, FilesEditor, type FilesEditorProps } from "./FilesEditor";

let root: Root;
let box: HTMLDivElement;
let props: FilesEditorProps;
beforeEach(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  props = {
    profileId: crypto.randomUUID(),
    path: "cfg/autoexec.cfg",
    value: "echo hi",
    readOnly: false,
    active: true,
    onChange: vi.fn(),
    onSave: vi.fn(),
  };
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});
function render() {
  act(() => root.render(<FilesEditor {...props} />));
}
function editor() {
  const element = box.querySelector<HTMLElement>(".cm-editor");
  if (!element) throw new Error("Missing editor");
  return EditorView.findFromDOM(element) as EditorView;
}

async function finishEditorMeasure(view: EditorView) {
  await act(
    () =>
      new Promise<void>((resolve) => {
        view.requestMeasure({ read: () => null, write: () => resolve() });
      }),
  );
}

function tabIntoEditorWithBrowserReset(view: EditorView, reverse = false) {
  const after = document.createElement("button");
  after.textContent = "After editor";
  if (reverse) box.append(after);
  const previous = reverse
    ? after
    : box.querySelector<HTMLButtonElement>('[aria-label="Wrap lines"]');
  if (!previous) throw new Error("Missing editor focus neighbor");
  previous.focus();
  const tab = new KeyboardEvent("keydown", {
    key: "Tab",
    keyCode: 9,
    shiftKey: reverse,
    bubbles: true,
    cancelable: true,
  });
  previous.dispatchEvent(tab);
  expect(tab.defaultPrevented).toBe(false);
  // jsdom has no default Tab navigation or native layout. Reproduce the
  // observed WebKit entry: focus and selection survive, then both axes reset.
  view.contentDOM.focus();
  view.scrollDOM.scrollTop = 0;
  view.scrollDOM.scrollLeft = 0;
  view.scrollDOM.dispatchEvent(new Event("scroll"));
  after.remove();
}

describe("Files editor model isolation", () => {
  it("preserves CRLF bytes, scopes Save, and leaves ordinary Tab to focus navigation", () => {
    props = { ...props, value: "echo hi\r\necho bye\r\n" };
    render();
    act(() => editor().dispatch({ changes: { from: 0, insert: "// title\r\n" } }));
    expect(props.onChange).toHaveBeenLastCalledWith("// title\r\necho hi\r\necho bye\r\n");
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    editor().contentDOM.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    editor().contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(props.onSave).toHaveBeenCalledOnce();
  });
  it("honors disabled Save and toggles line wrapping from the keyboard", () => {
    props = { ...props, canSave: false };
    render();
    const view = editor();
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(props.onSave).not.toHaveBeenCalled();

    const wrap = box.querySelector('[aria-label="Wrap lines"]');
    expect(wrap?.getAttribute("aria-pressed")).toBe("false");
    act(() => {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", altKey: true, bubbles: true, cancelable: true }),
      );
    });
    expect(wrap?.getAttribute("aria-pressed")).toBe("true");
  });
  it("opens Save as and New cfg from editor shortcuts", () => {
    const onSaveAs = vi.fn();
    const onNewCfg = vi.fn();
    props = { ...props, onSaveAs, onNewCfg };
    render();
    const view = editor();
    const saveAsEvent = new KeyboardEvent("keydown", {
      key: "S",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    view.contentDOM.dispatchEvent(saveAsEvent);
    expect(saveAsEvent.defaultPrevented).toBe(true);
    expect(onSaveAs).toHaveBeenCalledOnce();
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "n", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(onNewCfg).toHaveBeenCalledOnce();
  });
  it("replaces only the command token as a single undoable completion", async () => {
    props = {
      ...props,
      value: "cl_inZZ 0",
      catalog: { commands: [{ label: "cl_interp", type: "variable" }], keys: [], arguments: {} },
    };
    render();
    act(() => {
      editor().focus();
      editor().dispatch({ selection: { anchor: 5 } });
      startCompletion(editor());
    });
    await act(async () => {
      await vi.waitFor(() => expect(completionStatus(editor().state)).toBe("active"));
    });
    await act(async () => {
      await vi.waitFor(() => expect(acceptCompletion(editor())).toBe(true));
    });
    expect(editor().state.doc.toString()).toBe("cl_interp 0");
    act(() => {
      undo(editor());
    });
    expect(editor().state.doc.toString()).toBe("cl_inZZ 0");
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it("keeps undo and selection per path across unmount and does not leak callbacks", () => {
    render();
    act(() =>
      editor().dispatch({ changes: { from: 7, insert: " there" }, selection: { anchor: 13 } }),
    );
    expect(props.onChange).toHaveBeenLastCalledWith("echo hi there");
    props = { ...props, value: "echo hi there" };
    render();
    props = { ...props, path: "cfg/other.cfg", value: "other" };
    render();
    expect(editor().state.doc.toString()).toBe("other");
    props = { ...props, path: "cfg/autoexec.cfg", value: "echo hi there" };
    render();
    expect(editor().state.selection.main.head).toBe(13);
    act(() => {
      undo(editor());
    });
    expect(editor().state.doc.toString()).toBe("echo hi");
    expect(props.onChange).toHaveBeenLastCalledWith("echo hi");
  });
  it("keeps the saved selection when a file is reopened without a position", () => {
    props = { ...props, target: { id: 1 } };
    render();
    act(() => editor().dispatch({ selection: { anchor: 2, head: 6 } }));
    props = { ...props, path: "cfg/other.cfg", value: "other", target: { id: 2 } };
    render();
    props = { ...props, path: "cfg/autoexec.cfg", value: "echo hi", target: { id: 3 } };
    render();
    expect(editor().state.selection.main.anchor).toBe(2);
    expect(editor().state.selection.main.head).toBe(6);
    expect(editor().hasFocus).toBe(true);
  });
  it("restores document scroll before hiding can erase layout, together with draft history and selection", () => {
    const renderPane = () =>
      act(() =>
        root.render(
          <div hidden={!props.active}>
            <FilesEditor {...props} />
          </div>,
        ),
      );
    renderPane();
    const first = editor();
    act(() =>
      first.dispatch({
        changes: { from: 7, insert: " there" },
        selection: { anchor: 13, head: 8 },
      }),
    );
    props = { ...props, value: "echo hi there" };
    renderPane();
    // Browsers report zero after display:none or removal. jsdom has no layout,
    // so model that browser behavior while keeping visible scroll observable.
    const emulateBrowserLayout = (view: EditorView) => {
      for (const [axis, value] of [
        ["scrollTop", 380],
        ["scrollLeft", 48],
      ] as const) {
        Object.defineProperty(view.scrollDOM, axis, {
          configurable: true,
          get: () => (view.dom.isConnected && !view.dom.closest("[hidden]") ? value : 0),
        });
      }
    };
    emulateBrowserLayout(first);
    props = { ...props, active: false };
    renderPane();
    expect(box.querySelector(".cm-editor")).toBeNull();
    props = { ...props, active: true };
    renderPane();
    expect(editor().scrollDOM.scrollTop).toBe(380);
    expect(editor().scrollDOM.scrollLeft).toBe(48);
    expect(editor().state.doc.toString()).toBe("echo hi there");
    expect(editor().state.selection.main.anchor).toBe(13);
    expect(editor().state.selection.main.head).toBe(8);

    props = { ...props, path: "cfg/other.cfg", value: "other" };
    renderPane();
    expect(editor().scrollDOM.scrollTop).toBe(0);
    props = { ...props, path: "cfg/autoexec.cfg", value: "echo hi there" };
    renderPane();
    expect(editor().scrollDOM.scrollTop).toBe(380);
    expect(editor().scrollDOM.scrollLeft).toBe(48);
    emulateBrowserLayout(editor());
    act(() => root.render(null));
    renderPane();
    expect(editor().scrollDOM.scrollTop).toBe(380);
    expect(editor().scrollDOM.scrollLeft).toBe(48);
    expect(editor().state.selection.main.anchor).toBe(13);
    expect(editor().state.selection.main.head).toBe(8);
    act(() => {
      undo(editor());
    });
    expect(editor().state.doc.toString()).toBe("echo hi");
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "retains a restored viewport when %s reverse Tab enters the editor after a browser focus reset",
    async (reverse) => {
      const original = Array.from({ length: 100 }, (_, index) => `echo line ${index + 1}`).join(
        "\n",
      );
      props = { ...props, value: original };
      render();
      const first = editor();
      const line = first.state.doc.line(80);
      act(() =>
        first.dispatch({
          changes: { from: original.length, insert: "\n// retained draft" },
          selection: { anchor: line.to, head: line.from },
        }),
      );
      const draft = first.state.doc.toString();
      const selection = first.state.selection;
      props = { ...props, value: draft };
      render();
      first.scrollDOM.scrollTop = 1210;
      first.scrollDOM.scrollLeft = 2234;
      props = { ...props, active: false };
      render();
      props = { ...props, active: true };
      render();
      const restored = editor();
      await finishEditorMeasure(restored);
      expect(restored.scrollDOM.scrollTop).toBe(1210);
      expect(restored.scrollDOM.scrollLeft).toBe(2234);
      act(() => tabIntoEditorWithBrowserReset(restored, reverse));
      await finishEditorMeasure(restored);
      expect(document.activeElement).toBe(restored.contentDOM);
      expect(restored.scrollDOM.scrollTop).toBe(1210);
      expect(restored.scrollDOM.scrollLeft).toBe(2234);
      expect(restored.state.doc.toString()).toBe(draft);
      expect(restored.state.selection.eq(selection)).toBe(true);
      act(() => {
        expect(undo(restored)).toBe(true);
      });
      expect(restored.state.doc.toString()).toBe(original);
      expect(props.onSave).not.toHaveBeenCalled();
    },
  );
  it.each(["pointer", "wheel", "key"])(
    "does not restore over %s input before the queued focus measurement",
    async (input) => {
      render();
      const view = editor();
      await finishEditorMeasure(view);
      view.scrollDOM.scrollTop = 380;
      view.scrollDOM.scrollLeft = 48;
      act(() => {
        tabIntoEditorWithBrowserReset(view);
        if (input === "pointer")
          view.contentDOM.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        else if (input === "wheel")
          view.scrollDOM.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
        else
          view.contentDOM.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Shift", bubbles: true }),
          );
        view.scrollDOM.scrollTop = 47;
        view.scrollDOM.scrollLeft = 9;
      });
      await finishEditorMeasure(view);
      expect(view.scrollDOM.scrollTop).toBe(47);
      expect(view.scrollDOM.scrollLeft).toBe(9);
      expect(view.state.doc.toString()).toBe("echo hi");
      expect(props.onSave).not.toHaveBeenCalled();
    },
  );
  it("preserves a read-only viewport on keyboard entry without allowing edits", async () => {
    props = { ...props, readOnly: true };
    render();
    const view = editor();
    await finishEditorMeasure(view);
    view.scrollDOM.scrollTop = 380;
    view.scrollDOM.scrollLeft = 48;
    act(() => tabIntoEditorWithBrowserReset(view));
    await finishEditorMeasure(view);
    expect(view.scrollDOM.scrollTop).toBe(380);
    expect(view.scrollDOM.scrollLeft).toBe(48);
    expect(document.activeElement).toBe(view.contentDOM);
    act(() => view.dispatch({ changes: { from: 0, insert: "blocked" } }));
    expect(view.state.doc.toString()).toBe("echo hi");
    expect(props.onChange).not.toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
  });
  it.each(["document", "profile"])(
    "cancels queued focus restoration before changing %s",
    async (identity) => {
      render();
      const previous = editor();
      await finishEditorMeasure(previous);
      previous.scrollDOM.scrollTop = 380;
      previous.scrollDOM.scrollLeft = 48;
      act(() => tabIntoEditorWithBrowserReset(previous));
      props = {
        ...props,
        ...(identity === "document"
          ? { path: "cfg/other.cfg" }
          : { profileId: crypto.randomUUID() }),
        value: "other document",
      };
      render();
      const next = editor();
      await finishEditorMeasure(next);
      expect(previous.dom.isConnected).toBe(false);
      expect(previous.scrollDOM.scrollTop).toBe(0);
      expect(previous.scrollDOM.scrollLeft).toBe(0);
      expect(next.scrollDOM.scrollTop).toBe(0);
      expect(next.scrollDOM.scrollLeft).toBe(0);
      expect(next.state.doc.toString()).toBe("other document");
      expect(next.state.selection.main.head).toBe(0);
      expect(undo(next)).toBe(false);
      expect(props.onChange).not.toHaveBeenCalled();
      expect(props.onSave).not.toHaveBeenCalled();
    },
  );
  it("blocks programmatic edits in read-only files and destroys hidden views", () => {
    props = { ...props, readOnly: true };
    render();
    act(() => editor().dispatch({ changes: { from: 0, insert: "bad" } }));
    expect(editor().state.doc.toString()).toBe("echo hi");
    expect(props.onChange).not.toHaveBeenCalled();
    props = { ...props, active: false };
    render();
    expect(box.querySelector(".cm-editor")).toBeNull();
  });
  it("keeps provided content keyboard-focusable without permitting edits or Save", () => {
    props = { ...props, readOnly: true, target: { id: 1, focusOnly: true } };
    render();
    const view = editor();
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.contentDOM.getAttribute("tabindex")).toBe("0");
    expect(box.textContent).toContain("Read-only · Ctrl+Shift+S Save as · Ctrl+F Find");
    expect(box.textContent).not.toContain("Ctrl+S saves");
    act(() => view.dispatch({ changes: { from: 0, insert: "bad" } }));
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(view.state.doc.toString()).toBe("echo hi");
    expect(props.onChange).not.toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
  });
  it("external discard removes obsolete undo history and applies insertion as one edit", () => {
    render();
    props = { ...props, insertion: { id: 1, text: "hello" } };
    render();
    expect(editor().state.doc.toString()).toBe("helloecho hi");
    props = { ...props, value: "discarded", insertion: undefined };
    render();
    expect(editor().state.doc.toString()).toBe("discarded");
    expect(undo(editor())).toBe(false);
  });
  it("resets Undo and Find after an external discard", () => {
    render();
    const button = (label: string) => {
      const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
        item.textContent?.startsWith(label),
      );
      if (!found) throw new Error(`Missing ${label}`);
      return found;
    };
    act(() => editor().dispatch({ changes: { from: 0, insert: "draft " } }));
    props = { ...props, value: "draft echo hi" };
    render();
    act(() => button("Find").click());
    act(() => {
      editor().contentDOM.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 24,
          clientY: 24,
        }),
      );
    });
    expect(button("Undo").disabled).toBe(false);
    expect(button("Find").getAttribute("aria-pressed")).toBe("true");
    props = { ...props, value: "echo hi" };
    render();
    expect(button("Undo").disabled).toBe(true);
    expect(button("Find").getAttribute("aria-pressed")).toBe("false");
  });
  it("toggles Find from the same button and exposes editor actions on right-click", () => {
    render();
    const find = [...box.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Find",
    );
    expect(find).toBeDefined();
    act(() => find?.click());
    expect(searchPanelOpen(editor().state)).toBe(true);
    expect(find?.getAttribute("aria-pressed")).toBe("true");
    expect(box.querySelector(".cm-panel.cm-search")).not.toBeNull();
    const search = box.querySelector<HTMLInputElement>('.cm-panel.cm-search [name="search"]');
    if (!search) throw new Error("Missing search input");
    act(() => {
      search.value = "echo";
      search.dispatchEvent(new KeyboardEvent("keyup", { key: "o", bubbles: true }));
      box.querySelector<HTMLButtonElement>('.cm-panel.cm-search [name="next"]')?.click();
    });
    const match = box.querySelector<HTMLElement>(".cm-searchMatch");
    const currentMatch = box.querySelector<HTMLElement>(".cm-searchMatch-selected");
    expect(match).not.toBeNull();
    expect(currentMatch).not.toBeNull();
    expect(getComputedStyle(match as HTMLElement).borderRadius).toBe("4px");
    expect(getComputedStyle(currentMatch as HTMLElement).boxShadow).toContain("inset");
    act(() => find?.click());
    expect(searchPanelOpen(editor().state)).toBe(false);
    expect(find?.getAttribute("aria-pressed")).toBe("false");

    act(() => find?.click());
    act(() => box.querySelector<HTMLButtonElement>('.cm-panel.cm-search [name="close"]')?.click());
    expect(searchPanelOpen(editor().state)).toBe(false);
    expect(find?.getAttribute("aria-pressed")).toBe("false");

    act(() => {
      editor().contentDOM.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 24,
          clientY: 24,
        }),
      );
    });
    const menu = document.querySelector('[role="menu"][aria-label="Editor actions"]');
    expect(menu?.textContent).toContain("Find and replace");
    expect(menu?.textContent).toContain("Wrap lines");
    expect(menu?.textContent).toContain("Save");
    const wrap = menu?.querySelector<HTMLButtonElement>('[role="menuitemcheckbox"]');
    act(() => wrap?.click());
    expect(box.querySelector('[aria-label="Wrap lines"]')?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(document.querySelector('[role="menu"][aria-label="Editor actions"]')).toBeNull();

    act(() => {
      editor().contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.querySelector('[role="menu"][aria-label="Editor actions"]')).not.toBeNull();
  });
});

describe("Files editor syntax highlighting", () => {
  it("selects KeyValues vs cfg mode by file extension", () => {
    expect(editorLanguageKind("user_convars_0_slot0.vcfg")).toBe("keyvalues");
    expect(editorLanguageKind("video.TXT")).toBe("keyvalues");
    expect(editorLanguageKind("gameinfo.gi")).toBe("keyvalues");
    expect(editorLanguageKind("scripts/items_game.vdf")).toBe("keyvalues");
    expect(editorLanguageKind("cfg/autoexec.cfg")).toBe("cfg");
  });

  it("highlights KeyValues sections, keys, booleans, numbers, strings, conditionals, and comments distinctly", async () => {
    props = {
      ...props,
      path: "user_convars_0_slot0.vcfg",
      readOnly: true,
      value: [
        "// Valve settings",
        '"config"',
        "{",
        '  "convars"',
        "  {",
        '    "citadel_21x9_clamp_hud"  "true"',
        '    "citadel_camera_hero_fov"  "90"',
        '    "MOUSE1"  "+attack" [$WIN32]',
        '    "escaped"  "say \\"hi\\""',
        '    "empty"  ""',
        "  }",
        "}",
      ].join("\n"),
    };
    render();
    await finishEditorMeasure(editor());

    const tokenClassFor = (text: string): string => {
      const spans = [...box.querySelectorAll<HTMLElement>(".cm-line span")];
      const match = spans.find((span) => span.textContent === text);
      if (!match) {
        throw new Error(`Missing token span for ${JSON.stringify(text)}`);
      }
      return match.className;
    };

    const commentClass = tokenClassFor("// Valve settings");
    const sectionClass = tokenClassFor("convars");
    const keyClass = tokenClassFor("citadel_camera_hero_fov");
    const boolClass = tokenClassFor("true");
    const numberClass = tokenClassFor("90");
    const stringClass = tokenClassFor("+attack");
    const escapedClass = tokenClassFor('say \\"hi\\"');
    const conditionalClass = tokenClassFor("[$WIN32]");

    expect(commentClass).not.toBe("");
    expect(sectionClass).not.toBe("");
    expect(keyClass).not.toBe("");
    expect(boolClass).not.toBe("");
    expect(numberClass).not.toBe("");
    expect(stringClass).not.toBe("");
    expect(escapedClass).toBe(stringClass);
    expect(conditionalClass).not.toBe("");

    // Keys and KeyValues values must not all collapse into the same green string class.
    expect(keyClass).not.toBe(stringClass);
    expect(sectionClass).not.toBe(keyClass);
    expect(boolClass).not.toBe(stringClass);
    expect(numberClass).not.toBe(stringClass);
    expect(commentClass).not.toBe(stringClass);
    expect(new Set([sectionClass, keyClass, boolClass, numberClass, stringClass]).size).toBe(5);
    expect(box.textContent).toContain('"empty"  ""');

    // Switching back to a .cfg file restores .cfg highlighting.
    props = { ...props, path: "cfg/autoexec.cfg", readOnly: false, value: 'echo "hello"' };
    render();
    await finishEditorMeasure(editor());
    const cfgKeywordClass = tokenClassFor("echo");
    const cfgStringClass = tokenClassFor('"hello"');
    expect(cfgKeywordClass).not.toBe(cfgStringClass);
  });
});
