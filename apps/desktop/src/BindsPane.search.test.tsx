// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BindsPane } from "./BindsPane";
import { BIND_ACTIONS } from "./lib/binds-ui";

vi.mock("./hooks/useAppStatus", () => ({ useAppStatus: () => ({ running: false, busy: false }) }));

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

function rows(): string[] {
  return [...box.querySelectorAll<HTMLElement>('[data-testid^="bind-row-"]')].map(
    (row) => row.dataset.testid?.replace("bind-row-", "") ?? "",
  );
}

async function search(value: string) {
  const input = box.querySelector<HTMLInputElement>('input[type="search"]');
  if (!input) throw new Error("Missing search");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Binds search", () => {
  it("finds actions by name, hint and bound key across every category", async () => {
    await act(async () =>
      root.render(
        <BindsPane
          profileId="profile-a"
          layer="vanilla"
          effectiveBinds={{ mouse4: "voicemenu 1 1" }}
          managedText=""
          onSave={async () => undefined}
        />,
      ),
    );
    expect(rows()).toContain("forward");
    expect(rows()).toContain("spy");
    expect(rows()).not.toContain("loadout3");

    await search("spy");
    expect(rows().sort()).toEqual(
      [
        "lastdisguise",
        "spy",
        ...BIND_ACTIONS.filter((action) => action.id.startsWith("disguise")).map(
          (action) => action.id,
        ),
      ].sort(),
    );
    await search("mouse 4");
    expect(rows()).toEqual(["spy"]);
    expect(box.querySelector('[data-testid="bind-cap-spy-mouse4"]')?.textContent).toBe("Mouse 4");
    await search("no such action");
    expect(rows()).toEqual([]);
    expect(box.querySelector('[data-testid="bind-search-empty"]')?.textContent).toContain(
      "Nothing found for",
    );

    const menus = [...box.querySelectorAll<HTMLButtonElement>(".panel-tabs button")].find(
      (tab) => tab.textContent === "Menus",
    );
    await act(async () => menus?.click());
    expect(box.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe("");
    expect(rows()).toContain("showscores");
    expect(rows()).not.toContain("forward");
  });

  it("keeps a row that lost its key until the page is left", async () => {
    const show = (binds: Record<string, string>, profileId = "a") =>
      act(async () =>
        root.render(
          <BindsPane
            profileId={profileId}
            layer="vanilla"
            effectiveBinds={binds}
            managedText=""
            onSave={async () => undefined}
          />,
        ),
      );
    await show({ f9: "load_itempreset 3" });
    expect(rows()).toContain("loadout3");
    await show({});
    expect(rows()).toContain("loadout3");
    await show({}, "b");
    expect(rows()).not.toContain("loadout3");
  });
});
