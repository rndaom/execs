import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { stockDeadlockCrosshairConfig } from "../../lib/deadlock-crosshair-ui";
import { DeadlockCrosshairVisual, seenOpacity } from "./DeadlockCrosshairVisual";

const draw = (update = {}, props = {}) =>
  renderToStaticMarkup(
    <DeadlockCrosshairVisual
      config={{ ...stockDeadlockCrosshairConfig(), ...update }}
      {...props}
    />,
  );

it("puts the lines where the game has them at 1080p", () => {
  expect(draw()).toContain('data-line="right" x="7" y="-1" width="16" height="2"');
  expect(draw({ pipGapCollapse: true })).toContain('data-line="right" x="4"');
});

it("spreads only lines that aren't static, and shows a hit", () => {
  expect(draw({}, { spread: 5 })).toContain('data-line="right" x="12"');
  expect(draw({ pipGapStatic: true }, { spread: 5 })).toContain('data-line="right" x="7"');
  expect(draw()).not.toContain("deadlock-hitmarker");
  expect(draw({}, { hit: true })).toContain("deadlock-hitmarker");
});

it("keeps thin lines a pixel wide on a small screen", () => {
  expect(draw({}, { scale: 0.25 })).toContain(
    'data-line="right" x="7" y="-2" width="16" height="4"',
  );
  expect(draw({ pipWidth: 0 }, { scale: 0.25 })).not.toContain("data-line");
});

it("makes half-clear white as bright as the game does", () => {
  const over = 64 + (255 - 64) * seenOpacity("#FFFFFF", 50);
  expect(Math.abs(over - 188)).toBeLessThan(6);
  expect(seenOpacity("#000000", 70)).toBeLessThan(0.6);
  expect(seenOpacity("#FFFFFF", 100)).toBe(1);
  expect(seenOpacity("#FFFFFF", 0)).toBe(0);
});
