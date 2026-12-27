import type { DeadlockGameinfo } from "./bridge";

export type GameinfoTrouble = {
  text: string;
  /** For a narrow header. */
  short: string;
  /**
   * "finish" and "repair" are what Launch does first by itself, "files" is for
   * the player to decide, and "wait" ends without any of them.
   */
  fix: "finish" | "repair" | "files" | "wait";
};

/** What is wrong with the profile's gameinfo.gi, in a few words for the header. */
export function gameinfoTrouble(gameinfo: DeadlockGameinfo): GameinfoTrouble | null {
  const { state, changes, modsOff, replaced, updating, unfinished } = gameinfo;
  // The game folder can hold parts of two profiles, so nothing else in it counts yet.
  if (unfinished && !updating)
    return {
      text: `${unfinished} is only partly in the game`,
      short: "Unfinished",
      fix: "finish",
    };
  if (modsOff || replaced || state === "updated") {
    if (updating)
      return { text: "Steam is updating Deadlock", short: "Steam is updating", fix: "wait" };
    const [text, short] = modsOff
      ? ["mods are off", "Mods are off"]
      : ["your settings are off", "Settings are off"];
    return {
      text: replaced ? `Deadlock was updated: ${text}` : short,
      short,
      fix: "repair",
    };
  }
  if (state !== "yours" || changes.length === 0) return null;
  const count = changes.length === 1 ? "1 line doesn't" : `${changes.length} lines don't`;
  return { text: `${count} fit gameinfo.gi`, short: "gameinfo.gi", fix: "files" };
}
