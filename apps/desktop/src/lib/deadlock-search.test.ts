import { expect, it } from "vitest";
import { searchDeadlock } from "./deadlock-search";
import { DEADLOCK_TAB_GROUPS, DEADLOCK_TAB_LABELS } from "./deadlock-ui";

const found = (query: string) => searchDeadlock(query).map(({ tab, name }) => `${tab}: ${name}`);

it("finds every page by its own name first", () => {
  for (const tab of DEADLOCK_TAB_GROUPS.flat())
    expect(searchDeadlock(DEADLOCK_TAB_LABELS[tab])[0]).toMatchObject({ tab });
});

it("finds settings on every page, also by the words players use", () => {
  expect(found("fov").some((entry) => entry.startsWith("camera:"))).toBe(true);
  expect(found("line gap")).toContain("crosshair: Line gap");
  expect(found("vsync").some((entry) => entry.startsWith("graphics:"))).toBe(true);
  expect(found("invert up")).toEqual(["gameplay: Invert up and down"]);
  expect(found("sound library")).toEqual(["sounds: Sound library"]);
  expect(found("reload")).toContain("binds: Reload");
  expect(found("quick cast")).toContain("binds: Ability 1 quick cast");
  expect(found("custom commands")).toContain("binds: Custom commands");
  expect(found("gameinfo.gi")[0]).toBe("files: gameinfo.gi");
  expect(found("convars")).toContain("files: gameinfo.gi");
});

it("offers nothing for an empty search or an unknown word", () => {
  expect(searchDeadlock("  ")).toEqual([]);
  expect(searchDeadlock("zzzz")).toEqual([]);
});
