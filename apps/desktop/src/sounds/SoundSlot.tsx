import { useEffect, useState } from "react";
import { Tf2PitchTester } from "../components/Tf2PitchTester";
import { WaveformTrimEditor } from "../components/ui/WaveformTrimEditor";
import { type SoundPlayer, soundKey } from "../hooks/useSoundPlayer";
import type { Api } from "../lib/api";
import type { HitsoundKind, Tf2HitsoundWaveform } from "../lib/bridge";
import { PITCH_MAX, PITCH_MIN } from "../lib/gameplay-ui";
import {
  BOOST_STEPS,
  choiceIdentity,
  choiceLabel,
  choiceSourceLabel,
  pickForChoice,
  type SlotDraft,
} from "../lib/hitsound-ui";
import { PanelGroup, PanelPick, PanelSlide, PanelSwitch } from "../scene/panel/Panel";
import { PlayButton } from "./SoundPlay";

export const SLOT_TITLES: Record<HitsoundKind, string> = {
  hit: "Hit sound",
  kill: "Kill sound",
};
/** Plural nouns for accessible names: "Use Electro for hits". */
export const ROLE_NOUNS: Record<HitsoundKind, string> = { hit: "hits", kill: "kills" };

/** One of the two sounds TF2 plays: the same rows in the same order for both. */
export function SoundSlot({
  api,
  kind,
  slot,
  player,
  previewLevel,
  recordIdentity,
  canPlay,
  repeatDelay,
  onRepeatDelay,
  onPlay,
  onChange,
  onBrowse,
}: {
  api: Api;
  kind: HitsoundKind;
  slot: SlotDraft;
  player: SoundPlayer;
  /** 0 to 1 */
  previewLevel: number;
  recordIdentity: string;
  canPlay: boolean;
  /** Seconds between hit sounds; kills have none. */
  repeatDelay?: number;
  onRepeatDelay?: (seconds: number) => void;
  onPlay: () => void;
  onChange: (update: Partial<SlotDraft>) => void;
  onBrowse: () => void;
}) {
  const title = SLOT_TITLES[kind];
  const pick = pickForChoice(kind, slot.choice);
  const stock = slot.choice.kind === "stock";
  const retired = slot.choice.kind === "installed" && slot.choice.entry.source === "community";
  const canTrim = !stock && !retired;
  const waveform = useWaveform(api, kind, slot, canTrim, recordIdentity);
  return (
    <section aria-label={title} data-testid={`sounds-${kind}`}>
      <PanelGroup title={title}>
        <PanelSwitch
          label={`Play on ${ROLE_NOUNS[kind]}`}
          on={slot.enabled}
          onChange={(enabled) => onChange({ enabled })}
        />
        <div className="panel-row sound-chosen">
          <PlayButton
            clipName={`${choiceLabel(slot.choice)} (${title.toLowerCase()}, ${choiceSourceLabel(slot.choice)})`}
            playing={player.playing === soundKey(pick)}
            disabled={!canPlay}
            testId={`sounds-${kind}-play`}
            onClick={onPlay}
          />
          <span className="panel-row-text">
            <b data-testid={`sounds-${kind}-name`} title={choiceLabel(slot.choice)}>
              {choiceLabel(slot.choice)}
            </b>
            <small>{choiceSourceLabel(slot.choice)}</small>
          </span>
          <button
            type="button"
            className="panel-link"
            aria-label={`Browse sounds for ${ROLE_NOUNS[kind]}`}
            onClick={onBrowse}
          >
            Browse
          </button>
        </div>
        <PanelSlide
          label="Volume"
          wide
          value={slot.volume}
          min={0}
          max={100}
          shown={`${slot.volume}%`}
          onChange={(volume) => onChange({ volume })}
        />
        <PanelPick
          label={
            stock
              ? "Boost · not for TF2's own"
              : retired
                ? "Boost · can't change for this sound"
                : "Boost"
          }
          title
          options={BOOST_STEPS.map((db) => ({ id: db, label: db === 0 ? "Off" : `+${db} dB` }))}
          value={stock ? 0 : slot.boost}
          disabled={stock || retired}
          onPick={(boost) => onChange({ boost })}
        />
        <fieldset className="panel-titled" aria-label="Pitch">
          <span>Pitch</span>
          <PanelSlide
            label="At 10 damage"
            wide
            value={slot.pitchMin}
            min={PITCH_MIN}
            max={PITCH_MAX}
            shown={pitchLabel(slot.pitchMin)}
            onChange={(pitchMin) => onChange({ pitchMin })}
          />
          <PanelSlide
            label="At 150 damage"
            wide
            value={slot.pitchMax}
            min={PITCH_MIN}
            max={PITCH_MAX}
            shown={pitchLabel(slot.pitchMax)}
            onChange={(pitchMax) => onChange({ pitchMax })}
          />
          <Tf2PitchTester
            api={api}
            kind={kind}
            pick={pick}
            pitchMin={slot.pitchMin}
            pitchMax={slot.pitchMax}
            volumePercent={slot.volume}
            previewLevel={previewLevel}
            boostDb={stock ? 0 : slot.boost}
            trimStartMs={slot.trimStartMs ?? 0}
            trimEndMs={slot.trimEndMs}
            applyTrimSlice={slot.choice.kind !== "installed"}
            repeatDelaySeconds={repeatDelay}
            disabled={!canPlay}
            player={player}
          />
        </fieldset>
        {repeatDelay !== undefined && onRepeatDelay ? (
          <PanelSlide
            label="Repeat delay"
            wide
            value={Math.round(repeatDelay * 100)}
            min={0}
            max={100}
            shown={repeatDelay === 0 ? "Every hit" : `${repeatDelay.toFixed(2)} s`}
            onChange={(value) => onRepeatDelay(value / 100)}
          />
        ) : null}
        {canTrim ? (
          <WaveformTrimEditor
            waveform={waveform}
            trimStartMs={slot.trimStartMs ?? 0}
            trimEndMs={slot.trimEndMs}
            plain
            testIdPrefix={`sounds-${kind}-waveform`}
            onChange={({ trimStartMs, trimEndMs }) => onChange({ trimStartMs, trimEndMs })}
          />
        ) : null}
      </PanelGroup>
    </section>
  );
}

function pitchLabel(pitch: number): string {
  return pitch === 100 ? "Normal" : `${pitch}%`;
}

function useWaveform(
  api: Api,
  kind: HitsoundKind,
  slot: SlotDraft,
  wanted: boolean,
  recordIdentity: string,
): Tf2HitsoundWaveform | null {
  const key = soundKey(pickForChoice(kind, slot.choice));
  const sound = JSON.stringify(choiceIdentity(slot.choice));
  const [loaded, setLoaded] = useState<{ sound: string; waveform: Tf2HitsoundWaveform } | null>(
    null,
  );
  useEffect(() => {
    void recordIdentity;
    if (!wanted || typeof api.inspectTf2HitsoundWaveform !== "function") {
      setLoaded(null);
      return;
    }
    let cancelled = false;
    api
      .inspectTf2HitsoundWaveform(JSON.parse(key) as ReturnType<typeof pickForChoice>)
      .then((next) => {
        if (!cancelled) setLoaded({ sound, waveform: next });
      })
      .catch(() => {
        if (!cancelled) setLoaded(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, wanted, key, recordIdentity, sound]);
  // Trims belong to one sound, so never offer them on another sound's waveform.
  return loaded?.sound === sound ? loaded.waveform : null;
}
