import type { KeyFace } from "../binds/Board";
import { type Choice, type ChoiceGroup, rankChoices, type TypedCommand } from "../binds/choices";
import { canonicalBindKey } from "./binds-ui";
import type { DeadlockBindsConfig } from "./bridge";
import {
  cloneDeadlockActionBind,
  DEADLOCK_BIND_ACTIONS,
  DEADLOCK_BIND_GROUPS,
  type DeadlockBindActionDef,
  type DeadlockBindsDraft,
  effectiveActionBind,
  formatDeadlockKeyChord,
  searchDeadlockBindActions,
} from "./deadlock-binds-ui";

/** An action has room for two keys. */
export type DeadlockSlot = "primary" | "secondary";

/** One of the things a key does. */
export type DeadlockUse = {
  id: string;
  /** Deadlock's name for the key. */
  key: string;
  modifier?: string;
  /** Set in the profile, not in Deadlock. */
  owned: boolean;
} & (
  | { kind: "action"; action: DeadlockBindActionDef; slot: DeadlockSlot }
  | { kind: "command"; command: string }
);

const isSet = (key: string | undefined): key is string => Boolean(key && key !== "NONE");

/** The name of a key on the drawing. */
export const deadlockKeyId = canonicalBindKey;

/** The keys of an action, the first one first. */
export function deadlockKeysOf(
  action: DeadlockBindActionDef,
  draft: DeadlockBindsConfig,
  live: DeadlockBindsConfig,
): (DeadlockUse & { kind: "action" })[] {
  const bind = effectiveActionBind(action, draft, live);
  const owned = draft.actions?.[action.id] !== undefined;
  const use = (slot: DeadlockSlot, key: string | undefined, modifier: string | undefined) =>
    isSet(key)
      ? [
          {
            id: `${action.id}:${slot}`,
            kind: "action" as const,
            action,
            slot,
            key,
            ...(modifier && modifier !== "NONE" ? { modifier } : {}),
            owned,
          },
        ]
      : [];
  return [
    ...use("primary", bind.key, bind.modifier),
    ...use("secondary", bind.key2, bind.modifier2),
  ];
}

const IN_A_MATCH = (use: DeadlockUse) =>
  use.kind === "command" || use.action.context === "gameplay";
/** By itself before together with another key, and in a match before anywhere else. */
const place = (use: DeadlockUse) =>
  (use.modifier ? 4 : 0) + (IN_A_MATCH(use) ? 0 : 2) + (use.kind === "command" ? 1 : 0);

/**
 * Everything each key does, by its name on the drawing. A command that was
 * taken off its key is still in the game's file until that is saved: `saved`
 * has the commands the profile held then.
 */
export function deadlockKeyUses(
  draft: DeadlockBindsDraft,
  live: DeadlockBindsDraft,
  saved: Readonly<Record<string, string>>,
): ReadonlyMap<string, readonly DeadlockUse[]> {
  const uses = new Map<string, DeadlockUse[]>();
  const add = (use: DeadlockUse) => {
    const id = deadlockKeyId(use.key);
    uses.set(id, [...(uses.get(id) ?? []), use]);
  };
  for (const action of DEADLOCK_BIND_ACTIONS) deadlockKeysOf(action, draft, live).forEach(add);
  const commands = Object.keys({ ...live.consoleBinds, ...draft.consoleBinds });
  for (const key of commands) {
    const own = draft.consoleBinds[key];
    const command = own ?? (saved[key] === undefined ? live.consoleBinds[key] : undefined);
    if (command) add({ id: "command", kind: "command", command, key, owned: own !== undefined });
  }
  for (const [key, all] of uses)
    uses.set(
      key,
      all.sort((a, b) => place(a) - place(b)),
    );
  return uses;
}

/** What fits on a key where the action's name does not. */
const SHORT: Readonly<Record<string, string>> = {
  MoveForward: "Forward",
  MoveBackwards: "Back",
  MoveLeft: "Left",
  MoveRight: "Right",
  Mantle: "Jump",
  Crouch: "Crouch",
  Attack: "Fire",
  ADS: "Zoom",
  AbilityMelee: "Melee",
  HeldItem: "Parry",
  AltCast: "Alt cast",
  CancelAbility: "Cancel",
  Ability4: "Ability 4",
  AbilityUpgrade1: "Upgrade",
  AbilityUpgrade2: "Upgrade",
  AbilityUpgrade3: "Upgrade",
  AbilityUpgrade4: "Upgrade",
  AbilityUpgradeRadial: "Upgrade wheel",
  Item1: "Item 1",
  Item2: "Item 2",
  Item3: "Item 3",
  Item4: "Item 4",
  OpenHeroSheet: "Shop",
  PurchaseQuickbuy: "Quickbuy",
  ShopBrowseBuilds: "Builds",
  ShopFocusSearch: "Search",
  ExtraInfo: "Info",
  PushToTalk: "Talk",
  PushToTalkParty: "Party talk",
  ChatTeam: "Team chat",
  Chat: "All chat",
  Ping: "Ping",
  ToggleMute: "Mute",
  Scoreboard: "Scores",
  DevConsole: "Console",
  Pause: "Pause",
  ReplayDeath: "Replay",
  CosmeticMenu: "Cosmetic",
  MinimapZoomIn: "Map in",
  MinimapZoomOut: "Map out",
  ToggleSpectatorCamera: "Camera",
  SpectatorNextTarget: "Next",
  SpectatorPrevTarget: "Previous",
  SpectatorToggleFreeCursor: "Cursor",
  Noclip: "Noclip",
};

const HELD: Readonly<Record<string, string>> = { ALT: "Alt", SHIFT: "Shift", CTRL: "Ctrl" };
const heldName = (use: DeadlockUse) => HELD[use.modifier ?? ""] ?? use.modifier;

/** What it does, in full. */
export const deadlockUseName = (use: DeadlockUse) =>
  use.kind === "command" ? use.command : use.action.label;
/** The same in as few letters as a key has room for. */
export const deadlockUseWord = (use: DeadlockUse) =>
  use.kind === "command" ? use.command : (SHORT[use.action.id] ?? use.action.label);
/** With the key that has to be held for it. */
export const withHeld = (use: DeadlockUse, text: string) =>
  use.modifier ? `${heldName(use)} + ${text}` : text;

const MAIN: readonly string[] = ["movement", "combat", "abilities"];

export function deadlockFace(uses: readonly DeadlockUse[] = []): KeyFace | undefined {
  if (uses.length === 0) return undefined;
  const words = (some: readonly DeadlockUse[]) => [...new Set(some.map(deadlockUseWord))];
  const alone = uses.filter(({ modifier }) => !modifier);
  // What it does in the shop or while spectating is in its menu.
  const inMatch = alone.filter(IN_A_MATCH);
  const held = uses.filter(({ modifier }) => modifier);
  return {
    name: uses.map((use) => withHeld(use, deadlockUseName(use))).join(", "),
    words: words(inMatch.length > 0 ? inMatch : alone),
    held:
      held.length > 0
        ? {
            key: [...new Set(held.map(heldName))].join(" "),
            word: held.length > 1 ? `+${held.length}` : deadlockUseWord(held[0]),
          }
        : undefined,
    main: uses.some(
      (use) =>
        use.kind === "action" &&
        (MAIN.includes(use.action.group) || /^Item\d$/.test(use.action.id)),
    ),
  };
}

/** Where each thing a key does is set, one to a line. */
export function deadlockKeyTitle(
  uses: readonly DeadlockUse[] = [],
  elsewhere: readonly string[] = [],
): string | undefined {
  const lines = uses.map(
    (use) => `${withHeld(use, deadlockUseName(use))} (set in ${use.owned ? "execs" : "Deadlock"})`,
  );
  if (elsewhere.length > 0) lines.push(`Also ${elsewhere.join(", ")}`);
  return lines.join("\n") || undefined;
}

const LISTED = new Set(DEADLOCK_BIND_ACTIONS.map(({ id }) => id));

/** What Deadlock's own file has on each key that this page has no setting for, by its name there. */
export function deadlockElsewhere(
  draft: DeadlockBindsDraft,
  live: DeadlockBindsDraft,
): ReadonlyMap<string, readonly string[]> {
  const names = new Map<string, string[]>();
  for (const [id, bind] of Object.entries({ ...live.actions, ...draft.actions })) {
    if (LISTED.has(id)) continue;
    const words = id.replace(/([a-z])([A-Z0-9])/g, "$1 $2").toLowerCase();
    for (const key of new Set([bind.key, bind.key2]))
      if (isSet(key))
        names.set(deadlockKeyId(key), [...(names.get(deadlockKeyId(key)) ?? []), words]);
  }
  return names;
}

export type DeadlockChoice = Choice &
  ({ kind: "action"; action: DeadlockBindActionDef } | { kind: "command"; command: string });

/** Everything a key can do, by kind, and with a search the closest names first. */
export function findDeadlockChoices(
  term: string,
  uses: ReadonlyMap<string, readonly DeadlockUse[]>,
  typed: TypedCommand,
  { byKey = false, commands = true }: { byKey?: boolean; commands?: boolean } = {},
): ChoiceGroup<DeadlockChoice>[] {
  const all = [...uses.values()].flat();
  const keysOf = (its: readonly DeadlockUse[]) => ({
    keys: [...new Set(its.map(({ key }) => deadlockKeyId(key)))],
    names: its.map(({ key, modifier }) => formatDeadlockKeyChord(key, modifier)),
  });
  const actionKeys = (action: DeadlockBindActionDef) =>
    keysOf(
      all
        .filter((use) => use.kind === "action" && use.action.id === action.id)
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  const choice = (action: DeadlockBindActionDef): DeadlockChoice => ({
    id: action.id,
    kind: "action",
    action,
    label: action.label,
    ...actionKeys(action),
  });
  const byCommand = new Map<string, (DeadlockUse & { kind: "command" })[]>();
  if (commands)
    for (const use of all)
      if (use.kind === "command") {
        const name = use.command.trim();
        byCommand.set(name, [...(byCommand.get(name) ?? []), use]);
      }
  const inUse = [...byCommand].map(
    ([name, its]): DeadlockChoice => ({
      id: `command:${name}`,
      kind: "command",
      command: its[0].command,
      label: its[0].command,
      ...keysOf(its),
    }),
  );
  const search = term.trim();
  if (!search) {
    return [
      ...DEADLOCK_BIND_GROUPS.map(({ id, title }) => ({
        title,
        choices: DEADLOCK_BIND_ACTIONS.filter(({ group }) => group === id).map(choice),
      })),
      { title: "Commands", choices: inUse },
    ].filter(({ choices }) => choices.length > 0);
  }
  const words = search.toLowerCase().split(/\s+/);
  const found = [
    ...searchDeadlockBindActions(search, (action) => (byKey ? actionKeys(action).names : [])).map(
      choice,
    ),
    ...inUse.filter(({ label, names }) => {
      const text = [label, ...(byKey ? names : [])].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    }),
  ];
  const same = `command:${search}`;
  return rankChoices(search, found, {
    typed,
    own:
      !commands || found.some(({ id }) => id === same)
        ? null
        : {
            id: "typed",
            kind: "command",
            command: search,
            label: search,
            keys: [],
            names: [],
            typed: true,
          },
    isCommand: ({ kind }) => kind === "command",
    byKey,
  });
}

/** Puts a key in one of an action's two places, or takes it from there. */
export function setDeadlockSlot(
  next: DeadlockBindsDraft,
  live: DeadlockBindsConfig,
  action: DeadlockBindActionDef,
  slot: DeadlockSlot,
  key: string,
  modifier?: string,
) {
  const bind = cloneDeadlockActionBind(effectiveActionBind(action, next, live));
  if (slot === "primary") {
    bind.key = key;
    bind.modifier = modifier;
  } else {
    bind.key2 = key;
    bind.modifier2 = modifier;
  }
  next.actions[action.id] = cloneDeadlockActionBind(bind);
}

/** Takes one thing off its key. A command Deadlock itself has stays there. */
export function clearDeadlockUse(
  next: DeadlockBindsDraft,
  live: DeadlockBindsConfig,
  use: DeadlockUse,
) {
  if (use.kind === "command") delete next.consoleBinds[use.key];
  else setDeadlockSlot(next, live, use.action, use.slot, "NONE");
}

/** The place an action has left for one more key; null when both are taken. */
export function freeDeadlockSlot(
  action: DeadlockBindActionDef,
  draft: DeadlockBindsConfig,
  live: DeadlockBindsConfig,
): DeadlockSlot | null {
  const taken = deadlockKeysOf(action, draft, live).map(({ slot }) => slot);
  return !taken.includes("primary") ? "primary" : !taken.includes("secondary") ? "secondary" : null;
}
