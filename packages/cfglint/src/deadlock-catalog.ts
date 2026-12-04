// Offline Deadlock / Source 2 command and convar catalog. Everything lowercased.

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

const DEADLOCK_EXACT_COMMANDS = new Set([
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
  "developer",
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
  "name",
  "pause",
  "pause_game",
  "ping",
  "playdemo",
  "quit",
  "rate",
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
  // Gameplay / client convars without a shared prefix above
  "budget_show_history",
  "cheats",
  "crosshair",
  "dsp_volume",
  "fps_max",
  "fps_max_tools",
  "fps_max_ui",
  "mix_ahead",
  "sensitivity",
  "speaker_config",
  "volume",
  "zoom_sensitivity_ratio",
  "zoom_sensitivity_ratio_mouse",
  // Source 2 / Deadlock movement & UI actions (also matched with +/- prefix)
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

/**
 * Returns true if `name` (case-insensitive) is a known Source 2 or Deadlock
 * command, convar, or bindable input action.
 */
export function lookupDeadlockCommand(name: string): boolean {
  const lower = name.toLowerCase();
  if (!lower) return false;
  if (DEADLOCK_EXACT_COMMANDS.has(lower)) return true;

  if (lower.startsWith("+") || lower.startsWith("-")) {
    const base = lower.slice(1);
    if (!base) return false;
    if (base.startsWith("in_")) return base.length > 3;
    if (DEADLOCK_EXACT_COMMANDS.has(base)) return true;
  }

  for (const prefix of DEADLOCK_CONVAR_PREFIXES) {
    if (lower.startsWith(prefix) && lower.length > prefix.length) {
      return true;
    }
  }

  return false;
}
