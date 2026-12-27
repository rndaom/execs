import { Play, Stop } from "@phosphor-icons/react";
import type { SoundPlayer } from "../hooks/useSoundPlayer";
import type { SoundPreviewLevel } from "../lib/sound-library";
import { PanelLinks, PanelSlide } from "../scene/panel/Panel";
import "./sounds.css";

export function PlayButton({
  verb = "Play",
  clipName,
  playing,
  disabled = false,
  testId,
  onClick,
}: {
  verb?: string;
  clipName: string;
  playing: boolean;
  disabled?: boolean;
  testId?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={`${playing ? "Stop" : verb} ${clipName}`}
      aria-pressed={playing}
      disabled={disabled}
      title={disabled ? "Needs the desktop app." : playing ? "Stop" : "Play"}
      onClick={onClick}
      className="sound-play"
    >
      {playing ? <Stop size={14} weight="fill" /> : <Play size={14} weight="fill" />}
    </button>
  );
}

/** How loud previews are, whatever TF2 plays a sound at. */
export function PreviewLevel({
  level,
  player,
  onChange,
}: {
  level: SoundPreviewLevel;
  player: SoundPlayer;
  onChange: (next: Partial<SoundPreviewLevel>) => void;
}) {
  return (
    <div className="sound-preview">
      <PanelSlide
        label="Preview volume"
        wide
        value={level.volume}
        min={0}
        max={100}
        shown={`${level.muted ? 0 : level.volume}%`}
        onChange={(volume) => onChange({ volume, muted: false })}
      />
      <PanelLinks label="Only in execs">
        <button
          type="button"
          className="panel-link"
          aria-label="Mute previews"
          aria-pressed={level.muted}
          onClick={() => onChange({ muted: !level.muted })}
        >
          {level.muted ? "Unmute" : "Mute"}
        </button>
        <button
          type="button"
          className="panel-link"
          disabled={!player.playing}
          onClick={player.stop}
        >
          Stop
        </button>
      </PanelLinks>
      {player.error ? (
        <p role="alert" className="panel-note text-warn">
          {player.error}
        </p>
      ) : null}
    </div>
  );
}
