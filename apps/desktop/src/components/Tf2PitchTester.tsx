import type { SoundPlayer } from "../hooks/useSoundPlayer";
import type { Api } from "../lib/api";
import type { HitsoundKind, HitsoundPick } from "../lib/bridge";
import {
  playPitchedHitsound,
  playRapidBurstHitsound,
  RAPID_BURST_SPACING_MS,
  RAPID_BURST_TICKS,
  rapidBurstScheduleMs,
  TF2_DAMAGE_TEST_PRESETS,
  tf2DamagePitch,
} from "../lib/tf2-sound-tester";
import { PanelLinks } from "../scene/panel/Panel";

/**
 * Plays a sound as TF2 would for a chip, a shot and a crit, and for the hit
 * sound a rapid burst, with the pitch and repeat delay set on the page.
 */
export function Tf2PitchTester({
  api,
  kind,
  pick,
  pitchMin,
  pitchMax,
  volumePercent,
  previewLevel,
  boostDb,
  trimStartMs,
  trimEndMs,
  applyTrimSlice,
  repeatDelaySeconds = 0,
  disabled = false,
  player,
}: {
  api: Api;
  kind: HitsoundKind;
  pick: HitsoundPick;
  pitchMin: number;
  pitchMax: number;
  volumePercent: number;
  previewLevel: number;
  boostDb: number;
  trimStartMs?: number;
  trimEndMs?: number;
  applyTrimSlice?: boolean;
  repeatDelaySeconds?: number;
  disabled?: boolean;
  player: Pick<SoundPlayer, "playing" | "playTest" | "stop">;
}) {
  const sound = {
    api,
    pick,
    volumePercent,
    previewLevel,
    boostDb,
    trimStartMs,
    trimEndMs,
    applyTrimSlice,
  };
  const heard = rapidBurstScheduleMs(
    RAPID_BURST_TICKS,
    RAPID_BURST_SPACING_MS,
    repeatDelaySeconds,
  ).length;
  const test = (name: string, label: string, title: string, run: () => Promise<void>) => {
    const id = `test:${kind}:${name}`;
    const playing = player.playing === id;
    return (
      <button
        key={name}
        type="button"
        className="panel-link"
        data-testid={`sounds-${kind}-test-${name}`}
        title={disabled ? "Needs the desktop app." : title}
        aria-pressed={playing}
        disabled={disabled}
        onClick={() => (playing ? player.stop() : player.playTest(id, run))}
      >
        {label}
      </button>
    );
  };
  return (
    <PanelLinks label="Hear it">
      {TF2_DAMAGE_TEST_PRESETS.map(({ id, label, damage }) => {
        const { pitch, playbackRate } = tf2DamagePitch(damage, pitchMin, pitchMax);
        return test(id, `${label} ${damage}`, `Pitch ${pitch}%`, () =>
          playPitchedHitsound({ ...sound, playbackRate }),
        );
      })}
      {kind === "hit"
        ? test(
            "burst",
            `Rapid burst ${heard}/${RAPID_BURST_TICKS}`,
            `${heard} of ${RAPID_BURST_TICKS} hits heard`,
            () =>
              playRapidBurstHitsound({
                ...sound,
                playbackRate: 1,
                pitchMin,
                pitchMax,
                repeatDelaySeconds,
              }),
          )
        : null}
    </PanelLinks>
  );
}
