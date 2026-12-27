import { describe, expect, it } from "vitest";
import type { ViewmodelSourceCatalog } from "./bridge";
import {
  legacyViewmodelSelectionCount,
  previewViewmodelRecord,
  selectedViewmodelChoices,
  viewmodelChosen,
  viewmodelClasses,
  viewmodelDraftBuildRequest,
  viewmodelGroupItemNames,
  viewmodelGroupLabel,
  viewmodelItemName,
  viewmodelPartlyShownRows,
  viewmodelRowLabel,
  viewmodelRowsAlong,
  viewmodelRowsForClass,
  viewmodelRowsForItem,
  viewmodelRowsOf,
} from "./viewmodel-ui";

const catalog: ViewmodelSourceCatalog = {
  status: "provisional",
  catalog: { patchVersion: "1", catalogSha256: "catalog" },
  sourceFingerprints: [{ id: "source", sha256: "one" }],
  groups: [
    {
      id: "scout/one",
      class: "scout",
      items: [{ id: 13, schemaName: "Scattergun" }],
      animations: ["a"],
      overlaps: ["scout/two"],
      teamVariantsDiffer: false,
    },
    {
      id: "scout/two",
      class: "scout",
      items: [{ id: 14, schemaName: "Shortstop" }],
      animations: ["a", "b"],
      overlaps: ["scout/one"],
      teamVariantsDiffer: false,
    },
    {
      id: "soldier/one",
      class: "soldier",
      items: [{ id: 18, schemaName: "Rocket Launcher" }],
      animations: ["c"],
      overlaps: [],
      teamVariantsDiffer: false,
    },
  ],
  unresolvedItems: [],
  unresolvedRoleCount: 0,
  candidateRoleCount: 0,
};

describe("saved viewmodel builder choice compatibility", () => {
  it("counts saved legacy IDs without interpreting or changing them", () => {
    const record = previewViewmodelRecord("compiled");
    record.options.hidden = "legacy/one,legacy/two,legacy/one";
    expect(legacyViewmodelSelectionCount(record)).toBe(2);
    expect(record.options.hidden).toBe("legacy/one,legacy/two,legacy/one");
  });

  it("does not mistake an imported pack for a builder selection", () => {
    const record = previewViewmodelRecord("imported");
    expect(legacyViewmodelSelectionCount(record)).toBe(0);
    expect(legacyViewmodelSelectionCount(null)).toBe(0);
  });
});

describe("installed Viewmodels catalog planning", () => {
  it("sorts the choices it asks to build", () => {
    expect(viewmodelClasses(catalog)).toEqual(["scout", "soldier"]);
    expect(selectedViewmodelChoices({ "scout/two": "weapon", "scout/one": "full" })).toEqual([
      { groupId: "scout/one", mode: "full" },
      { groupId: "scout/two", mode: "weapon" },
    ]);
    expect(viewmodelDraftBuildRequest(catalog, { "scout/two": "weapon" }, false)).toEqual({
      catalog: catalog.catalog,
      sourceFingerprints: catalog.sourceFingerprints,
      choices: [{ groupId: "scout/two", mode: "weapon" }],
      preload: false,
    });
  });
});

describe("loadout sections and readable names", () => {
  type Group = ViewmodelSourceCatalog["groups"][number];
  const group = (id: string, cls: string, items: Group["items"], inspect = false): Group => ({
    id,
    class: cls,
    items,
    animations: [id],
    inspect,
    overlaps: [],
    teamVariantsDiffer: false,
  });
  const sectioned: ViewmodelSourceCatalog = {
    ...catalog,
    groups: [
      group("scout/bat", "scout", [
        { id: 190, schemaName: "Upgradeable TF_WEAPON_BAT", slot: "melee" },
        { id: 44, schemaName: "The Sandman", slot: "melee" },
        { id: 0, schemaName: "TF_WEAPON_BAT", slot: "melee" },
      ]),
      group("scout/milk", "scout", [
        { id: 222, schemaName: "Mad Milk", slot: "secondary" },
        { id: 46, schemaName: "Bonk! Atomic Punch", slot: "secondary" },
      ]),
      group("scout/scattergun", "scout", [
        { id: 13, schemaName: "TF_WEAPON_SCATTERGUN", slot: "primary" },
        { id: 15000, schemaName: "concealedkiller_scattergun_nightterror", slot: "primary" },
        { id: 669, schemaName: "Festive Scattergun 2011", slot: "primary" },
        { id: 1152, schemaName: "TF_WEAPON_GRAPPLINGHOOK", slot: "action" },
        { id: 1153, schemaName: "TF_WEAPON_GRAPPLINGHOOK", slot: "action" },
      ]),
      group(
        "scout/scattergun-inspect",
        "scout",
        [{ id: 13, schemaName: "TF_WEAPON_SCATTERGUN", slot: "primary" }],
        true,
      ),
      group("spy/revolver", "spy", [
        { id: 24, schemaName: "TF_WEAPON_REVOLVER", slot: "secondary" },
      ]),
      group("spy/sapper", "spy", [
        { id: 810, schemaName: "The Red-Tape Recorder", slot: "building" },
      ]),
      group("engineer/pda", "engineer", [
        { id: 25, schemaName: "TF_WEAPON_PDA_ENGINEER_BUILD", slot: "pda" },
      ]),
    ],
  };

  it("names stock schema identifiers and skips cosmetic or internal copies", () => {
    expect(viewmodelItemName("TF_WEAPON_PIPEBOMBLAUNCHER")).toBe("Stickybomb Launcher");
    expect(viewmodelItemName("Upgradeable TF_WEAPON_SHOTGUN_HWG")).toBe("Shotgun");
    expect(viewmodelItemName("TF_WEAPON_SOMETHING_NEW")).toBe("Something New");
    expect(viewmodelItemName("The Shortstop")).toBe("Shortstop");
    const bat = sectioned.groups[0];
    expect(viewmodelGroupLabel(bat)).toBe("Bat");
    expect(viewmodelGroupItemNames(bat)).toEqual(["Bat", "Sandman"]);
    const scattergun = sectioned.groups[2];
    expect(viewmodelGroupItemNames(scattergun)).toEqual(["Scattergun", "Grappling Hook"]);
    expect(viewmodelGroupLabel(sectioned.groups[3])).toBe("Scattergun inspect");
  });

  it("orders rows like the loadout, with shared action items not deciding a slot", () => {
    const ids = (cls: string) => viewmodelRowsForClass(sectioned, cls).map(({ id }) => id);
    expect(ids("scout")).toEqual([
      "scout/scattergun",
      "scout/scattergun-inspect",
      "scout/milk",
      "scout/bat",
    ]);
    // The Revolver fills TF2's secondary slot, but the loadout lists it first.
    expect(ids("spy")).toEqual(["spy/revolver", "spy/sapper"]);
    expect(viewmodelRowsOf(sectioned, "spy", "primary").map(({ id }) => id)).toEqual([
      "spy/revolver",
    ]);
  });

  it("finds the rows of a weapon, a slot, a class or everybody", () => {
    const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);
    expect(ids(viewmodelRowsForItem(sectioned, "scout", 13))).toEqual([
      "scout/scattergun",
      "scout/scattergun-inspect",
    ]);
    expect(viewmodelRowsForItem(sectioned, "spy", 13)).toEqual([]);
    expect(ids(viewmodelRowsOf(sectioned, "scout", "melee"))).toEqual(["scout/bat"]);
    expect(viewmodelRowsOf(sectioned, "scout", null)).toHaveLength(4);
    expect(ids(viewmodelRowsOf(sectioned, null, "primary"))).toEqual([
      "scout/scattergun",
      "scout/scattergun-inspect",
      "spy/revolver",
    ]);
    expect(viewmodelRowsOf(sectioned, null, null)).toHaveLength(sectioned.groups.length);
  });

  it("folds a bread reskin into its base weapon's row, including inspect", () => {
    const bread: ViewmodelSourceCatalog = {
      ...catalog,
      groups: [
        {
          ...group("scout/drink", "scout", [
            {
              id: 46,
              schemaName: "Bonk! Atomic Punch",
              itemClass: "tf_weapon_lunchbox_drink",
              slot: "secondary",
            },
            { id: 222, schemaName: "Mad Milk", itemClass: "tf_weapon_jar_milk", slot: "secondary" },
          ]),
          animations: ["@ed_draw"],
        },
        {
          ...group("scout/bm", "scout", [
            {
              id: 1121,
              schemaName: "Mutated Milk",
              itemClass: "tf_weapon_jar_milk",
              slot: "secondary",
            },
          ]),
          animations: ["@bm_draw", "@melee_allclass_swing"],
        },
        {
          ...group(
            "scout/drink-inspect",
            "scout",
            [
              {
                id: 46,
                schemaName: "Bonk! Atomic Punch",
                itemClass: "tf_weapon_lunchbox_drink",
                slot: "secondary",
              },
              {
                id: 222,
                schemaName: "Mad Milk",
                itemClass: "tf_weapon_jar_milk",
                slot: "secondary",
              },
            ],
            true,
          ),
          animations: ["@item1_inspect_start"],
        },
        {
          ...group(
            "scout/bm-inspect",
            "scout",
            [
              {
                id: 1121,
                schemaName: "Mutated Milk",
                itemClass: "tf_weapon_jar_milk",
                slot: "secondary",
              },
            ],
            true,
          ),
          animations: ["@breadmonster_inspect_start"],
        },
        {
          ...group("scout/cleaver", "scout", [
            {
              id: 812,
              schemaName: "The Flying Guillotine",
              itemClass: "tf_weapon_cleaver",
              slot: "secondary",
            },
          ]),
          animations: ["@cleave_draw"],
        },
      ],
    };
    const rows = viewmodelRowsForClass(bread, "scout");
    expect(rows.map((row) => [row.id, row.groups.map((member) => member.id)])).toEqual([
      ["scout/drink", ["scout/drink", "scout/bm"]],
      ["scout/drink-inspect", ["scout/drink-inspect", "scout/bm-inspect"]],
      ["scout/cleaver", ["scout/cleaver"]],
    ]);
    expect(viewmodelRowLabel(rows[0])).toBe("Bonk! Atomic Punch");
    expect(viewmodelRowLabel(rows[1])).toBe("Bonk! Atomic Punch inspect");
  });
});

describe("animations shared with a shown weapon", () => {
  it("lists hidden rows that share animations with a shown row", () => {
    expect(viewmodelPartlyShownRows(catalog, {}, "scout")).toEqual([]);
    const partly = viewmodelPartlyShownRows(catalog, { "scout/two": "full" }, "scout");
    expect(
      partly.map(({ row, shownWith }) => [row.id, shownWith.map((other) => other.id)]),
    ).toEqual([["scout/two", ["scout/one"]]]);
    expect(
      viewmodelPartlyShownRows(catalog, { "scout/one": "full", "scout/two": "full" }, "scout"),
    ).toEqual([]);
  });

  it("hides everything that plays the animations, and shows only what was asked for", () => {
    const rows = (id: number) => viewmodelRowsForItem(catalog, "scout", id);
    expect(viewmodelRowsAlong(catalog, rows(13)).map(({ id }) => id)).toEqual(["scout/two"]);
    const hidden = viewmodelChosen(catalog, { "scout/two": "weapon" }, rows(13), "full");
    expect(hidden).toEqual({ "scout/one": "full", "scout/two": "full" });
    expect(viewmodelChosen(catalog, hidden, rows(13), "shown")).toEqual({ "scout/two": "full" });
  });
});
