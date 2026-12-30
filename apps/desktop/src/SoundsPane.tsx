import { useEffect, useMemo, useRef, useState } from "react";
import { CopySettings, type CopySettingsSource } from "./components/CopySettings";
import { useAppStatus } from "./hooks/useAppStatus";
import { useOpenLink } from "./hooks/useOpenLink";
import { draftRecordKey } from "./hooks/useSeededDraft";
import { useSetting } from "./hooks/useSetting";
import { forgetSoundUrl, soundKey, useSoundPlayer } from "./hooks/useSoundPlayer";
import type { Api } from "./lib/api";
import {
  type ContentIndex,
  type HitsoundKind,
  type HitsoundRecord,
  type HitsoundSlotChange,
  isTauri,
  type PickedHitsound,
  type ProfileFile,
} from "./lib/bridge";
import { allCfgLines, cfgLines, unsetCvars } from "./lib/cfg-lines";
import {
  clampGameplay,
  type GameplayLayer,
  seedGameplay,
  serializeGameplay,
} from "./lib/gameplay-ui";
import {
  boostOf,
  choiceLabel,
  packChangeNeeded,
  pickForChoice,
  type SlotDraft,
  type SoundChoice,
  type SoundsDraft,
  sameChoice,
  seedSoundsDraft,
  slotChange,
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
  type IncomingSounds,
  readSoundPreviewLevel,
  type SoundPreviewLevel,
  writeSoundPreviewLevel,
} from "./lib/sound-library";
import { Page, PageColumn, PageColumns } from "./scene/panel/Page";
import { PanelFind, PanelGroup, PanelSlide } from "./scene/panel/Panel";
import { useKept } from "./scene/panel/useKept";
import { SoundFiles } from "./sounds/SoundFiles";
import { type LibrarySlot, SoundLibrary } from "./sounds/SoundLibrary";
import { PreviewLevel } from "./sounds/SoundPlay";
import { ROLE_NOUNS, SLOT_TITLES, SoundSlot } from "./sounds/SoundSlot";
import { type AddedSounds, useSoundLibrary } from "./sounds/useSoundLibrary";

const TABS = [
  { id: "sounds", label: "Hit and kill sound" },
  { id: "library", label: "Sound library" },
];

function forgetPicked(files: PickedHitsound[]) {
  for (const file of files) {
    forgetSoundUrl({ kind: "file", token: file.token, name: file.name });
  }
}

/**
 * The hit and the kill sound, and the library to choose them from. Files go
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
    change((now) => ({ ...update(now), lines: allCfgLines("sounds") }));
  const player = useSoundPlayer(api, JSON.stringify([profileId, record]));
  const canPlay = isTauri();

  // The library chooses for one slot at a time.
  const [target, setTarget] = useState<HitsoundKind>("hit");
  const [picked, setPicked] = useState<AddedSounds>({ files: [] });
  const [added, setAdded] = useState<IncomingSounds | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [sources, setSources] = useState<ContentIndex | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [previewLevel, setPreviewLevel] = useState(readSoundPreviewLevel);
  const library = useSoundLibrary(api, picked, target);
  const [view, setView] = useState("sounds");
  // Browse on a slot opens the library and lands in its search box.
  const search = useRef<HTMLDivElement>(null);
  const focusSearch = useRef(false);
  useEffect(() => {
    if (view !== "library" || !focusSearch.current) return;
    focusSearch.current = false;
    search.current?.querySelector("input")?.focus();
  }, [view]);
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
  const { setPreviewVolume } = player;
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
  // aims the library at its slot and shows only those sounds' source.
  const handledIncoming = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per handoff key; what it calls reads the state of that moment.
  useEffect(() => {
    if (!incoming || handledIncoming.current === incoming.key) return;
    handledIncoming.current = incoming.key;
    replacePicked({ files: incoming.sounds, from: "GameBanana" });
    setAdded(incoming);
    setTarget(incoming.slot);
    library.setFilter("all");
    library.setSort("suggested");
    library.setQuery("");
    setView("library");
    onIncomingHandled?.(incoming.key);
    document
      .getElementById("sound-library")
      ?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }, [incoming, onIncomingHandled]);

  const delayShown = useKept(profileId ?? "", draft.repeatDelay > 0 ? ["delay"] : []).has("delay");
  const preview = (
    <PreviewLevel level={previewLevel} player={player} onChange={changePreviewLevel} />
  );
  return (
    <Page
      title="Sounds"
      testId="settings-sounds"
      actions={
        <>
          {view === "library" ? (
            <button
              type="button"
              data-testid="sounds-choose-file"
              className="panel-link"
              disabled={picking || !canPlay}
              title={
                canPlay ? "WAV, MP3 or Ogg Vorbis, up to 30 seconds." : "Needs the desktop app."
              }
              onClick={() => void chooseFile()}
            >
              {picking ? "Reading…" : "Import…"}
            </button>
          ) : null}
          {copySettings ? (
            <CopySettings
              scope="sounds"
              source={copySettings}
              blockedReason={copySettingsBlocked(running, busy, unsaved)}
            />
          ) : null}
        </>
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
      <div hidden={view !== "sounds"} data-testid="sounds-view-sounds">
        <PageColumns>
          {(["hit", "kill"] as const).map((kind) => (
            <PageColumn key={kind}>
              <SoundSlot
                api={api}
                kind={kind}
                slot={draft[kind]}
                player={player}
                previewLevel={previewLevel.muted ? 0 : previewLevel.volume / 100}
                recordIdentity={JSON.stringify([profileId, record?.[kind] ?? null])}
                canPlay={canPlay}
                repeatDelay={kind === "hit" ? draft.repeatDelay : undefined}
                onRepeatDelay={
                  delayShown
                    ? (repeatDelay) => setDraft((current) => ({ ...current, repeatDelay }))
                    : undefined
                }
                onPlay={() => toggle(kind, draft[kind].choice)}
                onChange={(update) => patchSlot(kind, update)}
                onBrowse={() => {
                  setTarget(kind);
                  focusSearch.current = true;
                  setView("library");
                }}
              />
            </PageColumn>
          ))}
          <PageColumn>
            <PanelGroup title="Game audio">
              {(
                [
                  ["gameVolume", "Game volume"],
                  ["musicVolume", "Music volume"],
                ] as const
              ).map(([setting, label]) => (
                <PanelSlide
                  key={setting}
                  label={label}
                  wide
                  value={Math.round(draft[setting] * 100)}
                  min={0}
                  max={100}
                  shown={`${Math.round(draft[setting] * 100)}%`}
                  onChange={(value) =>
                    setDraft((current) => ({ ...current, [setting]: value / 100 }))
                  }
                />
              ))}
              {preview}
            </PanelGroup>
            <SoundFiles
              record={record}
              draft={draft}
              sources={sources}
              sourcesError={sourcesError}
              removeBlocked={
                running ? "Close TF2 to change this." : busy ? "Another change is saving." : null
              }
              onUseSaved={takeSaved}
              onOpenModsPack={onOpenModsPack}
              onRemove={onRemove}
            />
          </PageColumn>
        </PageColumns>
      </div>
      <div hidden={view !== "library"} id="sound-library" data-testid="sounds-view-library">
        <SoundLibrary
          library={library}
          slots={(["hit", "kill"] as const).map(
            (kind): LibrarySlot<HitsoundKind> => ({
              id: kind,
              title: SLOT_TITLES[kind],
              name: `${kind} sound`,
              noun: ROLE_NOUNS[kind],
              sound: choiceLabel(draft[kind].choice),
              has: (entry) => sameChoice(draft[kind].choice, entry.choiceFor(kind)),
              suits: kind,
            }),
          )}
          target={target}
          onTarget={setTarget}
          player={player}
          canPlay={canPlay}
          preview={preview}
          added={added}
          onAddedSeen={() => setAdded(null)}
          pickError={pickError}
          onPlay={(entry) => toggle(target, entry.choiceFor(target))}
          onUse={(entry) => assign(target, entry.choiceFor(target))}
          onOpenCredits={() => void openLink("https://comfig.app/hits/")}
        />
      </div>
    </Page>
  );
}
