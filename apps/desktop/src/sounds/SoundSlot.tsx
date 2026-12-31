import { DotsThree, SpeakerHigh } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useState } from "react";
import { ContextMenuItem } from "../components/ui/ContextMenu";
import { Switch } from "../components/ui/Switch";
import { type SoundPlayer, soundKey } from "../hooks/useSoundPlayer";
import type { Api } from "../lib/api";
import type { HitsoundKind, Tf2HitsoundWaveform } from "../lib/bridge";
import {
  BOOST_STEPS,
  boostOf,
  choiceIdentity,
  choiceLabel,
  choiceSourceLabel,
  PITCH_STYLES,
  type PitchStyleId,
  pickForChoice,
  pitchStyleOf,
  type SlotDraft,
} from "../lib/hitsound-ui";
import { playDamageSweep, playPitchedHitsound } from "../lib/tf2-sound-tester";
import { PageMenu } from "../scene/panel/PageMenu";
import { PlayButton } from "./SoundPlay";
import { SoundWave, silenceTrim } from "./SoundWave";

const SLOT_TITLES: Record<HitsoundKind, string> = {
  hit: "Hit sound",
  kill: "Kill sound",
};
/** Plural nouns for accessible names: "Use Electro for hits". */
export const ROLE_NOUNS: Record<HitsoundKind, string> = { hit: "hits", kill: "kills" };

/** The pitch from a small hit on the left to a big one on the right. */
const PITCH_LINES: Record<Exclude<PitchStyleId, "custom">, { path: string; name: string }> = {
  same: { path: "M3 12H25", name: "Same pitch on every hit" },
  lower: { path: "M3 6 25 18", name: "Lower on big hits" },
  higher: { path: "M3 18 25 6", name: "Higher on big hits" },
};

/** One of the two sounds TF2 plays. The library below chooses for the card in use. */
export function SoundSlot({
  api,
  kind,
  slot,
  chosen,
  player,
  previewLevel,
  recordIdentity,
  by,
  repeatDelay = 0,
  onEveryHit,
  onChoose,
  onChange,
}: {
  api: Api;
  kind: HitsoundKind;
  slot: SlotDraft;
  /** The library below is for this one. */
  chosen: boolean;
  player: SoundPlayer;
  /** 0 to 1 */
  previewLevel: number;
  recordIdentity: string;
  /** Its author, for a sound from GameBanana. */
  by?: ReactNode;
  /** Seconds without another hit sound; kills have none. */
  repeatDelay?: number;
  onEveryHit?: () => void;
  onChoose: () => void;
  onChange: (update: Partial<SlotDraft>) => void;
}) {
  const title = SLOT_TITLES[kind];
  const { choice } = slot;
  const pick = pickForChoice(kind, choice);
  const retired = choice.kind === "installed" && choice.entry.source === "community";
  const canEdit = choice.kind !== "stock" && !retired;
  const waveform = useWaveform(api, kind, slot, recordIdentity);
  const pitch = pitchStyleOf(slot);
  const sound = {
    api,
    pick,
    volumePercent: slot.volume,
    previewLevel,
    // An installed file has its loudness and its trim in it already.
    boostDb: canEdit ? slot.boost - (choice.kind === "installed" ? boostOf(choice.entry) : 0) : 0,
    trimStartMs: slot.trimStartMs ?? 0,
    trimEndMs: slot.trimEndMs,
    applyTrimSlice: choice.kind !== "installed",
  };
  const id = `slot:${kind}`;
  const hear = (test: string, run: () => Promise<void>) =>
    player.playing === test ? player.stop() : player.playTest(test, run);
  const silence = canEdit ? silenceTrim(waveform, slot) : null;
  const trimmed = Boolean(slot.trimStartMs) || slot.trimEndMs !== undefined;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: its name is the button for this.
    <section
      aria-label={title}
      data-testid={`sounds-${kind}`}
      data-setting={title}
      data-chosen={chosen || undefined}
      data-off={!slot.enabled || undefined}
      className="sound-card"
      onClick={onChoose}
    >
      <header>
        <button
          type="button"
          className="sound-role"
          aria-pressed={chosen}
          aria-label={`Choose a ${kind} sound`}
          onClick={onChoose}
        >
          {kind === "hit" ? "Hit" : "Kill"}
        </button>
        {canEdit || onEveryHit ? (
          <PageMenu label={`${title} options`} icon={<DotsThree size={22} weight="bold" />}>
            {(close) => {
              const item = (run: () => void) => () => {
                close();
                run();
              };
              return (
                <>
                  {canEdit ? (
                    <>
                      {BOOST_STEPS.map((boost) => (
                        <ContextMenuItem
                          key={boost}
                          checked={slot.boost === boost}
                          onSelect={item(() => onChange({ boost }))}
                        >
                          {boost === 0 ? "No boost" : `Boost +${boost} dB`}
                        </ContextMenuItem>
                      ))}
                      <ContextMenuItem
                        disabled={!silence}
                        onSelect={item(() => silence && onChange(silence))}
                      >
                        Trim silence
                      </ContextMenuItem>
                      <ContextMenuItem
                        disabled={!trimmed}
                        onSelect={item(() => onChange({ trimStartMs: 0, trimEndMs: undefined }))}
                      >
                        Play the whole clip
                      </ContextMenuItem>
                    </>
                  ) : null}
                  {onEveryHit ? (
                    <ContextMenuItem
                      detail={`Now ${repeatDelay.toFixed(2)} s apart`}
                      onSelect={item(onEveryHit)}
                    >
                      Play on every hit
                    </ContextMenuItem>
                  ) : null}
                </>
              );
            }}
          </PageMenu>
        ) : null}
        <Switch
          label={`Play on ${ROLE_NOUNS[kind]}`}
          checked={slot.enabled}
          onChange={(enabled) => onChange({ enabled })}
        />
      </header>
      <div className="sound-name">
        <PlayButton
          big
          clipName={`${choiceLabel(choice)} (${title.toLowerCase()}, ${choiceSourceLabel(choice)})`}
          playing={player.playing === id}
          testId={`sounds-${kind}-play`}
          onClick={() => hear(id, () => playPitchedHitsound({ ...sound, playbackRate: 1 }))}
        />
        <div>
          <b data-testid={`sounds-${kind}-name`} title={choiceSourceLabel(choice)}>
            {choiceLabel(choice)}
          </b>
          {by}
        </div>
      </div>
      <SoundWave
        waveform={waveform}
        trimStartMs={slot.trimStartMs}
        trimEndMs={slot.trimEndMs}
        playing={player.playing === id}
        testId={`sounds-${kind}-waveform`}
        onTrim={canEdit ? onChange : undefined}
      />
      <footer>
        <label title={`${slot.volume}%`}>
          <SpeakerHigh size={18} aria-hidden="true" />
          <input
            type="range"
            className="range"
            aria-label={`${title} volume`}
            aria-valuetext={`${slot.volume}%`}
            min={0}
            max={100}
            value={slot.volume}
            onChange={(event) => onChange({ volume: Number(event.target.value) })}
          />
        </label>
        <fieldset className="sound-pitch" aria-label={`${title} pitch`}>
          <span aria-hidden="true">Pitch</span>
          {PITCH_STYLES.map(({ id: style, pitchMin, pitchMax }) => {
            const { path, name } = PITCH_LINES[style];
            return (
              <button
                key={style}
                type="button"
                aria-label={name}
                aria-pressed={pitch === style}
                title={name}
                data-testid={`sounds-${kind}-pitch-${style}`}
                onClick={() => {
                  if (pitch !== style) onChange({ pitchMin, pitchMax });
                  player.playTest(`pitch:${kind}`, () =>
                    playDamageSweep({ ...sound, pitchMin, pitchMax }),
                  );
                }}
              >
                <svg width="28" height="24" aria-hidden="true">
                  <path d={path} />
                </svg>
              </button>
            );
          })}
        </fieldset>
      </footer>
    </section>
  );
}

function useWaveform(
  api: Api,
  kind: HitsoundKind,
  slot: SlotDraft,
  recordIdentity: string,
): Tf2HitsoundWaveform | null {
  const key = soundKey(pickForChoice(kind, slot.choice));
  const sound = JSON.stringify(choiceIdentity(slot.choice));
  const [loaded, setLoaded] = useState<{ sound: string; waveform: Tf2HitsoundWaveform } | null>(
    null,
  );
  useEffect(() => {
    void recordIdentity;
    if (typeof api.inspectTf2HitsoundWaveform !== "function") return;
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
  }, [api, key, recordIdentity, sound]);
  // Trims belong to one sound, so never offer them on another sound's waveform.
  return loaded?.sound === sound ? loaded.waveform : null;
}
