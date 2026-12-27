import {
  ArrowClockwise,
  MagnifyingGlass,
  SlidersHorizontal,
  SpeakerHigh,
  SpeakerSlash,
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useGameBananaAudioPreview } from "../hooks/useGameBananaAudioPreview";
import { useGameBananaBrowser } from "../hooks/useGameBananaBrowser";
import { useOpenLink } from "../hooks/useOpenLink";
import type { Api } from "../lib/api";
import type {
  GameBananaDownloadVariant,
  GameBananaFileUse,
  GameBananaInstallProgress,
  GameBananaMod,
  GameBananaSection,
  ModRecord,
} from "../lib/bridge";
import type { GameId } from "../lib/game";
import {
  DEADLOCK_GAMEBANANA_SORTS,
  GAMEBANANA_SECTIONS,
  GAMEBANANA_SORTS,
  gameBananaDefaultVariant,
  gameBananaMetaLine,
  gameBananaOpensPictures,
  gameBananaPager,
  gameBananaPageScopeNote,
  gameBananaSortFact,
  gameBananaSoundSlot,
  gameBananaTotalLabel,
  gameBananaVariantFacts,
  gameBananaVariantOversized,
  modLimitLabelForGame,
  oversizedModRoute,
} from "../lib/gamebanana-browser-ui";
import { hudIdFromName } from "../lib/hud-ui";
import { foldCategories, isGameBananaInstalled, type ModInstallResult } from "../lib/mods-ui";
import { DEFAULT_PREVIEW_VOLUME } from "../lib/sound-library";
import { ModPictures } from "../scene/ModPictures";
import type { SceneInstall } from "../scene/useSceneInstall";
import { GameBananaCard, type GameBananaInstallState } from "./GameBananaCard";
import { GameBananaPagination } from "./GameBananaPagination";
import { Alert } from "./ui/Alert";
import { Modal } from "./ui/Modal";
import { OptionTile } from "./ui/OptionTile";
import { Segmented } from "./ui/Segmented";
import { Loading } from "./ui/Spinner";
import { Switch } from "./ui/Switch";

const ALL = "all";
const MORE = "more";

/** One of a few choices: words with a dot in TF2, a segmented control in Deadlock. */
function Choice<Id extends string>({
  game,
  label,
  testIdPrefix,
  options,
  value,
  onChange,
}: {
  game: GameId;
  label: string;
  testIdPrefix: string;
  options: { id: Id; label: string }[];
  value: Id;
  onChange: (id: Id) => void;
}) {
  if (game === "deadlock")
    return (
      <Segmented
        size="sm"
        label={label}
        testIdPrefix={testIdPrefix}
        options={options}
        value={value}
        onChange={onChange}
      />
    );
  return (
    <nav className="panel-tabs" aria-label={label}>
      {options.map(({ id, label: name }) => (
        <button
          key={id}
          type="button"
          data-testid={`${testIdPrefix}-${id}`}
          aria-pressed={id === value}
          onClick={() => onChange(id)}
        >
          {name}
        </button>
      ))}
    </nav>
  );
}

function listingKey(mod: GameBananaMod): string {
  return `${mod.section}:${mod.id}`;
}

function fileUseOf(mod: GameBananaMod, game: GameId): GameBananaFileUse {
  if (game === "deadlock") return "pack";
  if (mod.route === "hud") return "hud";
  return gameBananaSoundSlot(mod) ? "sound" : "pack";
}

/** Search and install GameBanana listings without coupling presentation to request state. */
export function GameBananaBrowser({
  api,
  active,
  installed,
  locked,
  running,
  game = "tf2",
  initialSection,
  lockedSection,
  rootCategory,
  searchPlaceholder,
  sourceUrl,
  previewData = false,
  onInstall,
  onInstallMany,
  onUseInSounds,
  onInstallHud,
  installedHud = null,
  installedFileIds,
  onOpenHud,
  onManageInstalled,
}: {
  api: Api;
  /** The Browse task and the parent Mods pane are both visible. */
  active: boolean;
  /** The profile's own packs, so a listing can read as already installed. */
  installed: ModRecord[];
  locked: boolean;
  running: boolean;
  game?: GameId;
  /** Starting GameBanana section when the switcher is shown. */
  initialSection?: GameBananaSection;
  /** Locks the browser to one GameBanana section and hides the Mods/Sounds switcher. */
  lockedSection?: GameBananaSection;
  /** Optional parent category id that scopes "All" results and loads its subcategories. */
  rootCategory?: number;
  /** Optional override for the search box placeholder. */
  searchPlaceholder?: string;
  /** Optional override for the GameBanana attribution link at the bottom of the browser. */
  sourceUrl?: string;
  previewData?: boolean;
  /** Resolves after both the install and profile reload complete. */
  onInstall: (
    id: number,
    fileId: number,
    section: GameBananaSection,
    name: string,
  ) => Promise<ModInstallResult>;
  /** Installs one or more selected GameBanana files from the same listing. */
  onInstallMany?: (
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  /**
   * Prepares a hit or kill sound upload and opens it in Sounds. Resolves true
   * once handed over, or with the reason it could not be prepared.
   */
  onUseInSounds?: (mod: GameBananaMod, fileId: number) => Promise<true | { failed: string }>;
  /**
   * Installs a HUD listing as the profile's HUD. Resolves true once installed,
   * or with the reason it could not be.
   */
  onInstallHud?: (mod: GameBananaMod, fileId: number) => Promise<ModInstallResult>;
  /** The profile's HUD, so its listing reads as installed and a new one as a replacement. */
  installedHud?: { id: string; name: string } | null;
  /** File IDs already installed per listing (`${section}:${id}`). */
  installedFileIds?: ReadonlyMap<string, ReadonlySet<number>>;
  onOpenHud?: () => void;
  onManageInstalled?: () => void;
}) {
  const page = game !== "deadlock";
  const retryHint = `${page ? "Try again" : "Retry"} is available on its card.`;
  const openLink = useOpenLink();
  const browser = useGameBananaBrowser({
    api,
    active,
    game,
    initialSection,
    lockedSection,
    rootCategory,
  });
  const audioPreview = useGameBananaAudioPreview({ api, active });
  const [moreOpen, setMoreOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Sounds and mods number their listings separately; `key` keeps them apart.
  const [install, setInstall] = useState<{
    key: string;
    state: GameBananaInstallState;
    reason?: string;
    progress?: GameBananaInstallProgress;
    /** What a cancel stops, or what a finished download installs. */
    fileIds?: number[];
    kept?: boolean;
  } | null>(null);
  const installing = install?.state === "installing";
  const [announcement, setAnnouncement] = useState("");
  /** The listing whose pictures are open, and the author's files once there is a choice. */
  const [viewed, setViewed] = useState<GameBananaMod | null>(null);
  const [files, setFiles] = useState<{
    key: string;
    variants: GameBananaDownloadVariant[];
  } | null>(null);
  /** Deadlock's own file choice, where one listing can bring several packs. */
  const [chooser, setChooser] = useState<{
    mod: GameBananaMod;
    variants: GameBananaDownloadVariant[];
    selectedIds: number[];
  } | null>(null);
  const choiceToken = useRef(0);
  const focusAfterPage = useRef(false);
  const resultsRef = useRef<HTMLDivElement | null>(null);

  function goToPage(next: number) {
    focusAfterPage.current = true;
    audioPreview.stop();
    browser.goToPage(next);
  }

  async function prepareInstall(mod: GameBananaMod) {
    if (installing) return;
    const token = ++choiceToken.current;
    const key = listingKey(mod);
    setFiles(null);
    setInstall({ key, state: "loading" });
    setAnnouncement(`Loading files for ${mod.name}.`);
    try {
      const variants =
        game === "tf2"
          ? await api.gameBananaDownloadVariants(mod.id, mod.section, fileUseOf(mod, game))
          : await api.gameBananaDownloadVariants(mod.id, mod.section, fileUseOf(mod, game), game);
      if (token !== choiceToken.current) return;
      if (page) {
        const only = gameBananaDefaultVariant(variants);
        if (only !== null) {
          await installMod(mod, [only]);
        } else if (variants.length === 0) {
          setInstall({ key, state: "failed", reason: "its author has no files here." });
          setAnnouncement(`${mod.name} has no files.`);
        } else {
          setInstall(null);
          setFiles({ key, variants });
          setViewed(mod);
          setAnnouncement(`Choose a file for ${mod.name}.`);
        }
        return;
      }
      const installedSet = installedFileIds?.get(key);
      let initialSelected: number[];
      if (installedSet && installedSet.size > 0) {
        const remaining = variants.filter((v) => v.supported && !installedSet.has(v.id));
        initialSelected = remaining.length === 1 ? [remaining[0].id] : [];
      } else {
        const fallback = gameBananaDefaultVariant(variants);
        initialSelected = fallback !== null ? [fallback] : [];
      }
      setChooser({ mod, variants, selectedIds: initialSelected });
      setInstall(null);
      setAnnouncement(
        variants.length > 1 ? `Choose files for ${mod.name}.` : `Choose a file for ${mod.name}.`,
      );
    } catch {
      if (token !== choiceToken.current) return;
      setInstall({ key, state: "load-failed" });
      setAnnouncement(`Could not load files for ${mod.name}. ${retryHint}`);
    }
  }

  async function installMod(mod: GameBananaMod, fileIds: number[]) {
    const fileId = fileIds[0];
    if (fileId === undefined || installing) return;
    const { name } = mod;
    const key = listingKey(mod);
    setChooser(null);
    setFiles(null);
    setInstall({ key, state: "installing", fileIds });
    if (game !== "deadlock" && gameBananaSoundSlot(mod)) {
      setAnnouncement(`Preparing ${name} for Sounds.`);
      let handed: true | { failed: string } = { failed: "" };
      try {
        handed = onUseInSounds ? await onUseInSounds(mod, fileId) : { failed: "" };
      } catch (err) {
        handed = { failed: err instanceof Error ? err.message : "" };
      }
      if (handed === true) {
        setInstall(null);
        closePictures(mod);
        setAnnouncement(`${name} is ready in Sounds.`);
      } else {
        setInstall({ key, state: "failed", reason: handed.failed || undefined });
        setAnnouncement(`${name} could not be prepared. ${retryHint}`);
      }
      return;
    }
    const hud = game !== "deadlock" && mod.route === "hud";
    setAnnouncement(hud ? `Installing ${name} as your HUD.` : `Installing ${name}.`);
    let result: ModInstallResult = false;
    try {
      if (hud) result = onInstallHud ? await onInstallHud(mod, fileId) : false;
      else
        result =
          game === "deadlock" && onInstallMany
            ? await onInstallMany(mod.id, fileIds, mod.section)
            : await onInstall(mod.id, fileId, mod.section, mod.name);
    } catch (err) {
      result = hud && err instanceof Error ? { failed: err.message } : false;
    }
    if (typeof result === "object" && result.failed) {
      setInstall({ key, state: "failed", reason: result.failed, kept: result.kept, fileIds });
      setAnnouncement(`${name} could not be installed: ${result.failed}`);
    } else if (result === "review-required" || result === "superseded") {
      setInstall(null);
      closePictures(mod);
      setAnnouncement(result === "review-required" ? `Review HUDs before installing ${name}.` : "");
    } else if (result === true) {
      setInstall(null);
      closePictures(mod);
      setAnnouncement(hud ? `${name} is now your HUD.` : `${name} installed.`);
    } else {
      setInstall({ key, state: "failed" });
      setAnnouncement(`${name} could not be installed. ${retryHint}`);
    }
  }

  /** Closes a listing's pictures once it is installed; another one opened meanwhile stays. */
  function closePictures(mod: GameBananaMod) {
    setViewed((current) => (current && listingKey(current) === listingKey(mod) ? null : current));
  }

  /** Leaves the pictures and a file choice behind; a running install carries on. */
  function leavePictures() {
    choiceToken.current += 1;
    setViewed(null);
    setFiles(null);
    setInstall((current) => (current?.state === "loading" ? null : current));
  }

  function sceneInstall(key: string): SceneInstall | null {
    const id = 0;
    if (files?.key === key) return { id, at: "choose", variants: files.variants };
    if (install?.key !== key) return null;
    const fileId = install.fileIds?.[0] ?? 0;
    if (install.state === "loading") return { id, at: "files" };
    if (install.state === "installing")
      return { id, at: "installing", fileId, progress: install.progress };
    if (install.state === "load-failed")
      return { id, at: "failed", reason: "Could not read the author's files." };
    return {
      id,
      at: "failed",
      reason: install.reason ?? "It could not be installed.",
      kept: install.kept ? fileId : undefined,
    };
  }

  function isInstalled(mod: GameBananaMod): boolean {
    if (!page) return isGameBananaInstalled(installed, mod.id, mod.section);
    if (mod.route === "hud") return installedHud?.id === hudIdFromName(mod.name);
    return (
      gameBananaSoundSlot(mod) === null && isGameBananaInstalled(installed, mod.id, mod.section)
    );
  }

  /** The pictures of one listing, with its files when the author uploaded more than one. */
  function pictures(mod: GameBananaMod) {
    const key = listingKey(mod);
    const variants = files?.key === key ? files.variants : [];
    const sound = gameBananaSoundSlot(mod) !== null;
    const hud = mod.route === "hud";
    const blocked =
      installing && install?.key !== key
        ? "Another mod is still installing."
        : !locked || sound
          ? null
          : running
            ? "Close TF2 to install"
            : "Wait for the current change to finish.";
    return (
      <Modal
        open
        hideTitle
        title={mod.name}
        testId="mods-gb-pictures"
        className="fixed top-1/2 left-1/2 w-[min(860px,calc(100vw-2.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden p-0!"
        onClose={leavePictures}
      >
        <ModPictures
          key={key}
          inDialog
          mod={mod}
          install={sceneInstall(key)}
          installed={isInstalled(mod)}
          action={sound ? "Open in Sounds" : "Install"}
          blocked={blocked}
          notes={
            <>
              {hud && installedHud && !isInstalled(mod) ? (
                <p data-testid="mods-gb-hud-replace-notice" className="scene-shot-note is-info">
                  This replaces {installedHud.name}, your current HUD.
                </p>
              ) : null}
              {variants.some((variant) => variant.splitPart) ? (
                <p data-testid="mods-gb-split-notice" className="scene-shot-note is-info">
                  This mod is split into parts, and execs can't combine them. Follow the author's
                  instructions, then use {hud ? "Import… in the HUD panel" : "Import mod…"}
                </p>
              ) : null}
              {variants.some((variant) => gameBananaVariantOversized(variant, game)) ? (
                <p data-testid="mods-gb-oversized-notice" className="scene-shot-note is-info">
                  execs installs mods up to {modLimitLabelForGame(game)}. {oversizedModRoute(game)}
                </p>
              ) : null}
            </>
          }
          onGet={() => void prepareInstall(mod)}
          onChoose={(fileId) => void installMod(mod, [fileId])}
          onCancel={() => cancelInstall(mod)}
          onOpen={() => void openLink(mod.url)}
          onClose={leavePictures}
        />
      </Modal>
    );
  }

  function cancelInstall(mod: GameBananaMod) {
    const fileId = install?.fileIds?.[0];
    if (fileId === undefined) return;
    // Too late means that it is installing by now, which the card shows.
    void api.cancelGameBananaDownload(mod.id, fileId, mod.section).catch(() => {});
  }

  useEffect(() => {
    if (active) return;
    choiceToken.current += 1;
    setChooser(null);
    setViewed(null);
    setFiles(null);
    // A download keeps running while the pane is hidden; keep its progress.
    setInstall((current) => (current?.state === "installing" ? current : null));
  }, [active]);

  useEffect(() => {
    if (!api.onGameBananaInstallProgress) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    api
      .onGameBananaInstallProgress((progress) => {
        if (cancelled) return;
        const progressKey = `${progress.section}:${progress.id}`;
        setInstall((current) =>
          current && current.state === "installing" && current.key === progressKey
            ? { ...current, progress }
            : current,
        );
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
          return;
        }
        stop = unlisten;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [api]);

  // Only paging moves focus. Search, sort, category and mature filters leave the
  // user's current control alone so typing is never interrupted.
  useEffect(() => {
    if (!focusAfterPage.current || browser.loading || !browser.page) return;
    focusAfterPage.current = false;
    resultsRef.current?.focus();
    resultsRef.current?.scrollIntoView?.({ block: "start" });
  }, [browser.loading, browser.page]);

  const shown = browser.page?.records ?? [];
  const activeAudioKey = audioPreview.activeKey;
  const stopAudioPreview = audioPreview.stop;
  useEffect(() => {
    if (!activeAudioKey) return;
    if (!shown.some((mod) => listingKey(mod) === activeAudioKey)) {
      stopAudioPreview();
    }
  }, [activeAudioKey, shown, stopAudioPreview]);
  const pager = gameBananaPager(
    browser.pageNumber,
    browser.page?.total ?? { kind: "unknown" },
    browser.page?.perPage ?? 0,
    browser.page?.complete ?? true,
  );
  const totalLabel = browser.page ? gameBananaTotalLabel(browser.page.total) : null;
  const scopeNote = browser.page ? gameBananaPageScopeNote(browser.page) : null;
  const categories = browser.categories.records;
  const { shown: pillCategories, hidden } = useMemo(() => foldCategories(categories), [categories]);
  const inHidden =
    browser.category !== null && hidden.some((entry) => entry.id === browser.category);
  const primary =
    moreOpen || inHidden ? MORE : browser.category === null ? ALL : String(browser.category);
  const categoryOptions = [
    { id: ALL, label: "All" },
    ...pillCategories.map((entry) => ({ id: String(entry.id), label: entry.name })),
    ...(hidden.length > 0 ? [{ id: MORE, label: "More" }] : []),
  ];
  const showPager = browser.page !== null && (pager.hasPrevious || pager.hasNext);

  const searchField = (className: string) => (
    <input
      type="search"
      aria-label="Search GameBanana"
      data-testid="mods-gb-search"
      className={className}
      value={browser.query}
      onChange={(event) => browser.setQuery(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          browser.submitSearch();
        }
      }}
      placeholder={
        searchPlaceholder ??
        (page
          ? "Search"
          : lockedSection === "sound"
            ? "Search sound mods on GameBanana…"
            : "Search GameBanana…")
      }
    />
  );
  const filtersButton = {
    "data-testid": "mods-gb-filters-toggle",
    "aria-label": browser.includeMature
      ? "Content filters; mature content included"
      : "Content filters",
    "aria-expanded": filtersOpen,
    "aria-controls": "mods-gb-content-filters",
    title: "Content filters",
    onClick: () => setFiltersOpen(!filtersOpen),
  };
  const refreshButton = {
    "data-testid": "mods-gb-refresh",
    "aria-label": "Refresh GameBanana results",
    title: "Refresh results",
    disabled: browser.loading,
    onClick: browser.refresh,
  };
  const sections = lockedSection ? null : (
    <Choice
      game={game}
      label="GameBanana section"
      testIdPrefix="mods-gb-section"
      options={GAMEBANANA_SECTIONS}
      value={browser.section}
      onChange={(next) => {
        setMoreOpen(false);
        audioPreview.stop();
        browser.setSection(next);
      }}
    />
  );
  const categoryChoice =
    categories.length > 0 ? (
      <Choice
        game={game}
        label="Category"
        testIdPrefix="mods-gb-category"
        options={categoryOptions}
        value={primary}
        onChange={(next) => {
          if (next === MORE) {
            setMoreOpen(true);
            return;
          }
          setMoreOpen(false);
          browser.setCategory(next === ALL ? null : Number(next));
        }}
      />
    ) : null;

  return (
    <div data-testid="mods-gamebanana">
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {/* Search and its actions first; what to browse and in which order below. */}
      {page ? (
        <>
          <div className="flex flex-wrap items-center gap-x-6">
            <div
              className="panel-find flex min-w-0 flex-1 flex-wrap items-center gap-x-6"
              title="Downloads, Likes and Views use all-time totals"
            >
              {/* biome-ignore lint/a11y/noLabelWithoutControl: the search field is inside. */}
              <label className="min-w-48 max-w-[420px] flex-1">
                <MagnifyingGlass size={15} aria-hidden="true" />
                {searchField("")}
              </label>
              <nav aria-label="Sort by">
                {GAMEBANANA_SORTS.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={id === browser.sort}
                    onClick={() => browser.setSort(id)}
                  >
                    {label}
                  </button>
                ))}
              </nav>
            </div>
            <div className="panel-actions">
              <button type="button" className="panel-link" {...filtersButton}>
                Filters
              </button>
              <button type="button" className="panel-link" {...refreshButton}>
                Refresh
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-x-10">
            {sections}
            {categoryChoice}
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2">
            {/* biome-ignore lint/a11y/noLabelWithoutControl: the search field is inside. */}
            <label className="relative block min-w-48 flex-1">
              <MagnifyingGlass
                size={16}
                className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-faint"
              />
              {searchField(
                "field w-full py-2 pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none",
              )}
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className={`btn btn-ghost px-2.5 ${filtersOpen || browser.includeMature ? "ring-1 ring-brand" : ""}`}
                {...filtersButton}
              >
                <SlidersHorizontal size={16} />
              </button>
              <button type="button" className="btn btn-ghost px-2.5" {...refreshButton}>
                <ArrowClockwise size={16} />
              </button>
            </div>
          </div>
          {sections ? (
            <div className="mt-3 flex flex-wrap items-center gap-3">{sections}</div>
          ) : null}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            {categoryChoice}
            <div
              className="flex flex-wrap items-center gap-2"
              title="Popular, Likes and Views use all-time totals"
            >
              <Segmented
                label="Sort mods"
                size="sm"
                testIdPrefix="mods-gb-sort"
                options={DEADLOCK_GAMEBANANA_SORTS}
                value={browser.sort}
                onChange={browser.setSort}
              />
            </div>
          </div>
        </>
      )}

      {filtersOpen ? (
        <div
          id="mods-gb-content-filters"
          className={page ? "mt-3" : "mt-3 border-y border-edge py-3"}
        >
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-2">
              <span className="t-meta">Mature content</span>
              <Switch
                checked={browser.includeMature}
                label="Show mature content"
                testId="mods-gb-mature"
                onChange={browser.setIncludeMature}
              />
            </span>
            <button
              type="button"
              className={page ? "panel-link" : "btn btn-quiet"}
              onClick={() => {
                setMoreOpen(false);
                browser.reset();
              }}
            >
              Reset filters
            </button>
          </div>
        </div>
      ) : null}
      {primary === MORE ? (
        <div className={page ? undefined : "mt-3"}>
          <Choice
            game={game}
            label="More categories"
            testIdPrefix="mods-gb-more"
            options={hidden.map((entry) => ({ id: String(entry.id), label: entry.name }))}
            value={inHidden ? String(browser.category) : ""}
            onChange={(next) => browser.setCategory(Number(next))}
          />
        </div>
      ) : null}

      {browser.categories.status === "error" ? (
        <Alert tone="warn" testId="mods-gb-categories-error" className="mt-4 py-2">
          Categories are unavailable. {browser.categories.message}{" "}
          <button type="button" className="underline" onClick={browser.retryCategories}>
            {page ? "Try again" : "Retry categories"}
          </button>
        </Alert>
      ) : null}

      {browser.error ? (
        <Alert tone="error" testId="mods-gb-error" className="mt-4 py-2">
          {browser.error}{" "}
          <button type="button" className="underline" onClick={browser.retry}>
            {page ? "Try again" : "Retry"}
          </button>
        </Alert>
      ) : null}

      {browser.loading ? (
        <p data-testid="mods-gb-loading" role="status" aria-live="polite" className="t-meta mt-4">
          <Loading>{browser.stale ? "Refreshing… showing saved results." : "Searching…"}</Loading>
        </p>
      ) : null}

      {browser.page ? (
        <div
          ref={resultsRef}
          tabIndex={-1}
          data-testid="mods-gb-results-heading"
          className={`mt-4 scroll-mt-4 outline-none ${page ? "" : "border-t border-edge pt-3"}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              {page ? <h2>GameBanana</h2> : <h3 className="t-row">GameBanana results</h3>}
              <span className="t-meta tnum">{pager.label}</span>
              {totalLabel ? <span className="t-meta tnum">· {totalLabel}</span> : null}
              {previewData ? <span className="badge">Preview data</span> : null}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {browser.section === "sound" || shown.some((mod) => Boolean(mod.audioPreviewUrl)) ? (
                <div
                  data-testid="mods-gb-audio-volume-control"
                  className="flex items-center gap-1.5"
                >
                  <button
                    type="button"
                    data-testid="mods-gb-audio-mute"
                    className="btn btn-quiet p-1.5"
                    aria-label={
                      audioPreview.level.muted || audioPreview.level.volume === 0
                        ? "Unmute previews"
                        : "Mute previews"
                    }
                    title={
                      audioPreview.level.muted || audioPreview.level.volume === 0
                        ? "Unmute previews"
                        : "Mute previews"
                    }
                    onClick={() => {
                      const isMuted = audioPreview.level.muted || audioPreview.level.volume === 0;
                      audioPreview.setPreviewLevel(
                        isMuted
                          ? {
                              muted: false,
                              volume:
                                audioPreview.level.volume === 0
                                  ? DEFAULT_PREVIEW_VOLUME
                                  : audioPreview.level.volume,
                            }
                          : { muted: true },
                      );
                    }}
                  >
                    {audioPreview.level.muted || audioPreview.level.volume === 0 ? (
                      <SpeakerSlash size={15} aria-hidden="true" />
                    ) : (
                      <SpeakerHigh size={15} aria-hidden="true" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    aria-label="Preview volume"
                    data-testid="mods-gb-audio-volume"
                    value={audioPreview.level.muted ? 0 : audioPreview.level.volume}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      audioPreview.setPreviewLevel({ volume: next, muted: next === 0 });
                    }}
                    className="h-1 w-20 cursor-pointer accent-[var(--color-brand)]"
                  />
                  <span className="t-meta tnum w-8 text-right font-mono text-[11px]">
                    {audioPreview.level.muted ? 0 : audioPreview.level.volume}%
                  </span>
                </div>
              ) : null}
              {showPager ? (
                <GameBananaPagination
                  compact
                  links={page}
                  position="top"
                  page={browser.pageNumber}
                  pager={pager}
                  loading={browser.loading}
                  onPage={goToPage}
                />
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {!browser.loading && shown.length === 0 && !browser.error ? (
        <div className={page ? "mt-4" : "mt-4 border-y border-edge py-8"}>
          <h3 className="t-row">
            {page
              ? browser.query.trim()
                ? `Nothing found for "${browser.query.trim()}".`
                : "Nothing here."
              : browser.section === "sound"
                ? "No matching sound mods"
                : "No matching mods"}
          </h3>
          <p className="t-meta mt-2">
            {browser.page && browser.page.total.kind !== "exact"
              ? "Nothing to show on this page. Try the next page or clear a filter."
              : browser.page?.total.kind === "exact" && browser.page.total.value > 0
                ? "Nothing to show on this page."
                : page
                  ? null
                  : browser.section === "sound"
                    ? "No sound mods match that search."
                    : "No mods match that search."}
          </p>
          {scopeNote ? <p className="t-meta mt-1">{scopeNote}</p> : null}
          <button
            type="button"
            className={page ? "panel-link mt-3" : "btn btn-ghost mt-4"}
            onClick={() => {
              setMoreOpen(false);
              browser.reset();
            }}
          >
            Clear search and filters
          </button>
        </div>
      ) : null}

      {shown.length > 0 ? (
        <div
          data-testid="mods-gb-grid"
          aria-busy={browser.loading}
          className={
            page
              ? "mt-3 grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))] gap-x-3.5 gap-y-5"
              : "mods-gb-grid mt-3"
          }
        >
          {shown.map((mod) => {
            const key = listingKey(mod);
            const audioUrl = mod.audioPreviewUrl ?? null;
            return (
              <GameBananaCard
                key={key}
                mod={mod}
                game={game}
                fact={
                  page
                    ? gameBananaSortFact(mod, browser.sort)
                    : gameBananaMetaLine(mod, browser.sort)
                }
                installed={isInstalled(mod)}
                locked={locked}
                installBusy={installing}
                running={running}
                installState={install?.key === key ? install.state : "idle"}
                installProgress={install?.key === key ? install.progress : undefined}
                failureReason={install?.key === key ? install.reason : undefined}
                audioPreview={audioPreview.stateFor(key)}
                onToggleAudio={audioUrl ? () => void audioPreview.toggle(key, audioUrl) : undefined}
                onSeekAudio={(seconds) => audioPreview.seek(key, seconds)}
                onView={() => {
                  if (gameBananaOpensPictures(mod, game)) setViewed(mod);
                  else void openLink(mod.url);
                }}
                kept={install?.key === key && install.kept === true}
                onInstall={() => {
                  if (install?.key === key && install.kept && install.fileIds)
                    void installMod(mod, install.fileIds);
                  // The HUD it replaces is named before anything is installed.
                  else if (page && mod.route === "hud" && installedHud) setViewed(mod);
                  else void prepareInstall(mod);
                }}
                onCancel={game === "deadlock" ? undefined : () => cancelInstall(mod)}
                onManage={onManageInstalled}
                onOpenHud={() => onOpenHud?.()}
              />
            );
          })}
        </div>
      ) : null}

      {showPager ? (
        <GameBananaPagination
          position="bottom"
          links={page}
          page={browser.pageNumber}
          pager={pager}
          loading={browser.loading}
          onPage={goToPage}
        />
      ) : null}

      {viewed ? pictures(viewed) : null}

      {chooser ? (
        <Modal
          open
          title={
            chooser.variants.length > 1
              ? `Choose files for ${chooser.mod.name}`
              : `Choose a file for ${chooser.mod.name}`
          }
          description={
            chooser.variants.length > 1
              ? "Select one or more files to download and install."
              : "Check the file, then download and install it."
          }
          testId="mods-gb-file-choice"
          className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6"
          onClose={() => setChooser(null)}
        >
          {chooser.variants.some((variant) => variant.splitPart) ? (
            <Alert tone="info" testId="mods-gb-split-notice" className="mt-4 py-2">
              This mod is split into parts. execs can't combine them. Follow the author's
              instructions, then use Import mod.
            </Alert>
          ) : null}
          {chooser.variants.some((variant) => gameBananaVariantOversized(variant, game)) ? (
            <Alert tone="info" testId="mods-gb-oversized-notice" className="mt-4 py-2">
              execs installs mods up to {modLimitLabelForGame(game)}. {oversizedModRoute(game)}
            </Alert>
          ) : null}
          <fieldset
            aria-label="Files"
            className="m-0 mt-4 grid max-h-[55vh] gap-2 overflow-y-auto border-0 p-0 pb-4"
          >
            {chooser.variants.map((variant) => {
              const isInstalled = installedFileIds?.get(listingKey(chooser.mod))?.has(variant.id);
              const isSelected = chooser.selectedIds.includes(variant.id);
              return (
                <OptionTile
                  key={variant.id}
                  id={`mods-gb-file-${variant.id}`}
                  type="checkbox"
                  value={String(variant.id)}
                  testId={`mods-gb-file-${variant.id}`}
                  selected={isSelected}
                  disabled={!variant.supported}
                  title={<span className="break-all">{variant.fileName}</span>}
                  description={
                    variant.description ? (
                      <span className="whitespace-pre-wrap break-words">{variant.description}</span>
                    ) : undefined
                  }
                  meta={
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="t-meta">
                        {gameBananaVariantFacts(variant, undefined, game)}
                      </span>
                      {isInstalled ? <span className="badge">Installed</span> : null}
                    </span>
                  }
                  onSelect={() =>
                    setChooser((current) => {
                      if (!current) return current;
                      const nextIds = current.selectedIds.includes(variant.id)
                        ? current.selectedIds.filter((id) => id !== variant.id)
                        : [...current.selectedIds, variant.id];
                      return { ...current, selectedIds: nextIds };
                    })
                  }
                />
              );
            })}
          </fieldset>
          <div className="flex flex-wrap justify-end gap-2 border-t border-edge pt-3">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void openLink(chooser.mod.url)}
            >
              Author’s page
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setChooser(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="mods-gb-install-selected"
              disabled={chooser.selectedIds.length === 0 || installing || locked}
              onClick={() => {
                if (chooser.selectedIds.length > 0) {
                  void installMod(chooser.mod, chooser.selectedIds);
                }
              }}
            >
              {chooser.selectedIds.length > 1
                ? `Download and install (${chooser.selectedIds.length})`
                : "Download and install"}
            </button>
          </div>
        </Modal>
      ) : null}

      <p className="t-meta mt-6 text-ink-faint">
        From{" "}
        <button
          type="button"
          className="text-ink-muted underline decoration-edge-strong underline-offset-2 hover:text-ink"
          onClick={() =>
            void openLink(
              sourceUrl ??
                (game === "deadlock"
                  ? browser.section === "sound"
                    ? "https://gamebanana.com/sounds/games/20948"
                    : "https://gamebanana.com/games/20948"
                  : "https://gamebanana.com/games/297"),
            )
          }
        >
          GameBanana
        </button>
        . Mods belong to their authors.
      </p>
    </div>
  );
}
