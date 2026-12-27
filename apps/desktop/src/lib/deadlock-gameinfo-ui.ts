import type { DeadlockGameinfo } from "./bridge";

export type GameinfoTrouble = {
  text: string;
  /** For a narrow header. */
  short: string;
  /**
   * "repair" is what Launch does first by itself, "files" is for the player to
   * decide, and "wait" ends without either.
   */
  fix: "repair" | "files" | "wait";
};

/** What is wrong with the profile's gameinfo.gi, in a few words for the header. */
export function gameinfoTrouble(gameinfo: DeadlockGameinfo): GameinfoTrouble | null {
  const { state, changes, modsOff, replaced, updating } = gameinfo;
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
