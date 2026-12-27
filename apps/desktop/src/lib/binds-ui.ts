import { type Finding, lint, parseCommands } from "@execs/cfglint";
import type { Parts, SettingRules } from "./setting";
import { canWrite } from "./write-gate";

export type BindsLayer = "comfig" | "vanilla";

export type ManagedExecStem = "execs_binds" | "execs_gameplay";

export const EXECS_BINDS_STEM = "execs_binds" satisfies ManagedExecStem;
export const EXECS_GAMEPLAY_STEM = "execs_gameplay" satisfies ManagedExecStem;

export const MANAGED_BINDS_HEADER =
  "// execs binds — standalone action binds are managed; other lines are kept";
export const MANAGED_EXEC_COMMENT = "// execs:managed";

export const BIND_ACTIONS = [
  { id: "forward", label: "Forward", command: "+forward" },
  { id: "back", label: "Back", command: "+back" },
  { id: "moveleft", label: "Move left", command: "+moveleft" },
  { id: "moveright", label: "Move right", command: "+moveright" },
  { id: "jump", label: "Jump", command: "+jump" },
  { id: "duck", label: "Duck", command: "+duck" },
  { id: "attack", label: "Primary attack", command: "+attack" },
  { id: "attack2", label: "Secondary attack", command: "+attack2" },
  { id: "attack3", label: "Special attack", command: "+attack3" },
  { id: "reload", label: "Reload", command: "+reload" },
  { id: "inspect", label: "Inspect", command: "+inspect" },
  { id: "taunt", label: "Taunt", command: "+taunt" },
  { id: "invprev", label: "Previous weapon", command: "invprev" },
  { id: "invnext", label: "Next weapon", command: "invnext" },
  { id: "lastinv", label: "Last weapon", command: "lastinv" },
  { id: "slot1", label: "Weapon slot 1", command: "slot1" },
  { id: "slot2", label: "Weapon slot 2", command: "slot2" },
  { id: "slot3", label: "Weapon slot 3", command: "slot3" },
  { id: "slot4", label: "Weapon slot 4", command: "slot4" },
  { id: "slot5", label: "Weapon slot 5", command: "slot5" },
  { id: "slot6", label: "Weapon slot 6 / grappling hook", command: "slot6" },
  { id: "medic", label: "Medic!", command: "voicemenu 0 0" },
  { id: "thanks", label: "Thanks!", command: "voicemenu 0 1" },
  { id: "help", label: "Help!", command: "voicemenu 2 0" },
  { id: "incoming", label: "Incoming", command: "voicemenu 1 0" },
  { id: "spy", label: "Spy!", command: "voicemenu 1 1" },
  { id: "sentryahead", label: "Sentry ahead!", command: "voicemenu 1 2" },
  { id: "activatecharge", label: "Activate charge!", command: "voicemenu 1 6" },
  { id: "battlecry", label: "Battle cry", command: "voicemenu 2 1" },
  { id: "use", label: "Use", command: "+use" },
  { id: "voice", label: "Voice chat", command: "+voicerecord" },
  { id: "chat", label: "Text chat", command: "say" },
  { id: "teamchat", label: "Team chat", command: "say_team" },
  { id: "partychat", label: "Party chat", command: "say_party" },
  { id: "voicemenu1", label: "Voice menu 1", command: "voice_menu_1" },
  { id: "voicemenu2", label: "Voice menu 2", command: "voice_menu_2" },
  { id: "voicemenu3", label: "Voice menu 3", command: "voice_menu_3" },
  { id: "actionslot", label: "Action slot item", command: "+use_action_slot_item" },
  { id: "dropitem", label: "Drop carried item", command: "dropitem" },
  { id: "showscores", label: "Scoreboard", command: "+showscores" },
  { id: "spray", label: "Spray", command: "impulse 201" },
  { id: "ready", label: "Mann vs. Machine ready", command: "player_ready_toggle" },
  { id: "lastdisguise", label: "Last disguise", command: "lastdisguise" },
  { id: "changeclass", label: "Change class", command: "changeclass" },
  { id: "changeteam", label: "Change team", command: "changeteam" },
  { id: "character", label: "Character loadout", command: "open_charinfo_direct" },
  { id: "backpack", label: "Backpack", command: "open_charinfo_backpack" },
  { id: "mapinfo", label: "Map info", command: "showmapinfo" },
  { id: "contracts", label: "Contracts", command: "show_quest_log" },
  { id: "console", label: "Developer console", command: "toggleconsole" },
  { id: "screenshot", label: "Screenshot", command: "screenshot" },
  { id: "loadout0", label: "Loadout A", command: "load_itempreset 0" },
  { id: "loadout1", label: "Loadout B", command: "load_itempreset 1" },
  { id: "loadout2", label: "Loadout C", command: "load_itempreset 2" },
  { id: "loadout3", label: "Loadout D", command: "load_itempreset 3" },
  { id: "gogo", label: "Go!", command: "voicemenu 0 2" },
  { id: "moveup", label: "Move up!", command: "voicemenu 0 3" },
  { id: "goleft", label: "Go left", command: "voicemenu 0 4" },
  { id: "goright", label: "Go right", command: "voicemenu 0 5" },
  { id: "yes", label: "Yes", command: "voicemenu 0 6" },
  { id: "no", label: "No", command: "voicemenu 0 7" },
  { id: "passtome", label: "Pass to me!", command: "voicemenu 0 8" },
  { id: "teleporterhere", label: "Teleporter here!", command: "voicemenu 1 3" },
  { id: "dispenserhere", label: "Dispenser here!", command: "voicemenu 1 4" },
  { id: "sentryhere", label: "Sentry here!", command: "voicemenu 1 5" },
  { id: "chargeready", label: "Charge ready!", command: "voicemenu 1 7" },
  { id: "cheers", label: "Cheers", command: "voicemenu 2 2" },
  { id: "jeers", label: "Jeers", command: "voicemenu 2 3" },
  { id: "positive", label: "Positive", command: "voicemenu 2 4" },
  { id: "negative", label: "Negative", command: "voicemenu 2 5" },
  { id: "niceshot", label: "Nice shot!", command: "voicemenu 2 6" },
  { id: "goodjob", label: "Good job!", command: "voicemenu 2 7" },
  { id: "kill", label: "Kill", command: "kill" },
  { id: "explode", label: "Explode", command: "explode" },
  { id: "build2", label: "Build sentry", command: "build 2 0" },
  { id: "destroy2", label: "Destroy sentry", command: "destroy 2 0" },
  { id: "build0", label: "Build dispenser", command: "build 0 0" },
  { id: "destroy0", label: "Destroy dispenser", command: "destroy 0 0" },
  { id: "build1", label: "Build teleporter entrance", command: "build 1 0" },
  { id: "destroy1", label: "Destroy teleporter entrance", command: "destroy 1 0" },
  { id: "buildexit", label: "Build teleporter exit", command: "build 1 1" },
  { id: "destroyexit", label: "Destroy teleporter exit", command: "destroy 1 1" },
  { id: "disguise1team1", label: "Disguise as BLU Scout", command: "disguise 1 1" },
  { id: "disguise1team2", label: "Disguise as RED Scout", command: "disguise 1 2" },
  { id: "disguise3team1", label: "Disguise as BLU Soldier", command: "disguise 3 1" },
  { id: "disguise3team2", label: "Disguise as RED Soldier", command: "disguise 3 2" },
  { id: "disguise7team1", label: "Disguise as BLU Pyro", command: "disguise 7 1" },
  { id: "disguise7team2", label: "Disguise as RED Pyro", command: "disguise 7 2" },
  { id: "disguise4team1", label: "Disguise as BLU Demoman", command: "disguise 4 1" },
  { id: "disguise4team2", label: "Disguise as RED Demoman", command: "disguise 4 2" },
  { id: "disguise6team1", label: "Disguise as BLU Heavy", command: "disguise 6 1" },
  { id: "disguise6team2", label: "Disguise as RED Heavy", command: "disguise 6 2" },
  { id: "disguise9team1", label: "Disguise as BLU Engineer", command: "disguise 9 1" },
  { id: "disguise9team2", label: "Disguise as RED Engineer", command: "disguise 9 2" },
  { id: "disguise5team1", label: "Disguise as BLU Medic", command: "disguise 5 1" },
  { id: "disguise5team2", label: "Disguise as RED Medic", command: "disguise 5 2" },
  { id: "disguise2team1", label: "Disguise as BLU Sniper", command: "disguise 2 1" },
  { id: "disguise2team2", label: "Disguise as RED Sniper", command: "disguise 2 2" },
  { id: "disguise8team1", label: "Disguise as BLU Spy", command: "disguise 8 1" },
  { id: "disguise8team2", label: "Disguise as RED Spy", command: "disguise 8 2" },
] as const;

export type BindAction = (typeof BIND_ACTIONS)[number];
export type BindActionId = BindAction["id"];

/** Actions grouped by what the player is doing. Every action appears once. */
export const BIND_GROUPS: ReadonlyArray<{ id: string; title: string; ids: BindActionId[] }> = [
  {
    id: "movement",
    title: "Movement",
    ids: ["forward", "back", "moveleft", "moveright", "jump", "duck"],
  },
  {
    id: "combat",
    title: "Combat",
    ids: ["attack", "attack2", "attack3", "reload", "inspect", "taunt"],
  },
  {
    id: "weapons",
    title: "Weapons",
    ids: ["slot1", "slot2", "slot3", "slot4", "slot5", "slot6", "lastinv", "invprev", "invnext"],
  },
  {
    id: "communication",
    title: "Chat",
    ids: ["voice", "chat", "teamchat", "partychat", "voicemenu1", "voicemenu2", "voicemenu3"],
  },
  {
    id: "voice",
    title: "Voice",
    ids: [
      "medic",
      "thanks",
      "help",
      "incoming",
      "spy",
      "sentryahead",
      "activatecharge",
      "battlecry",
      "gogo",
      "moveup",
      "goleft",
      "goright",
      "yes",
      "no",
      "passtome",
      "teleporterhere",
      "dispenserhere",
      "sentryhere",
      "chargeready",
      "cheers",
      "jeers",
      "positive",
      "negative",
      "niceshot",
      "goodjob",
    ],
  },
  {
    id: "gameplay",
    title: "Gameplay",
    ids: ["use", "actionslot", "dropitem", "spray", "lastdisguise", "ready", "kill", "explode"],
  },
  {
    id: "menus",
    title: "Menus",
    ids: [
      "showscores",
      "changeclass",
      "changeteam",
      "character",
      "backpack",
      "mapinfo",
      "contracts",
      "console",
      "screenshot",
    ],
  },
  {
    id: "engineer",
    title: "Engineer",
    ids: [
      "build2",
      "destroy2",
      "build0",
      "destroy0",
      "build1",
      "destroy1",
      "buildexit",
      "destroyexit",
    ],
  },
  {
    id: "spy",
    title: "Spy",
    ids: [
      "disguise1team1",
      "disguise1team2",
      "disguise3team1",
      "disguise3team2",
      "disguise7team1",
      "disguise7team2",
      "disguise4team1",
      "disguise4team2",
      "disguise6team1",
      "disguise6team2",
      "disguise9team1",
      "disguise9team2",
      "disguise5team1",
      "disguise5team2",
      "disguise2team1",
      "disguise2team2",
      "disguise8team1",
      "disguise8team2",
    ],
  },
  {
    id: "loadouts",
    title: "Loadouts",
    ids: ["loadout0", "loadout1", "loadout2", "loadout3"],
  },
];

/** Words players search for that an action's name does not contain. */
const SEARCH_HINTS: Partial<Record<BindActionId, string>> = {
  attack: "shoot fire mouse",
  attack2: "alt fire zoom scope airblast",
  attack3: "mvm canteen",
  lastdisguise: "spy",
  activatecharge: "medic uber ubercharge",
  actionslot: "canteen grappling spellbook",
  slot6: "grapple",
  spray: "logo",
  ready: "mvm",
  showscores: "tab score",
  voice: "mic push to talk",
  chat: "say all",
  console: "tilde",
};

const KEY_LABELS: Record<string, string> = {
  space: "Space",
  ctrl: "Ctrl",
  shift: "Shift",
  alt: "Alt",
  tab: "Tab",
  enter: "Enter",
  escape: "Esc",
  backspace: "Backspace",
  capslock: "Caps Lock",
  ins: "Insert",
  del: "Delete",
  home: "Home",
  end: "End",
  pgup: "Page Up",
  pgdn: "Page Down",
  uparrow: "Up",
  downarrow: "Down",
  leftarrow: "Left",
  rightarrow: "Right",
  rshift: "Right Shift",
  rctrl: "Right Ctrl",
  ralt: "Right Alt",
  pause: "Pause",
  scrolllock: "Scroll Lock",
  numlock: "Num Lock",
  lwin: "Left Windows",
  rwin: "Right Windows",
  app: "Menu",
  semicolon: ";",
  mwheelup: "Wheel up",
  mwheeldown: "Wheel down",
  kp_ins: "Num 0",
  kp_end: "Num 1",
  kp_downarrow: "Num 2",
  kp_pgdn: "Num 3",
  kp_leftarrow: "Num 4",
  kp_5: "Num 5",
  kp_rightarrow: "Num 6",
  kp_home: "Num 7",
  kp_uparrow: "Num 8",
  kp_pgup: "Num 9",
  kp_del: "Num .",
  kp_slash: "Num /",
  kp_multiply: "Num *",
  kp_minus: "Num -",
  kp_plus: "Num +",
  kp_enter: "Num Enter",
};

/** A Source key name as players read it on a keyboard: `kp_end` is "Num 1". */
export function bindKeyLabel(key: string): string {
  const lower = canonicalBindKey(key);
  if (KEY_LABELS[lower]) return KEY_LABELS[lower];
  const mouse = /^mouse([1-5])$/.exec(lower);
  if (mouse) return `Mouse ${mouse[1]}`;
  return lower.length === 1 || /^f\d{1,2}$/.test(lower) ? lower.toUpperCase() : lower;
}

/**
 * Actions matching every word of a search, by name, group, command or a key
 * already bound to it, so "mouse4" finds whatever that button does.
 */
export function searchBindActions(
  query: string,
  keysFor: (id: BindActionId) => readonly string[],
): Set<BindActionId> {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = new Set<BindActionId>();
  for (const group of BIND_GROUPS) {
    for (const id of group.ids) {
      const action = bindActionById(id);
      if (!action) continue;
      const keys = keysFor(id);
      const haystack = [
        action.label,
        group.title,
        action.command,
        SEARCH_HINTS[id] ?? "",
        ...keys,
        ...keys.map(bindKeyLabel),
      ]
        .join(" ")
        .toLowerCase();
      if (words.every((word) => haystack.includes(word))) matches.add(id);
    }
  }
  return matches;
}

export type BindMap = Map<string, string> | Record<string, string>;
export type BindSourceMap = Record<string, { file: string; line: number }>;

const ACTION_IDS = new Set<string>(BIND_ACTIONS.map((action) => action.id));

const COMMAND_TO_ACTION = new Map<string, BindAction>(
  BIND_ACTIONS.map((action) => [normalizeBindCommand(action.command), action]),
);

/**
 * TF2's own key names (lowercase), from the table in `bin/x64/inputsystem.dll`
 * that Valve's `config_default.cfg` also uses. The engine refuses any other
 * name with "isn't a valid key", so the recorder writes only these.
 */
export const TF2_KEY_NAMES: ReadonlySet<string> = new Set([
  ..."0123456789abcdefghijklmnopqrstuvwxyz",
  "kp_ins",
  "kp_end",
  "kp_downarrow",
  "kp_pgdn",
  "kp_leftarrow",
  "kp_5",
  "kp_rightarrow",
  "kp_home",
  "kp_uparrow",
  "kp_pgup",
  "kp_slash",
  "kp_multiply",
  "kp_minus",
  "kp_plus",
  "kp_enter",
  "kp_del",
  "[",
  "]",
  "semicolon",
  "'",
  "`",
  ",",
  ".",
  "/",
  "\\",
  "-",
  "=",
  "enter",
  "space",
  "backspace",
  "tab",
  "capslock",
  "numlock",
  "escape",
  "scrolllock",
  "ins",
  "del",
  "home",
  "end",
  "pgup",
  "pgdn",
  "pause",
  "shift",
  "rshift",
  "alt",
  "ralt",
  "ctrl",
  "rctrl",
  "lwin",
  "rwin",
  "app",
  "uparrow",
  "leftarrow",
  "downarrow",
  "rightarrow",
  ...Array.from({ length: 12 }, (_, index) => `f${index + 1}`),
  "capslocktoggle",
  "numlocktoggle",
  "scrolllocktoggle",
  "mouse1",
  "mouse2",
  "mouse3",
  "mouse4",
  "mouse5",
  "mwheelup",
  "mwheeldown",
]);

/**
 * Spellings execs 0.2.0 and earlier recorded for punctuation keys. TF2 has no
 * such keys, so these binds never worked; they are read as the key the player
 * pressed and written back with TF2's name.
 */
const LEGACY_KEY_NAMES: Readonly<Record<string, string>> = {
  semicolin: "semicolon",
  apostrophe: "'",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  minus: "-",
  equal: "=",
};

/** A bind key as TF2 names it: lowercase, with older execs spellings repaired. */
export function canonicalBindKey(key: string): string {
  const lower = key.trim().toLowerCase();
  return LEGACY_KEY_NAMES[lower] ?? lower;
}

const CODE_TO_SOURCE: Record<string, string> = {
  Space: "space",
  ShiftLeft: "shift",
  ShiftRight: "rshift",
  ControlLeft: "ctrl",
  ControlRight: "rctrl",
  AltLeft: "alt",
  AltRight: "ralt",
  MetaLeft: "lwin",
  MetaRight: "rwin",
  OSLeft: "lwin",
  OSRight: "rwin",
  ContextMenu: "app",
  Pause: "pause",
  ScrollLock: "scrolllock",
  NumLock: "numlock",
  Tab: "tab",
  Enter: "enter",
  NumpadEnter: "kp_enter",
  Escape: "escape",
  Backspace: "backspace",
  Semicolon: "semicolon",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Quote: "'",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  CapsLock: "capslock",
  Insert: "ins",
  Delete: "del",
  Home: "home",
  End: "end",
  PageUp: "pgup",
  PageDown: "pgdn",
  ArrowUp: "uparrow",
  ArrowDown: "downarrow",
  ArrowLeft: "leftarrow",
  ArrowRight: "rightarrow",
  Mouse0: "mouse1",
  Mouse1: "mouse2",
  Mouse2: "mouse3",
  Mouse3: "mouse4",
  Mouse4: "mouse5",
  Numpad0: "kp_ins",
  Numpad1: "kp_end",
  Numpad2: "kp_downarrow",
  Numpad3: "kp_pgdn",
  Numpad4: "kp_leftarrow",
  Numpad5: "kp_5",
  Numpad6: "kp_rightarrow",
  Numpad7: "kp_home",
  Numpad8: "kp_uparrow",
  Numpad9: "kp_pgup",
  NumpadDecimal: "kp_del",
  NumpadDivide: "kp_slash",
  NumpadMultiply: "kp_multiply",
  NumpadSubtract: "kp_minus",
  NumpadAdd: "kp_plus",
};

const NUMPAD_KEY_TO_SOURCE: Record<string, string> = {
  "0": "kp_ins",
  "1": "kp_end",
  "2": "kp_downarrow",
  "3": "kp_pgdn",
  "4": "kp_leftarrow",
  "5": "kp_5",
  "6": "kp_rightarrow",
  "7": "kp_home",
  "8": "kp_uparrow",
  "9": "kp_pgup",
  Insert: "kp_ins",
  End: "kp_end",
  ArrowDown: "kp_downarrow",
  PageDown: "kp_pgdn",
  ArrowLeft: "kp_leftarrow",
  Clear: "kp_5",
  ArrowRight: "kp_rightarrow",
  Home: "kp_home",
  ArrowUp: "kp_uparrow",
  PageUp: "kp_pgup",
  Delete: "kp_del",
  ".": "kp_del",
  "/": "kp_slash",
  "*": "kp_multiply",
  "-": "kp_minus",
  "+": "kp_plus",
  Enter: "kp_enter",
};

const PUNCTUATION_KEY_TO_SOURCE: Record<string, string> = {
  ";": "semicolon",
  ":": "semicolon",
  ",": ",",
  "<": ",",
  ".": ".",
  ">": ".",
  "/": "/",
  "?": "/",
  "\\": "\\",
  "|": "\\",
  "'": "'",
  '"': "'",
  "-": "-",
  _: "-",
  "=": "=",
  "+": "=",
  "[": "[",
  "{": "[",
  "]": "]",
  "}": "]",
  "`": "`",
  "~": "`",
};

const DOM_KEY_LOCATION_RIGHT = 2;
const DOM_KEY_LOCATION_NUMPAD = 3;
// DOM orders the middle and right buttons as 1 and 2, while Source names
// right-click mouse2 and middle-click mouse3.
const DOM_MOUSE_BUTTON_TO_SOURCE = ["mouse1", "mouse3", "mouse2", "mouse4", "mouse5"] as const;

for (let index = 1; index <= 12; index += 1) {
  CODE_TO_SOURCE[`F${index}`] = `f${index}`;
}

export function isBindActionId(value: string): value is BindActionId {
  return ACTION_IDS.has(value);
}

export function bindActionById(id: string): BindAction | undefined {
  return BIND_ACTIONS.find((action) => action.id === id);
}

/** The pane action a bind command runs, when it is one of ours. */
export function bindActionForCommand(command: string): BindAction | undefined {
  return COMMAND_TO_ACTION.get(normalizeBindCommand(command));
}

export function normalizeBindCommand(command: string): string {
  return command.trim().replace(/\s+/g, " ").toLowerCase();
}

export function canRecordBinds(running: boolean, busy: boolean): boolean {
  return canWrite(running, busy);
}

/** Source key name for a `KeyboardEvent.code`, or `Mouse0`–`Mouse4`. */
export function sourceKeyFromCode(code: string): string | null {
  if (CODE_TO_SOURCE[code]) {
    return CODE_TO_SOURCE[code];
  }
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3).toLowerCase();
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  return null;
}

/** Shown when a pressed key has no TF2 source name; cleared after this long. */
export const UNBINDABLE_KEY_MESSAGE = "That key can't be bound in TF2.";
export const UNBINDABLE_KEY_NOTICE_MS = 2000;

/**
 * What the recorder should do with the key it just resolved.
 *
 * `null` means the key is outside TF2's table (F13+, media keys, the Windows
 * key, a 6th mouse button…). Swallowing it leaves the row stuck on "Waiting for
 * input" with no explanation, so it gets a notice and the recorder keeps
 * listening.
 */
export type RecorderOutcome =
  { kind: "unbindable"; message: string } | { kind: "cancel" } | { kind: "bind"; key: string };

export function recorderOutcomeForKey(key: string | null): RecorderOutcome {
  if (key === null) {
    return { kind: "unbindable", message: UNBINDABLE_KEY_MESSAGE };
  }
  if (key === "escape") {
    return { kind: "cancel" };
  }
  return { kind: "bind", key };
}

export function sourceKeyFromMouseButton(button: number): string | null {
  return DOM_MOUSE_BUTTON_TO_SOURCE[button] ?? null;
}

export function sourceKeyFromWheelDelta(deltaY: number): "mwheelup" | "mwheeldown" | null {
  if (deltaY < 0) {
    return "mwheelup";
  }
  if (deltaY > 0) {
    return "mwheeldown";
  }
  return null;
}

export function sourceKeyFromKeyboardEvent(event: {
  code?: string;
  key?: string;
  location?: number;
  repeat?: boolean;
}): string | null {
  if (event.repeat) {
    return null;
  }
  const fromCode = sourceKeyFromCode(event.code ?? "");
  return fromCode ?? sourceKeyFromKey(event.key ?? "", event.location);
}

/** Fallback for WebViews that report an empty or `Unidentified` code. */
export function sourceKeyFromKey(key: string, location = 0): string | null {
  if (location === DOM_KEY_LOCATION_NUMPAD && NUMPAD_KEY_TO_SOURCE[key]) {
    return NUMPAD_KEY_TO_SOURCE[key];
  }
  const right = location === DOM_KEY_LOCATION_RIGHT;
  const named: Record<string, string> = {
    " ": "space",
    Spacebar: "space",
    Shift: right ? "rshift" : "shift",
    Control: right ? "rctrl" : "ctrl",
    Alt: right ? "ralt" : "alt",
    AltGraph: "ralt",
    Meta: right ? "rwin" : "lwin",
    OS: right ? "rwin" : "lwin",
    ContextMenu: "app",
    Pause: "pause",
    ScrollLock: "scrolllock",
    NumLock: "numlock",
    Tab: "tab",
    Enter: "enter",
    Escape: "escape",
    Backspace: "backspace",
    CapsLock: "capslock",
    Insert: "ins",
    Delete: "del",
    Home: "home",
    End: "end",
    PageUp: "pgup",
    PageDown: "pgdn",
    ArrowUp: "uparrow",
    ArrowDown: "downarrow",
    ArrowLeft: "leftarrow",
    ArrowRight: "rightarrow",
  };
  if (named[key]) {
    return named[key];
  }
  if (PUNCTUATION_KEY_TO_SOURCE[key]) {
    return PUNCTUATION_KEY_TO_SOURCE[key];
  }
  if (/^[a-z0-9]$/i.test(key)) {
    return key.toLowerCase();
  }
  if (/^F(?:[1-9]|1[0-2])$/i.test(key)) {
    return key.toLowerCase();
  }
  return null;
}

export function ownedCfgPath(layer: BindsLayer, fileName: string): string {
  return layer === "comfig" ? `tf/cfg/overrides/${fileName}` : `tf/cfg/${fileName}`;
}

export function bindsFilePath(layer: BindsLayer): string {
  return ownedCfgPath(layer, `${EXECS_BINDS_STEM}.cfg`);
}

export const MANAGED_EXEC_STEMS: ManagedExecStem[] = [EXECS_BINDS_STEM, EXECS_GAMEPLAY_STEM];

/** Where a managed cfg lives for the layer, by stem. */
export function managedCfgPath(layer: BindsLayer, fileStem: ManagedExecStem): string {
  return ownedCfgPath(layer, `${fileStem}.cfg`);
}

export function autoexecFilePath(layer: BindsLayer): string {
  return ownedCfgPath(layer, "autoexec.cfg");
}

function bindEntries(binds: BindMap): Array<[string, string]> {
  return binds instanceof Map ? [...binds.entries()] : Object.entries(binds);
}

export function actionBindings(
  binds: BindMap,
  sources: BindSourceMap,
  managedText: string,
  managedPath: string,
  actionId: BindActionId,
): Array<{ key: string; source: { file: string; line: number } | null; owned: boolean }> {
  const action = bindActionById(actionId);
  if (!action) return [];
  const wanted = normalizeBindCommand(action.command);
  const ownedKeys = new Set(
    ownedManagedBindKeys(managedText)
      .filter((bind) => bind.actionId === actionId)
      .map((bind) => bind.key),
  );
  return bindEntries(binds).flatMap(([key, command]) => {
    if (normalizeBindCommand(command) !== wanted) return [];
    const normalizedKey = canonicalBindKey(key);
    const source = sources[normalizedKey] ?? sources[key.toLowerCase()] ?? null;
    const owned =
      ownedKeys.has(normalizedKey) &&
      (source === null || source.file.toLowerCase() === managedPath.toLowerCase());
    return [{ key: normalizedKey, source, owned }];
  });
}

/** Only a completed absorb that observed config.cfg drift may update managed binds. */
export function shouldSyncTrackedBinds(bindSyncRequest: number | null, running: boolean): boolean {
  return bindSyncRequest !== null && !running;
}

/** Only a standalone, uncommented known-action bind belongs to the Binds pane. */
function ownedBindLine(raw: string): { actionId: BindActionId; key: string } | null {
  const commands = parseCommands(raw, "execs_binds.cfg");
  if (commands.length !== 1) return null;
  const command = commands[0];
  if (
    command.name !== "bind" ||
    command.args.length < 2 ||
    command.tokens.some((token) => !token.closed) ||
    raw.slice(command.to).trim() !== ""
  ) {
    return null;
  }
  const action = COMMAND_TO_ACTION.get(normalizeBindCommand(command.args.slice(1).join(" ")));
  return action ? { actionId: action.id, key: canonicalBindKey(command.args[0]) } : null;
}

export const CUSTOM_BIND_MARKER = "// execs:custom-bind";

function ownedCustomBindLine(raw: string): { key: string; command: string } | null {
  const commands = parseCommands(raw, "execs_binds.cfg");
  if (commands.length !== 1) return null;
  const command = commands[0];
  if (
    command.name !== "bind" ||
    command.args.length !== 2 ||
    command.tokens.some((token) => !token.closed) ||
    raw.slice(command.to).trim() !== CUSTOM_BIND_MARKER
  )
    return null;
  return { key: canonicalBindKey(command.args[0]), command: command.args[1] };
}

export function ownedCustomBinds(text: string): Array<{ key: string; command: string }> {
  return fileLines(text).flatMap((line) => {
    const bind = ownedCustomBindLine(line);
    return bind ? [bind] : [];
  });
}

/** Source cfg quotes do not escape quotes inside a bind payload. */
export function validateCustomBind(
  command: string,
  key = "f12",
): { problem: string | null; findings: Finding[] } {
  if (!command.trim()) return { problem: "Enter a command, like say gg.", findings: [] };
  if (command.length > 1024) return { problem: "Use 1,024 characters or fewer.", findings: [] };
  if (
    [...command].some(
      (char) => char === '"' || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    return {
      problem:
        "Use one line without double quotes or control characters. Edit more complex scripts in Files.",
      findings: [],
    };
  if (parseCommands(command, "custom.cfg").length === 0)
    return { problem: "Enter a command, not just a comment.", findings: [] };
  const result = lint([{ path: "autoexec.cfg", text: `bind ${quoteBindKey(key)} "${command}"` }], {
    trust: "self",
  });
  const problem = !result.safetyComplete
    ? "This command could not be fully checked. Edit it in Files."
    : (result.findings.find((finding) => finding.tier === "block")?.message ?? null);
  return { problem, findings: result.findings };
}

export function applyCustomBind(text: string, key: string, command: string): string {
  const wanted = canonicalBindKey(key);
  if (
    !wanted ||
    wanted === "escape" ||
    !TF2_KEY_NAMES.has(wanted) ||
    validateCustomBind(command, wanted).problem
  )
    return text;
  const kept = fileLines(text)
    .filter(
      (line) =>
        ownedBindLine(line)?.key !== wanted &&
        ownedUnbindLine(line) !== wanted &&
        ownedCustomBindLine(line)?.key !== wanted,
    )
    .join("");
  return appendManagedLines(kept, [
    `bind ${quoteBindKey(wanted)} "${command.trim()}" ${CUSTOM_BIND_MARKER}`,
  ]);
}

export function removeOwnedCustomBind(text: string, key: string): string {
  return fileLines(text)
    .filter((line) => ownedCustomBindLine(line)?.key !== canonicalBindKey(key))
    .join("");
}

/** A standalone `unbind <key>` line clears one key for the Binds pane. */
function ownedUnbindLine(raw: string): string | null {
  const commands = parseCommands(raw, "execs_binds.cfg");
  if (commands.length !== 1) return null;
  const command = commands[0];
  if (
    command.name !== "unbind" ||
    command.args.length !== 1 ||
    command.tokens.some((token) => !token.closed) ||
    raw.slice(command.to).trim() !== ""
  ) {
    return null;
  }
  return canonicalBindKey(command.args[0]);
}

/** Keys the pane cleared with its own standalone `unbind` lines. */
export function ownedManagedUnbindKeys(text: string): string[] {
  return fileLines(text).flatMap((line) => {
    const key = ownedUnbindLine(line);
    return key ? [key] : [];
  });
}

function fileLines(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n|\n|\r|$)/g)?.filter(Boolean) ?? [];
}

function fileNewline(text: string): string {
  return text.includes("\r\n") ? "\r\n" : text.includes("\r") ? "\r" : "\n";
}

export function ownedManagedBindKeys(text: string): Array<{ actionId: BindActionId; key: string }> {
  return fileLines(text).flatMap((line) => {
    const owned = ownedBindLine(line);
    return owned ? [owned] : [];
  });
}

function appendManagedLines(text: string, lines: string[]): string {
  if (lines.length === 0) return text;
  const newline = fileNewline(text);
  const prefix = text || `${MANAGED_BINDS_HEADER}${newline}`;
  const separator = /[\r\n]$/.test(prefix) ? "" : newline;
  return `${prefix}${separator}${lines.join(newline)}${newline}`;
}

const KEY = "key:";
const ORDER = "order";

/**
 * The managed file as lines that change on their own: one key each, or a line
 * of the player's own. Joined again they are the same file.
 */
export function bindParts(text: string): Parts {
  const parts: Record<string, unknown> = {};
  for (const line of fileLines(text)) {
    const key = ownedBindLine(line)?.key ?? ownedUnbindLine(line) ?? ownedCustomBindLine(line)?.key;
    const name = key ? KEY + key : `line:${withoutEnd(line)}`;
    let free = name;
    for (let count = 2; free in parts; count += 1) free = `${name}#${count}`;
    parts[free] = line;
  }
  return { ...parts, [ORDER]: Object.keys(parts) };
}

/** Lines that no longer have a place come last, where a later line wins. */
export function bindText(parts: Parts): string {
  const known = ((parts[ORDER] ?? []) as string[]).filter((name) => name in parts);
  const added = Object.keys(parts).filter((name) => name !== ORDER && !known.includes(name));
  const lines = [...known, ...added].map((name) => parts[name] as string);
  const newline = fileNewline(lines.join(""));
  return lines
    .map((line, index) =>
      index < lines.length - 1 && !/[\r\n]$/.test(line) ? line + newline : line,
    )
    .join("");
}

export const BIND_RULES: SettingRules = {
  key: (_name, value) => (typeof value === "string" ? withoutEnd(value) : value),
  follows: (name) => !name.startsWith(KEY),
};

const withoutEnd = (line: string) => line.replace(/[\r\n]+$/, "");

/** Rewrites pane-owned standalone lines while retaining every other line's bytes. */
function replaceOwnedLines(text: string, lines: string[]): string {
  const preserved = fileLines(text)
    .filter((line) => ownedBindLine(line) === null)
    .join("");
  // The pane's assignments run last so a retained custom command cannot
  // silently undo a choice made in Binds.
  return appendManagedLines(preserved, lines);
}

/** Remove one key owned by this pane, leaving custom lines untouched. */
export function removeOwnedManagedBind(text: string, actionId: BindActionId, key: string): string {
  return fileLines(text)
    .filter((line) => {
      const owned = ownedBindLine(line);
      return owned?.actionId !== actionId || owned.key !== canonicalBindKey(key);
    })
    .join("");
}

/**
 * Clear one key: drop the pane's own lines for it and add one standalone
 * `unbind`. The managed file runs after config.cfg, so this also silences an
 * inherited binding instead of letting it return. Never `unbindall`.
 */
export function clearManagedKey(text: string, key: string): string {
  const wanted = canonicalBindKey(key);
  if (!wanted) return text;
  const kept = fileLines(text)
    .filter(
      (line) =>
        ownedBindLine(line)?.key !== wanted &&
        ownedUnbindLine(line) !== wanted &&
        ownedCustomBindLine(line)?.key !== wanted,
    )
    .join("");
  return appendManagedLines(kept, [`unbind ${quoteBindKey(wanted)}`]);
}

function quoteCfgToken(value: string): string {
  return /[\s"]/.test(value) ? `"${value}"` : value;
}

/**
 * Punctuation keys are quoted the way TF2's own config.cfg writes them: an
 * unquoted `'` splits the console line.
 */
export function quoteBindKey(key: string): string {
  return /^[a-z0-9_]+$/i.test(key) ? key : `"${key}"`;
}

export function serializeManagedBinds(actionKeys: Partial<Record<BindActionId, string>>): string {
  const lines = [MANAGED_BINDS_HEADER];
  const usedKeys = new Set<string>();
  for (const action of BIND_ACTIONS) {
    const raw = actionKeys[action.id];
    const key = raw ? canonicalBindKey(raw) : "";
    if (!key || usedKeys.has(key)) {
      continue;
    }
    usedKeys.add(key);
    lines.push(`bind ${quoteBindKey(key)} ${quoteCfgToken(action.command)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function applyRecordedBind(
  currentFile: string,
  actionId: string,
  sourceKey: string,
): string {
  if (!isBindActionId(actionId)) {
    return currentFile;
  }
  const key = canonicalBindKey(sourceKey);
  if (!key || key === "escape") {
    return currentFile;
  }
  const owned = ownedManagedBindKeys(currentFile);
  if (owned.some((bind) => bind.actionId === actionId && bind.key === key)) return currentFile;
  // A key has one final payload. Reusing a pane-owned key moves that key to
  // the new action, but does not remove the action's other keys.
  // A pane-owned unbind for this key is replaced by the new assignment.
  const withoutClaim = fileLines(currentFile)
    .filter(
      (line) =>
        ownedBindLine(line)?.key !== key &&
        ownedUnbindLine(line) !== key &&
        ownedCustomBindLine(line)?.key !== key,
    )
    .join("");
  const action = bindActionById(actionId);
  return action
    ? appendManagedLines(withoutClaim, [
        `bind ${quoteBindKey(key)} ${quoteCfgToken(action.command)}`,
      ])
    : currentFile;
}

/** Keys whose config.cfg bind TF2 changed in one game session; `null` means it removed the bind. */
export type ConfigBindChanges = Map<string, string | null> | Record<string, string | null>;

/**
 * Follow rebinds made in TF2's own options. Only keys TF2 actually changed in
 * config.cfg are touched: a config.cfg that predates edits made in the Binds
 * pane must never put its older keys back over them.
 */
export function syncTrackedBindsFromConfig(
  currentFile: string,
  changes: ConfigBindChanges,
): string {
  const changed = new Map(
    (changes instanceof Map ? [...changes.entries()] : Object.entries(changes)).map(
      ([key, command]) => [canonicalBindKey(key), command] as const,
    ),
  );
  // A menu rebind/removal retires our explicit custom override. Unmarked
  // user-authored custom lines retain their previous byte-preserving policy.
  // A key bound again in TF2 after the pane cleared it keeps its new binding.
  const kept = fileLines(currentFile)
    .filter((line) => {
      const custom = ownedCustomBindLine(line);
      if (custom && changed.has(custom.key)) return changed.get(custom.key) === custom.command;
      const unbind = ownedUnbindLine(line);
      return unbind === null || !changed.has(unbind) || changed.get(unbind) === null;
    })
    .join("");
  const customKeys = new Set(ownedCustomBinds(kept).map((bind) => bind.key));
  const current = ownedManagedBindKeys(kept);
  const next = [
    ...current.filter((bind) => !changed.has(bind.key)),
    ...[...changed].flatMap(([key, command]) => {
      const action =
        command === null ? undefined : COMMAND_TO_ACTION.get(normalizeBindCommand(command));
      return action && !customKeys.has(key) ? [{ actionId: action.id, key }] : [];
    }),
  ];
  const identity = (bindings: typeof next) =>
    bindings
      .map(({ actionId, key }) => `${actionId}:${key}`)
      .sort()
      .join("\n");
  if (currentFile.trim().length > 0 && identity(current) === identity(next)) return kept;
  const ordered = BIND_ACTIONS.flatMap((action) =>
    next
      .filter((bind) => bind.actionId === action.id)
      .map((bind) => `bind ${quoteBindKey(bind.key)} ${quoteCfgToken(action.command)}`),
  );
  return replaceOwnedLines(kept, ordered);
}

function execStem(target: string): string {
  const base = target.replace(/\\/g, "/").split("/").pop() ?? target;
  return base.replace(/\.cfg$/i, "").toLowerCase();
}

function execTargetOf(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .replace(/\.cfg$/i, "")
    .toLowerCase();
}

/** The engine resolves `exec` targets relative to tf/cfg no matter which file
 * issues them, so overrides-layer files must be addressed with the
 * `overrides/` prefix — a bare stem silently fails in game. */
export function managedExecTarget(layer: BindsLayer, fileStem: ManagedExecStem): string {
  return layer === "comfig" ? `overrides/${fileStem}` : fileStem;
}

export function autoexecHasExecLine(
  existingAutoexec: string,
  fileStem: ManagedExecStem,
  layer: BindsLayer,
): boolean {
  const target = managedExecTarget(layer, fileStem);
  for (const command of parseCommands(existingAutoexec, "autoexec.cfg")) {
    if (command.name === "exec" && command.args[0] && execTargetOf(command.args[0]) === target) {
      return true;
    }
  }
  return false;
}

export function ensureAutoexecExecLine(
  existingAutoexec: string,
  fileStem: ManagedExecStem,
  layer: BindsLayer,
): string {
  const line = `exec ${managedExecTarget(layer, fileStem)} ${MANAGED_EXEC_COMMENT}`;
  // Migrate managed lines whose target no longer resolves (a bare stem
  // written before the layer prefix fix, or a stale prefix after a layer
  // change) to the correct spelling in place.
  let migrated = false;
  const rewritten = existingAutoexec
    .split("\n")
    .map((raw) => {
      if (!raw.trim().endsWith(MANAGED_EXEC_COMMENT)) {
        return raw;
      }
      const commands = [...parseCommands(raw, "autoexec.cfg")];
      const command = commands[0];
      if (
        commands.length === 1 &&
        command.name === "exec" &&
        command.args[0] &&
        execStem(command.args[0]) === fileStem &&
        raw.trim() !== line
      ) {
        migrated = true;
        return line;
      }
      return raw;
    })
    .join("\n");
  const text = migrated ? rewritten : existingAutoexec;
  if (autoexecHasExecLine(text, fileStem, layer)) {
    return text;
  }
  const trimmed = text.replace(/\s+$/u, "");
  return trimmed.length > 0 ? `${trimmed}\n${line}\n` : `${line}\n`;
}
