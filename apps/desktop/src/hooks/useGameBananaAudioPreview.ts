import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import { invokeErrorMessage } from "../lib/bridge";
import {
  readSoundPreviewLevel,
  type SoundPreviewLevel,
  writeSoundPreviewLevel,
} from "../lib/sound-library";

export type GameBananaCardAudioState = {
  status: "idle" | "loading" | "playing" | "paused" | "error";
  currentTime: number;
  duration: number;
  error?: string;
};

const MAX_BLOB_CACHE_ENTRIES = 24;

/** Infer MIME type from magic bytes first so `application/octet-stream` OGG/MP3 responses play reliably. */
export function detectPreviewAudioMime(bytes: Uint8Array, url: string): string {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
      return "audio/ogg";
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
      return "audio/wav";
    }
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) {
      return "audio/flac";
    }
    if (
      (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
      (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
    ) {
      return "audio/mpeg";
    }
  }
  const lower = url.toLowerCase();
  if (lower.endsWith(".ogg") || lower.endsWith(".oga")) return "audio/ogg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".flac")) return "audio/flac";
  return "audio/mpeg";
}

export function formatPreviewAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatPreviewAudioReadout(currentTime: number, duration: number): string {
  if (!Number.isFinite(duration) || duration <= 0) return "0:00 / 0:00";
  if (duration < 0.95) {
    const safeCurrent = Number.isFinite(currentTime) && currentTime > 0 ? currentTime : 0;
    return `${safeCurrent.toFixed(1)}s / ${Math.max(0.1, duration).toFixed(1)}s`;
  }
  const displayDuration = duration < 1 ? 1 : duration;
  return `${formatPreviewAudioTime(currentTime)} / ${formatPreviewAudioTime(displayDuration)}`;
}

/**
 * Single-active inline audio preview coordinator for GameBanana Sound cards.
 * Fetches clips through the native backend (preserving tight CSP and host
 * validation), caches blob URLs per session, and exposes play/pause/seek/volume.
 */
export function useGameBananaAudioPreview({ api, active }: { api: Api; active: boolean }) {
  const [activeCard, setActiveCard] = useState<({ key: string } & GameBananaCardAudioState) | null>(
    null,
  );
  const [level, setLevel] = useState<SoundPreviewLevel>(readSoundPreviewLevel);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const loadingKeyRef = useRef<string | null>(null);
  const activeUrlRef = useRef<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  const blobCacheRef = useRef<Map<string, string>>(new Map());
  const levelRef = useRef(level);
  levelRef.current = level;

  const effectiveVolume = level.muted ? 0 : level.volume / 100;

  const detachAudio = useCallback(() => {
    const audio = audioRef.current;
    audioRef.current = null;
    if (!audio) return;
    audio.onloadedmetadata = null;
    audio.ontimeupdate = null;
    audio.onended = null;
    audio.onerror = null;
    try {
      audio.pause();
    } catch {
      // jsdom does not implement HTMLMediaElement.pause().
    }
  }, []);

  const stop = useCallback(() => {
    seqRef.current += 1;
    detachAudio();
    activeKeyRef.current = null;
    loadingKeyRef.current = null;
    activeUrlRef.current = null;
    setActiveCard(null);
  }, [detachAudio]);

  useEffect(() => {
    if (!active) stop();
  }, [active, stop]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = effectiveVolume;
    }
  }, [effectiveVolume]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      detachAudio();
      for (const blobUrl of blobCacheRef.current.values()) {
        URL.revokeObjectURL(blobUrl);
      }
      blobCacheRef.current.clear();
    };
  }, [detachAudio]);

  const setPreviewLevel = useCallback((patch: Partial<SoundPreviewLevel>) => {
    setLevel((current) => {
      const next: SoundPreviewLevel = {
        volume:
          patch.volume !== undefined
            ? Math.max(0, Math.min(100, Math.round(patch.volume)))
            : current.volume,
        muted: patch.muted !== undefined ? patch.muted : current.muted,
      };
      writeSoundPreviewLevel(next);
      return next;
    });
  }, []);

  const evictBlobUrl = useCallback((url: string) => {
    const map = blobCacheRef.current;
    const existing = map.get(url);
    if (existing) {
      map.delete(url);
      URL.revokeObjectURL(existing);
    }
  }, []);

  const cacheBlobUrl = useCallback((url: string, blobUrl: string) => {
    const map = blobCacheRef.current;
    if (map.has(url)) {
      const prev = map.get(url);
      if (prev && prev !== blobUrl) URL.revokeObjectURL(prev);
      map.delete(url);
    }
    while (map.size >= MAX_BLOB_CACHE_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = map.get(oldestKey);
      if (oldestUrl) {
        URL.revokeObjectURL(oldestUrl);
      }
      map.delete(oldestKey);
    }
    map.set(url, blobUrl);
  }, []);

  const toggle = useCallback(
    async (key: string, url: string) => {
      const currentAudio = audioRef.current;
      if (activeKeyRef.current === key && currentAudio) {
        if (!currentAudio.paused && !currentAudio.ended) {
          try {
            currentAudio.pause();
          } catch {
            // Ignore in jsdom.
          }
          setActiveCard((prev) =>
            prev && prev.key === key
              ? { ...prev, status: "paused", currentTime: currentAudio.currentTime || 0 }
              : prev,
          );
          return;
        }
        try {
          currentAudio.volume = levelRef.current.muted ? 0 : levelRef.current.volume / 100;
          await currentAudio.play();
          if (activeKeyRef.current === key && mountedRef.current) {
            setActiveCard((prev) =>
              prev && prev.key === key ? { ...prev, status: "playing" } : prev,
            );
          }
        } catch {
          if (activeKeyRef.current === key && mountedRef.current) {
            setActiveCard({
              key,
              status: "error",
              currentTime: 0,
              duration: 0,
              error: "Could not play that preview.",
            });
          }
        }
        return;
      }

      if (loadingKeyRef.current === key) {
        // Clicked while still loading -> cancel.
        stop();
        return;
      }

      detachAudio();
      const seq = ++seqRef.current;
      activeKeyRef.current = key;
      loadingKeyRef.current = key;
      activeUrlRef.current = null;
      setActiveCard({ key, status: "loading", currentTime: 0, duration: 0 });

      try {
        let blobUrl = blobCacheRef.current.get(url);
        if (blobUrl) {
          // Promote cache hit to most recently used.
          blobCacheRef.current.delete(url);
          blobCacheRef.current.set(url, blobUrl);
        } else {
          if (!api.gameBananaPreviewAudio) {
            throw new Error("Audio previews are not available.");
          }
          const buffer = await api.gameBananaPreviewAudio(url);
          if (seq !== seqRef.current || !mountedRef.current) return;
          const bytes = new Uint8Array(buffer);
          if (bytes.byteLength === 0) {
            throw new Error("Empty preview audio.");
          }
          const mime = detectPreviewAudioMime(bytes, url);
          blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
          cacheBlobUrl(url, blobUrl);
        }

        const audio = new Audio(blobUrl);
        audio.preload = "metadata";
        audio.volume = levelRef.current.muted ? 0 : levelRef.current.volume / 100;
        audioRef.current = audio;
        activeUrlRef.current = blobUrl;

        audio.onloadedmetadata = () => {
          if (seq !== seqRef.current || !mountedRef.current) return;
          const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
          setActiveCard((prev) => (prev && prev.key === key ? { ...prev, duration } : prev));
        };
        audio.ontimeupdate = () => {
          if (seq !== seqRef.current || !mountedRef.current) return;
          const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
          setActiveCard((prev) =>
            prev && prev.key === key
              ? { ...prev, currentTime: audio.currentTime || 0, duration }
              : prev,
          );
        };
        audio.onended = () => {
          if (seq !== seqRef.current || !mountedRef.current) return;
          setActiveCard((prev) =>
            prev && prev.key === key ? { ...prev, status: "paused", currentTime: 0 } : prev,
          );
          try {
            audio.currentTime = 0;
          } catch {
            // Ignore in jsdom.
          }
        };
        audio.onerror = () => {
          if (seq !== seqRef.current || !mountedRef.current) return;
          detachAudio();
          activeKeyRef.current = null;
          loadingKeyRef.current = null;
          activeUrlRef.current = null;
          evictBlobUrl(url);
          setActiveCard({
            key,
            status: "error",
            currentTime: 0,
            duration: 0,
            error: "Could not decode this audio preview.",
          });
        };

        await audio.play();
        if (seq !== seqRef.current || !mountedRef.current) return;
        loadingKeyRef.current = null;
        const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
        setActiveCard({
          key,
          status: "playing",
          currentTime: audio.currentTime || 0,
          duration,
        });
      } catch (err) {
        if (seq !== seqRef.current || !mountedRef.current) return;
        detachAudio();
        activeKeyRef.current = null;
        loadingKeyRef.current = null;
        activeUrlRef.current = null;
        setActiveCard({
          key,
          status: "error",
          currentTime: 0,
          duration: 0,
          error: invokeErrorMessage(err) || "Could not load that audio preview.",
        });
      }
    },
    [api, cacheBlobUrl, detachAudio, evictBlobUrl, stop],
  );

  const seek = useCallback((key: string, seconds: number) => {
    const audio = audioRef.current;
    if (activeKeyRef.current !== key || !audio) return;
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const clamped = duration > 0 ? Math.max(0, Math.min(duration, seconds)) : 0;
    try {
      audio.currentTime = clamped;
    } catch {
      // Ignore in jsdom.
    }
    setActiveCard((prev) => (prev && prev.key === key ? { ...prev, currentTime: clamped } : prev));
  }, []);

  const stateFor = useCallback(
    (key: string): GameBananaCardAudioState | null =>
      activeCard && activeCard.key === key ? activeCard : null,
    [activeCard],
  );

  return {
    activeKey: activeCard?.key ?? null,
    stateFor,
    toggle,
    seek,
    stop,
    level,
    setPreviewLevel,
  };
}
