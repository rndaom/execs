// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BeforeAfterPreview } from "./BeforeAfterPreview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  box = document.createElement("div");
  document.body.appendChild(box);
  root = createRoot(box);
});

afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
});

describe("BeforeAfterPreview", () => {
  it("supports keyboard slider movement and renders image and pending states", async () => {
    await act(async () =>
      root.render(
        <BeforeAfterPreview
          testId="cmp"
          beforeLabel="Cloth on"
          afterLabel="Cloth off"
          media={{
            kind: "pending",
            beforeDetail: "Before detail",
            afterDetail: "After detail",
          }}
        />,
      ),
    );

    const slider = box.querySelector<HTMLDivElement>('[data-testid="cmp-slider"]');
    expect(slider).not.toBeNull();
    expect(slider?.getAttribute("aria-valuenow")).toBe("50");

    await act(async () => {
      slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe("55");

    await act(async () => {
      slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe("0");

    await act(async () => {
      slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(slider?.getAttribute("aria-valuenow")).toBe("100");
  });

  it("renders crisp image pairs cleanly", async () => {
    await act(async () =>
      root.render(
        <BeforeAfterPreview
          testId="img-cmp"
          beforeLabel="Stock"
          afterLabel="Competitive"
          initialPosition={30}
          media={{
            kind: "image",
            beforeSrc: "/before.webp",
            afterSrc: "/after.webp",
            altBefore: "Before frame",
            altAfter: "After frame",
          }}
        />,
      ),
    );

    const imgs = box.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(box.querySelector('[data-testid="img-cmp-slider"]')?.getAttribute("aria-valuenow")).toBe(
      "30",
    );
  });

  it("renders synchronized video pairs with posters and play/pause toggle", async () => {
    await act(async () =>
      root.render(
        <BeforeAfterPreview
          testId="vid-cmp"
          beforeLabel="Cloth on"
          afterLabel="Cloth off"
          media={{
            kind: "video",
            beforeSrc: "/cloth-before.webm",
            afterSrc: "/cloth-after.webm",
            posterBefore: "/cloth-before.webp",
            posterAfter: "/cloth-after.webp",
          }}
        />,
      ),
    );

    const videos = box.querySelectorAll("video");
    expect(videos).toHaveLength(2);
    expect(videos[0]?.getAttribute("poster")).toBe("/cloth-after.webp");
    expect(videos[1]?.getAttribute("poster")).toBe("/cloth-before.webp");

    const toggle = box.querySelector<HTMLButtonElement>("button");
    expect(toggle?.textContent).toContain("Pause clips");
    await act(async () => {
      toggle?.click();
    });
    expect(toggle?.textContent).toContain("Play clips");
  });
});
