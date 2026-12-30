import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import type { HitsoundPick } from "../lib/bridge";
import { stopTestSounds } from "../lib/tf2-sound-tester";
import { AutosaveActivity } from "./useAutosave";

/** Immutable source auditions only. Installed slots are read afresh each time. */
const urls = new Map<string, string>();
const MAX_URLS = 32;
/** A read shorter than this shows no wait. */
const WAIT_MS = 250;

function keyOf(pick: HitsoundPick): string {
  return JSON.stringify(pick);
}

/** A picked file is stashed per token; drop its URL when it is replaced. */
export function forgetSoundUrl(pick: HitsoundPick) {
  forgetUrl(keyOf(pick));
}

function forgetUrl(key: string) {
  const url = urls.get(key);
  if (url) {
    URL.revokeObjectURL(url);
    urls.delete(key);
  }
}

/**
 * Starting the next sound pauses the current one, and the browser rejects the
 * `play()` that was still running. That is the swap working, not a failure —
 * the raw "request was interrupted by a call to pause()" string must never
 * reach the pane.
 */
function isInterrupted(err: unknown): boolean {
  if (err instanceof Error) {
    return err.name === "AbortError" || /interrupt/i.test(err.message);
  }
  return false;
}

export type SoundPlayer = {
  /** Play one pick at a 0–100 volume; a second call stops the first. */
  play: (pick: HitsoundPick, volume: number) => void;
  /** Run a pitch test in place of whatever is playing, until it ends or is stopped. */
  playTest: (id: string, run: () => Promise<void>) => void;
  /**
   * A 0–100 preview level applied on top of every pick's own volume, so a
   * loud clip can be auditioned quietly. It changes a sound already playing
   * and never what TF2 plays.
   */
  setPreviewVolume: (volume: number) => void;
  stop: () => void;
  /** The pick currently sounding, for the button state. */
  playing: string | null;
  /** That pick is still being fetched. */
  loading: boolean;
  /** The last playback failure, for an inline note. */
  error: string | null;
};

/** One audio element for the whole pane, so sounds never overlap. */
export function useSoundPlayer(
  api: Pick<Api, "hitsoundBytes">,
  installedIdentity: string,
): SoundPlayer {
  const active = useContext(AutosaveActivity);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const requestRef = useRef(0);
  const installedUrl = useRef<string | null>(null);
  const previewLevel = useRef(1);
  const pickLevel = useRef(1);
  const [playing, setPlaying] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = useRef<number | undefined>(undefined);
  const wait = useCallback((on: boolean) => {
    window.clearTimeout(waiting.current);
    if (on) waiting.current = window.setTimeout(() => setLoading(true), WAIT_MS);
    else setLoading(false);
  }, []);

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    // Only a sound that reached its end clears the button. `pause` also fires
    // when this player swaps a source for the next pick, which would clear the
    // key that was just set.
    const onEnd = () => setPlaying(null);
    audio.addEventListener("ended", onEnd);
    audioRef.current = audio;
    return () => {
      requestRef.current += 1;
      window.clearTimeout(waiting.current);
      stopTestSounds();
      audio.pause();
      if (installedUrl.current) {
        URL.revokeObjectURL(installedUrl.current);
        installedUrl.current = null;
      }
      audio.removeEventListener("ended", onEnd);
      audioRef.current = null;
    };
  }, []);

  const stop = useCallback(() => {
    requestRef.current += 1;
    stopTestSounds();
    audioRef.current?.pause();
    if (installedUrl.current) {
      URL.revokeObjectURL(installedUrl.current);
      installedUrl.current = null;
    }
    wait(false);
    setPlaying(null);
  }, [wait]);

  // A committed profile/content change invalidates playback before another
  // interaction. The request generation also rejects reads still in flight.
  useLayoutEffect(() => {
    void installedIdentity;
    stop();
    setError(null);
  }, [installedIdentity, stop]);

  useEffect(() => {
    if (!active) {
      stop();
    }
  }, [active, stop]);

  const play = useCallback(
    (pick: HitsoundPick, volume: number) => {
      const audio = audioRef.current;
      if (!audio) {
        return;
      }
      stop();
      const request = ++requestRef.current;
      const key = keyOf(pick);
      setError(null);
      setPlaying(key);
      const readUrl = async () => {
        const cached = pick.kind === "installed" ? undefined : urls.get(key);
        if (cached) return cached;
        wait(true);
        const bytes = await api.hitsoundBytes(pick);
        if (request !== requestRef.current) return null;
        wait(false);
        const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
        if (pick.kind === "installed") {
          installedUrl.current = url;
        } else {
          urls.set(key, url);
          const [oldest] = urls.keys();
          if (urls.size > MAX_URLS) forgetUrl(oldest);
        }
        return url;
      };
      void readUrl()
        .then((url) => {
          if (!url || request !== requestRef.current) {
            return;
          }
          audio.pause();
          audio.src = url;
          audio.currentTime = 0;
          pickLevel.current = Math.min(1, Math.max(0, volume / 100));
          audio.volume = pickLevel.current * previewLevel.current;
          return audio.play().catch((err: unknown) => {
            if (request !== requestRef.current || isInterrupted(err)) {
              return;
            }
            setPlaying(null);
            setError("Could not play that sound.");
          });
        })
        .catch((err) => {
          // Reading the bytes failed: the backend's reason is the useful one.
          if (request !== requestRef.current) {
            return;
          }
          wait(false);
          setPlaying(null);
          setError(err instanceof Error ? err.message : "Could not play that sound.");
        });
    },
    [api, stop, wait],
  );

  const playTest = useCallback(
    (id: string, run: () => Promise<void>) => {
      stop();
      const request = ++requestRef.current;
      setError(null);
      setPlaying(id);
      void run()
        .catch((err) => {
          if (request === requestRef.current)
            setError(err instanceof Error ? err.message : "Could not play that sound.");
        })
        .finally(() => {
          if (request === requestRef.current) setPlaying(null);
        });
    },
    [stop],
  );

  const setPreviewVolume = useCallback((volume: number) => {
    previewLevel.current = Math.min(1, Math.max(0, volume / 100));
    const audio = audioRef.current;
    if (audio) audio.volume = pickLevel.current * previewLevel.current;
  }, []);

  return { play, playTest, stop, setPreviewVolume, playing, loading, error };
}

export function soundKey(pick: HitsoundPick): string {
  return keyOf(pick);
}
