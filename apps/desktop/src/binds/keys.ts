import {
  BIND_GROUPS,
  type BindActionId,
  bindActionForCommand,
  bindKeyLabel,
  normalizeBindCommand,
  TF2_KEY_NAMES,
} from "../lib/binds-ui";

/** A key of the drawing, sized in units of one letter key. */
export type DrawnKey = {
  key: string;
  /** What is printed on it. */
  cap: string;
  width?: number;
  /** Empty space before it. */
  after?: number;
};

const LETTERS = (text: string): DrawnKey[] =>
  [...text].map((key) => ({ key, cap: key.toUpperCase() }));
const F_KEYS = (from: number, after: number): DrawnKey[] =>
  [0, 1, 2, 3].map((step) => ({
    key: `f${from + step}`,
    cap: `F${from + step}`,
    after: step === 0 ? after : undefined,
  }));

/** The US layout, whose names TF2 uses for a key whatever is printed on it. */
export const KEYBOARD: readonly (readonly DrawnKey[])[] = [
  [{ key: "escape", cap: "Esc" }, ...F_KEYS(1, 1), ...F_KEYS(5, 0.5), ...F_KEYS(9, 0.5)],
  [...LETTERS("`1234567890-="), { key: "backspace", cap: "Back", width: 2 }],
  [
    { key: "tab", cap: "Tab", width: 1.5 },
    ...LETTERS("qwertyuiop[]"),
    { key: "\\", cap: "\\", width: 1.5 },
  ],
  [
    { key: "capslock", cap: "Caps", width: 1.75 },
    ...LETTERS("asdfghjkl"),
    { key: "semicolon", cap: ";" },
    { key: "'", cap: "'" },
    { key: "enter", cap: "Enter", width: 2.25 },
  ],
  [
    { key: "shift", cap: "Shift", width: 2.25 },
    ...LETTERS("zxcvbnm,./"),
    { key: "rshift", cap: "Shift", width: 2.75 },
  ],
  [
    { key: "ctrl", cap: "Ctrl", width: 1.25 },
    { key: "lwin", cap: "Win", width: 1.25 },
    { key: "alt", cap: "Alt", width: 1.25 },
    { key: "space", cap: "Space", width: 6.25 },
    { key: "ralt", cap: "Alt", width: 1.25 },
    { key: "rwin", cap: "Win", width: 1.25 },
    { key: "app", cap: "Menu", width: 1.25 },
    { key: "rctrl", cap: "Ctrl", width: 1.25 },
  ],
];

export const MOUSE: readonly DrawnKey[] = [
  { key: "mouse1", cap: "Mouse 1" },
  { key: "mouse2", cap: "Mouse 2" },
  { key: "mouse3", cap: "Mouse 3" },
  { key: "mwheelup", cap: "Wheel" },
  { key: "mwheeldown", cap: "Wheel" },
  { key: "mouse4", cap: "Mouse 4" },
  { key: "mouse5", cap: "Mouse 5" },
];

const DRAWN = new Set([...KEYBOARD.flat(), ...MOUSE].map(({ key }) => key));
const ORDER = [...TF2_KEY_NAMES];
/** In the order of the board they are on: the block above the arrows first, the numpad last. */
const BLOCKS = [
  "ins",
  "home",
  "pgup",
  "del",
  "end",
  "pgdn",
  "scrolllock",
  "pause",
  "leftarrow",
  "uparrow",
  "downarrow",
  "rightarrow",
];

const place = (key: string) => {
  const block = BLOCKS.indexOf(key);
  if (block >= 0) return block;
  const known = ORDER.indexOf(key);
  return BLOCKS.length + (known >= 0 ? known : ORDER.length);
};

/** Names too long for a key, as keyboards print them. */
const PRINTED: Readonly<Record<string, string>> = {
  ins: "Ins",
  del: "Del",
  pgup: "PgUp",
  pgdn: "PgDn",
  scrolllock: "ScrLk",
  numlock: "NumLk",
  kp_enter: "Num \u21b5",
};

/** Keys the drawing has no place for, such as the numpad's, in a steady order. */
export function keysOffTheDrawing(keys: Iterable<string>): DrawnKey[] {
  return [...new Set(keys)]
    .filter((key) => !DRAWN.has(key))
    .sort((a, b) => place(a) - place(b) || a.localeCompare(b))
    .map((key) => ({ key, cap: PRINTED[key] ?? bindKeyLabel(key) }));
}

/** What fits on a key where the action's name does not. */
const SHORT: Partial<Record<BindActionId, string>> = {
  moveleft: "Left",
  moveright: "Right",
  attack: "Attack",
  attack2: "Alt-fire",
  attack3: "Special",
  invprev: "Prev weapon",
  invnext: "Next weapon",
  slot1: "Primary",
  slot2: "Second",
  slot3: "Melee",
  slot4: "Slot 4",
  slot5: "Slot 5",
  slot6: "Slot 6",
  voice: "Talk",
  chat: "Chat",
  voicemenu1: "Voice 1",
  voicemenu2: "Voice 2",
  voicemenu3: "Voice 3",
  actionslot: "Use item",
  dropitem: "Drop",
  showscores: "Scores",
  ready: "Ready",
  changeclass: "Class",
  changeteam: "Team",
  character: "Loadout",
  backpack: "Items",
  console: "Console",
  contracts: "Contract",
  screenshot: "Picture",
  teleporterhere: "Tele here!",
  dispenserhere: "Disp. here!",
  build2: "Build sentry",
  destroy2: "Destroy sentry",
  build0: "Build disp.",
  destroy0: "Destroy disp.",
  build1: "Build entry",
  destroy1: "Destroy entry",
  buildexit: "Build exit",
  destroyexit: "Destroy exit",
};

/** Commands TF2 binds by itself that are no action here. */
const TF2_OWN: Readonly<Record<string, { name: string; short?: string }>> = {
  cancelselect: { name: "Game menu", short: "Menu" },
  escape: { name: "Game menu", short: "Menu" },
  slot7: { name: "Weapon slot 7", short: "Slot 7" },
  slot8: { name: "Weapon slot 8", short: "Slot 8" },
  slot9: { name: "Weapon slot 9", short: "Slot 9" },
  slot10: { name: "Weapon slot 10", short: "Slot 10" },
  "+moveup": { name: "Swim up" },
  "+movedown": { name: "Swim down" },
  "+strafe": { name: "Strafe" },
  "+lookup": { name: "Look up" },
  "+lookdown": { name: "Look down" },
  "+klook": { name: "Keyboard look", short: "Key look" },
  centerview: { name: "Center view" },
  pause: { name: "Pause" },
  disguiseteam: { name: "Disguise team", short: "Spy team" },
  "+showroundinfo": { name: "Round info" },
  show_matchmaking: { name: "Find a game" },
  save_replay: { name: "Save replay" },
  replay_togglereplaytips: { name: "Replay tips" },
  abuse_report_queue: { name: "Report a player", short: "Report" },
  "quit prompt": { name: "Quit" },
  cl_trigger_first_notification: { name: "Accept notice", short: "Accept" },
  cl_decline_first_notification: { name: "Decline notice", short: "Decline" },
  vr_toggle: { name: "VR" },
  vr_reset_home_pos: { name: "Reset VR" },
};

/** What a key with this command does, in full. */
export function bindName(command: string): string {
  return (
    bindActionForCommand(command)?.label ??
    TF2_OWN[normalizeBindCommand(command)]?.name ??
    command.trim()
  );
}

/** The same in as few letters as a key has room for. */
export function bindWord(command: string): string {
  const action = bindActionForCommand(command);
  if (action)
    return (
      SHORT[action.id] ??
      action.label
        .replace(/^Disguise as /, "")
        .replace("Engineer", "Engie")
        .replace("Demoman", "Demo")
    );
  const own = TF2_OWN[normalizeBindCommand(command)];
  return own?.short ?? own?.name ?? command.trim();
}

const MAIN = new Set<BindActionId>(
  BIND_GROUPS.filter(({ id }) => ["movement", "combat", "weapons"].includes(id)).flatMap(
    ({ ids }) => ids,
  ),
);

/** Whether it moves, fights or changes weapon. */
export function isMainBind(command: string): boolean {
  const action = bindActionForCommand(command);
  return action !== undefined && MAIN.has(action.id);
}

/** A key as it is drawn below `root`; its name can have signs a selector would need escaped. */
export function drawnKey(root: ParentNode | null | undefined, key: string): HTMLElement | null {
  const keys = root?.querySelectorAll<HTMLElement>("[data-key]") ?? [];
  return [...keys].find((entry) => entry.dataset.key === key) ?? null;
}

export type Way = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";
type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** The key an arrow goes to from the one at `from`, or -1 at the edge. */
export function keyBeside(boxes: readonly Box[], from: number, way: Way): number {
  const here = boxes[from];
  if (!here) return -1;
  const across = way === "ArrowLeft" || way === "ArrowRight";
  const forward = way === "ArrowRight" || way === "ArrowDown" ? 1 : -1;
  const [start, end, sideStart, sideEnd] = across
    ? (["left", "right", "top", "bottom"] as const)
    : (["top", "bottom", "left", "right"] as const);
  const middle = (box: Box) => (box[start] + box[end]) / 2;
  let best = -1;
  let least = Number.POSITIVE_INFINITY;
  boxes.forEach((box, index) => {
    const along = (middle(box) - middle(here)) * forward;
    if (along <= 1) return;
    const aside = Math.max(0, box[sideStart] - here[sideEnd], here[sideStart] - box[sideEnd]);
    if (across && aside > 0) return;
    const off = Math.abs(box[sideStart] + box[sideEnd] - here[sideStart] - here[sideEnd]) / 2;
    const cost = along + aside * 3 + off * (across ? 0.5 : 0.05);
    if (cost < least) {
      least = cost;
      best = index;
    }
  });
  return best;
}
