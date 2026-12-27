// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Modal } from "../../components/ui/Modal";
import { Panel, PanelCard } from "./Panel";

let box: HTMLDivElement;
let root: Root;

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

function Home({ panel, asking }: { panel: boolean; asking: boolean }) {
  return (
    <>
      {panel ? (
        <Panel title="Graphics" back="Close" onBack={() => {}}>
          <p>Quality</p>
        </Panel>
      ) : null}
      <Modal open={asking} title="Welcome" onClose={() => {}}>
        <button type="button">Next</button>
      </Modal>
    </>
  );
}
const show = (panel: boolean, asking: boolean) =>
  act(async () => root.render(<Home panel={panel} asking={asking} />));

it("takes the keyboard when it opens, but not from a dialog", async () => {
  await show(true, false);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
  await show(false, true);
  await show(true, true);
  expect(document.activeElement?.textContent).toBe("Next");
});

it("gives a card its whole name, however long", async () => {
  const name = "Nems Battle Hardened Soldier Rocket Launcher";
  await act(async () =>
    root.render(<PanelCard name={name} image={null} open={false} onOpen={() => {}} />),
  );
  expect(box.querySelector("button")?.title).toBe(name);
});
