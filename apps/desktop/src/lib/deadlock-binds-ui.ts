import { type Finding, lint } from "@execs/cfglint";
import { bindKeyLabel } from "./binds-ui";
import type { DeadlockActionBind, DeadlockBindsConfig } from "./bridge";

export type DeadlockBindGroupId =
  "movement" | "combat" | "abilities" | "items" | "comms" | "spectator";

export type DeadlockBindContext = "gameplay" | "shop" | "spectator";

export type DeadlockBindActionDef = {
  id: string;
  label: string;
  group: DeadlockBindGroupId;
  context: DeadlockBindContext;
  defaultBind: DeadlockActionBind;
};

export const DEADLOCK_BIND_GROUPS: ReadonlyArray<{ id: DeadlockBindGroupId; title: string }> = [
  { id: "movement", title: "Movement" },
  { id: "combat", title: "Combat" },
  { id: "abilities", title: "Abilities" },
  { id: "items", title: "Items & shop" },
  { id: "comms", title: "Comms & pings" },
  { id: "spectator", title: "Spectator & UI" },
];

export const DEADLOCK_BIND_ACTIONS: readonly DeadlockBindActionDef[] = [
  // Movement
  {
    id: "MoveForward",
    label: "Move forward",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "W" },
  },
  {
    id: "MoveBackwards",
    label: "Move backward",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "S" },
  },
  {
    id: "MoveLeft",
    label: "Move left",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "A" },
  },
  {
    id: "MoveRight",
    label: "Move right",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "D" },
  },
  {
    id: "Mantle",
    label: "Jump / mantle",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "SPACE" },
  },
  {
    id: "Roll",
    label: "Dash",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "SHIFT" },
  },
  {
    id: "DownDash",
    label: "Down dash",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "NONE" },
  },
  {
    id: "Crouch",
    label: "Crouch / slide",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "CTRL" },
  },
  {
    id: "CrouchToggle",
    label: "Toggle crouch",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "NONE" },
  },
  {
    id: "MoveUp",
    label: "Fly up",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "SHIFT" },
  },
  {
    id: "MoveDown",
    label: "Fly down",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "CTRL" },
  },
  {
    id: "Zipline",
    label: "Zipline",
    group: "movement",
    context: "gameplay",
    defaultBind: { key: "SPACE" },
  },

  // Combat
  {
    id: "Attack",
    label: "Fire",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "MOUSE1" },
  },
  {
    id: "ADS",
    label: "Zoom / alt-fire",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "MOUSE2" },
  },
  {
    id: "Reload",
    label: "Reload",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "R" },
  },
  {
    id: "AbilityMelee",
    label: "Melee",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "Q" },
  },
  {
    id: "HeldItem",
    label: "Parry / throw held item",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "F" },
  },
  {
    id: "AltCast",
    label: "Alternate cast",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "MOUSE3" },
  },
  {
    id: "CancelAbility",
    label: "Cancel ability",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "SPACE" },
  },
  {
    id: "Interact",
    label: "Interact",
    group: "combat",
    context: "gameplay",
    defaultBind: { key: "E" },
  },

  // Abilities
  {
    id: "Ability1",
    label: "Ability 1",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "1" },
  },
  {
    id: "Ability2",
    label: "Ability 2",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "2" },
  },
  {
    id: "Ability3",
    label: "Ability 3",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "3" },
  },
  {
    id: "Ability4",
    label: "Ability 4 (Ultimate)",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "4" },
  },
  {
    id: "AbilityUpgrade1",
    label: "Upgrade ability 1",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "1", modifier: "ALT" },
  },
  {
    id: "AbilityUpgrade2",
    label: "Upgrade ability 2",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "2", modifier: "ALT" },
  },
  {
    id: "AbilityUpgrade3",
    label: "Upgrade ability 3",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "3", modifier: "ALT" },
  },
  {
    id: "AbilityUpgrade4",
    label: "Upgrade ability 4",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "4", modifier: "ALT" },
  },
  {
    id: "AbilityUpgradeRadial",
    label: "Upgrade ability wheel",
    group: "abilities",
    context: "gameplay",
    defaultBind: { key: "NONE" },
  },

  // Items & shop
  {
    id: "Item1",
    label: "Active item 1",
    group: "items",
    context: "gameplay",
    defaultBind: { key: "Z" },
  },
  {
    id: "Item2",
    label: "Active item 2",
    group: "items",
    context: "gameplay",
    defaultBind: { key: "X" },
  },
  {
    id: "Item3",
    label: "Active item 3",
    group: "items",
    context: "gameplay",
    defaultBind: { key: "C" },
  },
  {
    id: "Item4",
    label: "Active item 4",
    group: "items",
    context: "gameplay",
    defaultBind: { key: "V" },
  },
  {
    id: "OpenHeroSheet",
    label: "Open shop",
    group: "items",
    context: "gameplay",
    defaultBind: { key: "B" },
  },
  {
    id: "PurchaseQuickbuy",
    label: "Purchase quickbuy",
    group: "items",
    context: "gameplay",
    defaultBind: { key: "G" },
  },
  {
    id: "ShopBrowseBuilds",
    label: "Browse builds (in shop)",
    group: "items",
    context: "shop",
    defaultBind: { key: "R" },
  },
  {
    id: "ShopFocusSearch",
    label: "Focus search (in shop)",
    group: "items",
    context: "shop",
    defaultBind: { key: "BACKSPACE" },
  },
  {
    id: "ExtraInfo",
    label: "Extra info / unlock wheel",
    group: "items",
    context: "gameplay",
    defaultBind: { key: "ALT" },
  },

  // Comms & pings
  {
    id: "PushToTalk",
    label: "Push to talk (team)",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "T" },
  },
  {
    id: "PushToTalkParty",
    label: "Push to talk (party)",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "NONE" },
  },
  {
    id: "ChatTeam",
    label: "Chat (team)",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "ENTER" },
  },
  {
    id: "Chat",
    label: "Chat (all)",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "ENTER", modifier: "SHIFT" },
  },
  {
    id: "Ping",
    label: "Ping / chat wheel (hold)",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "MOUSE3" },
  },
  {
    id: "InstantPing",
    label: "Instant ping",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "NONE" },
  },
  {
    id: "ChatWheel",
    label: "Chat wheel",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "Y" },
  },
  {
    id: "ToggleMute",
    label: "Toggle mute",
    group: "comms",
    context: "gameplay",
    defaultBind: { key: "NONE" },
  },

  // Spectator & UI
  {
    id: "Scoreboard",
    label: "Scoreboard",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "TAB" },
  },
  {
    id: "DevConsole",
    label: "Developer console",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "F7" },
  },
  {
    id: "Pause",
    label: "Pause match",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "P" },
  },
  {
    id: "ReplayDeath",
    label: "Replay death",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "R" },
  },
  {
    id: "CosmeticMenu",
    label: "Cosmetic wheel",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "5" },
  },
  {
    id: "MinimapZoomIn",
    label: "Minimap zoom in",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "MWHEELUP", modifier: "ALT" },
  },
  {
    id: "MinimapZoomOut",
    label: "Minimap zoom out",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "MWHEELDOWN", modifier: "ALT" },
  },
  {
    id: "ToggleSpectatorCamera",
    label: "Spectator camera mode",
    group: "spectator",
    context: "spectator",
    defaultBind: { key: "C" },
  },
  {
    id: "SpectatorNextTarget",
    label: "Spectate next target",
    group: "spectator",
    context: "spectator",
    defaultBind: { key: "MOUSE1" },
  },
  {
    id: "SpectatorPrevTarget",
    label: "Spectate previous target",
    group: "spectator",
    context: "spectator",
    defaultBind: { key: "MOUSE2" },
  },
  {
    id: "SpectatorToggleFreeCursor",
    label: "Spectator free cursor",
    group: "spectator",
    context: "spectator",
    defaultBind: { key: "J" },
  },
  {
    id: "Noclip",
    label: "Noclip (sandbox)",
    group: "spectator",
    context: "gameplay",
    defaultBind: { key: "NONE" },
  },
];

export const DEADLOCK_QUICK_CAST_OPTIONS = [
  { id: "0", label: "Default" },
  { id: "3", label: "Quick" },
  { id: "1", label: "Instant" },
  { id: "2", label: "Confirm" },
] as const;

export const DEADLOCK_ALT_CAST_OPTIONS = [
  { id: "2", label: "Alt-cast button" },
  { id: "1", label: "Double tap" },
  { id: "0", label: "Press & hold" },
] as const;

export type DeadlockQuickCastField =
  | "abilityQuickCast1"
  | "abilityQuickCast2"
  | "abilityQuickCast3"
  | "abilityQuickCast4"
  | "itemQuickCast";

export const DEADLOCK_QUICK_CAST_SLOTS: ReadonlyArray<{
  field: DeadlockQuickCastField;
  label: string;
}> = [
  { field: "abilityQuickCast1", label: "Ability 1" },
  { field: "abilityQuickCast2", label: "Ability 2" },
  { field: "abilityQuickCast3", label: "Ability 3" },
  { field: "abilityQuickCast4", label: "Ability 4 (Ultimate)" },
  { field: "itemQuickCast", label: "Active items" },
];

/** A binds config whose maps are always present. */
export type DeadlockBindsDraft = DeadlockBindsConfig &
  Required<Pick<DeadlockBindsConfig, "actions" | "consoleBinds">>;

export function emptyDeadlockBindsConfig(): DeadlockBindsDraft {
  return { actions: {}, consoleBinds: {} };
}

export function cloneDeadlockActionBind(bind: DeadlockActionBind): DeadlockActionBind {
  return {
    key: bind.key,
    ...(bind.modifier ? { modifier: bind.modifier } : {}),
    ...(bind.key2 && bind.key2 !== "NONE" ? { key2: bind.key2 } : {}),
    ...(bind.key2 && bind.key2 !== "NONE" && bind.modifier2 ? { modifier2: bind.modifier2 } : {}),
  };
}

export function cloneDeadlockBindsConfig(config: DeadlockBindsConfig): DeadlockBindsDraft {
  const actions: Record<string, DeadlockActionBind> = {};
  for (const [k, v] of Object.entries(config.actions ?? {})) {
    actions[k] = cloneDeadlockActionBind(v);
  }
  const consoleBinds: Record<string, string> = {};
  for (const [k, v] of Object.entries(config.consoleBinds ?? {})) {
    consoleBinds[k] = v;
  }
  return {
    actions,
    ...(config.abilityQuickCast1 !== undefined
      ? { abilityQuickCast1: config.abilityQuickCast1 }
      : {}),
    ...(config.abilityQuickCast2 !== undefined
      ? { abilityQuickCast2: config.abilityQuickCast2 }
      : {}),
    ...(config.abilityQuickCast3 !== undefined
      ? { abilityQuickCast3: config.abilityQuickCast3 }
      : {}),
    ...(config.abilityQuickCast4 !== undefined
      ? { abilityQuickCast4: config.abilityQuickCast4 }
      : {}),
    ...(config.itemQuickCast !== undefined ? { itemQuickCast: config.itemQuickCast } : {}),
    ...(config.altCastMode !== undefined ? { altCastMode: config.altCastMode } : {}),
    consoleBinds,
  };
}

/** Key order carries no meaning, so equal configs always serialize the same. */
export function serializeDeadlockBindsConfig(config: DeadlockBindsConfig): string {
  const { actions, consoleBinds, ...casting } = cloneDeadlockBindsConfig(config);
  const sorted = <T>(entries: Record<string, T>) =>
    Object.keys(entries)
      .sort()
      .map((key) => [key, entries[key]]);
  return JSON.stringify([sorted(actions), sorted(consoleBinds), casting]);
}

export function countManagedDeadlockBinds(config: DeadlockBindsConfig): number {
  let count =
    Object.keys(config.actions ?? {}).length + Object.keys(config.consoleBinds ?? {}).length;
  for (const v of [
    config.abilityQuickCast1,
    config.abilityQuickCast2,
    config.abilityQuickCast3,
    config.abilityQuickCast4,
    config.itemQuickCast,
    config.altCastMode,
  ]) {
    if (v !== undefined) count += 1;
  }
  return count;
}

function actionBindsEqual(
  a: DeadlockActionBind | undefined,
  b: DeadlockActionBind | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.key === b.key &&
    (a.modifier ?? undefined) === (b.modifier ?? undefined) &&
    (a.key2 && a.key2 !== "NONE" ? a.key2 : undefined) ===
      (b.key2 && b.key2 !== "NONE" ? b.key2 : undefined) &&
    (a.modifier2 ?? undefined) === (b.modifier2 ?? undefined)
  );
}

export function deadlockBindsConfigsEqual(a: DeadlockBindsConfig, b: DeadlockBindsConfig): boolean {
  if (
    a.abilityQuickCast1 !== b.abilityQuickCast1 ||
    a.abilityQuickCast2 !== b.abilityQuickCast2 ||
    a.abilityQuickCast3 !== b.abilityQuickCast3 ||
    a.abilityQuickCast4 !== b.abilityQuickCast4 ||
    a.itemQuickCast !== b.itemQuickCast ||
    a.altCastMode !== b.altCastMode
  ) {
    return false;
  }
  const aActions = a.actions ?? {};
  const bActions = b.actions ?? {};
  const aKeys = Object.keys(aActions);
  if (aKeys.length !== Object.keys(bActions).length) return false;
  for (const k of aKeys) {
    if (!actionBindsEqual(aActions[k], bActions[k])) return false;
  }
  const aConsole = a.consoleBinds ?? {};
  const bConsole = b.consoleBinds ?? {};
  const acKeys = Object.keys(aConsole);
  if (acKeys.length !== Object.keys(bConsole).length) return false;
  for (const k of acKeys) {
    if (aConsole[k] !== bConsole[k]) return false;
  }
  return true;
}

export function effectiveActionBind(
  actionDef: DeadlockBindActionDef,
  draft: DeadlockBindsConfig,
  live: DeadlockBindsConfig,
): DeadlockActionBind {
  return draft.actions?.[actionDef.id] ?? live.actions?.[actionDef.id] ?? actionDef.defaultBind;
}

export function effectiveQuickCast(
  field: DeadlockQuickCastField,
  draft: DeadlockBindsConfig,
  live: DeadlockBindsConfig,
): number {
  return draft[field] ?? live[field] ?? 0;
}

export function effectiveAltCast(draft: DeadlockBindsConfig, live: DeadlockBindsConfig): number {
  return draft.altCastMode ?? live.altCastMode ?? 2;
}

export function hasQuickCastPressAndHoldConflict(
  draft: DeadlockBindsConfig,
  live: DeadlockBindsConfig,
): boolean {
  if (effectiveAltCast(draft, live) !== 0) return false;
  return DEADLOCK_QUICK_CAST_SLOTS.some(
    (slot) => effectiveQuickCast(slot.field, draft, live) === 3,
  );
}

/** Map a Source key token from `sourceKeyFrom*` into Deadlock's uppercase key name. */
export function toDeadlockKeyName(sourceKey: string): string {
  const lower = sourceKey.trim().toLowerCase();
  if (lower === "rshift") return "SHIFT";
  if (lower === "rctrl") return "CTRL";
  if (lower === "ralt") return "ALT";
  return lower.toUpperCase();
}

export function modifierFromKeyboardEvent(
  event: Pick<KeyboardEvent, "altKey" | "shiftKey" | "ctrlKey">,
  keyToken: string,
): string | undefined {
  if (keyToken === "ALT" || keyToken === "SHIFT" || keyToken === "CTRL") {
    return undefined;
  }
  if (event.altKey) return "ALT";
  if (event.shiftKey) return "SHIFT";
  if (event.ctrlKey) return "CTRL";
  return undefined;
}

export function formatDeadlockKeyChord(key: string, modifier?: string): string {
  if (!key || key === "NONE") return "Not bound";
  const label = bindKeyLabel(key.toLowerCase());
  if (!modifier || modifier === "NONE") return label;
  const modLabel =
    modifier === "ALT"
      ? "Alt"
      : modifier === "SHIFT"
        ? "Shift"
        : modifier === "CTRL"
          ? "Ctrl"
          : modifier;
  return `${modLabel} + ${label}`;
}

export function findDeadlockActionConflicts(
  actionId: string,
  key: string,
  modifier: string | undefined,
  draft: DeadlockBindsConfig,
  live: DeadlockBindsConfig,
): DeadlockBindActionDef[] {
  if (!key || key === "NONE") return [];
  const targetDef = DEADLOCK_BIND_ACTIONS.find((a) => a.id === actionId);
  if (!targetDef) return [];
  const normMod = modifier && modifier !== "NONE" ? modifier : undefined;

  return DEADLOCK_BIND_ACTIONS.filter((other) => {
    if (other.id === actionId || other.context !== targetDef.context) return false;
    const eff = effectiveActionBind(other, draft, live);
    const hitPrimary = eff.key === key && (eff.modifier ?? undefined) === normMod;
    const hitSecondary =
      eff.key2 !== undefined &&
      eff.key2 !== "NONE" &&
      eff.key2 === key &&
      (eff.modifier2 ?? undefined) === normMod;
    return hitPrimary || hitSecondary;
  });
}

/** In-match actions already on a key pressed without a modifier. */
export function findDeadlockKeyActions(
  key: string,
  draft: DeadlockBindsConfig,
  live: DeadlockBindsConfig,
): DeadlockBindActionDef[] {
  return DEADLOCK_BIND_ACTIONS.filter((action) => {
    if (action.context !== "gameplay") return false;
    const eff = effectiveActionBind(action, draft, live);
    return (eff.key === key && !eff.modifier) || (eff.key2 === key && !eff.modifier2);
  });
}

export function validateDeadlockConsoleCommand(command: string): {
  problem: string | null;
  findings: Finding[];
} {
  const trimmed = command.trim();
  if (!trimmed) {
    return { problem: "Enter a Source 2 console command first.", findings: [] };
  }
  if (trimmed.length > 512) {
    return { problem: "Command must be at most 512 characters.", findings: [] };
  }
  if (/[\r\n\0]/.test(trimmed)) {
    return { problem: "Command must be a single line.", findings: [] };
  }
  const escaped = trimmed.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const { findings } = lint([{ path: "user_keys.cfg", text: `bind "f8" "${escaped}"\n` }], {
    game: "deadlock",
  });
  const blocker = findings.find((f) => f.tier === "block");
  return {
    problem: blocker ? blocker.message : null,
    findings,
  };
}

export function searchDeadlockBindActions(query: string): DeadlockBindActionDef[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...DEADLOCK_BIND_ACTIONS];
  return DEADLOCK_BIND_ACTIONS.filter(
    (a) => a.label.toLowerCase().includes(needle) || a.id.toLowerCase().includes(needle),
  );
}
