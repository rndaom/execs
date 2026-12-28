import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import type { ConfigDraft } from "../../deadlock-scene/panel/host";
import { useOpenLink } from "../../hooks/useOpenLink";
import { type SoundPlayer, useSoundPlayer } from "../../hooks/useSoundPlayer";
import type { Api } from "../../lib/api";
import {
  type DeadlockHitsoundAssetInfo,
  type DeadlockHitsoundConfig,
  type DeadlockHitsoundSlot,
  type DeadlockHitsoundSource,
  type DeadlockHitsoundWaveform,
  type DeadlockProfileDetail,
  type GameBananaSection,
  type HitsoundPick,
  invokeErrorMessage,
} from "../../lib/bridge";
import {
  customHitsoundCount,
  DEADLOCK_HITSOUND_MAX_GAIN_DB,
  DEADLOCK_HITSOUND_MAX_PITCH_PCT,
  DEADLOCK_HITSOUND_MIN_GAIN_DB,
  DEADLOCK_HITSOUND_MIN_PITCH_PCT,
  DEADLOCK_HITSOUND_SLOTS,
  type DeadlockHitsoundSlotKind,
  type DeadlockHitsoundSlotMeta,
  emptyHitsoundConfig,
  emptyHitsoundSlot,
  formatDb,
  hitsoundSourceLabel,
  importedHitsoundSlot,
} from "../../lib/deadlock-sounds-ui";
import { deadlockInstalledFileIds, deadlockModAsBrowseRecord } from "../../lib/deadlock-ui";
import type { ModInstallResult } from "../../lib/mods-ui";
import {
  readSoundPreviewLevel,
  SOUND_FILTERS,
  type SoundLibraryEntry,
  type SoundPreviewLevel,
  writeSoundPreviewLevel,
} from "../../lib/sound-library";
import { playClip } from "../../lib/tf2-sound-tester";
import { Page, PageColumn, PageColumns } from "../../scene/panel/Page";
import { PanelFind, PanelGroup, PanelLinks, PanelSlide } from "../../scene/panel/Panel";
import { type LibrarySlot, SoundLibrary } from "../../sounds/SoundLibrary";
import { PlayButton, PreviewLevel } from "../../sounds/SoundPlay";
import { type AddedSounds, useSoundLibrary } from "../../sounds/useSoundLibrary";
import { GameBananaBrowser } from "../GameBananaBrowser";
import { WaveformTrimEditor } from "../ui/WaveformTrimEditor";

const PACK_ID = "execs-deadlock-hitsounds";
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const AUDIO_FILE = /\.(wav|mp3|ogg|oga)$/i;
const RAPID_TIMES = 5;
const RAPID_SPACING_MS = 90;

const TABS = [
  { id: "sounds", label: "Game sounds" },
  { id: "library", label: "Sound library" },
  { id: "mods", label: "Sound mods" },
];
const FILTERS: typeof SOUND_FILTERS = [
  ...SOUND_FILTERS.filter(({ id }) => id === "all" || id === "favorites"),
  { id: "hit", label: "Hits" },
  { id: "kill", label: "Kills" },
];
const slotOf = (kind: DeadlockHitsoundSlotKind) =>
  DEADLOCK_HITSOUND_SLOTS.find((slot) => slot.kind === kind) ?? DEADLOCK_HITSOUND_SLOTS[0];
/** Fixed columns, so that a sound with more settings never moves the others. */
const COLUMNS: readonly (readonly DeadlockHitsoundSlotKind[])[] = [
  ["body", "headshot", "kill"],
  ["death", "heavyMelee"],
  ["parry", "soulOrb"],
];
const NO_FILES: AddedSounds = { files: [] };

const comfigHash = (pick: HitsoundPick) => (pick.kind === "comfig" ? pick.hash : null);

/** The sounds the game plays, the clips to choose for them, and sound mods. */
export function DeadlockSoundsPane({
  api,
  detail,
  draft: { draft, patch, replace },
  active,
  running,
  busy,
  onInstallGameBanana,
  onInstallGameBananaMany,
  onOpenInstalledMods,
}: {
  api: Api;
  detail: DeadlockProfileDetail;
  draft: ConfigDraft<DeadlockHitsoundConfig>;
  active: boolean;
  running: boolean;
  /** Something else is being done; this page's own saves don't count. */
  busy: boolean;
  onInstallGameBanana: (
    id: number,
    fileId: number,
    section: GameBananaSection,
    name?: string,
  ) => Promise<ModInstallResult>;
  onInstallGameBananaMany?: (
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onOpenInstalledMods?: () => void;
}) {
  const openLink = useOpenLink();
  const [view, setView] = useState("sounds");
  // The library chooses for one sound at a time.
  const [target, setTarget] = useState<DeadlockHitsoundSlotKind>("body");
  const [adding, setAdding] = useState<{ kind: DeadlockHitsoundSlotKind; name: string } | null>(
    null,
  );
  const [problem, setProblem] = useState<{
    kind: DeadlockHitsoundSlotKind;
    text: string;
  } | null>(null);
  /** Which clip of the library a file came from, for as long as the page is open. */
  const [clips, setClips] = useState<Readonly<Record<string, string>>>({});
  const suits = slotOf(target).defaultComfigKind;
  const library = useSoundLibrary(api, NO_FILES, suits === "all" ? "hit" : suits, false);
  const player = useSoundPlayer(
    useMemo(
      () => ({
        hitsoundBytes: (pick) => api.previewComfigSound(comfigHash(pick) ?? ""),
      }),
      [api],
    ),
    detail.id,
  );
  const { stop, setPreviewVolume } = player;
  // Leaving the page must not leave a sound playing in the background.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another tab is about other sounds.
  useEffect(() => stop, [stop, active, view]);
  const [previewLevel, setPreviewLevel] = useState(readSoundPreviewLevel);
  useEffect(() => {
    setPreviewVolume(previewLevel.muted ? 0 : previewLevel.volume);
  }, [setPreviewVolume, previewLevel]);
  function changePreviewLevel(next: Partial<SoundPreviewLevel>) {
    setPreviewLevel((current) => {
      const level = { ...current, ...next };
      writeSoundPreviewLevel(level);
      return level;
    });
  }

  // Browse on a sound opens the library and lands in its search box.
  const search = useRef<HTMLDivElement>(null);
  const focusSearch = useRef(false);
  useEffect(() => {
    if (view !== "library" || !focusSearch.current) return;
    focusSearch.current = false;
    search.current?.querySelector("input")?.focus();
  }, [view]);

  const latest = useRef({ profile: detail.id, draft });
  latest.current = { profile: detail.id, draft };
  const adds = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a file read for another profile is not this one's.
  useEffect(
    () => () => {
      adds.current += 1;
      setAdding(null);
      setProblem(null);
    },
    [detail.id],
  );

  function set(kind: DeadlockHitsoundSlotKind, slot: DeadlockHitsoundSlot) {
    setProblem(null);
    patch({ [kind]: slot }, `${slotOf(kind).label.toLowerCase()} sound`);
  }

  /** Reads a clip for one sound and uses it there, as long as the page still shows this profile. */
  async function add(
    kind: DeadlockHitsoundSlotKind,
    name: string,
    read: () => Promise<DeadlockHitsoundAssetInfo | null>,
    clip?: string,
  ) {
    if (adding) return;
    const mine = ++adds.current;
    stop();
    setProblem(null);
    setAdding({ kind, name });
    try {
      const asset = await read();
      if (adds.current !== mine || !asset) return;
      if (clip) setClips((current) => ({ ...current, [asset.sha256]: clip }));
      set(kind, importedHitsoundSlot(latest.current.draft[kind], asset));
    } catch (error) {
      if (adds.current === mine)
        setProblem({ kind, text: invokeErrorMessage(error) || "Could not read that file." });
    } finally {
      if (adds.current === mine) setAdding(null);
    }
  }

  function drop(kind: DeadlockHitsoundSlotKind, event: DragEvent) {
    event.preventDefault();
    const [file] = event.dataTransfer.files;
    if (!file || busy) return;
    if (!AUDIO_FILE.test(file.name)) {
      setProblem({ kind, text: "Drop a .wav, .mp3, or .ogg audio file." });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setProblem({ kind, text: "Audio files must be 8 MB or smaller." });
      return;
    }
    void add(kind, file.name, async () =>
      api.importDeadlockHitsoundBytes(
        file.name,
        Array.from(new Uint8Array(await file.arrayBuffer())),
      ),
    );
  }

  const soundOf = (kind: DeadlockHitsoundSlotKind) =>
    adding?.kind === kind ? `Adding ${adding.name}…` : hitsoundSourceLabel(draft[kind].source);
  /** A clip added on an earlier visit is known by its name, if only one has it. */
  const isClip = ({ source }: DeadlockHitsoundSlot, entry: SoundLibraryEntry) => {
    if (source.kind !== "custom") return false;
    const known = clips[source.sha256];
    return known
      ? known === comfigHash(entry.pickFor("hit"))
      : entry.label === source.name && library.single(entry);
  };
  const slots = DEADLOCK_HITSOUND_SLOTS.map(
    ({ kind, label, defaultComfigKind }): LibrarySlot<DeadlockHitsoundSlotKind> => ({
      id: kind,
      title: label,
      name: `${label.toLowerCase()} sound`,
      noun: label.toLowerCase(),
      sound: soundOf(kind),
      has: (entry) => isClip(draft[kind], entry),
      suits: defaultComfigKind === "all" ? undefined : defaultComfigKind,
    }),
  );

  const pack = detail.mods.find((mod) => mod.id === PACK_ID) ?? null;
  const count = customHitsoundCount(draft);
  const installed = useMemo(() => detail.mods.map(deadlockModAsBrowseRecord), [detail.mods]);
  const installedFileIds = useMemo(() => deadlockInstalledFileIds(detail.mods), [detail.mods]);
  const level = previewLevel.muted ? 0 : previewLevel.volume / 100;
  const preview = (
    <PreviewLevel level={previewLevel} player={player} onChange={changePreviewLevel} />
  );

  return (
    <Page
      title="Sounds"
      testId="deadlock-sounds-pane"
      actions={
        view === "library" ? (
          <button
            type="button"
            data-testid="deadlock-sounds-pick-file"
            className="panel-link"
            disabled={busy || adding !== null}
            title="WAV, MP3 or OGG, up to 8 MB. You can also drop one on a sound."
            onClick={() => void add(target, "a file", () => api.pickDeadlockHitsoundDialog())}
          >
            Import…
          </button>
        ) : null
      }
      tabs={TABS}
      tab={view}
      onTab={setView}
      find={
        view === "library" ? (
          <div ref={search} style={{ display: "contents" }}>
            <PanelFind placeholder="Search sounds" term={library.query} onTerm={library.setQuery} />
          </div>
        ) : null
      }
    >
      <div hidden={view !== "sounds"} data-testid="deadlock-sounds-view-sounds">
        <PageColumns>
          {COLUMNS.map((kinds, index) => (
            <PageColumn key={kinds[0]}>
              {kinds.map((kind) => (
                <SoundSlot
                  key={kind}
                  api={api}
                  meta={slotOf(kind)}
                  slot={draft[kind]}
                  sound={soundOf(kind)}
                  player={player}
                  level={level}
                  problem={problem?.kind === kind ? problem.text : null}
                  onChange={(slot) => set(kind, slot)}
                  onDrop={(event) => drop(kind, event)}
                  onBrowse={() => {
                    setTarget(kind);
                    focusSearch.current = true;
                    setView("library");
                  }}
                />
              ))}
              {index === COLUMNS.length - 1 ? (
                <>
                  <PanelGroup title="Preview">{preview}</PanelGroup>
                  {count > 0 || pack ? (
                    <PanelGroup
                      title="Sound files"
                      action={
                        count > 0 ? (
                          <button
                            type="button"
                            className="panel-link"
                            data-testid="deadlock-sounds-reset-all"
                            onClick={() => {
                              stop();
                              setProblem(null);
                              replace(emptyHitsoundConfig(), "all sounds");
                            }}
                          >
                            Remove all
                          </button>
                        ) : null
                      }
                    >
                      {pack && !pack.enabled ? (
                        <p
                          data-testid="deadlock-sounds-disabled-warning"
                          className="panel-note text-warn"
                        >
                          These sounds are off in Mods, so Deadlock plays its own.
                        </p>
                      ) : null}
                      <p className="panel-note">
                        {count} of {DEADLOCK_HITSOUND_SLOTS.length} sounds are your own
                        {pack?.pakName ? `, in ${pack.pakName}` : ""}.{" "}
                        {pack && onOpenInstalledMods ? (
                          <button
                            type="button"
                            className="panel-link"
                            data-testid="deadlock-sounds-open-mods"
                            onClick={onOpenInstalledMods}
                          >
                            Show in Mods
                          </button>
                        ) : null}
                      </p>
                    </PanelGroup>
                  ) : null}
                </>
              ) : null}
            </PageColumn>
          ))}
        </PageColumns>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: files can also be chosen with Import. */}
      <div
        hidden={view !== "library"}
        id="sound-library"
        data-testid="deadlock-sounds-view-library"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => drop(target, event)}
      >
        <SoundLibrary
          library={library}
          slots={slots}
          target={target}
          onTarget={(kind) => {
            setProblem(null);
            setTarget(kind);
          }}
          player={player}
          canPlay
          filters={FILTERS}
          preview={preview}
          pickError={problem?.kind === target ? problem.text : null}
          onPlay={(entry) => {
            const pick = entry.pickFor("hit");
            if (player.playing === JSON.stringify(pick)) stop();
            else player.play(pick, 100);
          }}
          onUse={(entry) => {
            const hash = comfigHash(entry.pickFor("hit"));
            if (hash)
              void add(
                target,
                entry.label,
                () => api.importDeadlockComfigSound(hash, entry.label),
                hash,
              );
          }}
          onOpenCredits={() => void openLink("https://comfig.app/hits/")}
        />
      </div>
      <div hidden={view !== "mods"} data-testid="deadlock-sounds-view-mods">
        <GameBananaBrowser
          api={api}
          game="deadlock"
          lockedSection="sound"
          active={active && view === "mods"}
          installed={installed}
          installedFileIds={installedFileIds}
          locked={running || busy}
          running={running}
          onInstall={onInstallGameBanana}
          onInstallMany={onInstallGameBananaMany}
          onManageInstalled={onOpenInstalledMods}
        />
      </div>
    </Page>
  );
}

/** One sound the game plays, and what it plays instead. */
function SoundSlot({
  api,
  meta: { kind, label, description },
  slot,
  sound,
  player,
  level,
  problem,
  onChange,
  onDrop,
  onBrowse,
}: {
  api: Api;
  meta: DeadlockHitsoundSlotMeta;
  slot: DeadlockHitsoundSlot;
  /** What it plays, in words. */
  sound: string;
  player: SoundPlayer;
  /** How loud previews are, 0 to 1. */
  level: number;
  problem: string | null;
  onChange: (slot: DeadlockHitsoundSlot) => void;
  onDrop: (event: DragEvent) => void;
  onBrowse: () => void;
}) {
  const [over, setOver] = useState(false);
  const own = slot.source.kind === "custom";
  const { waveform, failed } = useWaveform(api, slot.source);
  const once = `slot:${kind}:once`;
  const rapid = `slot:${kind}:rapid`;
  const hear = (id: string, times: number) => {
    if (player.playing === id) player.stop();
    else
      player.playTest(id, () =>
        playClip(() => api.renderDeadlockHitsoundPreview(slot), {
          level,
          times,
          spacingMs: RAPID_SPACING_MS,
        }),
      );
  };
  return (
    <section
      aria-label={label}
      data-testid={`deadlock-sounds-slot-${kind}`}
      className="sound-drop"
      data-over={over || undefined}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        setOver(false);
        onDrop(event);
      }}
    >
      <PanelGroup title={label}>
        <div className="panel-row sound-chosen">
          {own ? (
            <PlayButton
              clipName={`${sound} (${label.toLowerCase()})`}
              playing={player.playing === once}
              testId={`deadlock-sounds-play-${kind}`}
              onClick={() => hear(once, 1)}
            />
          ) : null}
          <span className="panel-row-text">
            <b data-testid={`deadlock-sounds-name-${kind}`} title={sound}>
              {sound}
            </b>
            <small title={description}>{description}</small>
          </span>
          {own ? (
            <button
              type="button"
              className="panel-link"
              data-testid={`deadlock-sounds-remove-${kind}`}
              aria-label={`Remove the ${label.toLowerCase()} sound`}
              onClick={() => {
                player.stop();
                onChange(emptyHitsoundSlot());
              }}
            >
              Remove
            </button>
          ) : null}
          <button
            type="button"
            className="panel-link"
            data-testid={`deadlock-sounds-browse-${kind}`}
            aria-label={`Browse sounds for ${label.toLowerCase()}`}
            onClick={onBrowse}
          >
            Browse
          </button>
        </div>
        {problem ? (
          <p role="alert" className="panel-note text-warn">
            {problem}
          </p>
        ) : null}
        {own ? (
          <>
            <PanelSlide
              label="Volume"
              wide
              value={slot.gainDb}
              min={DEADLOCK_HITSOUND_MIN_GAIN_DB}
              max={DEADLOCK_HITSOUND_MAX_GAIN_DB}
              shown={formatDb(slot.gainDb)}
              onChange={(gainDb) => onChange({ ...slot, gainDb })}
            />
            <PanelSlide
              label="Pitch"
              wide
              value={slot.pitchPct}
              min={DEADLOCK_HITSOUND_MIN_PITCH_PCT}
              max={DEADLOCK_HITSOUND_MAX_PITCH_PCT}
              step={5}
              shown={slot.pitchPct === 100 ? "Normal" : `${slot.pitchPct}%`}
              onChange={(pitchPct) => onChange({ ...slot, pitchPct })}
            />
            <PanelLinks label="Hear it">
              <button
                type="button"
                className="panel-link"
                data-testid={`deadlock-sounds-rapid-${kind}`}
                aria-pressed={player.playing === rapid}
                onClick={() => hear(rapid, RAPID_TIMES)}
              >
                Rapid burst ×{RAPID_TIMES}
              </button>
            </PanelLinks>
            {failed ? (
              <p role="alert" className="panel-note text-warn">
                {failed}
              </p>
            ) : (
              <WaveformTrimEditor
                waveform={waveform}
                trimStartMs={slot.trimStartMs}
                trimEndMs={slot.trimEndMs}
                plain
                testIdPrefix={`deadlock-sounds-waveform-${kind}`}
                onChange={({ trimStartMs, trimEndMs }) =>
                  onChange({ ...slot, trimStartMs, trimEndMs })
                }
              />
            )}
          </>
        ) : null}
      </PanelGroup>
    </section>
  );
}

function useWaveform(
  api: Api,
  source: DeadlockHitsoundSource,
): { waveform: DeadlockHitsoundWaveform | null; failed: string | null } {
  const hash = source.kind === "custom" ? source.sha256 : null;
  const [read, setRead] = useState<{
    hash: string;
    waveform: DeadlockHitsoundWaveform | null;
    failed: string | null;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a clip is known by its hash.
  useEffect(() => {
    if (hash === null) return;
    let cancelled = false;
    const put = (waveform: DeadlockHitsoundWaveform | null, failed: string | null) => {
      if (!cancelled) setRead({ hash, waveform, failed });
    };
    api.inspectDeadlockHitsoundSource(source).then(
      (waveform) => put(waveform, null),
      (error) => put(null, invokeErrorMessage(error) || "Could not read this sound."),
    );
    return () => {
      cancelled = true;
    };
  }, [api, hash]);
  // Trims belong to one clip, so never offer them on another one's waveform.
  return read && read.hash === hash ? read : { waveform: null, failed: null };
}
