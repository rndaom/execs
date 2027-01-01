import { SpeakerHigh } from "@phosphor-icons/react";
import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { useDownloadsBusy } from "../../deadlock-scene/downloads";
import type { ConfigDraft } from "../../deadlock-scene/panel/host";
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
  emptyHitsoundConfig,
  emptyHitsoundSlot,
  formatDb,
  hitsoundSourceLabel,
  importedHitsoundSlot,
} from "../../lib/deadlock-sounds-ui";
import { deadlockInstalledFileIds, deadlockModAsBrowseRecord } from "../../lib/deadlock-ui";
import type { ModInstallResult } from "../../lib/mods-ui";
import { SOUND_FILTERS, type SoundLibraryEntry } from "../../lib/sound-library";
import { playClip } from "../../lib/tf2-sound-tester";
import { Page, PageLine } from "../../scene/panel/Page";
import { PageMenu } from "../../scene/panel/PageMenu";
import { type LibrarySlot, SoundLibrary } from "../../sounds/SoundLibrary";
import { PlayButton, PreviewVolume, usePreviewLevel } from "../../sounds/SoundPlay";
import { SoundWave, silenceTrim } from "../../sounds/SoundWave";
import { type AddedSounds, useSoundLibrary } from "../../sounds/useSoundLibrary";
import { GameBananaBrowser } from "../GameBananaBrowser";
import { ContextMenuItem } from "../ui/ContextMenu";

const PACK_ID = "execs-deadlock-hitsounds";
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const AUDIO_FILE = /\.(wav|mp3|ogg|oga)$/i;

const TABS = [
  { id: "sounds", label: "Game sounds" },
  { id: "mods", label: "Sound mods" },
];
const FILTERS = SOUND_FILTERS.filter(({ id }) => id !== "own");
/** Takes a sound back to the one Deadlock plays by itself. */
const DEFAULT: SoundLibraryEntry = {
  id: "default",
  label: "Default",
  source: "stock",
  sourceLabel: "Deadlock's own",
  choiceFor: () => ({ kind: "stock", effect: 0 }),
  pickFor: () => ({ kind: "stock", stem: "" }),
};
const LIBRARY = { stock: false, extra: DEFAULT };
const slotOf = (kind: DeadlockHitsoundSlotKind) =>
  DEADLOCK_HITSOUND_SLOTS.find((slot) => slot.kind === kind) ?? DEADLOCK_HITSOUND_SLOTS[0];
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
    name: string,
  ) => Promise<ModInstallResult>;
  onOpenInstalledMods?: () => void;
}) {
  const [view, setView] = useState("sounds");
  const downloading = useDownloadsBusy();
  // The library chooses for one sound at a time.
  const [target, setTarget] = useState<DeadlockHitsoundSlotKind>("body");
  const [over, setOver] = useState<DeadlockHitsoundSlotKind | null>(null);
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
  const library = useSoundLibrary(api, NO_FILES, suits === "all" ? "hit" : suits, LIBRARY);
  const player = useSoundPlayer(
    useMemo(
      () => ({
        hitsoundBytes: (pick) => api.previewComfigSound(comfigHash(pick) ?? ""),
      }),
      [api],
    ),
    detail.id,
  );
  const { stop } = player;
  const { preview, level, setPreview } = usePreviewLevel(player);
  // Leaving the page must not leave a sound playing in the background.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another tab is about other sounds.
  useEffect(() => stop, [stop, active, view]);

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
    adding?.kind === kind
      ? `Adding ${adding.name}…`
      : draft[kind].source.kind === "custom"
        ? hitsoundSourceLabel(draft[kind].source)
        : "Default";
  /** A clip added on an earlier visit is known by its name, if only one has it. */
  const isClip = ({ source }: DeadlockHitsoundSlot, entry: SoundLibraryEntry) => {
    if (entry === DEFAULT || source.kind !== "custom")
      return entry === DEFAULT && source.kind !== "custom";
    const known = clips[source.sha256];
    return known
      ? known === comfigHash(entry.pickFor("hit"))
      : entry.label === source.name && library.single(entry);
  };
  const slots = DEADLOCK_HITSOUND_SLOTS.map(
    ({ kind, label, defaultComfigKind }): LibrarySlot<DeadlockHitsoundSlotKind> => ({
      id: kind,
      tag: label,
      title: `Choose a ${label.toLowerCase()} sound`,
      noun: label.toLowerCase(),
      has: (entry) => isClip(draft[kind], entry),
      suits: defaultComfigKind === "all" ? undefined : defaultComfigKind,
    }),
  );

  const pack = detail.mods.find((mod) => mod.id === PACK_ID) ?? null;
  const count = customHitsoundCount(draft);
  const installed = useMemo(() => detail.mods.map(deadlockModAsBrowseRecord), [detail.mods]);
  const installedFileIds = useMemo(() => deadlockInstalledFileIds(detail.mods), [detail.mods]);
  const dropOn = (kind: DeadlockHitsoundSlotKind) => ({
    "data-over": over === kind || undefined,
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      setOver(kind);
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
    },
    onDrop: (event: DragEvent) => {
      setOver(null);
      setTarget(kind);
      drop(kind, event);
    },
  });
  const slot = draft[target];

  return (
    <Page
      title="Sounds"
      testId="deadlock-sounds-pane"
      inline
      tabs={TABS}
      tab={view}
      onTab={setView}
      actions={
        view === "sounds" && (count > 0 || (pack && onOpenInstalledMods)) ? (
          <PageMenu>
            {(close) => (
              <>
                <ContextMenuItem
                  data-testid="deadlock-sounds-reset-all"
                  disabled={count === 0}
                  onSelect={() => {
                    close();
                    stop();
                    setProblem(null);
                    replace(emptyHitsoundConfig(), "all sounds");
                  }}
                >
                  Use Deadlock's own for all
                </ContextMenuItem>
                {pack && onOpenInstalledMods ? (
                  <ContextMenuItem
                    data-testid="deadlock-sounds-open-mods"
                    onSelect={() => {
                      close();
                      onOpenInstalledMods();
                    }}
                  >
                    Show in Mods
                  </ContextMenuItem>
                ) : null}
              </>
            )}
          </PageMenu>
        ) : null
      }
    >
      <div hidden={view !== "sounds"} data-testid="deadlock-sounds-view-sounds">
        {pack && !pack.enabled ? (
          <PageLine
            problem
            testId="deadlock-sounds-disabled-warning"
            actions={
              onOpenInstalledMods ? (
                <button type="button" className="panel-link" onClick={onOpenInstalledMods}>
                  Show in Mods
                </button>
              ) : null
            }
          >
            These sounds are off in Mods, so Deadlock plays its own.
          </PageLine>
        ) : null}
        <fieldset className="sound-picks" aria-label="Sound to change">
          {DEADLOCK_HITSOUND_SLOTS.map(({ kind, label, description }) => (
            <button
              key={kind}
              type="button"
              className="sound-pick"
              aria-pressed={target === kind}
              data-own={draft[kind].source.kind === "custom" || undefined}
              data-setting={label}
              data-testid={`deadlock-sounds-slot-${kind}`}
              title={description}
              onClick={() => {
                setProblem(null);
                setTarget(kind);
              }}
              {...dropOn(kind)}
            >
              <small>{label}</small>
              <b data-testid={`deadlock-sounds-name-${kind}`}>{soundOf(kind)}</b>
            </button>
          ))}
        </fieldset>
        {slot.source.kind === "custom" ? (
          <SoundEditor
            key={target}
            api={api}
            kind={target}
            slot={slot}
            sound={soundOf(target)}
            player={player}
            level={level}
            onChange={(next) => set(target, next)}
          />
        ) : (
          <p className="sound-empty" {...dropOn(target)}>
            Choose a sound below or drop a file here
          </p>
        )}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: files can also be chosen with Import. */}
        <div
          data-testid="deadlock-sounds-library"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => drop(target, event)}
        >
          <SoundLibrary
            library={library}
            slots={slots}
            target={target}
            player={player}
            canPlay={(entry) => entry !== DEFAULT}
            filters={FILTERS}
            tools={<PreviewVolume preview={preview} onChange={setPreview} />}
            problem={problem?.kind === target ? problem.text : null}
            importing={{
              busy: adding !== null,
              blocked: busy ? "Another change is saving." : null,
              formats: "WAV, MP3 or OGG, up to 8 MB. You can also drop one on a sound.",
              run: () => void add(target, "a file", () => api.pickDeadlockHitsoundDialog()),
            }}
            onPlay={(entry) => {
              const pick = entry.pickFor("hit");
              if (player.playing === JSON.stringify(pick)) stop();
              else player.play(pick, 100);
            }}
            onUse={(entry) => {
              if (entry === DEFAULT) {
                stop();
                set(target, emptyHitsoundSlot());
                return;
              }
              const hash = comfigHash(entry.pickFor("hit"));
              if (hash)
                void add(
                  target,
                  entry.label,
                  () => api.importDeadlockComfigSound(hash, entry.label),
                  hash,
                );
            }}
          />
        </div>
      </div>
      <div hidden={view !== "mods"} data-testid="deadlock-sounds-view-mods">
        <GameBananaBrowser
          api={api}
          game="deadlock"
          lockedSection="sound"
          active={active && view === "mods"}
          installed={installed}
          installedFileIds={installedFileIds}
          locked={running || (busy && !downloading)}
          running={running}
          onInstall={onInstallGameBanana}
          onInstallMany={onInstallGameBananaMany}
          onManageInstalled={onOpenInstalledMods}
        />
      </div>
    </Page>
  );
}

/** The player's own sound in one place of the game: how loud, how high and how much of it. */
function SoundEditor({
  api,
  kind,
  slot,
  sound,
  player,
  level,
  onChange,
}: {
  api: Api;
  kind: DeadlockHitsoundSlotKind;
  slot: DeadlockHitsoundSlot;
  sound: string;
  player: SoundPlayer;
  /** How loud previews are, 0 to 1. */
  level: number;
  onChange: (slot: DeadlockHitsoundSlot) => void;
}) {
  const { label } = slotOf(kind);
  const { waveform, failed } = useWaveform(api, slot.source);
  const id = `slot:${kind}`;
  const playing = player.playing === id;
  const silence = silenceTrim(waveform, slot);
  const trimmed = slot.trimStartMs > 0 || slot.trimEndMs != null;
  const slider = (
    name: string,
    value: number,
    shown: string,
    range: { min: number; max: number; step?: number },
    change: (value: number) => void,
  ) => (
    <input
      type="range"
      className="range"
      aria-label={`${label} ${name}`}
      aria-valuetext={shown}
      title={shown}
      value={value}
      {...range}
      onChange={(event) => change(Number(event.target.value))}
    />
  );
  return (
    <section
      aria-label={label}
      className="sound-strip"
      data-testid={`deadlock-sounds-edit-${kind}`}
    >
      <div className="sound-name">
        <PlayButton
          big
          clipName={`${sound} (${label.toLowerCase()})`}
          playing={playing}
          testId={`deadlock-sounds-play-${kind}`}
          onClick={() => {
            if (playing) player.stop();
            else
              player.playTest(id, () =>
                playClip(() => api.renderDeadlockHitsoundPreview(slot), { level }),
              );
          }}
        />
        <b title={sound}>{sound}</b>
      </div>
      {failed ? (
        <p role="alert" className="panel-note text-warn">
          {failed}
        </p>
      ) : (
        <SoundWave
          waveform={waveform}
          trimStartMs={slot.trimStartMs}
          trimEndMs={slot.trimEndMs}
          playing={playing}
          rate={slot.pitchPct / 100}
          testId={`deadlock-sounds-waveform-${kind}`}
          onTrim={(trim) => onChange({ ...slot, ...trim })}
        />
      )}
      <div className="sound-level">
        <SpeakerHigh size={18} aria-hidden="true" />
        {slider(
          "volume",
          slot.gainDb,
          formatDb(slot.gainDb),
          { min: DEADLOCK_HITSOUND_MIN_GAIN_DB, max: DEADLOCK_HITSOUND_MAX_GAIN_DB },
          (gainDb) => onChange({ ...slot, gainDb }),
        )}
      </div>
      <div className="sound-level">
        <span aria-hidden="true">Pitch</span>
        {slider(
          "pitch",
          slot.pitchPct,
          slot.pitchPct === 100 ? "Normal" : `${slot.pitchPct}%`,
          { min: DEADLOCK_HITSOUND_MIN_PITCH_PCT, max: DEADLOCK_HITSOUND_MAX_PITCH_PCT, step: 5 },
          (pitchPct) => onChange({ ...slot, pitchPct }),
        )}
      </div>
      <PageMenu label={`${label} options`}>
        {(close) => (
          <>
            <ContextMenuItem
              disabled={!silence}
              onSelect={() => {
                close();
                if (silence) onChange({ ...slot, ...silence });
              }}
            >
              Trim silence
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!trimmed}
              onSelect={() => {
                close();
                onChange({ ...slot, trimStartMs: 0, trimEndMs: undefined });
              }}
            >
              Play the whole clip
            </ContextMenuItem>
          </>
        )}
      </PageMenu>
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
