/**
 * How big a crosshair really is on the player's screen.
 *
 * TF2 draws the crosshair in screen pixels with no resolution scaling
 * (Source SDK 2013, `CHudCrosshair::Paint` and `CHudTFCrosshair::Paint`):
 *  - a weapon-script sprite (every custom crosshair) is its script
 *    width × height × `cl_crosshair_scale` / 32, rounded;
 *  - a `cl_crosshair_file` sprite (TF2's crosshair1–7) is a square of
 *    2 × round(`cl_crosshair_scale`) pixels, whatever the texture size.
 * So size 32 is a 64 px crosshair at 1280 × 720 and at 3840 × 2160 alike: the
 * higher the resolution, the smaller it looks.
 */

import { tf2LaunchArguments } from "./launch-ui";

export type GameSize = { width: number; height: number };

/** A `cl_crosshair_file` sprite (TF2's own crosshair1–7 when no pack runs). */
export function fileCrosshairSize(scale: number): number {
  return Math.floor(scale + 0.5) * 2;
}

/** The screen execs is on, in its own pixels. */
export function monitorSize(): GameSize | null {
  if (typeof window === "undefined" || !window.screen?.width) return null;
  const ratio = window.devicePixelRatio || 1;
  return {
    width: Math.round(window.screen.width * ratio),
    height: Math.round(window.screen.height * ratio),
  };
}

const MIN_GAME_WIDTH = 640;
const MAX_GAME_WIDTH = 7680;
const MIN_GAME_HEIGHT = 480;
const MAX_GAME_HEIGHT = 4320;

function validGameSize(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= MIN_GAME_WIDTH &&
    width <= MAX_GAME_WIDTH &&
    height >= MIN_GAME_HEIGHT &&
    height <= MAX_GAME_HEIGHT
  );
}

/**
 * `-w` / `-h` from a launch option string. Source applies them at launch and
 * saves them over the video settings, so they win. Words before `%command%`
 * belong to a wrapper such as gamescope, whose own `-w`/`-W` sizes are not
 * TF2's.
 */
function launchOptionSize(options: string): GameSize | null {
  const tokens = tf2LaunchArguments(options);
  const out: Partial<GameSize> = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index].toLowerCase();
    const next = Number(tokens[index + 1]);
    if ((token === "-w" || token === "-width") && Number.isInteger(next)) out.width = next;
    if ((token === "-h" || token === "-height") && Number.isInteger(next)) out.height = next;
  }
  return out.width && out.height ? { width: out.width, height: out.height } : null;
}

/**
 * The size TF2 draws at, most certain first: launch options, then TF2's saved
 * video setting, then the monitor itself.
 */
export function resolveGameSize({
  launchOptions,
  saved,
  monitor,
}: {
  launchOptions: string;
  saved: GameSize | null;
  monitor: GameSize | null;
}): GameSize {
  const sizes = [launchOptionSize(launchOptions), saved, monitor];
  const size = sizes.find((entry) => entry && validGameSize(entry.width, entry.height));
  return { width: size?.width ?? 1920, height: size?.height ?? 1080 };
}
