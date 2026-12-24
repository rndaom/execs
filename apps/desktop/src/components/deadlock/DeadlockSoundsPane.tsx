import {
  ArrowCounterClockwise,
  Check,
  Lightning,
  MagnifyingGlass,
  Package,
  Play,
  Stop,
  UploadSimple,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOpenLink } from "../../hooks/useOpenLink";
import type { Api } from "../../lib/api";
import {
  type ComfigHitsound,
  type DeadlockHitsoundAssetInfo,
  type DeadlockHitsoundConfig,
  type DeadlockHitsoundSlot,
  type DeadlockHitsoundSource,
  type DeadlockHitsoundWaveform,
  type DeadlockProfileDetail,
  type GameBananaSection,
  invokeErrorMessage,
} from "../../lib/bridge";
import {
  cloneHitsoundConfig,
  customHitsoundCount,
  DEADLOCK_HITSOUND_MAX_GAIN_DB,
  DEADLOCK_HITSOUND_MAX_PITCH_PCT,
  DEADLOCK_HITSOUND_MIN_GAIN_DB,
  DEADLOCK_HITSOUND_MIN_PITCH_PCT,
  DEADLOCK_HITSOUND_SLOTS,
  type DeadlockHitsoundSlotKind,
  deadlockHitsoundsSummary,
  emptyHitsoundConfig,
  emptyHitsoundSlot,
  hitsoundConfigsEqual,
  hitsoundSourceKey,
  hitsoundSourceLabel,
} from "../../lib/deadlock-sounds-ui";
import { deadlockInstalledFileIds, deadlockModAsBrowseRecord } from "../../lib/deadlock-ui";
import type { ModInstallResult } from "../../lib/mods-ui";
import { GameBananaBrowser } from "../GameBananaBrowser";
import { Alert } from "../ui/Alert";
import { ApplyBar } from "../ui/ApplyBar";
import { ClassTabs } from "../ui/ClassTabs";
import { PaneHeader } from "../ui/PaneHeader";
import { PaneSection } from "../ui/PaneSection";
import { Segmented } from "../ui/Segmented";
import { SliderRow } from "../ui/SliderRow";
import { Loading } from "../ui/Spinner";
import { WaveformTrimEditor } from "./WaveformTrimEditor";

const EXECS_HITSOUNDS_MOD_ID = "execs-deadlock-hitsounds";
const MAX_DROP_BYTES = 8 * 1024 * 1024;
const AUDIO_EXT_RE = /\.(wav|mp3|ogg|oga)$/i;
const COMFIG_PAGE_SIZE = 8;

type DeadlockSoundsView = "browse" | "custom";
type ComfigFilter = "all" | "hit" | "kill";

const COMFIG_FILTERS: { id: ComfigFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "hit", label: "Hits" },
  { id: "kill", label: "Kills" },
];

const NOOP_INSTALL = async (): Promise<ModInstallResult> => false;

/**
 * Deadlock Sounds pane:
 * - Browse sound mods: GameBanana's Deadlock Sounds catalog (abilities, heavy
 *   melee, parry, killsounds, VOs, music, sound packs) installed as `.vpk` addons.
 * - Custom audio: upload your own `.wav`/`.mp3`/`.ogg` or pick from the
 *   `comfig.app` community audio library for 7 shared Deadlock cues, trim/tune,
 *   preview, and compile into `execs Custom Sounds` (`.vpk`).
 */
export function DeadlockSoundsPane({
  api,
  detail,
  active,
  running,
  busy,
  initialView = "browse",
  onSaveHitsounds,
  onInstallGameBanana = NOOP_INSTALL,
  onInstallGameBananaMany,
  onOpenInstalledMods,
  onDirtyChange,
}: {
  api: Api;
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  initialView?: DeadlockSoundsView;
  onSaveHitsounds: (config: DeadlockHitsoundConfig) => Promise<void>;
  onInstallGameBanana?: (
    id: number,
    fileId: number,
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onInstallGameBananaMany?: (
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onOpenInstalledMods?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const openLink = useOpenLink();
  const [view, setView] = useState<DeadlockSoundsView>(initialView);
  const [slotKind, setSlotKind] = useState<DeadlockHitsoundSlotKind>("body");
  const [draft, setDraft] = useState<DeadlockHitsoundConfig>(() =>
    cloneHitsoundConfig(detail.hitsounds),
  );
  const [waveforms, setWaveforms] = useState<Record<string, DeadlockHitsoundWaveform>>({});
  const [importing, setImporting] = useState(false);
  const [importingComfigHash, setImportingComfigHash] = useState<string | null>(null);
  const [importedComfigMap, setImportedComfigMap] = useState<Record<string, string>>({});
  const [dropActive, setDropActive] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);

  // Lazy-loaded comfig.app community audio library (used only in Custom audio).
  const [comfigIndex, setComfigIndex] = useState<ComfigHitsound[] | null>(null);
  const [comfigLoading, setComfigLoading] = useState(false);
  const [comfigError, setComfigError] = useState<string | null>(null);
  const [comfigQuery, setComfigQuery] = useState("");
  const [comfigFilter, setComfigFilter] = useState<ComfigFilter>("all");
  const [comfigPage, setComfigPage] = useState(0);
  const [comfigReloadKey, setComfigReloadKey] = useState(0);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const fallbackAudiosRef = useRef<HTMLAudioElement[]>([]);
  const fallbackTimersRef = useRef<number[]>([]);
  const fallbackUrlRef = useRef<string | null>(null);
  const playbackSeqRef = useRef(0);
  const fetchedWaveformsRef = useRef<Set<string>>(new Set());
  const comfigLoadedApiRef = useRef<Api | null>(null);
  const mountedRef = useRef(true);
  const profileIdRef = useRef(detail.id);
  profileIdRef.current = detail.id;

  const profileId = detail.id;
  const savedJson = useMemo(() => JSON.stringify(detail.hitsounds), [detail.hitsounds]);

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

  // Load comfig.app audio index lazily the first time Custom audio is visible.
  useEffect(() => {
    void comfigReloadKey;
    if (!active || view !== "custom" || comfigLoadedApiRef.current === api) return;
    let cancelled = false;
    setComfigLoading(true);
    setComfigError(null);
    void api
      .comfigHitsoundIndex()
      .then((index) => {
        if (!cancelled) {
          comfigLoadedApiRef.current = api;
          setComfigIndex(index);
          setComfigLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setComfigError(
            invokeErrorMessage(err) || "Could not load the comfig.app community clip list.",
          );
          setComfigLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, active, view, comfigReloadKey]);

  const currentSlot = draft[slotKind];
  const slotMeta =
    DEADLOCK_HITSOUND_SLOTS.find((item) => item.kind === slotKind) ?? DEADLOCK_HITSOUND_SLOTS[0];
  const currentSourceKey = hitsoundSourceKey(currentSlot.source);
  const currentWaveform = waveforms[currentSourceKey] ?? null;

  // Fetch waveform metadata whenever a custom source is selected and not yet cached.
  useEffect(() => {
    if (currentSlot.source.kind === "stock") return;
    if (fetchedWaveformsRef.current.has(currentSourceKey)) return;
    fetchedWaveformsRef.current.add(currentSourceKey);
    let cancelled = false;
    void api
      .inspectDeadlockHitsoundSource(currentSlot.source)
      .then((wave) => {
        if (!mountedRef.current) return;
        if (wave) {
          setWaveforms((prev) => ({ ...prev, [currentSourceKey]: wave }));
        } else {
          fetchedWaveformsRef.current.delete(currentSourceKey);
        }
      })
      .catch((err) => {
        fetchedWaveformsRef.current.delete(currentSourceKey);
        if (!cancelled && mountedRef.current) {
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
  const installed = useMemo(() => detail.mods.map(deadlockModAsBrowseRecord), [detail.mods]);
  const installedFileIds = useMemo(() => deadlockInstalledFileIds(detail.mods), [detail.mods]);

  const filteredComfig = useMemo(() => {
    const list = comfigIndex ?? [];
    const needle = comfigQuery.trim().toLowerCase();
    return list.filter((entry) => {
      if (comfigFilter !== "all" && entry.kind !== comfigFilter) return false;
      if (needle && !entry.name.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [comfigIndex, comfigFilter, comfigQuery]);

  const comfigTotalPages = Math.max(1, Math.ceil(filteredComfig.length / COMFIG_PAGE_SIZE));
  const clampedComfigPage = Math.min(comfigPage, comfigTotalPages - 1);
  const visibleComfig = useMemo(() => {
    const start = clampedComfigPage * COMFIG_PAGE_SIZE;
    return filteredComfig.slice(start, start + COMFIG_PAGE_SIZE);
  }, [filteredComfig, clampedComfigPage]);

  const selectedComfigHash =
    currentSlot.source.kind === "custom" ? importedComfigMap[currentSlot.source.sha256] : undefined;

  function updateSlot(kind: DeadlockHitsoundSlotKind, next: DeadlockHitsoundSlot) {
    setLocalError(null);
    setDraft((prev) => ({ ...prev, [kind]: next }));
  }

  function applyImportedAsset(
    asset: DeadlockHitsoundAssetInfo,
    targetSlotKind: DeadlockHitsoundSlotKind,
    comfigHash?: string,
  ) {
    const source: DeadlockHitsoundSource = {
      kind: "custom",
      sha256: asset.sha256,
      name: asset.name,
    };
    const key = hitsoundSourceKey(source);
    fetchedWaveformsRef.current.add(key);
    setWaveforms((prev) => ({ ...prev, [key]: asset.waveform }));
    if (comfigHash) {
      setImportedComfigMap((prev) => ({ ...prev, [asset.sha256]: comfigHash }));
    }
    setLocalError(null);
    setDraft((prev) => {
      const prevSlot = prev[targetSlotKind];
      const totalMs = Math.max(0, asset.waveform.durationMs);
      let trimStartMs = Math.max(0, Math.min(asset.waveform.suggestedTrimStartMs, totalMs));
      let trimEndMs = Math.max(trimStartMs, Math.min(asset.waveform.suggestedTrimEndMs, totalMs));
      if (totalMs >= 10 && trimEndMs - trimStartMs < 10) {
        trimEndMs = Math.min(totalMs, trimStartMs + 10);
        if (trimEndMs - trimStartMs < 10) {
          trimStartMs = Math.max(0, trimEndMs - 10);
        }
      }
      return {
        ...prev,
        [targetSlotKind]: {
          source,
          trimStartMs,
          ...(trimEndMs < totalMs ? { trimEndMs } : {}),
          gainDb: prevSlot.source.kind === "stock" ? 0 : prevSlot.gainDb,
          pitchPct: prevSlot.source.kind === "stock" ? 100 : prevSlot.pitchPct,
        },
      };
    });
  }

  async function handlePickFile() {
    if (busy || importing || importingComfigHash !== null) return;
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
    if (busy || importing || importingComfigHash !== null) return;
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

  async function handleUseComfigSound(entry: ComfigHitsound) {
    if (busy || importing || importingComfigHash !== null) return;
    const targetSlotKind = slotKind;
    const targetProfileId = detail.id;
    setLocalError(null);
    setImportingComfigHash(entry.hash);
    try {
      const asset = await api.importDeadlockComfigSound(entry.hash, entry.name);
      if (!mountedRef.current || profileIdRef.current !== targetProfileId) return;
      applyImportedAsset(asset, targetSlotKind, entry.hash);
    } catch (err) {
      if (mountedRef.current && profileIdRef.current === targetProfileId) {
        setLocalError(invokeErrorMessage(err) || "Could not import that comfig.app clip.");
      }
    } finally {
      if (mountedRef.current) setImportingComfigHash(null);
    }
  }

  async function playWavBuffer(
    wavBuffer: ArrayBuffer,
    id: string,
    seq: number,
    rapidFire: boolean,
  ) {
    if (!wavBuffer || wavBuffer.byteLength === 0) {
      if (seq === playbackSeqRef.current && mountedRef.current) setPlayingId(null);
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
  }

  async function playSlotPreview(slot: DeadlockHitsoundSlot, id: string, rapidFire: boolean) {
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
      await playWavBuffer(wavBuffer, id, seq, rapidFire);
    } catch (err) {
      if (seq === playbackSeqRef.current && mountedRef.current) {
        setPlayingId(null);
        setLocalError(invokeErrorMessage(err) || "Could not preview that sound.");
      }
    }
  }

  async function playComfigPreview(entry: ComfigHitsound) {
    const id = `comfig:${entry.hash}`;
    if (playingId === id) {
      stopPlayback();
      return;
    }
    stopPlayback();
    const seq = playbackSeqRef.current;
    setLocalError(null);
    setPlayingId(id);
    try {
      const wavBuffer = await api.previewComfigSound(entry.hash);
      if (seq !== playbackSeqRef.current || !mountedRef.current) return;
      await playWavBuffer(wavBuffer, id, seq, false);
    } catch (err) {
      if (seq === playbackSeqRef.current && mountedRef.current) {
        setPlayingId(null);
        setLocalError(invokeErrorMessage(err) || "Could not preview that comfig.app clip.");
      }
    }
  }

  const busyOrImporting = busy || importing || importingComfigHash !== null;
  const locked = running || busyOrImporting;

  return (
    <div data-testid="deadlock-sounds-pane" className="min-w-0 text-left">
      <PaneHeader
        compact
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
            {view === "custom" && totalCustom > 0 ? (
              <button
                type="button"
                data-testid="deadlock-sounds-reset-all"
                disabled={busyOrImporting}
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

      <div className="pane-views">
        <ClassTabs
          tabs={[
            { id: "browse", label: "Browse sound mods" },
            {
              id: "custom",
              label: "Custom audio",
              meta: totalCustom > 0 ? totalCustom : undefined,
            },
          ]}
          selected={view}
          label="Deadlock sound views"
          idPrefix="deadlock-sounds-view"
          panelId="deadlock-sounds-panel"
          onSelect={(next) => {
            stopPlayback();
            setView(next);
          }}
        />
      </div>

      {running && view === "custom" ? (
        <Alert tone="warn" className="mt-4">
          Close Deadlock before saving custom sounds. You can still pick, trim, and preview clips
          now.
        </Alert>
      ) : null}

      {hitsoundMod && !hitsoundMod.enabled ? (
        <Alert tone="warn" className="mt-4" testId="deadlock-sounds-disabled-warning">
          execs Custom Sounds is disabled in Mods — enable it there for Deadlock to play your custom
          cues.
        </Alert>
      ) : null}

      {localError ? (
        <Alert tone="error" className="mt-4">
          {localError}
        </Alert>
      ) : null}

      <div
        id="deadlock-sounds-panel"
        role="tabpanel"
        aria-labelledby={`deadlock-sounds-view-${view}`}
        className="mt-4"
      >
        <div hidden={view !== "browse"}>
          <GameBananaBrowser
            api={api}
            game="deadlock"
            lockedSection="sound"
            active={active && view === "browse"}
            installed={installed}
            installedFileIds={installedFileIds}
            locked={locked}
            running={running}
            onInstall={onInstallGameBanana}
            onInstallMany={onInstallGameBananaMany}
            onManageInstalled={onOpenInstalledMods}
          />
        </div>

        <div hidden={view !== "custom"} className="max-w-[var(--pane-max)]">
          <div className="mb-4">
            <p className="eyebrow mb-2">Shared game cues</p>
            <fieldset
              aria-label="Deadlock sound cues"
              className="m-0 flex flex-wrap gap-1.5 border-0 p-0"
            >
              {DEADLOCK_HITSOUND_SLOTS.map((meta) => {
                const selected = slotKind === meta.kind;
                const customized = draft[meta.kind].source.kind === "custom";
                return (
                  <button
                    key={meta.kind}
                    type="button"
                    data-testid={`deadlock-sounds-slot-${meta.kind}`}
                    aria-pressed={selected}
                    onClick={() => {
                      stopPlayback();
                      setSlotKind(meta.kind);
                    }}
                    className={
                      selected
                        ? "inline-flex items-center gap-1.5 rounded-[4px] border border-brand bg-brand/12 px-2.5 py-1.5 text-[13px] font-medium text-ink transition-colors"
                        : "inline-flex items-center gap-1.5 rounded-[4px] border border-edge bg-panel px-2.5 py-1.5 text-[13px] text-ink-muted transition-colors hover:border-edge-strong hover:text-ink"
                    }
                  >
                    <span>{meta.label}</span>
                    {customized ? (
                      <>
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand"
                        />
                        <span className="sr-only"> (customized)</span>
                      </>
                    ) : null}
                  </button>
                );
              })}
            </fieldset>
            <p className="t-meta mt-2">
              Need hero ultimates, abilities, voice lines, or music? Install community sound packs
              from Browse sound mods.
            </p>
          </div>

          <PaneSection
            first
            id="deadlock-sounds-source"
            title={slotMeta.label}
            description={slotMeta.description}
            meta={
              <span className="flex flex-wrap items-center gap-2">
                <span className="badge">{hitsoundSourceLabel(currentSlot.source)}</span>
                {currentSlot.source.kind === "custom" ? (
                  <button
                    type="button"
                    data-testid="deadlock-sounds-use-stock"
                    disabled={busyOrImporting}
                    onClick={() => {
                      stopPlayback();
                      updateSlot(slotKind, emptyHitsoundSlot());
                    }}
                    className="btn btn-quiet"
                  >
                    Use stock
                  </button>
                ) : null}
              </span>
            }
          >
            <div className="space-y-5">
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
                    ? "flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-dashed border-brand bg-brand/10 px-3.5 py-3"
                    : "flex flex-wrap items-center justify-between gap-3 rounded-[6px] border border-dashed border-edge-strong bg-bg px-3.5 py-3"
                }
              >
                <div className="min-w-0 flex-1">
                  <p className="t-row">
                    {currentSlot.source.kind === "custom"
                      ? `Selected clip: ${currentSlot.source.name}`
                      : "Use your own audio file"}
                  </p>
                  <p className="t-meta mt-0.5">
                    Drop a WAV, MP3, or OGG (up to 8 MB). Compiled locally to 44.1 kHz mono Source 2{" "}
                    <code className="font-mono">.vsnd_c</code>.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="deadlock-sounds-pick-file"
                  disabled={busy || importing || importingComfigHash !== null}
                  onClick={() => void handlePickFile()}
                  className="btn btn-ghost shrink-0"
                >
                  <UploadSimple size={14} aria-hidden="true" />
                  {importing ? "Reading…" : "Choose audio file…"}
                </button>
              </section>

              <div data-testid="deadlock-sounds-comfig-library" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2">
                    <h3 className="t-row">Community audio library</h3>
                    {comfigIndex ? (
                      <span className="t-meta tnum">{filteredComfig.length} clips</span>
                    ) : null}
                  </div>
                  <Segmented
                    label="Filter community clips"
                    size="sm"
                    testIdPrefix="deadlock-sounds-comfig-filter"
                    options={COMFIG_FILTERS}
                    value={comfigFilter}
                    onChange={(next) => {
                      setComfigFilter(next);
                      setComfigPage(0);
                    }}
                  />
                </div>

                <label className="relative block">
                  <span className="sr-only">Search community audio clips</span>
                  <MagnifyingGlass
                    size={15}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-faint"
                  />
                  <input
                    type="search"
                    data-testid="deadlock-sounds-comfig-search"
                    value={comfigQuery}
                    onChange={(event) => {
                      setComfigQuery(event.target.value);
                      setComfigPage(0);
                    }}
                    placeholder="Search comfig.app clips (e.g. Quake, bell, crit)…"
                    className="field w-full py-1.5 pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none"
                  />
                </label>

                {comfigLoading ? (
                  <p className="t-meta py-3" role="status">
                    <Loading>Loading comfig.app clips…</Loading>
                  </p>
                ) : comfigError ? (
                  <Alert tone="warn" testId="deadlock-sounds-comfig-error" className="py-2">
                    {comfigError}{" "}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => setComfigReloadKey((k) => k + 1)}
                    >
                      Retry
                    </button>
                  </Alert>
                ) : visibleComfig.length === 0 ? (
                  <p className="t-meta border-y border-edge py-4">No clips match that search.</p>
                ) : (
                  <>
                    <ul className="m-0 list-none divide-y divide-edge border-y border-edge p-0">
                      {visibleComfig.map((entry) => {
                        const rowId = `comfig:${entry.hash}`;
                        const isPlaying = playingId === rowId;
                        const isImportingThis = importingComfigHash === entry.hash;
                        const isSelected = selectedComfigHash === entry.hash;
                        return (
                          <li
                            key={entry.hash}
                            data-testid={`deadlock-sounds-comfig-row-${entry.hash.slice(0, 8)}`}
                            className="flex items-center justify-between gap-2 py-2"
                          >
                            <div className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] text-ink">
                                {entry.name}
                              </span>
                              <span className="t-meta">
                                {entry.kind === "kill" ? "Kill clip" : "Hit clip"}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                data-testid={`deadlock-sounds-comfig-play-${entry.hash.slice(0, 8)}`}
                                aria-label={isPlaying ? `Stop ${entry.name}` : `Play ${entry.name}`}
                                onClick={() => void playComfigPreview(entry)}
                                className="btn btn-quiet px-2"
                              >
                                {isPlaying ? (
                                  <Stop size={13} aria-hidden="true" />
                                ) : (
                                  <Play size={13} aria-hidden="true" />
                                )}
                              </button>
                              <button
                                type="button"
                                data-testid={`deadlock-sounds-comfig-use-${entry.hash.slice(0, 8)}`}
                                disabled={busy || importing || importingComfigHash !== null}
                                onClick={() => void handleUseComfigSound(entry)}
                                className={isSelected ? "btn btn-primary" : "btn btn-ghost"}
                              >
                                {isSelected ? <Check size={13} aria-hidden="true" /> : null}
                                {isImportingThis ? "Adding…" : isSelected ? "Selected" : "Use"}
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="t-meta text-ink-faint">
                        Community WAV clips from{" "}
                        <button
                          type="button"
                          className="text-ink-muted underline decoration-edge-strong underline-offset-2 hover:text-ink"
                          onClick={() => void openLink("https://comfig.app/hits/")}
                        >
                          comfig.app
                        </button>
                        .
                      </p>
                      {comfigTotalPages > 1 ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            className="btn btn-quiet"
                            disabled={clampedComfigPage === 0}
                            onClick={() => setComfigPage((p) => Math.max(0, p - 1))}
                          >
                            Previous
                          </button>
                          <span className="t-meta tnum">
                            Page {clampedComfigPage + 1} of {comfigTotalPages}
                          </span>
                          <button
                            type="button"
                            className="btn btn-quiet"
                            disabled={clampedComfigPage >= comfigTotalPages - 1}
                            onClick={() =>
                              setComfigPage((p) => Math.min(comfigTotalPages - 1, p + 1))
                            }
                          >
                            Next
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </>
                )}
              </div>
            </div>
          </PaneSection>

          {currentSlot.source.kind === "custom" ? (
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
                      onClick={() =>
                        void playSlotPreview(currentSlot, `slot:${slotKind}:single`, false)
                      }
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
                      onClick={() =>
                        void playSlotPreview(currentSlot, `slot:${slotKind}:rapid`, true)
                      }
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
        </div>
      </div>

      {view === "custom" || dirty ? (
        <ApplyBar
          dirty={dirty}
          running={running}
          locked={locked}
          testId="deadlock-sounds-save"
          status={
            dirty
              ? totalCustom === 0
                ? "Removes execs Custom Sounds and restores stock Deadlock cues."
                : `Packs ${totalCustom} custom ${totalCustom === 1 ? "cue" : "cues"} into execs Custom Sounds (.vpk) on this profile.`
              : summary
          }
          actionLabel="Save sounds"
          lockedLabel="Close Deadlock to save"
          extra={
            dirty ? (
              <button
                type="button"
                data-testid="deadlock-sounds-discard"
                disabled={busyOrImporting}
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
      ) : null}
    </div>
  );
}
