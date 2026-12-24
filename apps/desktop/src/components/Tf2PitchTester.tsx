import { Lightning, Play } from "@phosphor-icons/react";
import { useState } from "react";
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

/**
 * Interactive TF2 damage-pitch tester: lets players audition Chip (15),
 * Shot (65), Crit (150), and (for Hit sound) Rapid burst at the exact pitch
 * curve and repeat delay currently set in the pane.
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
  repeatDelaySeconds,
  onTest,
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
  onTest: SoundPlayer["playTest"];
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const burstPlayed =
    kind === "hit"
      ? rapidBurstScheduleMs(RAPID_BURST_TICKS, RAPID_BURST_SPACING_MS, repeatDelaySeconds ?? 0)
          .length
      : null;

  function flash(id: string, ms = 220) {
    setActiveId(id);
    window.setTimeout(() => {
      setActiveId((cur) => (cur === id ? null : cur));
    }, ms);
  }

  return (
    <div
      data-testid={`sounds-${kind}-pitch-tester`}
      className="mt-3 rounded-[6px] border border-edge bg-panel/60 p-2.5"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="t-meta font-medium text-ink">Test damage pitch</span>
        {burstPlayed !== null ? (
          <span className="t-meta tnum">
            Rapid fire: {burstPlayed}/{RAPID_BURST_TICKS} hits heard
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {TF2_DAMAGE_TEST_PRESETS.map((preset) => {
          const { pitch, playbackRate } = tf2DamagePitch(preset.damage, pitchMin, pitchMax);
          const isActive = activeId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              data-testid={`sounds-${kind}-test-${preset.id}`}
              onClick={() => {
                flash(preset.id);
                onTest(`test:${kind}:${preset.id}`, () =>
                  playPitchedHitsound({
                    api,
                    pick,
                    playbackRate,
                    volumePercent,
                    previewLevel,
                    boostDb,
                    trimStartMs,
                    trimEndMs,
                    applyTrimSlice,
                  }),
                );
              }}
              className={`btn btn-ghost tnum px-2.5 py-1 text-[12px] ${
                isActive ? "border-brand text-brand" : ""
              }`}
            >
              <Play size={11} weight="fill" aria-hidden="true" />
              {preset.label} {preset.damage}
              <span className="text-ink-faint">· {pitch}%</span>
            </button>
          );
        })}
        {kind === "hit" ? (
          <button
            type="button"
            data-testid="sounds-hit-test-burst"
            onClick={() => {
              flash("burst", RAPID_BURST_TICKS * RAPID_BURST_SPACING_MS + 150);
              onTest(`test:${kind}:burst`, () =>
                playRapidBurstHitsound({
                  api,
                  pick,
                  playbackRate: 1,
                  volumePercent,
                  previewLevel,
                  boostDb,
                  trimStartMs,
                  trimEndMs,
                  applyTrimSlice,
                  pitchMin,
                  pitchMax,
                  repeatDelaySeconds: repeatDelaySeconds ?? 0,
                }),
              );
            }}
            className={`btn btn-ghost px-2.5 py-1 text-[12px] ${
              activeId === "burst" ? "border-brand text-brand" : ""
            }`}
          >
            <Lightning size={12} weight="fill" aria-hidden="true" />
            Rapid burst
          </button>
        ) : null}
      </div>
    </div>
  );
}
