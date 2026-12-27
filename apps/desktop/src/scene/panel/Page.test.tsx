// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Page, PageColumn, PageColumns } from "./Page";
import { PanelFind, PanelGroup, PanelNotice } from "./Panel";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const render = (page: ReactNode) => act(async () => root.render(page));

describe("Page", () => {
  it("has one title that can take the focus, and its actions beside it", async () => {
    await render(
      <Page title="Binds" actions={<button type="button">Copy</button>}>
        <p>Keys</p>
      </Page>,
    );
    const title = box.querySelector<HTMLElement>("h1[data-pane-heading]");
    expect(title?.textContent).toBe("Binds");
    expect(title?.tabIndex).toBe(-1);
    expect(box.querySelector(".page-actions")?.textContent).toBe("Copy");
    expect(box.querySelector(".page-bar")).toBeNull();
  });

  it("puts tabs and search on one line, and a notice below them", async () => {
    const onTab = vi.fn();
    await render(
      <PanelNotice.Provider value={<p role="alert">Set again later</p>}>
        <Page
          title="Binds"
          tabs={[
            { id: "all", label: "All" },
            { id: "chat", label: "Chat" },
          ]}
          tab="all"
          onTab={onTab}
          find={<PanelFind placeholder="Search keys" onTerm={() => {}} />}
        >
          <p>Keys</p>
        </Page>
      </PanelNotice.Provider>,
    );
    const bar = box.querySelector(".page-bar");
    expect(bar?.querySelector('input[aria-label="Search keys"]')).not.toBeNull();
    expect(bar?.nextElementSibling?.textContent).toBe("Set again later");
    const chat = [...box.querySelectorAll("button")].find((entry) => entry.textContent === "Chat");
    await act(async () => chat?.click());
    expect(onTab).toHaveBeenCalledExactlyOnceWith("chat");
  });

  it("counts its columns, without the ones that aren't there", async () => {
    await render(
      <PageColumns>
        <PageColumn>
          <PanelGroup title="Mouse">
            <i />
          </PanelGroup>
        </PageColumn>
        {null}
        <PageColumn>
          <i />
        </PageColumn>
      </PageColumns>,
    );
    const columns = box.querySelector<HTMLElement>(".page-columns");
    expect(columns?.style.getPropertyValue("--page-count")).toBe("2");
  });
});
