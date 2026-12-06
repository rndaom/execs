import {
  ArrowCounterClockwise,
  Check,
  Lightning,
  Package,
  Play,
  Stop,
  UploadSimple,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Api } from "../../lib/api";
import {
  type DeadlockHitsoundAssetInfo,
  type DeadlockHitsoundConfig,
  type DeadlockHitsoundSlot,
  type DeadlockHitsoundSource,
  type DeadlockHitsoundWaveform,
  type DeadlockProfileDetail,
  invokeErrorMessage,
} from "../../lib/bridge";
import {
  cloneHitsoundConfig,
  customHitsoundCount,
  DEADLOCK_HITSOUND_MAX_GAIN_DB,
  DEADLOCK_HITSOUND_MAX_PITCH_PCT,
  DEADLOCK_HITSOUND_MIN_GAIN_DB,
  DEADLOCK_HITSOUND_MIN_PITCH_PCT,
  DEADLOCK_HITSOUND_PRESETS,
  DEADLOCK_HITSOUND_SLOTS,
  type DeadlockHitsoundSlotKind,
  deadlockHitsoundsSummary,
  emptyHitsoundConfig,
  emptyHitsoundSlot,
  hitsoundConfigsEqual,
  hitsoundSourceKey,
  hitsoundSourceLabel,
} from "../../lib/deadlock-sounds-ui";
import { Alert } from "../ui/Alert";
import { ApplyBar } from "../ui/ApplyBar";
import { ClassTabs } from "../ui/ClassTabs";
import { PaneHeader } from "../ui/PaneHeader";
import { PaneSection } from "../ui/PaneSection";
import { SliderRow } from "../ui/SliderRow";
import { WaveformTrimEditor } from "./WaveformTrimEditor";

const EXECS_HITSOUNDS_MOD_ID = "execs-deadlock-hitsounds";
const MAX_DROP_BYTES = 8 * 1024 * 1024;
const AUDIO_EXT_RE = /\.(wav|mp3|ogg|oga)$/i;

/**
 * Deadlock Sounds (Hitsound Builder) pane: customize Body hit, Headshot, and
 * Kill indicators using built-in synthesized presets or local WAV/MP3/OGG
 * audio with waveform trim, gain, pitch, live preview, and Source 2 `.vpk`
 * compilation directly into the active profile.
 */
export function DeadlockSoundsPane({
  api,
  detail,
  active,
  running,
  busy,
  onSaveHitsounds,
  onOpenInstalledMods,
  onDirtyChange,
}: {
  api: Api;
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  onSaveHitsounds: (config: DeadlockHitsoundConfig) => Promise<void>;
  onOpenInstalledMods?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [slotKind, setSlotKind] = useState<DeadlockHitsoundSlotKind>("body");
  const [draft, setDraft] = useState<DeadlockHitsoundConfig>(() =>
    cloneHitsoundConfig(detail.hitsounds),
  );
  const [waveforms, setWaveforms] = useState<Record<string, DeadlockHitsoundWaveform>>({});
  const [importing, setImporting] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const fallbackAudiosRef = useRef<HTMLAudioElement[]>([]);
  const fallbackTimersRef = useRef<number[]>([]);
  const fallbackUrlRef = useRef<string | null>(null);
  const playbackSeqRef = useRef(0);
  const fetchedWaveformsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const profileIdRef = useRef(detail.id);
  profileIdRef.current = detail.id;

  const profileId = detail.id;
  const savedJson = useMemo(() => JSON.stringify(detail.hitsounds), [detail.hitsounds]);

  // Reset draft only when the active profile or its saved hitsounds actually change.
  useEffect(() => {
    void profileId;
    setDraft(cloneHitsoundConfig(JSON.parse(savedJson) as DeadlockHitsoundConfig));
    setLocalError(null);
  }, [profileId, savedJson]);

  const dirty = useMemo(
    () => !hitsoundConfigsEqual(draft, detail.hitsounds),
    [draft, detail.hitsounds],
  );

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const stopPlayback = useCallback(() => {
    playbackSeqRef.current += 1;
    for (const node of activeNodesRef.current) {
      try {
        node.stop();
      } catch {
        // Ignore already-stopped nodes.
      }
    }
    activeNodesRef.current = [];
    for (const timer of fallbackTimersRef.current) {
      window.clearTimeout(timer);
    }
    fallbackTimersRef.current = [];
    for (const audio of fallbackAudiosRef.current) {
      try {
        audio.pause();
      } catch {
        // jsdom does not implement pause().
      }
    }
    fallbackAudiosRef.current = [];
    if (fallbackUrlRef.current) {
      URL.revokeObjectURL(fallbackUrlRef.current);
      fallbackUrlRef.current = null;
    }
    setPlayingId(null);
  }, []);

  useEffect(() => {
    if (!active) stopPlayback();
  }, [active, stopPlayback]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPlayback();
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx) {
        void ctx.close().catch(() => {});
      }
    };
  }, [stopPlayback]);

  const currentSlot = draft[slotKind];
  const slotMeta =
    DEADLOCK_HITSOUND_SLOTS.find((item) => item.kind === slotKind) ?? DEADLOCK_HITSOUND_SLOTS[0];
  const currentSourceKey = hitsoundSourceKey(currentSlot.source);
  const currentWaveform = waveforms[currentSourceKey] ?? null;

  // Fetch waveform metadata whenever a non-Stock source is selected and not yet fetched.
  useEffect(() => {
    if (currentSlot.source.kind === "stock") return;
    if (fetchedWaveformsRef.current.has(currentSourceKey)) return;
    fetchedWaveformsRef.current.add(currentSourceKey);
    let cancelled = false;
    void api
      .inspectDeadlockHitsoundSource(currentSlot.source)
      .then((wave) => {
        if (!cancelled && wave) {
          setWaveforms((prev) => ({ ...prev, [currentSourceKey]: wave }));
        }
      })
      .catch((err) => {
        fetchedWaveformsRef.current.delete(currentSourceKey);
        if (!cancelled) {
          setLocalError(invokeErrorMessage(err) || "Could not load waveform.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, currentSlot.source, currentSourceKey]);

  const hitsoundMod = detail.mods.find((m) => m.id === EXECS_HITSOUNDS_MOD_ID) ?? null;
  const summary = deadlockHitsoundsSummary(draft, hitsoundMod?.pakName);
  const totalCustom = customHitsoundCount(draft);

  const slotTabs = useMemo(
    () =>
      DEADLOCK_HITSOUND_SLOTS.map((meta) => ({
        id: meta.kind,
        label: meta.label,
        meta: draft[meta.kind].source.kind !== "stock" ? "Custom" : undefined,
      })),
    [draft],
  );

  function updateSlot(kind: DeadlockHitsoundSlotKind, next: DeadlockHitsoundSlot) {
    setLocalError(null);
    setDraft((prev) => ({ ...prev, [kind]: next }));
  }

  function selectSource(source: DeadlockHitsoundSource) {
    if (source.kind === "stock") {
      updateSlot(slotKind, emptyHitsoundSlot());
      return;
    }
    updateSlot(slotKind, {
      source,
      trimStartMs: 0,
      gainDb: currentSlot.source.kind === "stock" ? 0 : currentSlot.gainDb,
      pitchPct: currentSlot.source.kind === "stock" ? 100 : currentSlot.pitchPct,
    });
  }

  function applyImportedAsset(
    asset: DeadlockHitsoundAssetInfo,
    targetSlotKind: DeadlockHitsoundSlotKind,
  ) {
    const source: DeadlockHitsoundSource = {
      kind: "custom",
      sha256: asset.sha256,
      name: asset.name,
    };
    const key = hitsoundSourceKey(source);
    fetchedWaveformsRef.current.add(key);
    setWaveforms((prev) => ({ ...prev, [key]: asset.waveform }));
    setLocalError(null);
    setDraft((prev) => {
      const prevSlot = prev[targetSlotKind];
      return {
        ...prev,
        [targetSlotKind]: {
          source,
          trimStartMs: asset.waveform.suggestedTrimStartMs,
          ...(asset.waveform.suggestedTrimEndMs < asset.waveform.durationMs
            ? { trimEndMs: asset.waveform.suggestedTrimEndMs }
            : {}),
          gainDb: prevSlot.source.kind === "stock" ? 0 : prevSlot.gainDb,
          pitchPct: prevSlot.source.kind === "stock" ? 100 : prevSlot.pitchPct,
        },
      };
    });
  }

  async function handlePickFile() {
    if (busy || importing) return;
    const targetSlotKind = slotKind;
    const targetProfileId = detail.id;
    setLocalError(null);
    setImporting(true);
    try {
      const asset = await api.pickDeadlockHitsoundDialog();
      if (!mountedRef.current || profileIdRef.current !== targetProfileId) return;
      if (asset) applyImportedAsset(asset, targetSlotKind);
    } catch (err) {
      if (mountedRef.current && profileIdRef.current === targetProfileId) {
        setLocalError(invokeErrorMessage(err) || "Could not import that audio file.");
      }
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }

  async function handleDroppedFile(file: File) {
    if (busy || importing) return;
    if (!AUDIO_EXT_RE.test(file.name)) {
      setLocalError("Drop a .wav, .mp3, or .ogg audio file.");
      return;
    }
    if (file.size > MAX_DROP_BYTES) {
      setLocalError("Audio files must be 8 MB or smaller.");
      return;
    }
    const targetSlotKind = slotKind;
    const targetProfileId = detail.id;
    setLocalError(null);
    setImporting(true);
    try {
      const buffer = await file.arrayBuffer();
      const asset = await api.importDeadlockHitsoundBytes(
        file.name,
        Array.from(new Uint8Array(buffer)),
      );
      if (!mountedRef.current || profileIdRef.current !== targetProfileId) return;
      applyImportedAsset(asset, targetSlotKind);
    } catch (err) {
      if (mountedRef.current && profileIdRef.current === targetProfileId) {
        setLocalError(invokeErrorMessage(err) || "Could not import that audio file.");
      }
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }

  async function playPreview(slot: DeadlockHitsoundSlot, id: string, rapidFire: boolean) {
    if (playingId === id) {
      stopPlayback();
      return;
    }
    stopPlayback();
    const seq = playbackSeqRef.current;
    setLocalError(null);
    setPlayingId(id);
    try {
      const wavBuffer = await api.renderDeadlockHitsoundPreview(slot);
      if (seq !== playbackSeqRef.current || !mountedRef.current) return;
      if (!wavBuffer || wavBuffer.byteLength === 0) {
        setPlayingId(null);
        return;
      }

      const AudioCtor =
        typeof window !== "undefined"
          ? (window.AudioContext ??
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
          : undefined;

      if (AudioCtor) {
        const ctx = audioCtxRef.current ?? new AudioCtor();
        audioCtxRef.current = ctx;
        if (ctx.state === "suspended") {
          await ctx.resume();
          if (seq !== playbackSeqRef.current || !mountedRef.current) return;
        }
        const decoded = await ctx.decodeAudioData(wavBuffer.slice(0));
        if (seq !== playbackSeqRef.current || !mountedRef.current) return;
        const count = rapidFire ? 5 : 1;
        const gapSec = 0.09;
        const startAt = ctx.currentTime + 0.01;
        const nodes: AudioBufferSourceNode[] = [];
        for (let i = 0; i < count; i += 1) {
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.connect(ctx.destination);
          src.start(startAt + i * gapSec);
          if (i === count - 1) {
            src.onended = () => {
              if (seq === playbackSeqRef.current && mountedRef.current) {
                setPlayingId((prev) => (prev === id ? null : prev));
              }
            };
          }
          nodes.push(src);
        }
        activeNodesRef.current = nodes;
        return;
      }

      // Fallback to HTMLAudioElement when WebAudio is unavailable.
      const url = URL.createObjectURL(new Blob([wavBuffer], { type: "audio/wav" }));
      if (seq !== playbackSeqRef.current || !mountedRef.current) {
        URL.revokeObjectURL(url);
        return;
      }
      fallbackUrlRef.current = url;
      const playOnce = (isLast: boolean) => {
        if (seq !== playbackSeqRef.current || !mountedRef.current) return;
        const el = new Audio(url);
        fallbackAudiosRef.current.push(el);
        if (isLast) {
          el.onended = () => {
            if (seq === playbackSeqRef.current && mountedRef.current) {
              setPlayingId((prev) => (prev === id ? null : prev));
            }
          };
        }
        void el.play().catch(() => {
          if (isLast && seq === playbackSeqRef.current && mountedRef.current) {
            setPlayingId(null);
          }
        });
      };
      if (rapidFire) {
        for (let i = 0; i < 5; i += 1) {
          const timer = window.setTimeout(() => playOnce(i === 4), i * 90);
          fallbackTimersRef.current.push(timer);
        }
      } else {
        playOnce(true);
      }
    } catch (err) {
      if (seq === playbackSeqRef.current && mountedRef.current) {
        setPlayingId(null);
        setLocalError(invokeErrorMessage(err) || "Could not preview that sound.");
      }
    }
  }

  return (
    <div data-testid="deadlock-sounds-pane">
      <PaneHeader
        title="Sounds"
        lede={summary}
        actions={
          <>
            {hitsoundMod && onOpenInstalledMods ? (
              <button
                type="button"
                data-testid="deadlock-sounds-open-mods"
                onClick={onOpenInstalledMods}
                className="btn btn-ghost"
              >
                <Package size={14} aria-hidden="true" />
                Show in Mods
              </button>
            ) : null}
            {totalCustom > 0 ? (
              <button
                type="button"
                data-testid="deadlock-sounds-reset-all"
                disabled={busy}
                onClick={() => {
                  stopPlayback();
                  setDraft(emptyHitsoundConfig());
                }}
                className="btn btn-quiet"
              >
                <ArrowCounterClockwise size={14} aria-hidden="true" />
                Reset all to stock
              </button>
            ) : null}
          </>
        }
      />

      {running ? (
        <Alert tone="warn" className="mb-4">
          Close Deadlock before saving custom hitsounds. You can still edit and preview clips now.
        </Alert>
      ) : null}

      {hitsoundMod && !hitsoundMod.enabled ? (
        <Alert tone="warn" className="mb-4" testId="deadlock-sounds-disabled-warning">
          execs Hitsounds is currently disabled in Mods — enable it there for Deadlock to play these
          sounds.
        </Alert>
      ) : null}

      {localError ? (
        <Alert tone="error" className="mb-4">
          {localError}
        </Alert>
      ) : null}

      <div className="mb-5">
        <ClassTabs
          tabs={slotTabs}
          selected={slotKind}
          onSelect={(next) => {
            stopPlayback();
            setSlotKind(next);
          }}
          label="Deadlock sound slots"
          idPrefix="deadlock-sounds-tab"
        />
      </div>

      <PaneSection
        first
        id="deadlock-sounds-source"
        title={slotMeta.label}
        description={slotMeta.description}
        meta={<span className="badge">{hitsoundSourceLabel(currentSlot.source)}</span>}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="t-row">Source</span>
            <button
              type="button"
              data-testid="deadlock-sounds-use-stock"
              disabled={busy}
              aria-pressed={currentSlot.source.kind === "stock"}
              onClick={() => selectSource({ kind: "stock" })}
              className={currentSlot.source.kind === "stock" ? "btn btn-primary" : "btn btn-ghost"}
            >
              {currentSlot.source.kind === "stock" ? <Check size={14} aria-hidden="true" /> : null}
              Stock Deadlock sound
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {DEADLOCK_HITSOUND_PRESETS.map((preset) => {
              const selected =
                currentSlot.source.kind === "preset" && currentSlot.source.id === preset.id;
              const auditionId = `preset:${preset.id}`;
              const isPlaying = playingId === auditionId;
              return (
                <div
                  key={preset.id}
                  className={
                    selected
                      ? "flex items-center justify-between gap-2 rounded-[6px] border border-accent bg-accent-soft px-3 py-2"
                      : "flex items-center justify-between gap-2 rounded-[6px] border border-edge bg-surface px-3 py-2"
                  }
                >
                  <button
                    type="button"
                    data-testid={`deadlock-sounds-preset-${preset.id}`}
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => selectSource({ kind: "preset", id: preset.id })}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate text-[13px] font-medium text-ink">
                      {preset.label}
                    </span>
                    <span className="block truncate text-[11.5px] text-ink-muted">
                      {preset.detail}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid={`deadlock-sounds-audition-${preset.id}`}
                    aria-label={isPlaying ? `Stop ${preset.label}` : `Play ${preset.label}`}
                    onClick={() =>
                      void playPreview(
                        {
                          source: { kind: "preset", id: preset.id },
                          trimStartMs: 0,
                          gainDb: 0,
                          pitchPct: 100,
                        },
                        auditionId,
                        false,
                      )
                    }
                    className="btn btn-quiet shrink-0 px-2"
                  >
                    {isPlaying ? (
                      <Stop size={13} aria-hidden="true" />
                    ) : (
                      <Play size={13} aria-hidden="true" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>

          <section
            aria-label="Custom audio dropzone"
            data-testid="deadlock-sounds-dropzone"
            onDragOver={(event) => {
              event.preventDefault();
              setDropActive(true);
            }}
            onDragLeave={() => setDropActive(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDropActive(false);
              const file = event.dataTransfer.files?.[0];
              if (file) void handleDroppedFile(file);
            }}
            className={
              dropActive
                ? "flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-dashed border-accent bg-accent-soft px-3.5 py-3"
                : "flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-dashed border-edge-strong bg-canvas px-3.5 py-3"
            }
          >
            <div className="min-w-0 flex-1">
              <p className="t-row">
                {currentSlot.source.kind === "custom"
                  ? `Custom clip: ${currentSlot.source.name}`
                  : "Use your own audio clip"}
              </p>
              <p className="t-meta mt-0.5">
                WAV, MP3, or OGG up to 8 MB. Converted locally to 44.1 kHz mono Source 2{" "}
                <code className="font-mono">.vsnd_c</code>.
              </p>
            </div>
            <button
              type="button"
              data-testid="deadlock-sounds-pick-file"
              disabled={busy || importing}
              onClick={() => void handlePickFile()}
              className="btn btn-ghost shrink-0"
            >
              <UploadSimple size={14} aria-hidden="true" />
              {importing ? "Reading…" : "Choose audio file…"}
            </button>
          </section>
        </div>
      </PaneSection>

      {currentSlot.source.kind !== "stock" ? (
        <PaneSection
          id="deadlock-sounds-tuning"
          title="Trim, tone & preview"
          description="Adjust start/end, volume, and pitch before packing into your profile."
        >
          <div className="space-y-4">
            <WaveformTrimEditor
              waveform={currentWaveform}
              trimStartMs={currentSlot.trimStartMs}
              trimEndMs={currentSlot.trimEndMs}
              disabled={busy}
              onChange={({ trimStartMs, trimEndMs }) =>
                updateSlot(slotKind, {
                  ...currentSlot,
                  trimStartMs,
                  ...(trimEndMs !== undefined ? { trimEndMs } : { trimEndMs: undefined }),
                })
              }
            />

            <SliderRow
              id={`deadlock-sounds-gain-${slotKind}`}
              testId={`deadlock-sounds-gain-${slotKind}`}
              label="Volume"
              description="Soft-limited so loud boosts do not clip."
              value={currentSlot.gainDb}
              min={DEADLOCK_HITSOUND_MIN_GAIN_DB}
              max={DEADLOCK_HITSOUND_MAX_GAIN_DB}
              step={1}
              suffix=" dB"
              disabled={busy}
              onChange={(gainDb) => updateSlot(slotKind, { ...currentSlot, gainDb })}
            />

            <SliderRow
              id={`deadlock-sounds-pitch-${slotKind}`}
              testId={`deadlock-sounds-pitch-${slotKind}`}
              label="Pitch"
              description="Resampled directly into the compiled sound."
              value={currentSlot.pitchPct}
              min={DEADLOCK_HITSOUND_MIN_PITCH_PCT}
              max={DEADLOCK_HITSOUND_MAX_PITCH_PCT}
              step={5}
              suffix="%"
              disabled={busy}
              onChange={(pitchPct) => updateSlot(slotKind, { ...currentSlot, pitchPct })}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="deadlock-sounds-play-single"
                  onClick={() => void playPreview(currentSlot, `slot:${slotKind}:single`, false)}
                  className="btn btn-primary"
                >
                  {playingId === `slot:${slotKind}:single` ? (
                    <Stop size={14} aria-hidden="true" />
                  ) : (
                    <Play size={14} aria-hidden="true" />
                  )}
                  {playingId === `slot:${slotKind}:single` ? "Stop" : "Play"}
                </button>
                <button
                  type="button"
                  data-testid="deadlock-sounds-play-rapid"
                  onClick={() => void playPreview(currentSlot, `slot:${slotKind}:rapid`, true)}
                  className="btn btn-ghost"
                >
                  {playingId === `slot:${slotKind}:rapid` ? (
                    <Stop size={14} aria-hidden="true" />
                  ) : (
                    <Lightning size={14} aria-hidden="true" />
                  )}
                  {playingId === `slot:${slotKind}:rapid` ? "Stop burst" : "Rapid fire ×5"}
                </button>
              </div>
              <p className="t-meta font-mono text-[11.5px]">{slotMeta.targetPattern}</p>
            </div>
          </div>
        </PaneSection>
      ) : null}

      <ApplyBar
        dirty={dirty}
        running={running}
        locked={running || busy}
        testId="deadlock-sounds-save"
        status={
          dirty
            ? totalCustom === 0
              ? "Removes execs Hitsounds and restores stock hit indicators."
              : `Packs ${totalCustom} custom ${totalCustom === 1 ? "slot" : "slots"} into execs Hitsounds (.vpk) on this profile.`
            : summary
        }
        actionLabel="Save sounds"
        lockedLabel="Close Deadlock to save"
        extra={
          dirty ? (
            <button
              type="button"
              data-testid="deadlock-sounds-discard"
              disabled={busy}
              onClick={() => {
                stopPlayback();
                setDraft(cloneHitsoundConfig(detail.hitsounds));
                setLocalError(null);
              }}
              className="btn btn-quiet"
            >
              Discard
            </button>
          ) : null
        }
        onApply={() => {
          stopPlayback();
          void onSaveHitsounds(draft);
        }}
      />
    </div>
  );
}
