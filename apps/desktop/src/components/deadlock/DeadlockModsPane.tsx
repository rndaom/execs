import { UploadSimple } from "@phosphor-icons/react";
import { useState } from "react";
import { useDownloadsBusy } from "../../deadlock-scene/downloads";
import type { DeadlockPageHost } from "../../deadlock-scene/panel/host";
import type {
  DeadlockGameInfoCheck,
  DeadlockGameinfo,
  DeadlockInstall,
  DeadlockLibrary,
  DeadlockModView,
  DeadlockSetupImportResult,
} from "../../lib/bridge";
import { useChecks, useSettled } from "../../lib/checks";
import { clashesNow, clashKeys } from "../../lib/deadlock-mod-checks";
import {
  type DeadlockModGroup,
  findDeadlockMods,
  groupDeadlockMods,
  modNames,
  modTrouble,
} from "../../lib/deadlock-mods-ui";
import {
  type DeadlockModsTask,
  deadlockInstalledFileIds,
  deadlockModAsBrowseRecord,
} from "../../lib/deadlock-ui";
import { useKeptPackPictures, usePackPictures } from "../../lib/pack-pictures";
import { Page, PageColumns } from "../../scene/panel/Page";
import { PanelFind, PanelGroup, PanelItem, PanelRows } from "../../scene/panel/Panel";
import { GameBananaBrowser } from "../GameBananaBrowser";
import { PackCell } from "../ModList";
import { DeadlockImportersPanel } from "./DeadlockImportersPanel";
import { UseDeadlocksGameinfo } from "./Gameinfo";
import "./mods.css";

/** From this many mods on, looking for one by eye takes long. */
const FIND_FROM = 8;

export function DeadlockModsPane({
  host,
  active,
  install,
  library,
  task,
  onTaskChange,
  onHero,
  onResetGameinfo,
  onOpenGameinfo,
  onChangeInstall,
  onBeforeSetupReplace,
  onSetupImported,
  onSetupImportFailed,
}: {
  host: DeadlockPageHost;
  active: boolean;
  install: DeadlockInstall;
  library: DeadlockLibrary | null;
  task: DeadlockModsTask;
  onTaskChange: (task: DeadlockModsTask) => void;
  /** Opens a hero's panel on Home. */
  onHero?: (hero: string) => void;
  onResetGameinfo: () => Promise<void>;
  onOpenGameinfo: () => void;
  onChangeInstall: () => void;
  onBeforeSetupReplace?: (next: () => void) => void;
  onSetupImported: (result: DeadlockSetupImportResult) => void;
  onSetupImportFailed?: () => void;
}) {
  const { api, detail, mods, blocked } = host;
  const downloading = useDownloadsBusy();
  const gameinfo = detail.gameinfoCheck ?? library?.gameinfo ?? null;
  const records = mods.list.map(deadlockModAsBrowseRecord);
  useKeptPackPictures(api, records);
  return (
    <Page
      title="Mods"
      testId="deadlock-settings-mods"
      actions={
        <button
          type="button"
          data-testid="deadlock-mods-import"
          className="btn btn-ghost"
          disabled={blocked !== null || downloading}
          title={blocked ?? (downloading ? "Finish or cancel the downloads first." : undefined)}
          onClick={() => void mods.importFile()}
        >
          <UploadSimple size={16} />
          Import mod…
        </button>
      }
      tabs={[
        { id: "installed", label: `Installed (${mods.list.length})` },
        { id: "browse", label: "Browse" },
        { id: "import", label: "Other managers" },
      ]}
      tab={task}
      onTab={(id) => onTaskChange(id as DeadlockModsTask)}
    >
      <div hidden={task !== "installed"} className="packs">
        <div className="packs-main">
          <Installed host={host} onBrowse={() => onTaskChange("browse")} onHero={onHero} />
        </div>
        <div className="packs-check">
          <Clashes host={host} />
          <GameFiles
            gameinfo={gameinfo}
            install={install}
            blocked={blocked}
            state={detail.gameinfo.state}
            modsOff={detail.gameinfo.modsOff}
            onOpen={onOpenGameinfo}
            onReset={onResetGameinfo}
            onChangeInstall={onChangeInstall}
          />
        </div>
      </div>

      <div hidden={task !== "browse"} className="mt-4">
        <GameBananaBrowser
          api={api}
          game="deadlock"
          active={active && task === "browse"}
          installed={records}
          installedFileIds={deadlockInstalledFileIds(mods.list)}
          locked={blocked !== null}
          running={blocked !== null}
          onInstall={(id, fileId, section, name) => mods.install({ id, section, name }, [fileId])}
          onInstallMany={(id, fileIds, section, name) =>
            mods.install({ id, section, name }, fileIds)
          }
          onManageInstalled={() => onTaskChange("installed")}
        />
      </div>

      <div hidden={task !== "import"}>
        <DeadlockImportersPanel
          api={api}
          active={active && task === "import"}
          profileId={library?.activeProfileId ?? null}
          running={blocked !== null}
          busy={false}
          onBeforeReplace={onBeforeSetupReplace}
          onImported={onSetupImported}
          onImportFailed={onSetupImportFailed}
        />
      </div>
    </Page>
  );
}

/** Every mod of the profile, by the hero it changes. */
function Installed({
  host: { mods, scene, blocked, portraitOf },
  onBrowse,
  onHero,
}: {
  host: DeadlockPageHost;
  onBrowse: () => void;
  onHero?: (hero: string) => void;
}) {
  const [term, setTerm] = useState("");
  const pictureOf = usePackPictures();
  const { list } = mods;
  if (list.length === 0)
    return (
      <PanelGroup>
        <div data-testid="deadlock-mods-empty">
          <p className="panel-note">Browse GameBanana or import a mod you already have.</p>
          <button type="button" className="panel-link mt-2" onClick={onBrowse}>
            Browse mods
          </button>
        </div>
      </PanelGroup>
    );
  const finds = list.length >= FIND_FROM;
  // The newest first: the order they win in is a matter for those that share files.
  const newest = [...list].sort((a, b) => b.installedAt - a.installedAt);
  const found = finds ? findDeadlockMods(newest, scene, term) : newest;
  const groups = groupDeadlockMods(found, scene);
  const pictured = list.some((mod) => pictureOf(deadlockModAsBrowseRecord(mod)));
  const nameOf = modNames(list);
  const cell = (mod: DeadlockModView) => {
    const record = deadlockModAsBrowseRecord(mod);
    return (
      <PackCell
        key={mod.id}
        mod={record}
        shown={nameOf(mod.id)}
        marked={false}
        picture={pictured ? (pictureOf(record) ?? null) : undefined}
        casual={modTrouble(mod)}
        selected={false}
        locked={blocked !== null}
        onSetEnabled={(enabled) =>
          void mods.change({ switches: [{ id: mod.id, enabled }] }, mod.name)
        }
        onRemove={() => mods.remove(mod)}
      />
    );
  };
  const group = ({ id, title, hero, mods: own }: DeadlockModGroup) => {
    const portrait = hero && portraitOf(hero);
    return (
      <PanelGroup
        key={id}
        title={title}
        picture={portrait ? <img src={portrait} alt="" /> : undefined}
        onOpen={hero && onHero ? () => onHero(hero) : undefined}
        action={
          hero && onHero ? (
            <button
              type="button"
              className="panel-link"
              aria-label={`Find mods for ${title}`}
              onClick={() => onHero(hero)}
            >
              Find mods
            </button>
          ) : undefined
        }
      >
        <ul className="pack-grid">{own.map(cell)}</ul>
      </PanelGroup>
    );
  };
  const heroes = groups.filter(({ hero }) => hero);
  return (
    <div data-testid="deadlock-mods-list">
      {finds ? (
        <div className="mt-4">
          <PanelFind term={term} placeholder="Search your mods" onTerm={setTerm} />
        </div>
      ) : null}
      {blocked ? <p className="panel-note">{blocked}</p> : null}
      {found.length === 0 ? <p className="panel-note">Nothing found for "{term.trim()}".</p> : null}
      {heroes.length > 0 ? (
        <div className="mod-heroes">
          <PageColumns flow>{heroes.map(group)}</PageColumns>
        </div>
      ) : null}
      {groups.filter(({ hero }) => !hero).map(group)}
    </div>
  );
}

/** The mods that bring the same files, and the way to pick the winners again. */
function Clashes({ host: { mods, detail } }: { host: DeadlockPageHost }) {
  const { store } = useChecks();
  const { keys, unsettle } = useSettled();
  const clashes = clashesNow(mods.list, detail.conflicts);
  if (clashes.length === 0) return null;
  const own = clashKeys(detail.id, clashes);
  const asked = own.some((key) => !keys.includes(key));
  return (
    <PanelGroup title="Mods with the same files">
      <p className="panel-note" data-testid="deadlock-mod-clashes">
        {clashes.length === 1 ? "1 pair." : `${clashes.length} pairs.`}{" "}
        <button
          type="button"
          className="panel-link"
          onClick={() => {
            if (!asked) unsettle(...own);
            store.open();
          }}
        >
          {asked ? "Choose which wins" : "Choose again"}
        </button>
      </p>
    </PanelGroup>
  );
}

/** What makes Deadlock load the mods, and where it is. */
function GameFiles({
  gameinfo,
  install,
  blocked,
  state,
  modsOff,
  onOpen,
  onReset,
  onChangeInstall,
}: {
  gameinfo: DeadlockGameInfoCheck | null;
  install: DeadlockInstall;
  blocked: string | null;
  state: DeadlockGameinfo["state"];
  modsOff: boolean;
  onOpen: () => void;
  onReset: () => Promise<void>;
  onChangeInstall: () => void;
}) {
  return (
    <PanelGroup title="Game files">
      <PanelRows>
        {gameinfo ? (
          <PanelItem
            testId="deadlock-gameinfo-card"
            name="gameinfo.gi"
            note={state === "yours" ? "Your own" : "Deadlock's own, with mods"}
            end={
              modsOff ? <span className="panel-note mt-0! text-warn">Mods don't load</span> : null
            }
          >
            <div className="panel-actions">
              <button type="button" className="panel-link" onClick={onOpen}>
                Open in Files
              </button>
              {state === "game" ? null : (
                <UseDeadlocksGameinfo className="panel-link" blocked={blocked} onReset={onReset} />
              )}
            </div>
          </PanelItem>
        ) : null}
        <PanelItem
          name="Deadlock folder"
          note={<span data-testid="deadlock-install-path">{install.path}</span>}
          end={
            <button
              type="button"
              data-testid="deadlock-change-install"
              className="panel-link"
              disabled={blocked !== null}
              onClick={onChangeInstall}
            >
              Change…
            </button>
          }
        />
        <PanelItem
          name="Deadlock build"
          end={
            <span data-testid="deadlock-client-version" className="panel-note tnum mt-0!">
              {install.clientVersion ?? "Unknown"}
            </span>
          }
        />
      </PanelRows>
    </PanelGroup>
  );
}
