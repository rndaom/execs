// Offline Deadlock / Source 2 command, convar, and input-action catalog. Everything lowercased.

export type DeadlockCatalogKind = "command" | "cvar" | "action";

export interface DeadlockCatalogEntry {
  name: string;
  kind: DeadlockCatalogKind;
}

const DEADLOCK_CONVAR_PREFIXES = [
  "citadel_",
  "r_",
  "snd_",
  "cl_",
  "engine_",
  "sc_",
  "panorama_",
  "voice_",
  "sv_",
  "mp_",
  "cq_",
  "net_",
  "fps_",
  "hud_",
  "mat_",
  "cloth_",
  "phys_",
  "nav_",
  "demo_",
  "tv_",
  "con_",
  "joy_",
  "m_",
  "mm_",
  "spec_",
  "telemetry_",
  "viewmodel_",
  "steam_",
  "vprof_",
  "input_",
  "dsp_",
];

const DEADLOCK_COMMANDS = new Set([
  // Core engine & cfg commands
  "alias",
  "bind",
  "bindtoggle",
  "cancelselect",
  "changelevel",
  "clear",
  "condump",
  "connect",
  "cvarlist",
  "differences",
  "disconnect",
  "echo",
  "exec",
  "execifexists",
  "exit",
  "find",
  "firstperson",
  "gameui_activate",
  "gameui_hide",
  "help",
  "hideconsole",
  "host_writeconfig",
  "incrementvar",
  "jpeg",
  "kill",
  "explode",
  "map",
  "multvar",
  "pause",
  "pause_game",
  "playdemo",
  "quit",
  "record",
  "redirect",
  "retry",
  "say",
  "say_party",
  "say_team",
  "screenshot",
  "showconsole",
  "stats",
  "status",
  "stop",
  "sys_info",
  "thirdperson",
  "toggle",
  "toggleconsole",
  "unbind",
  "unbindall",
  "unpause",
  "users",
  "version",
  // Inventory / slot commands
  "slot1",
  "slot2",
  "slot3",
  "slot4",
  "slot5",
  "slot6",
  "slot7",
  "slot8",
  "slot9",
  "slot10",
  "invnext",
  "invprev",
  "lastinv",
  // Practice / sandbox tools
  "noclip",
  "god",
  "buddha",
  "give",
  "impulse",
  "ent_create",
  "ent_fire",
  "bot_add",
  "bot_kick",
]);

const DEADLOCK_CVARS = new Set([
  "budget_show_history",
  "cheats",
  "crosshair",
  "developer",
  "dsp_volume",
  "fps_max",
  "fps_max_tools",
  "fps_max_ui",
  "mix_ahead",
  "name",
  "rate",
  "sensitivity",
  "speaker_config",
  "volume",
  "zoom_sensitivity_ratio",
  "zoom_sensitivity_ratio_mouse",
]);

// Source 2 / Deadlock holdable input actions (matched only with a leading +/-).
const DEADLOCK_ACTIONS = new Set([
  "attack",
  "attack2",
  "back",
  "duck",
  "forward",
  "jump",
  "left",
  "moveleft",
  "moveright",
  "reload",
  "right",
  "score",
  "showscores",
  "sprint",
  "use",
  "voicerecord",
  "zoom",
]);

/**
 * Look up a Source 2 or Deadlock command, convar, or bindable `+/-` input action.
 */
export function lookupDeadlockEntry(name: string): DeadlockCatalogEntry | undefined {
  const lower = name.toLowerCase();
  if (!lower) return undefined;

  if (lower.startsWith("+") || lower.startsWith("-")) {
    const base = lower.slice(1);
    if (!base) return undefined;
    if ((base.startsWith("in_") && base.length > 3) || DEADLOCK_ACTIONS.has(base)) {
      return { name: lower, kind: "action" };
    }
    return undefined;
  }

  if (DEADLOCK_COMMANDS.has(lower)) {
    return { name: lower, kind: "command" };
  }

  if (DEADLOCK_CVARS.has(lower)) {
    return { name: lower, kind: "cvar" };
  }

  for (const prefix of DEADLOCK_CONVAR_PREFIXES) {
    if (lower.startsWith(prefix) && lower.length > prefix.length) {
      return { name: lower, kind: "cvar" };
    }
  }

  return undefined;
}

/**
 * Returns true if `name` (case-insensitive) is a known Source 2 or Deadlock
 * command, convar, or bindable input action.
 */
export function lookupDeadlockCommand(name: string): boolean {
  return lookupDeadlockEntry(name) !== undefined;
}
