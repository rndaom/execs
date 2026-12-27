import { Monitor } from "@phosphor-icons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HudBackupReview } from "../../components/HudBackupStorage";
import { Spinner, Tf2Mark } from "../../components/ui/Spinner";
import { useHudBackups } from "../../hooks/useHudBackups";
import { useOpenLink } from "../../hooks/useOpenLink";
import { draftRecordKey } from "../../hooks/useSeededDraft";
import { formatStorageBytes } from "../../lib/app-settings-ui";
import type {
  HudBackup,
  HudCatalogEntry,
  HudSchemaView,
  HudStat,
  HudUiState,
} from "../../lib/bridge";
import {
  applyHudInstallProgress,
  type HudInstallRun,
  hudInstallLabel,
} from "../../lib/hud-install-ui";
import {
  canInstallHud,
  filterHudCatalog,
  HUD_SORTS,
  type HudSort,
  hudAuthorCopy,
  hudCatalogMatch,
  hudDisplayName,
  hudHasOptions,
  hudRankCopy,
  hudShownName,
  sortHudCatalog,
} from "../../lib/hud-ui";
import { HudOptions } from "./HudOptions";
import { HudPictures } from "./HudPictures";
import type { PanelHost } from "./host";
import {
  Panel,
  PanelCard,
  PanelCards,
  PanelCover,
  PanelFind,
  PanelFoot,
  PanelGroup,
  PanelLinks,
  PanelMore,
  PanelRow,
  PanelRows,
} from "./Panel";
import {
  type HudChoice,
  type HudSaving,
  STEP_DELAY,
  sameHudChoice,
  useHudLook,
} from "./useHudLook";

// biome-ignore lint/suspicious/noConfusingVoidType: only an explicit true confirms that something changed.
type HudWrite = Promise<unknown> | void;

export type HudPanelPane = {
  profileId: string | null;
  catalog: HudCatalogEntry[];
  catalogLoading: boolean;
  catalogError: string | null;
  catalogWarning?: string | null;
  /** Popularity and recency per id; empty until they have loaded. */
  stats: Record<string, HudStat>;
  statsLoading?: boolean;
  statsError?: string | null;
  state: HudUiState;
  stateLoading?: boolean;
  stateError?: string | null;
  /** The HUD being saved right now, wherever that was started. */
  saving: HudSaving | null;
  schema: HudSchemaView | null;
  schemaLoading?: boolean;
  schemaError?: string | null;
  /** Reads the profile's HUD and its options again. */
  onRetryLocal: () => HudWrite;
  /** Reads the list of HUDs and its numbers again. */
  onRefresh: () => void;
  /** Makes it the profile's one HUD; null is TF2's own. */
  onUse: (id: string | null) => Promise<boolean>;
  /** Makes a kept copy the profile's HUD. */
  onUseCopy: (copy: HudBackup) => Promise<boolean>;
  onUpdate: () => HudWrite;
  onMatch: (id: string) => void;
  /** Saves what `take` returns when the write begins, if anything. */
  onApplyOptions: (take: () => Record<string, string> | null) => Promise<unknown>;
  onImportArchive: () => Promise<boolean>;
  onImportFolder: () => Promise<boolean>;
  /** The last import was refused because it isn't a HUD; it may be a mod. */
  modsImportHint?: string | null;
  onOpenMods?: () => void;
  onDismissModsImportHint?: () => void;
};

const TABS = [
  { id: "huds", label: "HUDs" },
  { id: "options", label: "Options" },
];
/** Rows of what was looked at before; the list below has all of them. */
const MAX_SEEN = 3;
const CARDS_AT_ONCE = 24;
const STOCK: HudChoice = { kind: "stock" };
const LOADING = "Wait for the profile's HUD to load.";

const choiceOf = (entry: HudCatalogEntry): HudChoice => ({
  kind: canInstallHud(entry) ? "hud" : "page",
  id: entry.id,
});
const sameId = (a: string | null | undefined, b: string | null | undefined) =>
  a?.toLowerCase() === b?.toLowerCase();

function hasPictures(entry: HudCatalogEntry): boolean {
  return entry.screenshots.length > 0 || entry.album !== null || entry.banner !== null;
}

function Retry({ onClick, children = "Try again" }: { onClick: () => void; children?: ReactNode }) {
  return (
    <button type="button" className="panel-link" onClick={onClick}>
      {children}
    </button>
  );
}

/** Every HUD there is, each shown in the scene when it is clicked, and the profile's own options. */
export function HudPanel({ host, pane }: { host: PanelHost; pane: HudPanelPane }) {
  const { api, blocked } = host;
  const openLink = useOpenLink(api.openExternal);
  const { catalog, state, schema, stats, profileId } = pane;
  const installed = state.installed;

  // An option that is not saved yet is what the player comes back for.
  const [chosenTab, setTab] = useState(host.hudOptions.unsaved ? "options" : "huds");
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState<HudSort>("downloads");
  const [limit, setLimit] = useState(CARDS_AT_ONCE);
  const [pictures, setPictures] = useState(false);
  const [importing, setImporting] = useState(false);
  const { saving } = pane;
  /** How far the HUD being saved is, by the app's own steps. */
  const [work, setWork] = useState<HudInstallRun | null>(null);
  const savingId = saving?.kind === "hud" ? saving.id : null;
  useEffect(() => setWork(savingId === null ? null : { id: savingId, step: null }), [savingId]);
  const list = useRef<HTMLDivElement | null>(null);

  /* ---- the HUD in the scene ---- */

  const latest = useRef(savingId);
  latest.current = savingId;
  const lookApi = useMemo(
    () => ({
      previewHud: api.previewHud,
      onHudInstallProgress: api.onHudInstallProgress,
      // Looking at another HUD must not stop the download of the one being saved.
      cancelHudDownload: async (id: string) => {
        if (!sameId(id, latest.current)) await api.cancelHudDownload(id);
      },
    }),
    [api],
  );
  const { shown, download, failed, show, tryOn, onProgress } = useHudLook(lookApi, host.hud.show);
  const shownNow = useRef(shown);
  shownNow.current = shown;
  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    void api
      .onHudInstallProgress((progress) => {
        onProgress(progress);
        setWork((run) => applyHudInstallProgress(run, progress));
      })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      gone = true;
      stop?.();
    };
  }, [api, onProgress]);

  const entryOf = (id: string | null | undefined) =>
    id ? (catalog.find((entry) => sameId(entry.id, id)) ?? null) : null;
  const installedEntry = entryOf(installed?.id);
  const installedName = installed ? hudShownName(catalog, installed.id) : "";
  const isOwn = (choice: HudChoice) =>
    choice.kind === "stock"
      ? installed === null
      : choice.kind !== "copy" && sameId(choice.id, installed?.id);

  const stepping = useRef(false);
  const look = (choice: HudChoice) => {
    const delay = stepping.current ? STEP_DELAY : 0;
    if (isOwn(choice)) {
      setPictures(false);
      show(null);
    } else if (sameHudChoice(choice, shown)) {
      // Again puts the profile's own back, but not a double click on a download.
      if (!download) show(null);
    } else {
      setPictures(false);
      show(choice, delay);
    }
  };

  /* ---- copies and HUDs seen before ---- */

  const backups = useHudBackups(api, blocked === null, catalog);
  const { load: loadBackups } = backups;
  const installedKey = `${profileId}|${installed?.id ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another HUD can have left a copy.
  useEffect(() => void loadBackups(), [installedKey, loadBackups]);
  const copies = backups.report?.backups ?? [];
  const copyOf = (id: string) => copies.find((copy) => copy.id === id) ?? null;

  // Read once, so that the list below never moves under the pointer.
  const [seen, setSeen] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    api
      .listHudPreviews()
      .then((previews) => {
        if (!cancelled) setSeen(previews.map(({ id }) => id));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);
  const seenEntries = seen
    .filter((id) => !sameId(id, installed?.id))
    .flatMap((id) => entryOf(id) ?? [])
    .slice(0, MAX_SEEN);

  /* ---- options ---- */

  const { options, set: setOption, unsaved } = host.hudOptions;

  const hasOptions =
    installed !== null &&
    (!!pane.schemaLoading ||
      !!pane.schemaError ||
      (state.schemaSupported && hudHasOptions(schema)));
  const tab = hasOptions ? chosenTab : "huds";

  /* ---- changing the profile's HUD ---- */

  const savingCopy = saving?.kind === "copy" ? copyOf(saving.id) : null;
  const savingName =
    saving?.kind === "stock"
      ? "TF2's own HUD"
      : savingCopy
        ? backups.nameOf(savingCopy)
        : saving?.kind === "hud"
          ? hudShownName(catalog, saving.id)
          : "the new HUD";
  const isSaving = (choice: HudChoice) =>
    saving !== null &&
    saving.kind === choice.kind &&
    ("id" in saving && "id" in choice ? sameId(saving.id, choice.id) : true);
  const savingWord = work?.step === "downloading" ? "Downloading…" : "Saving…";
  const locked =
    blocked ??
    (saving
      ? `Wait for ${savingName} to be saved.`
      : pane.stateLoading
        ? LOADING
        : pane.stateError
          ? "The profile's HUD could not be read."
          : unsaved
            ? "Wait for the options to finish saving."
            : null);

  const change = async (save: () => Promise<boolean>) => {
    const chosen = shownNow.current;
    // The save itself reports why it failed.
    const saved = await save().catch(() => false);
    // Another one may have been clicked in the meantime.
    if (saved && sameHudChoice(shownNow.current, chosen)) {
      setPictures(false);
      show(null);
    }
  };
  const bringIn = (read: () => Promise<boolean>) => {
    setImporting(false);
    void change(read);
  };
  const use = (choice: HudChoice) => {
    if (locked) return;
    if (choice.kind === "stock") void change(() => pane.onUse(null));
    else if (choice.kind === "hud") void change(() => pane.onUse(choice.id));
    else if (choice.kind === "copy") {
      const copy = copyOf(choice.id);
      if (copy) void change(() => pane.onUseCopy(copy));
    }
  };
  // The profile's HUD is read again now and then; a click in that moment waits for it.
  const [asked, setAsked] = useState<HudChoice | null>(null);
  const willUse = asked !== null && sameHudChoice(asked, shown);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the end of the wait uses it.
  useEffect(() => {
    if (!asked || (willUse && locked === LOADING)) return;
    setAsked(null);
    if (willUse) use(asked);
  }, [asked, locked, willUse]);

  /* ---- the list ---- */

  const matching = useMemo(() => filterHudCatalog(catalog, term), [catalog, term]);
  const sorted = useMemo(() => sortHudCatalog(matching, stats, sort), [matching, stats, sort]);
  const uncounted = matching.length - sorted.length;
  // Counting has not started, so an order now would only change under the pointer.
  const waiting =
    (pane.catalogLoading && catalog.length === 0) ||
    (sort !== "name" && !!pane.statsLoading && sorted.length === 0 && matching.length > 0);
  const more = () => setLimit((count) => (count < sorted.length ? count + CARDS_AT_ONCE : count));

  // The arrow keys go through everything that can be clicked, in the order it is on screen.
  const huds = tab === "huds";
  useEffect(() => {
    const box = list.current;
    if (!box || !huds) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      const buttons = [
        ...box.querySelectorAll<HTMLButtonElement>("button.panel-row, .panel-cards > button"),
      ];
      const from = event.target as HTMLElement;
      let next: HTMLButtonElement | undefined;
      if (from.tagName === "INPUT") {
        if (event.key === "ArrowUp") return;
        next = buttons.find((button) => !button.classList.contains("panel-row"));
      } else {
        let at = buttons.indexOf(from as HTMLButtonElement);
        if (at < 0)
          at = buttons.findIndex((button) =>
            button.matches('[aria-current="true"], .panel-cards > [aria-pressed="true"]'),
          );
        next = buttons[event.key === "ArrowDown" ? at + 1 : Math.max(0, at - 1)];
        if (next === buttons[at]) return;
      }
      if (!next) return;
      event.preventDefault();
      next.focus();
      stepping.current = true;
      next.click();
      stepping.current = false;
    };
    box.addEventListener("keydown", onKey);
    return () => box.removeEventListener("keydown", onKey);
  }, [huds]);

  /* ---- what is shown, below the list and beside it ---- */

  const shownEntry = shown?.kind === "hud" || shown?.kind === "page" ? entryOf(shown.id) : null;
  const shownCopy = shown?.kind === "copy" ? copyOf(shown.id) : null;
  // A copy that was deleted can't be shown any longer.
  const lostCopy = shown?.kind === "copy" && backups.report !== null && !shownCopy;
  useEffect(() => {
    if (lostCopy) show(null);
  }, [lostCopy, show]);
  const pageOnly = shown?.kind === "page" ? shown.id : null;
  // Its author's pictures are all there is to see of it.
  useEffect(() => {
    if (pageOnly !== null) setPictures(true);
  }, [pageOnly]);
  const picturesOf = pictures && shownEntry && hasPictures(shownEntry) ? shownEntry : null;
  const { onAside } = host;
  const picturesButton = useRef<HTMLButtonElement | null>(null);
  const closePictures = useCallback(() => {
    // The keyboard goes back to what opened them, unless it is in the list.
    if (document.activeElement?.closest(".scene-aside")) picturesButton.current?.focus();
    setPictures(false);
  }, []);
  useEffect(() => {
    if (!picturesOf) return;
    onAside(
      <HudPictures
        key={picturesOf.id}
        api={api}
        entry={picturesOf}
        stat={stats[picturesOf.id.toLowerCase()] ?? stats[picturesOf.id]}
        onOpen={(url) => void openLink(url)}
        onClose={closePictures}
      />,
      closePictures,
    );
    return () => onAside(null);
  }, [api, picturesOf, stats, onAside, openLink, closePictures]);

  const selectTab = (next: string) => {
    setTab(next);
    // The options are the profile's own HUD's, so that is what shows with them.
    if (next === "options" && shown) {
      setPictures(false);
      show(null);
    }
  };

  const useButton = shown ? (
    <button
      type="button"
      className="btn btn-primary"
      disabled={willUse || (locked !== null && locked !== LOADING)}
      title={locked ?? undefined}
      onClick={() => setAsked(shown)}
    >
      {willUse || isSaving(shown) ? savingWord : "Use this HUD"}
    </button>
  ) : null;
  const match = hudCatalogMatch(catalog, state);
  /** What a newer version of the profile's HUD takes, or finding out whether there is one. */
  const updateButton = (className: string) =>
    work?.step === "downloading" && sameId(work.id, installed?.id) ? (
      <button
        type="button"
        className={className.replace("primary", "ghost")}
        onClick={() => void api.cancelHudDownload(work.id).catch(() => {})}
      >
        Cancel
      </button>
    ) : state.updateAvailable || match ? (
      <button
        type="button"
        className={className}
        disabled={locked !== null}
        title={locked ?? undefined}
        onClick={() =>
          state.updateAvailable ? void pane.onUpdate() : match && pane.onMatch(match.id)
        }
      >
        {installed && isSaving({ kind: "hud", id: installed.id })
          ? savingWord
          : state.updateAvailable
            ? "Update"
            : "Get updates"}
      </button>
    ) : null;
  const cancelable =
    download ?? (work?.step === "downloading" && shown && isSaving(shown) ? work : null);
  const foot = shown ? (
    <PanelFoot
      name={
        shownEntry
          ? hudDisplayName(shownEntry)
          : shownCopy
            ? backups.nameOf(shownCopy)
            : shown.kind === "stock"
              ? "TF2's own"
              : ""
      }
      note={
        blocked && !pageOnly
          ? blocked
          : saving && shown && !pageOnly && !isSaving(shown)
            ? locked
            : shownEntry
              ? `${hudAuthorCopy(shownEntry)}${pageOnly ? " · only on its page" : ""}`
              : shownCopy
                ? copyNote(shownCopy)
                : null
      }
      problem={pageOnly ? null : (failed?.reason ?? null)}
      links={
        shownEntry ? (
          <>
            {hasPictures(shownEntry) ? (
              <button
                ref={picturesButton}
                type="button"
                className="panel-link"
                aria-expanded={pictures}
                onClick={() => setPictures(!pictures)}
              >
                {pictures ? "Hide pictures" : "Pictures"}
              </button>
            ) : null}
            {pageOnly ? null : (
              <button
                type="button"
                className="panel-link"
                onClick={() => void openLink(shownEntry.repo)}
              >
                Author's page
              </button>
            )}
            <button
              type="button"
              className="panel-link"
              onClick={() => void openLink(shownEntry.comfigUrl)}
            >
              comfig.app
            </button>
          </>
        ) : shownCopy ? (
          <button
            type="button"
            className="panel-link"
            disabled={backups.busy || blocked !== null}
            onClick={() => backups.setReview({ backup: shownCopy, action: "restore" })}
          >
            Save its files…
          </button>
        ) : null
      }
    >
      {pageOnly && shownEntry ? (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void openLink(shownEntry.repo)}
        >
          Author's page
        </button>
      ) : cancelable ? (
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() =>
            download ? show(null) : void api.cancelHudDownload(cancelable.id).catch(() => {})
          }
        >
          Cancel
        </button>
      ) : failed?.at === "download" ? (
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            show(shown);
          }}
        >
          Try again
        </button>
      ) : (
        useButton
      )}
    </PanelFoot>
  ) : installed && tab === "huds" && (state.updateAvailable || match) ? (
    <PanelFoot
      name={installedName}
      note={
        blocked ??
        (state.updateAvailable
          ? "Update available"
          : match
            ? `Looks like ${hudDisplayName(match)} from the list`
            : null)
      }
    >
      {updateButton("btn btn-primary")}
    </PanelFoot>
  ) : null;

  /** What a row says and shows, which is the save while its HUD is being saved. */
  const rowOf = (choice: HudChoice, note: string | null, picture: ReactNode) =>
    isSaving(choice) ? { note: savingWord, picture: <Spinner size={22} /> } : { note, picture };
  const own = !shown;
  return (
    <>
      <Panel
        title="HUD"
        back="Close"
        onBack={host.onBack}
        tabs={hasOptions ? TABS : undefined}
        tab={tab}
        onTab={selectTab}
        foot={foot}
        scrollRef={list}
      >
        {pane.stateError ? (
          <p className="panel-note" role="alert">
            The profile's HUD didn't load. {pane.stateError}{" "}
            <Retry onClick={() => void pane.onRetryLocal()} />
          </p>
        ) : null}
        {huds ? (
          <>
            <PanelRows testId="hud-rows">
              <PanelRow
                name="TF2's own"
                {...rowOf(STOCK, null, <Tf2Mark size={30} />)}
                on={!installed && !pane.stateLoading && !pane.stateError}
                shown={shown ? shown.kind === "stock" : !installed}
                blocked={null}
                onPick={() => look(STOCK)}
                onTry={(here) => tryOn(installed ? STOCK : null, here)}
              />
              {installed ? (
                <PanelRow
                  name={installedName}
                  {...rowOf(
                    { kind: "hud", id: installed.id },
                    state.updateAvailable
                      ? "Update available"
                      : installedEntry
                        ? hudAuthorCopy(installedEntry)
                        : null,
                    <Banner entry={installedEntry} />,
                  )}
                  on
                  shown={own}
                  blocked={null}
                  onPick={() => look({ kind: "hud", id: installed.id })}
                  onTry={(here) => tryOn(null, here && shown !== null)}
                />
              ) : null}
              {copies.map((copy) => {
                const choice: HudChoice = { kind: "copy", id: copy.id };
                return (
                  <PanelRow
                    key={copy.id}
                    name={backups.nameOf(copy)}
                    {...rowOf(choice, copyNote(copy), <Banner entry={entryOf(copy.name)} />)}
                    on={false}
                    shown={sameHudChoice(shown, choice)}
                    blocked={null}
                    removeBlocked={
                      blocked ?? (backups.busy || backups.loading ? "Wait a moment." : null)
                    }
                    removeWord="Delete"
                    onPick={() => look(choice)}
                    onTry={(here) => tryOn(choice, here)}
                    onRemove={() => backups.setReview({ backup: copy, action: "delete" })}
                  />
                );
              })}
              {seenEntries.map((entry) => {
                const choice: HudChoice = { kind: "hud", id: entry.id };
                return (
                  <PanelRow
                    key={entry.id}
                    name={hudDisplayName(entry)}
                    {...rowOf(choice, "Seen before", <Banner entry={entry} />)}
                    on={false}
                    shown={sameHudChoice(shown, choice)}
                    blocked={null}
                    onPick={() => look(choice)}
                    onTry={(here) => tryOn(choice, here)}
                  />
                );
              })}
            </PanelRows>
            {backups.unread ? (
              <p className="panel-note" role="status">
                Kept copies can't be read. <Retry onClick={() => void backups.load()} />
              </p>
            ) : backups.report && backups.report.unreadable.length > 0 ? (
              <p className="panel-note" role="status">
                Some kept copies can't be read: {backups.report.unreadable.join(", ")}.{" "}
                <Retry onClick={() => void backups.load()} />
              </p>
            ) : null}
            {backups.error ? (
              <p className="panel-note" role="alert">
                {backups.error}
              </p>
            ) : backups.result ? (
              <p className="panel-note" role="status">
                {backups.result}
              </p>
            ) : null}
            {installed && state.catalogUnavailable && !pane.catalogError && !pane.catalogLoading ? (
              <p className="panel-note">
                Updates couldn't be checked. <Retry onClick={pane.onRefresh} />
              </p>
            ) : null}
            <PanelGroup
              title="All HUDs"
              action={
                <span className="panel-actions">
                  <button
                    type="button"
                    className="panel-link"
                    aria-expanded={importing}
                    onClick={() => setImporting(!importing)}
                  >
                    Import…
                  </button>
                  <button
                    type="button"
                    className="panel-link"
                    disabled={pane.catalogLoading}
                    onClick={pane.onRefresh}
                  >
                    {pane.catalogLoading && catalog.length > 0 ? "Refreshing…" : "Refresh"}
                  </button>
                </span>
              }
            >
              {importing ? (
                <PanelLinks label={installed ? `In place of ${installedName}` : "Import"}>
                  <button
                    type="button"
                    className="panel-link"
                    disabled={locked !== null}
                    title={locked ?? undefined}
                    onClick={() => bringIn(pane.onImportArchive)}
                  >
                    ZIP, 7z or RAR
                  </button>
                  <button
                    type="button"
                    className="panel-link"
                    disabled={locked !== null}
                    title={locked ?? undefined}
                    onClick={() => bringIn(pane.onImportFolder)}
                  >
                    Folder
                  </button>
                </PanelLinks>
              ) : null}
              {pane.modsImportHint ? (
                <p className="panel-note" role="alert">
                  That isn't a HUD: it has no info.vdf.{" "}
                  {pane.onOpenMods ? <Retry onClick={pane.onOpenMods}>Open Mods</Retry> : null}{" "}
                  {pane.onDismissModsImportHint ? (
                    <Retry onClick={pane.onDismissModsImportHint}>Dismiss</Retry>
                  ) : null}
                </p>
              ) : null}
              <PanelFind
                term={term}
                placeholder="Search HUDs"
                onTerm={(next) => {
                  setTerm(next);
                  setLimit(CARDS_AT_ONCE);
                }}
                sorts={HUD_SORTS}
                sort={sort}
                onSort={(next) => {
                  setSort(next);
                  setLimit(CARDS_AT_ONCE);
                }}
              />
              {pane.catalogError ? (
                <p className="panel-note" role="alert">
                  The list of HUDs didn't load. <Retry onClick={pane.onRefresh} />
                </p>
              ) : pane.catalogWarning ? (
                <p className="panel-note" role="status">
                  {pane.catalogWarning}
                </p>
              ) : null}
              {pane.statsError && sort !== "name" ? (
                <p className="panel-note" role="status">
                  Some numbers didn't load. <Retry onClick={pane.onRefresh} />
                </p>
              ) : null}
              <PanelCards testId="hud-cards" waiting={waiting}>
                {sorted.slice(0, limit).map((entry) => {
                  const choice = choiceOf(entry);
                  const isShown =
                    (shown?.kind === "hud" || shown?.kind === "page") && shown.id === entry.id;
                  const onItsWay = isShown ? download : null;
                  return (
                    <PanelCard
                      key={entry.id}
                      name={hudDisplayName(entry)}
                      note={
                        hudRankCopy(stats[entry.id.toLowerCase()] ?? stats[entry.id], sort) ??
                        hudAuthorCopy(entry)
                      }
                      image={entry.banner}
                      cover={
                        onItsWay ? (
                          <PanelCover label={hudInstallLabel(onItsWay)} />
                        ) : isSaving(choice) ? (
                          <PanelCover
                            label={work?.step === "downloading" ? "Downloading" : "Saving"}
                          />
                        ) : null
                      }
                      on={sameId(entry.id, installed?.id)}
                      open={isShown}
                      onOpen={() => look(choice)}
                    />
                  );
                })}
              </PanelCards>
              {limit < sorted.length ? <PanelMore key={limit} onMore={more} /> : null}
              {!waiting && matching.length === 0 && !pane.catalogError ? (
                <p className="panel-note">
                  {term.trim() ? `Nothing found for "${term.trim()}".` : "No HUDs yet."}
                </p>
              ) : null}
              {!waiting && uncounted > 0 ? (
                <p className="panel-note">
                  {uncounted} {uncounted === 1 ? "HUD has" : "HUDs have"} no{" "}
                  {sort === "updated" ? "date" : `count of ${sort}`}.{" "}
                  <Retry onClick={() => setSort("name")}>Show A to Z</Retry>
                </p>
              ) : null}
              {catalog.length > 0 ? (
                <p className="panel-note">
                  List by{" "}
                  <Retry onClick={() => void openLink("https://github.com/mastercomfig/hud-db")}>
                    hud-db
                  </Retry>
                  , numbers by{" "}
                  <Retry onClick={() => void openLink("https://tf2huds.dev/huds")}>TF2 HUDs</Retry>
                </p>
              ) : null}
            </PanelGroup>
          </>
        ) : (
          <>
            {installed ? (
              <PanelGroup title={installedName} action={updateButton("panel-link")}>
                {match ? (
                  <p className="panel-note">It looks like {hudDisplayName(match)} from the list.</p>
                ) : null}
                {state.catalogUnavailable ? (
                  <p className="panel-note">
                    Updates couldn't be checked. <Retry onClick={pane.onRefresh} />
                  </p>
                ) : null}
                {pane.schemaLoading ? (
                  <p className="panel-note" role="status">
                    Loading options…
                  </p>
                ) : pane.schemaError ? (
                  <p className="panel-note" role="alert">
                    The options didn't load. {pane.schemaError}{" "}
                    <Retry onClick={() => void pane.onRetryLocal()} />
                  </p>
                ) : null}
              </PanelGroup>
            ) : null}
            {schema ? (
              <>
                <HudOptions
                  key={draftRecordKey(profileId, installed?.id ?? "")}
                  schema={schema}
                  draft={options}
                  onChange={setOption}
                  readFont={api.sceneHudFont}
                />
                <p className="panel-note">
                  Options by{" "}
                  <Retry
                    onClick={() => void openLink("https://github.com/CriticalFlaw/TF2HUD.Editor")}
                  >
                    TF2HUD.Editor
                  </Retry>
                  {schema.author ? `, HUD by ${schema.author}` : null}
                </p>
              </>
            ) : null}
          </>
        )}
      </Panel>
      <HudBackupReview backups={backups} onConfirm={() => void backups.perform()} />
    </>
  );
}

function copyNote(copy: HudBackup): string {
  const size = formatStorageBytes(copy.bytes);
  return copy.modifiedAt === null
    ? size
    : `${size} · ${new Date(copy.modifiedAt * 1000).toLocaleDateString()}`;
}

function Banner({ entry }: { entry: HudCatalogEntry | null }) {
  const [broken, setBroken] = useState<string | null>(null);
  const source = entry?.banner ?? null;
  return source && source !== broken ? (
    <img src={source} alt="" loading="lazy" onError={() => setBroken(source)} />
  ) : (
    <Monitor size={24} aria-hidden="true" />
  );
}
