import { expect, it } from "vitest";
import type { DeadlockGameinfo } from "./bridge";
import { gameinfoTrouble } from "./deadlock-gameinfo-ui";

const FINE: DeadlockGameinfo = {
  state: "game",
  changes: [],
  sure: true,
  checked: [],
  modsOff: false,
  replaced: false,
  updating: false,
};
const line = { section: "ConVars", key: "r_farz", yours: "1", game: null, fits: false };

it.each<[string, Partial<DeadlockGameinfo>, string | null, string | null]>([
  ["nothing", {}, null, null],
  ["an update", { modsOff: true, replaced: true }, "Deadlock was updated: mods are off", "repair"],
  ["mods off for another reason", { modsOff: true, state: "yours" }, "Mods are off", "repair"],
  ["not known who did it", { modsOff: true, state: "unsure" }, "Mods are off", "repair"],
  [
    "an update that only took settings",
    { replaced: true, state: "updated" },
    "Deadlock was updated: your settings are off",
    "repair",
  ],
  ["an older copy that is kept", { state: "updated" }, "Settings are off", "repair"],
  [
    "Steam at work",
    { modsOff: true, replaced: true, updating: true },
    "Steam is updating Deadlock",
    "wait",
  ],
  ["Steam at work with nothing missing", { updating: true }, null, null],
  [
    "a change that was cut off",
    { unfinished: "Main", modsOff: true, state: "unsure" },
    "Main is only partly in the game",
    "finish",
  ],
  ["the same while Steam updates", { unfinished: "Main", updating: true }, null, null],
  [
    "one line left over",
    { state: "yours", changes: [line] },
    "1 line doesn't fit gameinfo.gi",
    "files",
  ],
  [
    "more left over",
    { state: "yours", changes: [line, line] },
    "2 lines don't fit gameinfo.gi",
    "files",
  ],
])("tells what is wrong: %s", (_, now, text, fix) => {
  const trouble = gameinfoTrouble({ ...FINE, ...now });
  expect(trouble?.text ?? null).toBe(text);
  expect(trouble?.fix ?? null).toBe(fix);
});
