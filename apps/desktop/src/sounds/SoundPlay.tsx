import { Play, SpeakerHigh, SpeakerX, Stop } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { ContextMenuItem } from "../components/ui/ContextMenu";
import { Spinner } from "../components/ui/Spinner";
import type { SoundPlayer } from "../hooks/useSoundPlayer";
import {
  readSoundPreviewLevel,
  type SoundPreviewLevel,
  writeSoundPreviewLevel,
} from "../lib/sound-library";
import { PageMenu } from "../scene/panel/PageMenu";
import "./sounds.css";

export function PlayButton({
  verb = "Play",
  clipName,
  playing,
  loading = false,
  big = false,
  testId,
  onClick,
}: {
  verb?: string;
  clipName: string;
  playing: boolean;
  /** It is on its way and can still be stopped. */
  loading?: boolean;
  /** The one to press on its card. */
  big?: boolean;
  testId?: string;
  onClick: () => void;
}) {
  const size = big ? 19 : 14;
  return (
    <button
      type="button"
      data-testid={testId}
      data-big={big || undefined}
      aria-label={`${playing ? "Stop" : verb} ${clipName}`}
      aria-pressed={playing}
      aria-busy={(playing && loading) || undefined}
      title={playing ? "Stop" : "Play"}
      onClick={onClick}
      className="sound-play"
    >
      {playing && loading ? (
        <Spinner size={size + 2} />
      ) : playing ? (
        <Stop size={size} weight="fill" />
      ) : (
        <Play size={size} weight="fill" />
      )}
    </button>
  );
}

/** How loud this page plays sounds, kept for the app and never part of a profile. */
export function usePreviewLevel({ setPreviewVolume }: SoundPlayer) {
  const [preview, setPreview] = useState(readSoundPreviewLevel);
  const heard = preview.muted ? 0 : preview.volume;
  useEffect(() => setPreviewVolume(heard), [setPreviewVolume, heard]);
  return {
    preview,
    /** 0 to 1 */
    level: heard / 100,
    setPreview: (next: SoundPreviewLevel) => {
      writeSoundPreviewLevel(next);
      setPreview(next);
    },
  };
}

const LEVELS = [25, 50, 75, 100];

/** Only for listening here; the game plays a sound at the sound's own volume. */
export function PreviewVolume({
  preview,
  onChange,
}: {
  preview: SoundPreviewLevel;
  onChange: (next: SoundPreviewLevel) => void;
}) {
  const levels = [...new Set([...LEVELS, preview.volume])]
    .filter((volume) => volume > 0)
    .sort((a, b) => a - b);
  const silent = preview.muted || preview.volume === 0;
  return (
    <PageMenu
      label="Preview volume"
      title="Preview volume"
      icon={
        silent ? (
          <SpeakerX size={20} aria-hidden="true" />
        ) : (
          <SpeakerHigh size={20} aria-hidden="true" />
        )
      }
    >
      {(close) => (
        <>
          {levels.map((volume) => (
            <ContextMenuItem
              key={volume}
              checked={!silent && volume === preview.volume}
              onSelect={() => {
                close();
                onChange({ volume, muted: false });
              }}
            >
              {`${volume}%`}
            </ContextMenuItem>
          ))}
          <ContextMenuItem
            checked={silent}
            onSelect={() => {
              close();
              onChange({ ...preview, muted: true });
            }}
          >
            Muted
          </ContextMenuItem>
        </>
      )}
    </PageMenu>
  );
}
