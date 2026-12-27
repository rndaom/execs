/** What stands around the Engineer on his Building page, by TF2's model and the name mods go by. */
export const BUILDINGS = [
  { model: "models/buildables/dispenser_lvl3_light.mdl", name: "Dispenser, level 3" },
  { model: "models/buildables/sentry3.mdl", name: "Sentry Gun, level 3" },
  { model: "models/buildables/teleporter_light.mdl", name: "Teleporter" },
] as const;

/** Whether a change to the building of this name can be seen; without a level it means several. */
export const isDrawnBuilding = (name: string | null | undefined): boolean =>
  BUILDINGS.some((building) => building.name === name || building.name.split(",")[0] === name);
