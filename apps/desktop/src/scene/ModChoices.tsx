import { Package } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useState } from "react";
import { ClassIcon } from "../components/ui/ClassIcon";
import { useGameBananaSort } from "../hooks/useGameBananaSort";
import type { Api } from "../lib/api";
import type {
  GameBananaMod,
  GameBananaSection,
  GameBananaSort,
  ModRecord,
  SceneMod,
  SceneState,
  SceneWeapon,
} from "../lib/bridge";
import type { GameId } from "../lib/game";
import {
  GAMEBANANA_SEARCH_DEBOUNCE_MS,
  GAMEBANANA_SORTS,
  gameBananaSortFact,
  normalizeGameBananaQuery,
} from "../lib/gamebanana-browser-ui";
import { isGameBananaInstalled } from "../lib/mods-ui";
import {
  keepDrawnPicture,
  keepListedPicture,
  type PackPictureApi,
  useKeptPackPictures,
} from "../lib/pack-pictures";
import {
  type SceneClassId,
  type SceneModChange,
  sceneAlone,
  sceneAtSite,
  sceneClass,
  sceneCovered,
  sceneModChanges,
  sceneModFixed,
  sceneModIgnored,
  sceneModNote,
  sceneModShows,
  sceneOffered,
} from "../lib/scene-ui";
import { InstallCover } from "./ModPictures";
import {
  PanelCard,
  PanelCards,
  PanelFind,
  PanelGroup,
  PanelMore,
  PanelRow,
  PanelRows,
} from "./panel/Panel";
import type { Stage } from "./stage";
import { useCategoryMods } from "./useCategoryMods";
import type { SceneInstall } from "./useSceneInstall";
import { useStagePictures } from "./useStagePictures";

/** What Home does with a mod, wherever its list is shown. */
export type ModActions = {
  records: ModRecord[];
  /** The GameBanana mod whose pictures are open. */
  shown: GameBananaMod | null;
  install: SceneInstall | null;
  blocked: string | null;
  onPick: (changes: SceneModChange[], label: string) => void;
  /** Null puts back what the class really wears. */
  onTry: (changes: SceneModChange[] | null) => void;
  onRemove: (mod: SceneMod) => void;
  onShow: (mod: GameBananaMod | null) => void;
  /** Opens the page with all of GameBanana. */
  onMore: () => void;
};

/** The mods for one class's looks or for one weapon: those installed, then GameBanana's. */
export function ModChoices({
  api,
  stage,
  cls,
  state,
  weapon,
  weaponPicture,
  records,
  shown,
  install,
  blocked,
  onPick,
  onTry,
  onRemove,
  onShow,
  onMore,
}: ModActions & {
  api: Pick<Api, "searchGameBananaMods"> & PackPictureApi;
  /** Draws the pictures of installed mods, once it is ready. */
  stage: Stage | null;
  cls: SceneClassId;
  state: SceneState;
  /** Null is the class itself. */
  weapon: SceneWeapon | null;
  /** Stands in until the stage has drawn the weapon. */
  weaponPicture?: string;
}) {
  // A removed mod stays in the scene's state until that is read again.
  const offered = sceneOffered(state, cls, weapon).filter(
    (mod) => !mod.manage || records.some((record) => record.id === mod.id),
  );
  const subject = { cls, weapon };
  const item = weapon?.item ?? null;
  const covered = sceneCovered(offered, subject, records);
  const isOwn = !offered.some((mod) => mod.enabled && !sceneModIgnored(mod, subject));
  const toOwn = sceneModChanges(offered, subject, null);
  const category = (weapon ? weapon.category : sceneClass(state, cls)?.category) ?? null;
  const [failedPictures, setFailedPictures] = useState<ReadonlySet<string>>(new Set());
  const [thumbs, setThumbs] = useState<ReadonlyMap<number, string>>(new Map());

  const shows = offered.filter((mod) => sceneModShows(mod, subject));
  const pictureOf = useStagePictures(
    stage,
    cls,
    // Every mod for buildings would get the same picture of the toolbox.
    shows.length > 0 && !sceneAtSite(subject)
      ? [null, ...shows].map((mod) => sceneAlone(item, mod, records))
      : [],
  );
  const tryMod = (mod: SceneMod | null, changes: boolean) => (here: boolean) =>
    onTry(here && changes ? sceneModChanges(offered, subject, mod, covered) : null);
  const pictured = (mod: SceneMod): string | undefined => {
    const own = shows.includes(mod) ? pictureOf(sceneAlone(item, mod, records)) : undefined;
    const source = records.find((record) => record.id === mod.id)?.source;
    const listed = source?.kind === "gamebanana" ? thumbs.get(source.id) : undefined;
    return [own, mod.picture, listed].find(
      (url): url is string => !!url && !failedPictures.has(url),
    );
  };
  const drawn = shows.map((mod) => pictureOf(sceneAlone(item, mod, records)));
  // Custom packs shows the same pictures.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pictures say everything the mods do.
  useEffect(() => {
    drawn.forEach((url, index) => {
      if (url) keepDrawnPicture(shows[index].id, url);
    });
  }, [...drawn]);
  useKeptPackPictures(api, records);
  const ownPicture = pictureOf(sceneAlone(item, null, records));

  return (
    <>
      <PanelRows testId="scene-mods">
        <PanelRow
          name="TF2's own"
          picture={
            ownPicture ? (
              <img src={ownPicture} alt="" />
            ) : !weapon ? (
              <ClassIcon classId={cls} size={34} />
            ) : weaponPicture ? (
              <img src={weaponPicture} alt="" className="is-icon" />
            ) : null
          }
          on={isOwn}
          blocked={toOwn.length > 0 ? blocked : null}
          onPick={toOwn.length > 0 || isOwn ? () => onPick(toOwn, "TF2's own") : undefined}
          onTry={tryMod(
            null,
            shows.some((mod) => toOwn.some(({ id }) => id === mod.id)),
          )}
        />
        {offered.map((mod) => {
          const picture = pictured(mod);
          const fixed = sceneModFixed(
            mod,
            records.some((record) => record.id === mod.id),
          );
          const ignored = sceneModIgnored(mod, subject);
          const under = covered.get(mod.id);
          const note = [under ? `Covered by ${under}` : sceneModNote(mod, subject), fixed]
            .filter(Boolean)
            .join(" · ");
          return (
            <PanelRow
              key={mod.id}
              name={mod.name}
              note={note}
              picture={
                picture ? (
                  <img
                    src={picture}
                    alt=""
                    onError={() => setFailedPictures((current) => new Set(current).add(picture))}
                  />
                ) : (
                  <Package size={24} aria-hidden="true" />
                )
              }
              on={mod.enabled && !ignored && !under}
              blocked={blocked}
              onPick={
                fixed || ignored
                  ? undefined
                  : () => onPick(sceneModChanges(offered, subject, mod, covered), mod.name)
              }
              onTry={tryMod(mod, !fixed && (!mod.enabled || !!under) && shows.includes(mod))}
              onRemove={mod.manage ? () => onRemove(mod) : undefined}
            />
          );
        })}
      </PanelRows>
      {category === null ? (
        <PanelGroup>
          <button type="button" className="panel-link" onClick={onMore}>
            Search GameBanana
          </button>
        </PanelGroup>
      ) : (
        <OnlineMods
          key={category}
          api={api}
          category={category}
          records={records}
          shown={shown}
          install={install}
          onShow={onShow}
          onThumbs={setThumbs}
        />
      )}
    </>
  );
}

/** GameBanana's mods of one kind: search, order and a picture of each. */
export function OnlineMods({
  api,
  game,
  section = "mod",
  category,
  about = "",
  records,
  shown,
  install,
  onShow,
  onThumbs,
  list,
}: Pick<ModActions, "records" | "shown" | "install" | "onShow"> & {
  api: Pick<Api, "searchGameBananaMods">;
  game?: GameId;
  section?: GameBananaSection;
  category: number | "all";
  /** Words that are part of every search, for what has no category of its own. */
  about?: string;
  /** The pictures seen so far, for mods that are installed. */
  onThumbs?: (
    thumbs: (current: ReadonlyMap<number, string>) => ReadonlyMap<number, string>,
  ) => void;
  /** Draws what was found in place of the cards. */
  list?: (mods: GameBananaMod[], sort: GameBananaSort) => ReactNode;
}) {
  const [sort, setSort] = useGameBananaSort();
  const [typed, setTyped] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    // Nothing to wait for when the search is taken back.
    const delay = normalizeGameBananaQuery(typed) ? GAMEBANANA_SEARCH_DEBOUNCE_MS : 0;
    const timer = setTimeout(() => setTerm(normalizeGameBananaQuery(typed)), delay);
    return () => clearTimeout(timer);
  }, [typed]);
  const online = useCategoryMods(api, category, sort, `${about} ${term}`, section, game);
  const { records: found, complete, loading, failed, refused, more } = online;
  const listed = found.filter((mod) => !isGameBananaInstalled(records, mod.id, section));
  useEffect(() => {
    for (const mod of found) keepListedPicture(mod);
    onThumbs?.((current) => {
      const fresh = found.filter((mod) => mod.thumb && !current.has(mod.id));
      if (fresh.length === 0) return current;
      return new Map([...current, ...fresh.map((mod) => [mod.id, mod.thumb as string] as const)]);
    });
  }, [found, onThumbs]);

  return (
    <PanelGroup title="GameBanana">
      <PanelFind
        term={typed}
        onTerm={setTyped}
        sorts={GAMEBANANA_SORTS}
        sort={sort}
        onSort={setSort}
      />
      {list && listed.length > 0 ? (
        list(listed, sort)
      ) : (
        <PanelCards waiting={loading && listed.length === 0} testId="scene-web">
          {listed.map((mod) => (
            <PanelCard
              key={mod.id}
              name={mod.name}
              note={gameBananaSortFact(mod, sort)}
              image={mod.thumb}
              cover={<InstallCover mod={mod} install={install?.id === mod.id ? install : null} />}
              open={shown?.id === mod.id}
              onOpen={() => onShow(shown?.id === mod.id ? null : mod)}
            />
          ))}
        </PanelCards>
      )}
      {refused ? (
        <p className="panel-note" role="status">
          {refused}
        </p>
      ) : failed ? (
        <p className="panel-note" role="status">
          GameBanana didn't answer.{" "}
          <button type="button" className="panel-link" onClick={more}>
            Try again
          </button>
        </p>
      ) : complete && listed.length === 0 ? (
        <p className="panel-note" role="status">
          {term ? `Nothing found for "${term}".` : "Nothing here yet."}
        </p>
      ) : null}
      {complete || loading || failed || refused ? null : <PanelMore onMore={more} />}
    </PanelGroup>
  );
}
