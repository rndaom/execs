import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { DeadlockHpBarConfig } from "../../lib/bridge";
import { DEADLOCK_HPBAR_PRESETS, stockHpBarConfig } from "../../lib/deadlock-hpbars-ui";
import { HpBarVisual } from "./HpBarVisual";

const draw = (update: Partial<DeadlockHpBarConfig> = {}, props = {}) =>
  renderToStaticMarkup(
    <HpBarVisual
      config={{ ...stockHpBarConfig(), ...update }}
      team="enemy"
      hp={1976}
      maxHp={2000}
      {...props}
    />,
  );

it("has the size of the game's own bar, and the pack's percentages of it", () => {
  expect(draw()).toContain("--w:79;--h:18");
  expect(draw({ enabled: true, widthPct: 120, heightPct: 150 })).toContain("--w:95;--h:27");
});

it("shows the number after a hit, always or never", () => {
  expect(draw()).not.toContain("1976");
  expect(draw({}, { recentlyHit: true })).toContain("1976");
  expect(draw({ hpValueMode: "always" })).toContain("1976");
  expect(draw({ hpValueMode: "hidden" }, { recentlyHit: true })).not.toContain("1976");
});

it("shows an ally's number only when that is on", () => {
  const ally = { team: "ally", recentlyHit: true };
  expect(draw({}, ally)).not.toContain("1976");
  expect(draw({ showAllyHpValue: true }, ally)).toContain("1976");
});

it("ends the number inside the bar, where the game's own margins put it", () => {
  const inset = (config: Partial<DeadlockHpBarConfig>, team = "enemy") =>
    /right:calc\(var\(--u\) \* ([-\d.]+)\)/.exec(
      draw({ ...config, hpValueMode: "always", showAllyHpValue: true }, { team }),
    )?.[1];
  expect(DEADLOCK_HPBAR_PRESETS.map(({ id, config }) => [id, inset(config)])).toEqual([
    ["stock", "10"],
    ["flat-clean", "7.5"],
    ["jcstani", "2"],
    ["high-contrast", "7.5"],
    ["minimal", "7.5"],
    ["colorblind-safe", "7.5"],
  ]);
  expect(inset({}, "ally")).toBe("20");
  expect(inset({}, "neutral")).toBe("3.5");
});

it("names the player, the hero or nobody", () => {
  const names = { playerName: "Someone", heroName: "Infernus" };
  expect(draw({}, names)).toContain("Someone");
  expect(draw({ heroNameMode: "hero" }, names)).toContain("Infernus");
  expect(draw({ heroNameMode: "hidden" }, names)).not.toMatch(/Someone|Infernus/);
});

it("warns at low health unless that is off", () => {
  const low = { hp: 300 };
  expect(draw({}, low)).toContain("data-pulse");
  expect(draw({ criticalPulse: "steady" }, low)).not.toContain("data-pulse");
  expect(draw({ criticalPulse: "steady" }, low)).toContain("Critical");
  expect(draw({ criticalPulse: "off" }, low)).not.toContain("Critical");
});
