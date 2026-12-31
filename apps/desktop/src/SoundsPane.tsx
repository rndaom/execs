import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CopySettings, type CopySettingsSource } from "./components/CopySettings";
import { ContextMenuItem } from "./components/ui/ContextMenu";
import { Modal } from "./components/ui/Modal";
import { useAppStatus } from "./hooks/useAppStatus";
import { useOpenLink } from "./hooks/useOpenLink";
import { draftRecordKey } from "./hooks/useSeededDraft";
import { useSetting } from "./hooks/useSetting";
import { forgetSoundUrl, soundKey, useSoundPlayer } from "./hooks/useSoundPlayer";
import type { Api } from "./lib/api";
import type {
  ContentIndex,
  HitsoundKind,
  HitsoundRecord,
  HitsoundSlotChange,
  PickedHitsound,
  ProfileFile,
} from "./lib/bridge";
import { cfgLines, unsetCvars } from "./lib/cfg-lines";
import {
  clampGameplay,
  type GameplayLayer,
  seedGameplay,
  serializeGameplay,
} from "./lib/gameplay-ui";
import {
  boostOf,
  gameBananaId,
  packChangeNeeded,
  pickForChoice,
  type SlotDraft,
  type SoundChoice,
  type SoundsDraft,
  sameChoice,
  seedSoundsDraft,
  slotChange,
  soundLines,
  soundParts,
  soundRules,
  soundsChangeName,
  soundsFromParts,
  soundsToCvars,
  trimEndOf,
  trimStartOf,
} from "./lib/hitsound-ui";
import { copySettingsBlocked } from "./lib/settings-ui";
import {
  gameBananaAddedNote,
  hitSoundEntries,
  type IncomingSounds,
  savedEntry,
} from "./lib/sound-library";
import { Page } from "./scene/panel/Page";
import { PageMenu } from "./scene/panel/PageMenu";
import { SoundBy } from "./sounds/SoundBy";
import { type LibrarySlot, SoundLibrary } from "./sounds/SoundLibrary";
import { PreviewVolume, usePreviewLevel } from "./sounds/SoundPlay";
import { SoundProblems } from "./sounds/SoundProblems";
import { ROLE_NOUNS, SoundSlot } from "./sounds/SoundSlot";
import { type AddedSounds, useSoundLibrary, useSoundMods } from "./sounds/useSoundLibrary";

const KINDS = ["hit", "kill"] as const;
const COMFIG_HITS = "https://comfig.app/hits/";

function forgetPicked(files: PickedHitsound[]) {
  for (const file of files) {
    forgetSoundUrl({ kind: "file", token: file.token, name: file.name });
  }
}

/**
 * The hit and the kill sound over the library to choose them from. Files go
 * into the profile's sound pack; the cvars go into the same managed cfg that
 * the crosshair and viewmodel settings use.
 */
export function SoundsPane({
  api,
  profileId,
  record,
  effective,
  managedText,
  sourceFiles,
  sourceRefreshKey,
  onSave,
  onRemove,
  copySettings,
  incoming,
  onIncomingHandled,
  onOpenModsPack,
}: {
  api: Api;
  /** The profile this draft belongs to; a switch discards it. */
  profileId: string | null;
  record: HitsoundRecord | null;
  layer: GameplayLayer;
  effective: Record<string, string>;
  managedText: string;
  /** A changed custom file snapshot calls for a fresh mounted-path scan. */
  sourceFiles?: ProfileFile[];
  sourceRefreshKey?: string | number;
  /**
   * Saves what `take` returns when the write begins, if anything: the cvars and,
   * when the files changed, the sound pack. One write, so one toast; `files`
   * says so when it changes files. False when it failed.
   */
  onSave: (
    take: () => {
      text: string;
      /** The cvars that are to have no line. */
      unset: string[];
      pack: { hit: HitsoundSlotChange; kill: HitsoundSlotChange } | null;
    } | null,
    files: boolean,
  ) => Promise<unknown>;
  onRemove: () => void;
  /** Copy the saved sounds to other profiles; offered only when provided. */
  copySettings?: CopySettingsSource;
  /**
   * Sounds prepared from a GameBanana hit or kill sound upload. They join the
   * library like an added file; nothing is installed until Use.
   */
  incoming?: IncomingSounds | null;
  /** Called once the incoming sounds are in the library. */
  onIncomingHandled?: (key: number) => void;
  /** Shows the named `tf/custom` pack in Mods → Custom packs. */
  onOpenModsPack?: (pack: string) => void;
}) {
  const openLink = useOpenLink();
  const { running, busy } = useAppStatus();
  const cvars = useMemo(() => seedGameplay(managedText, effective), [managedText, effective]);
  const seeded = useMemo(
    () => seedSoundsDraft(record, cvars, cfgLines(managedText, "sounds")),
    [record, cvars, managedText],
  );
  // Every file added since the page opened; execs can still install these again.
  const everPicked = useRef(new Map<string, PickedHitsound>());
  const latest = useRef({ record, cvars });
  latest.current = { record, cvars };
  const [rules] = useState(() => soundRules(() => latest.current.record, everPicked.current));
  const {
    value: draft,
    change,
    unsaved,
  } = useSetting<SoundsDraft>({
    record: draftRecordKey(profileId, "sounds"),
    seed: seeded,
    split: soundParts,
    join: soundsFromParts,
    rules,
    locked: running,
    save: (take): Promise<unknown> =>
      onSave(
        () => {
          const next = take()?.next;
          if (!next) return null;
          const { record, cvars } = latest.current;
          return {
            text: serializeGameplay(clampGameplay(soundsToCvars(next, cvars))),
            unset: unsetCvars(next.lines, "sounds"),
            pack: packChangeNeeded(next, record)
              ? {
                  hit: slotChange("hit", next.hit, record?.hit ?? null),
                  kill: slotChange("kill", next.kill, record?.kill ?? null),
                }
              : null,
          };
        },
        packChangeNeeded(draft, record),
      ),
    name: soundsChangeName,
    tab: "sounds",
  });
  const setDraft = (update: (draft: SoundsDraft) => SoundsDraft) =>
    change((now) => ({ ...update(now), lines: soundLines(now.lines) }));
  const player = useSoundPlayer(api, JSON.stringify([profileId, record]));

  // The library chooses for one sound at a time.
  const [target, setTarget] = useState<HitsoundKind>("hit");
  const [picked, setPicked] = useState<AddedSounds>({ files: [] });
  const [added, setAdded] = useState<IncomingSounds | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [sources, setSources] = useState<ContentIndex | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { preview, level, setPreview } = usePreviewLevel(player);
  // The profile's own file for this sound, unless the library has it anyway.
  const saved = record?.[target] ?? null;
  const extra = useMemo(() => (saved ? savedEntry(saved) : null), [saved]);
  const savedId =
    saved?.from ?? (saved?.source === "comfig" && saved.hash ? `comfig:${saved.hash}` : null);
  const mods = useSoundMods(useCallback(() => api.tf2SoundMods(), [api]));
  const madeBy = (choice: SoundChoice) => {
    const id = gameBananaId(choice);
    const mod = id && mods.find(({ file, path }) => id === `gamebanana:${file}:${path}`);
    return mod ? <SoundBy {...mod} open={api.openExternal} /> : null;
  };
  const library = useSoundLibrary(
    api,
    picked,
    target,
    useMemo(
      () => ({
        extra: picked.files.some(({ token }) => token === saved?.token) ? null : extra,
        extraId: savedId,
        mods: hitSoundEntries(mods),
      }),
      [extra, picked, saved, savedId, mods],
    ),
  );
  const customFilesKey = useMemo(
    () =>
      sourceFiles
        ?.filter((file) => file.path.startsWith("tf/custom/"))
        .map((file) => `${file.path}:${file.sha256}`)
        .join("\n") ?? "",
    [sourceFiles],
  );

  useEffect(() => {
    // Re-scan retained panes after a custom pack change or install refresh.
    void customFilesKey;
    void sourceRefreshKey;
    if (!profileId) {
      setSources(null);
      setSourcesError(null);
      return;
    }
    let cancelled = false;
    setSources(null);
    setSourcesError(null);
    api
      .getHitsoundSources()
      .then((index) => {
        if (!cancelled) setSources(index);
      })
      .catch((err) => {
        if (!cancelled) {
          setSourcesError(
            err instanceof Error ? err.message : "Sound paths could not be inspected.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, profileId, customFilesKey, sourceRefreshKey]);

  // Leaving the pane must not leave a sound playing in the background.
  useEffect(() => () => player.stop(), [player.stop]);

  function patchSlot(kind: HitsoundKind, update: Partial<SlotDraft>) {
    setDraft((current) => ({ ...current, [kind]: { ...current[kind], ...update } }));
  }

  function assign(kind: HitsoundKind, choice: SoundChoice) {
    patchSlot(kind, {
      choice,
      enabled: true,
      boost: 0,
      trimStartMs: 0,
      trimEndMs: undefined,
    });
  }

  function takeSaved(kind: HitsoundKind) {
    const entry = record?.[kind];
    if (!entry) return;
    patchSlot(kind, {
      choice: { kind: "installed", entry },
      enabled: true,
      boost: boostOf(entry),
      trimStartMs: trimStartOf(entry),
      trimEndMs: trimEndOf(entry),
    });
  }

  function toggle(kind: HitsoundKind, choice: SoundChoice) {
    const pick = pickForChoice(kind, choice);
    if (player.playing === soundKey(pick)) {
      player.stop();
    } else {
      player.play(pick, draft[kind].volume);
    }
  }

  async function chooseFile() {
    if (picking) {
      return;
    }
    setPicking(true);
    setPickError(null);
    try {
      const next = await api.pickHitsoundFile();
      if (next) {
        replacePicked({ files: [next] });
        setAdded(null);
        library.setQuery("");
      }
    } catch (err) {
      setPickError(err instanceof Error ? err.message : "Could not read that file.");
    } finally {
      setPicking(false);
    }
  }

  function replacePicked(next: AddedSounds) {
    player.stop();
    forgetPicked(picked.files);
    for (const file of next.files) everPicked.current.set(file.token, file);
    setPicked(next);
  }

  const pickedFiles = useRef(picked.files);
  pickedFiles.current = picked.files;
  useEffect(() => () => forgetPicked(pickedFiles.current), []);

  // A GameBanana hit or kill sound arrives once: it replaces the added files,
  // and the library shows them for the sound they were made for.
  const handledIncoming = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per handoff key; what it calls reads the state of that moment.
  useEffect(() => {
    if (!incoming || handledIncoming.current === incoming.key) return;
    handledIncoming.current = incoming.key;
    replacePicked({ files: incoming.sounds, from: "GameBanana" });
    setAdded(incoming);
    setTarget(incoming.slot);
    library.setFilter("own");
    library.setQuery("");
    onIncomingHandled?.(incoming.key);
  }, [incoming, onIncomingHandled]);

  const locked = running ? "Close TF2 to change this." : busy ? "Another change is saving." : null;
  const menu = (copy?: { start: () => void; item: object }) => (
    <PageMenu>
      {(close) => (
        <>
          {copy ? (
            <ContextMenuItem
              {...copy.item}
              onSelect={() => {
                close();
                copy.start();
              }}
            >
              Copy to profiles…
            </ContextMenuItem>
          ) : null}
          {record ? (
            <ContextMenuItem
              data-testid="sounds-remove"
              disabled={locked !== null}
              title={locked ?? undefined}
              onSelect={() => {
                close();
                setDeleting(true);
              }}
            >
              Delete the sound files…
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            onSelect={() => {
              close();
              void openLink(COMFIG_HITS);
            }}
          >
            Sounds by comfig.app
          </ContextMenuItem>
        </>
      )}
    </PageMenu>
  );
  return (
    <Page
      title="Sounds"
      testId="settings-sounds"
      actions={
        copySettings ? (
          <CopySettings
            scope="sounds"
            source={copySettings}
            blockedReason={copySettingsBlocked(running, busy, unsaved)}
          >
            {(start, item) => menu({ start, item })}
          </CopySettings>
        ) : (
          menu()
        )
      }
    >
      <SoundProblems
        record={record}
        sources={sources}
        sourcesError={sourcesError}
        onOpenModsPack={onOpenModsPack}
      />
      <div className="sound-cards">
        {KINDS.map((kind) => (
          <SoundSlot
            key={kind}
            api={api}
            kind={kind}
            slot={draft[kind]}
            chosen={target === kind}
            player={player}
            previewLevel={level}
            recordIdentity={JSON.stringify([profileId, record?.[kind] ?? null])}
            by={madeBy(draft[kind].choice)}
            repeatDelay={draft.repeatDelay}
            onEveryHit={
              kind === "hit" && draft.repeatDelay > 0
                ? () => setDraft((current) => ({ ...current, repeatDelay: 0 }))
                : undefined
            }
            onChoose={() => setTarget(kind)}
            onChange={(update) => patchSlot(kind, update)}
          />
        ))}
      </div>
      <SoundLibrary
        library={library}
        slots={KINDS.map(
          (kind): LibrarySlot<HitsoundKind> => ({
            id: kind,
            tag: kind === "hit" ? "Hit" : "Kill",
            title: `Choose a ${kind} sound`,
            noun: ROLE_NOUNS[kind],
            has: (entry) => sameChoice(draft[kind].choice, entry.choiceFor(kind)),
            suits: kind,
          }),
        )}
        target={target}
        player={player}
        canPlay={library.available}
        tools={<PreviewVolume preview={preview} onChange={setPreview} />}
        note={added && library.filter === "own" ? gameBananaAddedNote(added) : null}
        problem={pickError}
        importing={{
          busy: picking,
          blocked: null,
          formats: "WAV, MP3 or Ogg Vorbis, up to 30 seconds.",
          run: () => void chooseFile(),
        }}
        onPlay={(entry) => toggle(target, entry.choiceFor(target))}
        onUse={(entry) =>
          entry === extra || entry.id === savedId
            ? takeSaved(target)
            : assign(target, entry.choiceFor(target))
        }
      />
      <Modal
        open={deleting}
        role="alertdialog"
        title="Delete the sound files?"
        description="TF2's own sounds play again. It can't be undone."
        onClose={() => setDeleting(false)}
      >
        <div className="pane-actions mt-5 justify-end">
          <button type="button" className="btn btn-ghost" onClick={() => setDeleting(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid="sounds-remove-confirm"
            disabled={locked !== null}
            onClick={() => {
              setDeleting(false);
              onRemove();
            }}
          >
            Delete files
          </button>
        </div>
      </Modal>
    </Page>
  );
}
