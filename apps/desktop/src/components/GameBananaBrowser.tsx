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
  GAMEBANANA_SECTIONS,
  GAMEBANANA_SORTS,
  gameBananaDefaultVariant,
  gameBananaMetaLine,
  gameBananaPager,
  gameBananaPageScopeNote,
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
  onInstall: (id: number, fileId: number, section: GameBananaSection) => Promise<ModInstallResult>;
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
  onInstallHud?: (mod: GameBananaMod, fileId: number) => Promise<true | { failed: string }>;
  /** The profile's HUD, so its listing reads as installed and a new one as a replacement. */
  installedHud?: { id: string; name: string } | null;
  /** File IDs already installed per listing (`${section}:${id}`). */
  installedFileIds?: ReadonlyMap<string, ReadonlySet<number>>;
  onOpenHud?: () => void;
  onManageInstalled?: () => void;
}) {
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
  } | null>(null);
  const installing = install?.state === "installing";
  const [announcement, setAnnouncement] = useState("");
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
    setInstall({ key, state: "loading" });
    setAnnouncement(`Loading files for ${mod.name}.`);
    try {
      const variants =
        game === "tf2"
          ? await api.gameBananaDownloadVariants(mod.id, mod.section, fileUseOf(mod, game))
          : await api.gameBananaDownloadVariants(mod.id, mod.section, fileUseOf(mod, game), game);
      if (token !== choiceToken.current) return;
      const installedSet = installedFileIds?.get(key);
      let initialSelected: number[];
      if (game === "deadlock" && installedSet && installedSet.size > 0) {
        const remaining = variants.filter((v) => v.supported && !installedSet.has(v.id));
        initialSelected = remaining.length === 1 ? [remaining[0].id] : [];
      } else {
        const fallback = gameBananaDefaultVariant(variants);
        initialSelected = fallback !== null ? [fallback] : [];
      }
      setChooser({ mod, variants, selectedIds: initialSelected });
      setInstall(null);
      setAnnouncement(
        game === "deadlock" && variants.length > 1
          ? `Choose files for ${mod.name}.`
          : `Choose a file for ${mod.name}.`,
      );
    } catch {
      if (token !== choiceToken.current) return;
      setInstall({ key, state: "load-failed" });
      setAnnouncement(`Could not load files for ${mod.name}. Retry is available on its card.`);
    }
  }

  async function installMod(mod: GameBananaMod, fileIds: number[]) {
    const fileId = fileIds[0];
    if (fileId === undefined || installing) return;
    const { name } = mod;
    const key = listingKey(mod);
    setChooser(null);
    setInstall({ key, state: "installing" });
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
        setAnnouncement(`${name} is ready in Sounds.`);
      } else {
        setInstall({ key, state: "failed", reason: handed.failed || undefined });
        setAnnouncement(`${name} could not be prepared. Retry is available on its card.`);
      }
      return;
    }
    if (game !== "deadlock" && mod.route === "hud") {
      setAnnouncement(`Installing ${name} as your HUD.`);
      let done: true | { failed: string } = { failed: "" };
      try {
        done = onInstallHud ? await onInstallHud(mod, fileId) : { failed: "" };
      } catch (err) {
        done = { failed: err instanceof Error ? err.message : "" };
      }
      if (done === true) {
        setInstall(null);
        setAnnouncement(`${name} is now your HUD.`);
      } else {
        setInstall({ key, state: "failed", reason: done.failed || undefined });
        setAnnouncement(`${name} could not be installed. Retry is available on its card.`);
      }
      return;
    }
    setAnnouncement(`Installing ${name}.`);
    let result: ModInstallResult = false;
    try {
      result =
        game === "deadlock" && onInstallMany
          ? await onInstallMany(mod.id, fileIds, mod.section)
          : await onInstall(mod.id, fileId, mod.section);
    } catch {
      result = false;
    }
    if (typeof result === "object") {
      setInstall({ key, state: "failed", reason: result.failed });
      setAnnouncement(`${name} could not be installed: ${result.failed}`);
    } else if (result === "review-required" || result === "superseded") {
      setInstall(null);
      setAnnouncement(result === "review-required" ? `Review HUDs before installing ${name}.` : "");
    } else if (result) {
      setInstall(null);
      setAnnouncement(`${name} installed.`);
    } else {
      setInstall({ key, state: "failed" });
      setAnnouncement(`${name} could not be installed. Retry is available on its card.`);
    }
  }

  useEffect(() => {
    if (active) return;
    choiceToken.current += 1;
    setChooser(null);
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

  return (
    <div data-testid="mods-gamebanana">
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      {/* Search and its actions first; what to browse and in which order below. */}
      <div className="flex items-center gap-2">
        <label className="relative block min-w-48 flex-1">
          <span className="sr-only">Search GameBanana</span>
          <MagnifyingGlass
            size={16}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-faint"
          />
          <input
            type="search"
            data-testid="mods-gb-search"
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
              (lockedSection === "sound"
                ? "Search sound mods on GameBanana…"
                : "Search GameBanana…")
            }
            className="field w-full py-2 pr-3 pl-9 text-[13px] text-ink placeholder:text-ink-faint focus:outline-none"
          />
        </label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="mods-gb-filters-toggle"
            className={`btn btn-ghost px-2.5 ${filtersOpen || browser.includeMature ? "ring-1 ring-brand" : ""}`}
            aria-label={
              browser.includeMature ? "Content filters; mature content included" : "Content filters"
            }
            aria-expanded={filtersOpen}
            aria-controls="mods-gb-content-filters"
            title="Content filters"
            onClick={() => setFiltersOpen(!filtersOpen)}
          >
            <SlidersHorizontal size={16} />
          </button>
          <button
            type="button"
            data-testid="mods-gb-refresh"
            className="btn btn-ghost px-2.5"
            aria-label="Refresh GameBanana results"
            title="Refresh results"
            disabled={browser.loading}
            onClick={browser.refresh}
          >
            <ArrowClockwise size={16} />
          </button>
        </div>
      </div>
      {!lockedSection ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Segmented
            label="GameBanana section"
            size="sm"
            testIdPrefix="mods-gb-section"
            options={GAMEBANANA_SECTIONS}
            value={browser.section}
            onChange={(next) => {
              setMoreOpen(false);
              audioPreview.stop();
              browser.setSection(next);
            }}
          />
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        {categories.length > 0 ? (
          <Segmented
            label="Category"
            size="sm"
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
        ) : null}
        <div
          className="flex flex-wrap items-center gap-2"
          title="Popular, Likes and Views use all-time totals"
        >
          <Segmented
            label="Sort mods"
            size="sm"
            testIdPrefix="mods-gb-sort"
            options={GAMEBANANA_SORTS}
            value={browser.sort}
            onChange={browser.setSort}
          />
        </div>
      </div>

      {filtersOpen ? (
        <div id="mods-gb-content-filters" className="mt-3 border-y border-edge py-3">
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
              className="btn btn-quiet"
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
        <div className="mt-3">
          <Segmented
            label="More categories"
            size="sm"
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
            Retry categories
          </button>
        </Alert>
      ) : null}

      {browser.error ? (
        <Alert tone="error" testId="mods-gb-error" className="mt-4 py-2">
          {browser.error}{" "}
          <button type="button" className="underline" onClick={browser.retry}>
            Retry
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
          className="mt-4 scroll-mt-4 border-t border-edge pt-3 outline-none"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h3 className="t-row">GameBanana results</h3>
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
        <div className="mt-4 border-y border-edge py-8">
          <h3 className="t-row">
            {browser.section === "sound" ? "No matching sound mods" : "No matching mods"}
          </h3>
          <p className="t-meta mt-2">
            {browser.page && browser.page.total.kind !== "exact"
              ? "Nothing to show on this page. Try the next page or clear a filter."
              : browser.page?.total.kind === "exact" && browser.page.total.value > 0
                ? "Nothing to show on this page."
                : browser.section === "sound"
                  ? "No sound mods match that search."
                  : "No mods match that search."}
          </p>
          {scopeNote ? <p className="t-meta mt-1">{scopeNote}</p> : null}
          <button
            type="button"
            className="btn btn-ghost mt-4"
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
        <div data-testid="mods-gb-grid" aria-busy={browser.loading} className="mods-gb-grid mt-3">
          {shown.map((mod) => {
            const key = listingKey(mod);
            const audioUrl = mod.audioPreviewUrl ?? null;
            return (
              <GameBananaCard
                key={key}
                mod={mod}
                game={game}
                meta={gameBananaMetaLine(mod, browser.sort)}
                installed={
                  game === "deadlock"
                    ? isGameBananaInstalled(installed, mod.id, mod.section)
                    : mod.route === "hud"
                      ? installedHud?.id === hudIdFromName(mod.name)
                      : gameBananaSoundSlot(mod) === null &&
                        isGameBananaInstalled(installed, mod.id, mod.section)
                }
                locked={locked}
                installBusy={installing}
                running={running}
                installState={install?.key === key ? install.state : "idle"}
                installProgress={install?.key === key ? install.progress : undefined}
                failureReason={install?.key === key ? install.reason : undefined}
                audioPreview={audioPreview.stateFor(key)}
                onToggleAudio={audioUrl ? () => void audioPreview.toggle(key, audioUrl) : undefined}
                onSeekAudio={(seconds) => audioPreview.seek(key, seconds)}
                onView={() => void openLink(mod.url)}
                onInstall={() => void prepareInstall(mod)}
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
          page={browser.pageNumber}
          pager={pager}
          loading={browser.loading}
          onPage={goToPage}
        />
      ) : null}

      {chooser ? (
        <Modal
          open
          title={
            game === "deadlock" && chooser.variants.length > 1
              ? `Choose files for ${chooser.mod.name}`
              : `Choose a file for ${chooser.mod.name}`
          }
          description={
            game === "deadlock" && chooser.variants.length > 1
              ? "Select one or more files to download and install."
              : chooser.variants.length > 1
                ? "The author uploaded more than one file. Pick the one you want."
                : game !== "deadlock" && gameBananaSoundSlot(chooser.mod)
                  ? "Check the file, then download it and choose a sound in Sounds."
                  : game !== "deadlock" && chooser.mod.route === "hud"
                    ? "Check the file, then download it and install it as your HUD."
                    : "Check the file, then download and install it."
          }
          testId="mods-gb-file-choice"
          className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6"
          onClose={() => setChooser(null)}
        >
          {chooser.variants.some((variant) => variant.splitPart) ? (
            <Alert tone="info" testId="mods-gb-split-notice" className="mt-4 py-2">
              This mod is split into parts. execs can't combine them. Follow the author's
              instructions, then use {chooser.mod.route === "hud" ? "Import HUD" : "Import mod"}.
            </Alert>
          ) : null}
          {game !== "deadlock" && chooser.mod.route === "hud" && installedHud ? (
            <Alert tone="info" testId="mods-gb-hud-replace-notice" className="mt-4 py-2">
              This replaces {installedHud.name}, your current HUD.
            </Alert>
          ) : null}
          {chooser.variants.some((variant) => gameBananaVariantOversized(variant, game)) ? (
            <Alert tone="info" testId="mods-gb-oversized-notice" className="mt-4 py-2">
              execs installs mods up to {modLimitLabelForGame(game)}. {oversizedModRoute(game)}
            </Alert>
          ) : null}
          {game === "deadlock" ? (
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
                        <span className="whitespace-pre-wrap break-words">
                          {variant.description}
                        </span>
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
          ) : (
            <div
              role="radiogroup"
              aria-label="Files"
              className="mt-4 grid max-h-[55vh] gap-2 overflow-y-auto pb-4"
            >
              {chooser.variants.map((variant) => {
                const isSelected = chooser.selectedIds.includes(variant.id);
                return (
                  <OptionTile
                    key={variant.id}
                    id={`mods-gb-file-${variant.id}`}
                    type="radio"
                    name="gamebanana-file"
                    value={String(variant.id)}
                    testId={`mods-gb-file-${variant.id}`}
                    selected={isSelected}
                    disabled={!variant.supported}
                    title={<span className="break-all">{variant.fileName}</span>}
                    description={
                      variant.description ? (
                        <span className="whitespace-pre-wrap break-words">
                          {variant.description}
                        </span>
                      ) : undefined
                    }
                    meta={
                      <span className="t-meta">
                        {gameBananaVariantFacts(variant, undefined, game)}
                      </span>
                    }
                    onSelect={() =>
                      setChooser((current) =>
                        current ? { ...current, selectedIds: [variant.id] } : current,
                      )
                    }
                  />
                );
              })}
            </div>
          )}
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
              disabled={
                chooser.selectedIds.length === 0 ||
                installing ||
                (locked && (game === "deadlock" || gameBananaSoundSlot(chooser.mod) === null))
              }
              onClick={() => {
                if (chooser.selectedIds.length > 0) {
                  void installMod(chooser.mod, chooser.selectedIds);
                }
              }}
            >
              {game === "deadlock"
                ? chooser.selectedIds.length > 1
                  ? `Download and install (${chooser.selectedIds.length})`
                  : "Download and install"
                : gameBananaSoundSlot(chooser.mod)
                  ? "Download and open in Sounds"
                  : chooser.mod.route !== "hud"
                    ? "Download and review"
                    : installedHud
                      ? "Download and replace HUD"
                      : "Download and install HUD"}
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
