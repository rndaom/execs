/** Something the scene plays once, so a choice can be seen at work. */
export type SceneMoment =
  "hit" | "burst" | "shield" | "heal" | "critical" | "ally" | "neutral" | "fire";

/** Another `seq` plays the same moment again. */
export type ScenePlay = { seq: number; moment: SceneMoment };
