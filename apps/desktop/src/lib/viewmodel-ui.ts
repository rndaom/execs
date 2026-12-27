import type { ViewmodelRecord, ViewmodelSource, ViewmodelSourceCatalog } from "./bridge";

export const EXECS_VIEWMODELS_PACK = "execs-viewmodels";

export type ViewmodelHideMode = "full" | "weapon";
export type ViewmodelDraftChoices = Record<string, ViewmodelHideMode>;

const CLASS_ORDER = [
  "scout",
  "soldier",
  "pyro",
  "demoman",
  "heavy",
  "engineer",
  "medic",
  "sniper",
  "spy",
] as const;

export function viewmodelClasses(catalog: ViewmodelSourceCatalog): string[] {
  const present = new Set(catalog.groups.map((group) => group.class));
  return [...present].sort((left, right) => {
    const leftOrder = CLASS_ORDER.indexOf(left as (typeof CLASS_ORDER)[number]);
    const rightOrder = CLASS_ORDER.indexOf(right as (typeof CLASS_ORDER)[number]);
    return (
      (leftOrder < 0 ? CLASS_ORDER.length : leftOrder) -
        (rightOrder < 0 ? CLASS_ORDER.length : rightOrder) || left.localeCompare(right)
    );
  });
}

type ViewmodelGroup = ViewmodelSourceCatalog["groups"][number];
type ViewmodelItem = ViewmodelGroup["items"][number];

/** English names for stock schema identifiers, which are not display labels. */
const STOCK_WEAPON_NAMES: Record<string, string> = {
  BAT: "Bat",
  BONESAW: "Bonesaw",
  BOTTLE: "Bottle",
  BUILDER: "Toolbox",
  BUILDER_SPY: "Sapper",
  CLUB: "Kukri",
  FIREAXE: "Fire Axe",
  FISTS: "Fists",
  FLAMETHROWER: "Flame Thrower",
  GRAPPLINGHOOK: "Grappling Hook",
  GRENADELAUNCHER: "Grenade Launcher",
  KNIFE: "Knife",
  MEDIGUN: "Medi Gun",
  MINIGUN: "Minigun",
  PASSTIME_GUN: "PASS Time Jack",
  PDA_ENGINEER_BUILD: "Construction PDA",
  PDA_ENGINEER_DESTROY: "Destruction PDA",
  PIPEBOMBLAUNCHER: "Stickybomb Launcher",
  PISTOL: "Pistol",
  PISTOL_SCOUT: "Pistol",
  REVOLVER: "Revolver",
  ROCKETLAUNCHER: "Rocket Launcher",
  SCATTERGUN: "Scattergun",
  SHOTGUN_HWG: "Shotgun",
  SHOTGUN_PRIMARY: "Shotgun",
  SHOTGUN_PYRO: "Shotgun",
  SHOTGUN_SOLDIER: "Shotgun",
  SHOVEL: "Shovel",
  SMG: "SMG",
  SNIPERRIFLE: "Sniper Rifle",
  SPELLBOOK: "Spellbook",
  SYRINGEGUN_MEDIC: "Syringe Gun",
  WRENCH: "Wrench",
};

/** Cosmetic, promotional or internal skin copies that should not name a group of weapons. */
const VARIANT_NAME =
  /^(upgradeable|festive|festivized|promo|silver|gold|rust|blood|carbonado|diamond|ttg|australium|strange|genuine|vintage|unique|haunted|collector'?s?|civilian)\b|botkiller|mk\.\s*i|poker night|\b20\d\d\b/i;
/** Lowercase internal names such as war paint skins. */
const INTERNAL_NAME = /^[a-z0-9]+(?:_[a-z0-9]+)+$/;

function isVariantName(schemaName: string): boolean {
  return VARIANT_NAME.test(schemaName) || INTERNAL_NAME.test(schemaName.trim());
}

/** A readable English name for an installed schema identifier. */
export function viewmodelItemName(schemaName: string): string {
  const name = schemaName.trim().replace(/^upgradeable\s+/i, "");
  const stock = /^TF_WEAPON_(.+)$/i.exec(name);
  if (stock) {
    const key = stock[1].toUpperCase();
    return (
      STOCK_WEAPON_NAMES[key] ??
      key
        .toLowerCase()
        .split("_")
        .filter(Boolean)
        .map((word) => word.slice(0, 1).toUpperCase() + word.slice(1))
        .join(" ")
    );
  }
  return name.replace(/^the\s+/i, "");
}

function representativeItems(group: ViewmodelGroup): ViewmodelItem[] {
  return [...group.items].sort(
    (left, right) =>
      Number(isVariantName(left.schemaName)) - Number(isVariantName(right.schemaName)) ||
      left.id - right.id,
  );
}

/** Distinct readable item names, stock and base weapons first. Items that only
 * share these animations from another loadout slot are listed last. */
export function viewmodelGroupItemNames(group: ViewmodelGroup): string[] {
  const section = viewmodelGroupSlot(group);
  const items = representativeItems(group);
  const ordered = [
    ...items.filter((item) => slotSection(item.slot, group.class) === section),
    ...items.filter((item) => slotSection(item.slot, group.class) !== section),
  ];
  const names: string[] = [];
  for (const item of ordered) {
    if (isVariantName(item.schemaName) && names.length) continue;
    const name = viewmodelItemName(item.schemaName);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function viewmodelGroupLabel(group: ViewmodelGroup): string {
  const name = viewmodelGroupItemNames(group)[0] ?? `Item ${group.items[0]?.id ?? "unknown"}`;
  return group.inspect ? `${name} inspect` : name;
}

export type ViewmodelSectionId = "primary" | "secondary" | "melee" | "pda" | "other" | "inspect";

const SECTION_ORDER: ViewmodelSectionId[] = [
  "primary",
  "secondary",
  "melee",
  "pda",
  "other",
  "inspect",
];

function slotSection(slot: string | null | undefined, className: string): ViewmodelSectionId {
  // TF2's schema stores Spy's Revolver and Sapper under different slots than
  // the loadout shows them.
  if (className === "spy" && slot === "secondary") return "primary";
  if (className === "spy" && slot === "building") return "secondary";
  if (slot === "primary" || slot === "secondary" || slot === "melee") return slot;
  if (slot === "pda" || slot === "pda2" || slot === "building") return "pda";
  return "other";
}

/** The loadout section most of a group's items use; shared action items do not decide it. */
export function viewmodelGroupSlot(group: ViewmodelGroup): Exclude<ViewmodelSectionId, "inspect"> {
  const counts = new Map<ViewmodelSectionId, number>();
  for (const item of group.items) {
    const section = slotSection(item.slot, group.class);
    counts.set(section, (counts.get(section) ?? 0) + 1);
  }
  let best: Exclude<ViewmodelSectionId, "inspect"> = "other";
  let bestCount = 0;
  for (const section of SECTION_ORDER) {
    if (section === "inspect" || section === "other") continue;
    const count = counts.get(section) ?? 0;
    if (count > bestCount) {
      best = section;
      bestCount = count;
    }
  }
  return best;
}

function groupOrder(group: ViewmodelGroup): number {
  return representativeItems(group)[0]?.id ?? Number.MAX_SAFE_INTEGER;
}

export function viewmodelGroupsForClass(
  catalog: ViewmodelSourceCatalog,
  selectedClass: string,
): ViewmodelGroup[] {
  return catalog.groups
    .filter((group) => group.class === selectedClass)
    .sort(
      (left, right) =>
        SECTION_ORDER.indexOf(viewmodelGroupSlot(left)) -
          SECTION_ORDER.indexOf(viewmodelGroupSlot(right)) ||
        groupOrder(left) - groupOrder(right) ||
        left.id.localeCompare(right.id),
    );
}

/** One choice in the list: a weapon group plus any reskins that follow it. */
export type ViewmodelRow = { id: string; groups: ViewmodelGroup[] };

/** Halloween bread reskins ship their own animations; generic melee swings may accompany them. */
const BREAD_ANIMATION = /bread|^@bm_/i;
const SHARED_SWING = /^@melee_allclass/i;

function isBreadGroup(group: ViewmodelGroup): boolean {
  return (
    group.animations.some((animation) => BREAD_ANIMATION.test(animation)) &&
    group.animations.every(
      (animation) => BREAD_ANIMATION.test(animation) || SHARED_SWING.test(animation),
    )
  );
}

/**
 * Every row for one class, in loadout order. A bread reskin joins the row of
 * the base weapon with the same installed weapon type (Mutated Milk follows
 * Mad Milk), so one choice covers both; without a match it keeps its own row.
 */
export function viewmodelRowsForClass(
  catalog: ViewmodelSourceCatalog,
  selectedClass: string,
): ViewmodelRow[] {
  const groups = viewmodelGroupsForClass(catalog, selectedClass);
  const rows = new Map<string, ViewmodelRow>();
  const breads: ViewmodelGroup[] = [];
  for (const group of groups) {
    if (isBreadGroup(group)) breads.push(group);
    else rows.set(group.id, { id: group.id, groups: [group] });
  }
  for (const bread of breads) {
    const types = new Set(bread.items.map((item) => item.itemClass).filter(Boolean));
    const base = groups.find(
      (group) =>
        rows.has(group.id) &&
        Boolean(group.inspect) === Boolean(bread.inspect) &&
        group.items.some((item) => item.itemClass && types.has(item.itemClass)),
    );
    if (base) rows.get(base.id)?.groups.push(bread);
    else rows.set(bread.id, { id: bread.id, groups: [bread] });
  }
  const order = groups.map((group) => group.id);
  return [...rows.values()].sort((left, right) => order.indexOf(left.id) - order.indexOf(right.id));
}

export function viewmodelRowLabel(row: ViewmodelRow): string {
  return viewmodelGroupLabel(row.groups[0]);
}

export type ViewmodelChoice = ViewmodelHideMode | "shown";
export function viewmodelRowChoice(
  choices: ViewmodelDraftChoices,
  row: ViewmodelRow,
): ViewmodelChoice {
  return choices[row.groups[0].id] ?? "shown";
}

/** Set every group in these rows, reskins included. */
function viewmodelWithRows(
  choices: ViewmodelDraftChoices,
  rows: ViewmodelRow[],
  choice: ViewmodelChoice,
): ViewmodelDraftChoices {
  const next = { ...choices };
  for (const row of rows) {
    for (const group of row.groups) {
      if (choice === "shown") delete next[group.id];
      else next[group.id] = choice;
    }
  }
  return next;
}

/**
 * Hidden rows that share animations with a shown row in the same class. The
 * build keeps a shared animation shown, so these rows stay partly visible.
 */
export function viewmodelPartlyShownRows(
  catalog: ViewmodelSourceCatalog,
  choices: ViewmodelDraftChoices,
  className: string,
): { row: ViewmodelRow; shownWith: ViewmodelRow[] }[] {
  const rows = viewmodelRowsForClass(catalog, className);
  const rowOf = new Map(rows.flatMap((row) => row.groups.map((group) => [group.id, row] as const)));
  return rows.flatMap((row) => {
    const shownWith = new Set<ViewmodelRow>();
    for (const group of row.groups) {
      if (!choices[group.id]) continue;
      for (const other of group.overlaps) {
        const otherRow = rowOf.get(other);
        if (!choices[other] && otherRow && otherRow !== row) shownWith.add(otherRow);
      }
    }
    return shownWith.size ? [{ row, shownWith: [...shownWith] }] : [];
  });
}

export function selectedViewmodelChoices(choices: ViewmodelDraftChoices) {
  return Object.entries(choices)
    .map(([groupId, mode]) => ({ groupId, mode }))
    .sort((left, right) => left.groupId.localeCompare(right.groupId));
}

/** Exact payload shape for the gated native build command; a draft never sends it on its own. */
export function viewmodelDraftBuildRequest(
  catalog: ViewmodelSourceCatalog,
  choices: ViewmodelDraftChoices,
  preload: boolean,
) {
  return {
    catalog: catalog.catalog,
    sourceFingerprints: catalog.sourceFingerprints,
    choices: selectedViewmodelChoices(choices),
    preload,
  };
}

/** Count saved selection IDs without interpreting the previous builder's group mapping. */
export function legacyViewmodelSelectionCount(record: ViewmodelRecord | null): number {
  if (record?.source !== "compiled") return 0;
  return new Set(
    (record.options?.hidden ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  ).size;
}

export function previewViewmodelRecord(source: ViewmodelSource = "imported"): ViewmodelRecord {
  return {
    id: EXECS_VIEWMODELS_PACK,
    source,
    preload: true,
    options: {},
  };
}

/** The rows whose animations one weapon plays, its inspect ones too. */
export function viewmodelRowsForItem(
  catalog: ViewmodelSourceCatalog,
  className: string,
  item: number,
): ViewmodelRow[] {
  return viewmodelRowsForClass(catalog, className).filter((row) =>
    row.groups.some((group) => group.items.some(({ id }) => id === item)),
  );
}

/** Every row, or only those of one class, one loadout slot or both. */
export function viewmodelRowsOf(
  catalog: ViewmodelSourceCatalog,
  className: string | null,
  slot: ViewmodelSectionId | null,
): ViewmodelRow[] {
  const classes = className ? [className] : viewmodelClasses(catalog);
  return classes
    .flatMap((name) => viewmodelRowsForClass(catalog, name))
    .filter((row) => slot === null || viewmodelGroupSlot(row.groups[0]) === slot);
}

/**
 * The other rows that play one of these rows' animations, or one of theirs in
 * turn. A shown weapon keeps a shared animation in sight, so what is hidden
 * alone stays partly visible.
 */
export function viewmodelRowsAlong(
  catalog: ViewmodelSourceCatalog,
  rows: ViewmodelRow[],
): ViewmodelRow[] {
  const classes = [...new Set(rows.map((row) => row.groups[0].class))];
  const rowOf = new Map(
    classes
      .flatMap((name) => viewmodelRowsForClass(catalog, name))
      .flatMap((row) => row.groups.map((group) => [group.id, row] as const)),
  );
  const found = new Map(rows.map((row) => [row.id, row]));
  // A map also visits what is added on the way.
  for (const row of found.values()) {
    for (const id of row.groups.flatMap((group) => group.overlaps)) {
      const other = rowOf.get(id);
      if (other && !found.has(other.id)) found.set(other.id, other);
    }
  }
  return [...found.values()].slice(rows.length);
}

/**
 * The choices with these rows set to one, and with the rows that can't be
 * hidden without them. Inspecting is only shown or hidden, so `weapon` leaves
 * it as it is.
 */
export function viewmodelChosen(
  catalog: ViewmodelSourceCatalog,
  choices: ViewmodelDraftChoices,
  rows: ViewmodelRow[],
  choice: ViewmodelChoice,
): ViewmodelDraftChoices {
  if (choice === "shown") return viewmodelWithRows(choices, rows, choice);
  const chosen = choice === "weapon" ? rows.filter((row) => !row.groups[0].inspect) : rows;
  const along = viewmodelRowsAlong(catalog, chosen);
  return viewmodelWithRows(choices, [...chosen, ...along], choice);
}
