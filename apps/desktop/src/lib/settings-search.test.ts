import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { searchSettings, WRITTEN_IN_PLACE } from "./settings-search";

const names = (query: string) => searchSettings(query).map(({ name }) => name);

describe("searchSettings", () => {
  it("finds settings where they are now, by the name a player looks for", () => {
    expect(searchSettings("footsteps")).toContainEqual({
      name: "No footsteps",
      tab: "comfig",
      part: "addons",
      place: "Graphics, Add-ons",
    });
    expect(searchSettings("flat mouse")[0]).toMatchObject({ tab: "comfig" });
    expect(searchSettings("damage numbers")[0]).toMatchObject({
      name: "Damage numbers",
      tab: "gameplay",
    });
    expect(searchSettings("intro video")[0]).toMatchObject({ tab: "launch" });
    expect(searchSettings("jump")[0]).toMatchObject({ tab: "binds", place: "Binds, Movement" });
    expect(searchSettings("reduce motion")[0]).toMatchObject({ tab: "app" });
  });

  it("knows other words and console commands", () => {
    expect(searchSettings("left hand")).toContainEqual({
      name: "Side",
      tab: "viewmodels",
      part: "view",
      place: "Weapon",
    });
    expect(names("mouse")).toContain("Sensitivity");
    expect(names("hud_fastswitch")).toEqual(["Fast weapon switch"]);
    expect(names("transparent viewmodels")).toEqual(["Transparent"]);
  });

  it("puts a panel or page before the settings inside others", () => {
    expect(searchSettings("weapon")[0]).toEqual({
      name: "Weapon",
      tab: "viewmodels",
      part: null,
      place: null,
    });
    expect(searchSettings("graph")[0]).toEqual({
      name: "Graphics",
      tab: "comfig",
      part: null,
      place: null,
    });
  });

  it("finds nothing for an empty search or another word", () => {
    expect(searchSettings("  ")).toEqual([]);
    expect(searchSettings("zzz")).toEqual([]);
  });

  it.each(
    WRITTEN_IN_PLACE.flatMap(({ file, names }) => names.map(([name]) => [name, file] as const)),
  )("%s is still what %s calls it", (name, file) => {
    const source = readFileSync(resolve(__dirname, "..", file), "utf8");
    expect(source.includes(`"${name}"`) || source.includes(`>${name}<`)).toBe(true);
  });
});
