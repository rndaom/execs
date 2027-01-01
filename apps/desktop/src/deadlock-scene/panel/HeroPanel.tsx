import { Package } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Loading } from "../../components/ui/Spinner";
import { useGameBananaAudioPreview } from "../../hooks/useGameBananaAudioPreview";
import type { DeadlockSceneMod, GameBananaMod, GameBananaSort } from "../../lib/bridge";
import {
  type HeroPart,
  heroCovered,
  heroModChange,
  heroModNote,
  heroModShows,
  heroMods,
  modNames,
  sceneModsNow,
} from "../../lib/deadlock-mods-ui";
import { deadlockModAsBrowseRecord } from "../../lib/deadlock-ui";
import { gameBananaSortFact, INSTALL_STAGE } from "../../lib/gamebanana-browser-ui";
import { useKeptPackPictures, usePackPictures } from "../../lib/pack-pictures";
import { OnlineMods } from "../../scene/ModChoices";
import { Panel, PanelRow, PanelRows } from "../../scene/panel/Panel";
import { PlayButton } from "../../sounds/SoundPlay";
import { useDownload } from "../downloads";
import { useModOffer } from "../useModOffer";
import type { DeadlockPanelHost } from "./host";

const TABS: readonly { id: HeroPart; label: string }[] = [
  { id: "looks", label: "Looks" },
  { id: "sounds", label: "Sounds" },
];

/** One hero: the installed mods for its looks or its sounds, then GameBanana's. */
export function HeroPanel({ host }: { host: DeadlockPanelHost }) {
  const { api, scene, hero, mods, onBack } = host;
  const [part, setPart] = useState<HeroPart>("looks");
  const offer = useModOffer(host, {
    install: (mod, fileIds) => mods.install(mod, fileIds, hero),
  });
  const { show } = offer;
  // The pictures belong to the list they were opened from.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another hero or tab was chosen.
  useEffect(() => show(null), [show, hero, part]);
  const entry = scene?.heroes.find(({ id }) => id === hero);
  const records = mods.list.map(deadlockModAsBrowseRecord);
  const online = {
    api,
    game: "deadlock",
    records,
    shown: offer.shown,
    install: offer.install,
    onShow: show,
  } as const;
  return (
    <Panel
      title={entry?.name ?? "Hero"}
      back="Close"
      onBack={onBack}
      tabs={TABS}
      tab={part}
      onTab={(id) => setPart(id as HeroPart)}
      scrollKey={hero}
    >
      {!entry ? (
        <p className="panel-note">
          <Loading>Reading Deadlock's files…</Loading>
        </p>
      ) : (
        <>
          <HeroMods key={`${hero}:${part}`} host={host} part={part} />
          {part === "looks" ? (
            <OnlineMods
              key={hero}
              {...online}
              category={entry.category ?? "all"}
              // Without a category of its own, a hero is found by name.
              about={entry.category ? "" : entry.name}
            />
          ) : (
            <OnlineSounds key={hero} {...online} about={entry.name} />
          )}
        </>
      )}
    </Panel>
  );
}

/** The mods the profile has for the hero; one click changes what the game shows or plays. */
function HeroMods({ host, part }: { host: DeadlockPanelHost; part: HeroPart }) {
  const { api, scene, hero, mods, blocked, portraitOf, onTry } = host;
  const now = sceneModsNow(scene, mods.list);
  const covered = heroCovered(now, hero, part);
  const nameOf = modNames(now);
  const viewOf = (id: string) => mods.list.find((mod) => mod.id === id);
  // The order they win in can change with a click, so it isn't the order of the list.
  const offered = heroMods(now, hero, part).sort(
    (a, b) => (viewOf(b.id)?.installedAt ?? 0) - (viewOf(a.id)?.installedAt ?? 0),
  );
  const isOwn = !offered.some(({ enabled }) => enabled);
  const records = mods.list.map(deadlockModAsBrowseRecord);
  useKeptPackPictures(api, records);
  const pictureOf = usePackPictures();
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());

  // What was tried stays on screen until the profile has it.
  const saving = useRef(false);
  const pick = (id: string | null, label: string) => {
    saving.current = true;
    void mods.change(heroModChange(now, hero, part, id), label).finally(() => {
      saving.current = false;
      onTry(null);
    });
  };
  const tryMod = (mod: DeadlockSceneMod | null) => (here: boolean) => {
    if (part !== "looks" || saving.current) return;
    const news = mod
      ? heroModShows(mod, hero) && (!mod.enabled || covered.has(mod.id))
      : offered.some((other) => other.enabled && heroModShows(other, hero));
    if (!here || !news) {
      onTry(null);
      return;
    }
    const { switches = [], order } = heroModChange(now, hero, part, mod?.id ?? null);
    const ids = (enabled: boolean) =>
      switches.filter((change) => change.enabled === enabled).map(({ id }) => id);
    // A look with another order of the mods can't be asked for; by itself the mod shows the same.
    onTry(
      mod && order ? { kind: "mod", id: mod.id } : { kind: "with", on: ids(true), off: ids(false) },
    );
  };

  const own = portraitOf(hero);
  return (
    <PanelRows testId="hero-mods">
      <PanelRow
        name="Deadlock's own"
        picture={own ? <img src={own} alt="" /> : null}
        on={isOwn}
        blocked={isOwn ? null : blocked}
        onPick={() => {
          if (!isOwn) pick(null, "Deadlock's own");
        }}
        onTry={tryMod(null)}
      />
      {offered.map((mod) => {
        const view = viewOf(mod.id);
        const picture = view && pictureOf(deadlockModAsBrowseRecord(view));
        const front = covered.get(mod.id);
        const { name, part: file } = nameOf(mod.id);
        const note = front ? `Covered by ${front}` : heroModNote(mod, hero, part);
        return (
          <PanelRow
            key={mod.id}
            name={name}
            note={[file, note].filter(Boolean).join(" · ") || null}
            picture={
              picture && !broken.has(picture) ? (
                <img
                  src={picture}
                  alt=""
                  onError={() => setBroken((current) => new Set(current).add(picture))}
                />
              ) : (
                <Package size={24} aria-hidden="true" />
              )
            }
            on={mod.enabled && !front}
            blocked={blocked}
            onPick={() => pick(mod.id, mod.name)}
            onTry={tryMod(mod)}
            onRemove={view ? () => mods.remove(view) : undefined}
          />
        );
      })}
    </PanelRows>
  );
}

function SoundNote({ mod, note }: { mod: GameBananaMod; note: string }) {
  const download = useDownload(mod);
  return <small>{download ? INSTALL_STAGE[download.stage] : note}</small>;
}

/** GameBanana sorts its sounds by kind, so a hero's are found by name; each can be heard first. */
function OnlineSounds(
  props: Omit<Parameters<typeof OnlineMods>[0], "section" | "category" | "list"> & {
    api: DeadlockPanelHost["api"];
  },
) {
  const { api, install, shown, onShow } = props;
  const preview = useGameBananaAudioPreview({ api, active: true });
  const noteOf = (mod: GameBananaMod, sort: GameBananaSort) => {
    if (install?.id === mod.id && install.at === "installing") return "Installing…";
    if (preview.stateFor(String(mod.id))?.status === "error") return "It can't be played here.";
    return [mod.subCategory ?? mod.category, gameBananaSortFact(mod, sort)]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <OnlineMods
      {...props}
      section="sound"
      category="all"
      list={(found, sort) => (
        <PanelRows testId="hero-sounds">
          {found.map((mod) => {
            const url = mod.audioPreviewUrl;
            const state = preview.stateFor(String(mod.id))?.status;
            return (
              <li key={mod.id} className="sound-row">
                {url ? (
                  <PlayButton
                    clipName={mod.name}
                    playing={state === "playing" || state === "loading"}
                    onClick={() => void preview.toggle(String(mod.id), url)}
                  />
                ) : (
                  <span aria-hidden="true" className="w-[34px] flex-none" />
                )}
                <button
                  type="button"
                  className="panel-row"
                  aria-pressed={shown?.id === mod.id}
                  onClick={() => onShow(shown?.id === mod.id ? null : mod)}
                >
                  <span className="panel-row-text">
                    <b>{mod.name}</b>
                    <SoundNote mod={mod} note={noteOf(mod, sort)} />
                  </span>
                </button>
              </li>
            );
          })}
        </PanelRows>
      )}
    />
  );
}
