import {
  ArrowsClockwise,
  Code,
  DownloadSimple,
  FileArchive,
  FolderOpen,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import type { Api } from "../../lib/api";
import {
  type DeadlockSetupImportProgress,
  type DeadlockSetupImportResult,
  type DeadlockSetupImportReview,
  type DetectedDeadlockManager,
  invokeErrorMessage,
} from "../../lib/bridge";
import {
  applySourceProfileChoice,
  buildImportSelection,
  countBindsOverrides,
  countGameplayOverrides,
  createInitialImportDraft,
  type DeadlockImportReviewDraft,
  effectiveReviewCfgFiles,
  effectiveReviewCrosshair,
  formatImportBytes,
  hasAnythingSelected,
  importModStatusLabel,
  importSourceKindLabel,
  isImportModSelectable,
  orderedReviewMods,
} from "../../lib/deadlock-importers-ui";
import { Alert } from "../ui/Alert";
import { Modal } from "../ui/Modal";
import { OperationError } from "../ui/OperationError";
import { PaneSection } from "../ui/PaneSection";
import { Segmented } from "../ui/Segmented";
import { Loading } from "../ui/Spinner";

export function DeadlockImportersPanel({
  api,
  active,
  hasActiveProfile,
  running,
  busy,
  onBeforeReplace,
  onImported,
  onImportFailed,
}: {
  api: Api;
  active: boolean;
  hasActiveProfile: boolean;
  running: boolean;
  busy: boolean;
  /** Asks about unsaved edits before an import replaces the profile on screen. */
  onBeforeReplace?: (next: () => void) => void;
  onImported: (result: DeadlockSetupImportResult) => void;
  /** Mods found in the game folder may already have joined the profile. */
  onImportFailed?: () => void;
}) {
  const [managers, setManagers] = useState<DetectedDeadlockManager[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scannedOnce, setScannedOnce] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [shareCode, setShareCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<DeadlockSetupImportReview | null>(null);
  const [draft, setDraft] = useState<DeadlockImportReviewDraft | null>(null);
  const [progress, setProgress] = useState<DeadlockSetupImportProgress | null>(null);

  const scanManagers = useCallback(async () => {
    setScanning(true);
    try {
      const detected = await api.detectDeadlockExternalManagers();
      setManagers(detected);
    } catch (err) {
      setError(invokeErrorMessage(err));
    } finally {
      setScanning(false);
      setScannedOnce(true);
    }
  }, [api]);

  useEffect(() => {
    if (active && !scannedOnce) {
      void scanManagers();
    }
  }, [active, scannedOnce, scanManagers]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void api
      .onDeadlockSetupImportProgress((event) => {
        if (!cancelled) setProgress(event);
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [api]);

  function openReview(next: DeadlockSetupImportReview) {
    setError(null);
    setReview(next);
    setDraft(createInitialImportDraft(next, hasActiveProfile));
  }

  async function closeReview() {
    if (applying) return;
    const stagingId = review?.stagingId;
    setError(null);
    setReview(null);
    setDraft(null);
    setProgress(null);
    if (stagingId) {
      void api.discardDeadlockSetupImport(stagingId).catch(() => {});
    }
  }

  async function handleInspectManager(manager: DetectedDeadlockManager) {
    setError(null);
    setInspecting(true);
    try {
      const next = await api.inspectDeadlockManagerImport(manager.kind, manager.rootPath);
      openReview(next);
    } catch (err) {
      setError(invokeErrorMessage(err));
    } finally {
      setInspecting(false);
    }
  }

  async function handlePickDialog(mode: "file" | "folder") {
    setError(null);
    setInspecting(true);
    try {
      const next = await api.pickDeadlockSetupImportDialog(mode);
      if (next) openReview(next);
    } catch (err) {
      setError(invokeErrorMessage(err));
    } finally {
      setInspecting(false);
    }
  }

  async function handleInspectShareCode(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = shareCode.trim();
    if (!trimmed) return;
    setError(null);
    setInspecting(true);
    try {
      const next = await api.inspectDeadlockShareCode(trimmed);
      openReview(next);
    } catch (err) {
      setError(invokeErrorMessage(err));
    } finally {
      setInspecting(false);
    }
  }

  function handleApplyImport() {
    if (!review || !draft || running || busy || applying) return;
    const replacesActive = draft.targetMode === "active" || draft.activateNew;
    if (replacesActive && onBeforeReplace) onBeforeReplace(() => void applyImport(review, draft));
    else void applyImport(review, draft);
  }

  async function applyImport(review: DeadlockSetupImportReview, draft: DeadlockImportReviewDraft) {
    setError(null);
    setApplying(true);
    setProgress(null);
    try {
      const selection = buildImportSelection(review, draft);
      const result = await api.applyDeadlockSetupImport(selection);
      setReview(null);
      setDraft(null);
      setProgress(null);
      setShareCode("");
      onImported(result);
    } catch (err) {
      setError(invokeErrorMessage(err));
      onImportFailed?.();
    } finally {
      setApplying(false);
      setProgress(null);
    }
  }

  const locked = running || busy || inspecting || applying;
  const reviewMods = review && draft ? orderedReviewMods(review, draft.selectedProfileKey) : [];
  const reviewCrosshair =
    review && draft ? effectiveReviewCrosshair(review, draft.selectedProfileKey) : null;
  const reviewCfgFiles =
    review && draft ? effectiveReviewCfgFiles(review, draft.selectedProfileKey) : [];
  const selectableMods = reviewMods.filter((m) => isImportModSelectable(m.status));
  const selectedSet = new Set(draft?.selectedModKeys ?? []);
  const enabledSet = new Set(draft?.enabledModKeys ?? []);
  const canSubmit =
    review !== null &&
    draft !== null &&
    !running &&
    !busy &&
    !applying &&
    hasAnythingSelected(review, draft) &&
    (draft.targetMode === "active" || draft.profileName.trim().length > 0);

  return (
    <div data-testid="deadlock-importers-panel" className="max-w-[var(--content-max)]">
      {error && !review ? (
        <OperationError message={error} onDismiss={() => setError(null)} className="mb-4" />
      ) : null}

      <PaneSection
        first
        title="Mod managers on this PC"
        description="Read mods, load order, and crosshairs from Deadlock Mod Manager or Grimoire without modifying their files."
        meta={
          <button
            type="button"
            data-testid="deadlock-importers-rescan"
            disabled={scanning || inspecting || applying}
            onClick={() => void scanManagers()}
            className="btn btn-ghost"
          >
            <ArrowsClockwise size={14} aria-hidden="true" />
            {scanning ? "Scanning…" : "Rescan"}
          </button>
        }
      >
        {scanning && !scannedOnce ? (
          <div className="mt-3 py-3 text-sm text-ink-muted">
            <Loading>Looking for Deadlock Mod Manager and Grimoire…</Loading>
          </div>
        ) : managers.length === 0 ? (
          <p data-testid="deadlock-importers-no-managers" className="t-meta mt-3">
            No Deadlock Mod Manager or Grimoire installation found automatically. Use Choose folder…
            below if yours is in a custom location.
          </p>
        ) : (
          <ul data-testid="deadlock-importers-managers-list" className="mt-3 list-none p-0">
            {managers.map((mgr) => (
              <li
                key={`${mgr.kind}-${mgr.rootPath}`}
                data-testid={`deadlock-detected-manager-${mgr.kind}`}
                className="flex flex-wrap items-center justify-between gap-3 border-b border-edge py-3 first:border-t"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="t-row">{mgr.name}</span>
                    <span className="badge">{mgr.summary}</span>
                  </div>
                  <p className="t-meta mt-0.5 truncate font-mono text-[11px]">{mgr.rootPath}</p>
                </div>
                <button
                  type="button"
                  data-testid={`deadlock-inspect-manager-${mgr.kind}`}
                  disabled={locked}
                  onClick={() => void handleInspectManager(mgr)}
                  className="btn btn-ghost shrink-0"
                >
                  Review import…
                </button>
              </li>
            ))}
          </ul>
        )}
      </PaneSection>

      <PaneSection
        title="Files, archives, and community setups"
        description="Import mod-interchange.json bundles, .modprofile.json files, community .zip / .7z / .rar packs, or folders with mods.txt, .vpk, .cfg, video.txt, gameinfo.gi, crosshair, and keybind files."
      >
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="deadlock-import-pick-file"
            disabled={locked}
            onClick={() => void handlePickDialog("file")}
            className="btn btn-ghost"
          >
            <FileArchive size={15} aria-hidden="true" />
            Choose file or archive…
          </button>
          <button
            type="button"
            data-testid="deadlock-import-pick-folder"
            disabled={locked}
            onClick={() => void handlePickDialog("folder")}
            className="btn btn-ghost"
          >
            <FolderOpen size={15} aria-hidden="true" />
            Choose folder…
          </button>
        </div>
      </PaneSection>

      <PaneSection
        title="Portable share code"
        description="Paste a Grimoire mp1: profile code or raw mod-interchange JSON to review and download its mods from GameBanana."
      >
        <form
          onSubmit={(event) => void handleInspectShareCode(event)}
          className="mt-3 flex flex-wrap items-center gap-2"
        >
          <label className="sr-only" htmlFor="deadlock-share-code-input">
            Portable share code
          </label>
          <input
            id="deadlock-share-code-input"
            type="text"
            data-testid="deadlock-share-code-input"
            value={shareCode}
            disabled={locked}
            onChange={(event) => setShareCode(event.target.value)}
            placeholder="mp1:H4sI…"
            className="input min-w-56 flex-1 font-mono text-[12.5px] placeholder:text-ink-faint"
          />
          <button
            type="submit"
            data-testid="deadlock-share-code-inspect"
            disabled={locked || shareCode.trim().length === 0}
            className="btn btn-primary"
          >
            <Code size={15} aria-hidden="true" />
            {inspecting ? "Inspecting…" : "Inspect code"}
          </button>
        </form>
      </PaneSection>

      <Modal
        open={active && review !== null && draft !== null}
        title={review ? `Import from ${importSourceKindLabel(review.sourceKind)}` : "Import setup"}
        description={review?.sourceLabel}
        testId="deadlock-setup-import-modal"
        className="w-[min(44rem,calc(100vw-2rem))]"
        onClose={() => void closeReview()}
      >
        {review && draft ? (
          <div className="mt-4 flex flex-col gap-5">
            {running ? <Alert tone="warn">Close Deadlock before applying an import.</Alert> : null}

            {(review.warnings ?? []).length > 0 ? (
              <Alert tone="warn">
                {(review.warnings ?? []).map((w, idx) => (
                  <span key={w} className={idx > 0 ? "mt-1 block" : "block"}>
                    {w}
                  </span>
                ))}
              </Alert>
            ) : null}

            <div className="flex flex-col gap-3 border-y border-edge py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="t-row">Destination</span>
                {hasActiveProfile ? (
                  <Segmented
                    label="Import destination"
                    size="sm"
                    testIdPrefix="deadlock-import-target"
                    value={draft.targetMode}
                    options={[
                      { id: "new", label: "New profile" },
                      { id: "active", label: "Active profile" },
                    ]}
                    onChange={(value) =>
                      setDraft((prev) =>
                        prev ? { ...prev, targetMode: value as "new" | "active" } : prev,
                      )
                    }
                  />
                ) : (
                  <span className="badge">New profile</span>
                )}
              </div>

              {draft.targetMode === "new" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="t-meta w-24 shrink-0" htmlFor="deadlock-import-profile-name">
                      Profile name
                    </label>
                    <input
                      id="deadlock-import-profile-name"
                      type="text"
                      data-testid="deadlock-import-profile-name"
                      maxLength={80}
                      value={draft.profileName}
                      disabled={applying}
                      onChange={(event) =>
                        setDraft((prev) =>
                          prev ? { ...prev, profileName: event.target.value } : prev,
                        )
                      }
                      className="input min-w-0 flex-1 text-[13.5px]"
                    />
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-muted">
                    <input
                      type="checkbox"
                      data-testid="deadlock-import-activate"
                      checked={draft.activateNew}
                      disabled={applying}
                      onChange={(event) =>
                        setDraft((prev) =>
                          prev ? { ...prev, activateNew: event.target.checked } : prev,
                        )
                      }
                    />
                    Switch to this profile after importing
                  </label>
                </div>
              ) : null}

              {(review.profiles ?? []).length > 1 ? (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <label className="t-meta w-24 shrink-0" htmlFor="deadlock-import-source-profile">
                    Source profile
                  </label>
                  <select
                    id="deadlock-import-source-profile"
                    data-testid="deadlock-import-source-profile"
                    value={draft.selectedProfileKey ?? ""}
                    disabled={applying}
                    onChange={(event) =>
                      setDraft((prev) =>
                        prev ? applySourceProfileChoice(review, prev, event.target.value) : prev,
                      )
                    }
                    className="input min-w-0 flex-1 text-[13.5px]"
                  >
                    {(review.profiles ?? []).map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name}
                        {p.active ? " (active)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>

            {reviewMods.length > 0 ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="t-row">
                    Mods ({draft.selectedModKeys.length} of {reviewMods.length} selected)
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={applying || selectableMods.length === 0}
                      onClick={() =>
                        setDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                selectedModKeys: selectableMods.map((m) => m.key),
                                enabledModKeys: selectableMods
                                  .filter((m) => m.enabled)
                                  .map((m) => m.key),
                              }
                            : prev,
                        )
                      }
                      className="btn btn-ghost text-xs"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      disabled={applying || draft.selectedModKeys.length === 0}
                      onClick={() =>
                        setDraft((prev) =>
                          prev ? { ...prev, selectedModKeys: [], enabledModKeys: [] } : prev,
                        )
                      }
                      className="btn btn-ghost text-xs"
                    >
                      Select none
                    </button>
                  </div>
                </div>

                <ul
                  data-testid="deadlock-import-mods-list"
                  className="max-h-60 list-none overflow-y-auto border-y border-edge p-0"
                >
                  {reviewMods.map((mod) => {
                    const selectable = isImportModSelectable(mod.status);
                    const checked = selectedSet.has(mod.key);
                    const enabled = enabledSet.has(mod.key);
                    const badge = importModStatusLabel(mod.status);
                    const sizeText = formatImportBytes(mod.bytes);
                    return (
                      <li
                        key={mod.key}
                        className="flex items-start justify-between gap-3 border-b border-edge py-2.5 last:border-b-0"
                      >
                        <label
                          className={`flex min-w-0 flex-1 items-start gap-2.5 ${selectable ? "cursor-pointer" : "opacity-60"}`}
                        >
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={checked}
                            disabled={!selectable || applying}
                            onChange={(event) => {
                              const nextChecked = event.target.checked;
                              setDraft((prev) => {
                                if (!prev) return prev;
                                if (nextChecked) {
                                  const nextSelected = prev.selectedModKeys.includes(mod.key)
                                    ? prev.selectedModKeys
                                    : [...prev.selectedModKeys, mod.key];
                                  const nextEnabled =
                                    mod.enabled && !prev.enabledModKeys.includes(mod.key)
                                      ? [...prev.enabledModKeys, mod.key]
                                      : prev.enabledModKeys;
                                  return {
                                    ...prev,
                                    selectedModKeys: nextSelected,
                                    enabledModKeys: nextEnabled,
                                  };
                                }
                                return {
                                  ...prev,
                                  selectedModKeys: prev.selectedModKeys.filter(
                                    (k) => k !== mod.key,
                                  ),
                                  enabledModKeys: prev.enabledModKeys.filter((k) => k !== mod.key),
                                };
                              });
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-[13.5px] font-medium text-ink">
                                {mod.name}
                              </span>
                              <span
                                className={badge.tone === "warn" ? "badge badge-warn" : "badge"}
                              >
                                {badge.text}
                              </span>
                            </div>
                            <p className="t-meta mt-0.5 truncate">
                              {[mod.author, mod.fileName, sizeText].filter(Boolean).join(" · ")}
                            </p>
                            {mod.note ? (
                              <p className="t-meta mt-0.5 text-[11.5px] text-ink-muted">
                                {mod.note}
                              </p>
                            ) : null}
                          </div>
                        </label>

                        {checked ? (
                          <button
                            type="button"
                            disabled={applying}
                            onClick={() =>
                              setDraft((prev) => {
                                if (!prev) return prev;
                                const next = prev.enabledModKeys.includes(mod.key)
                                  ? prev.enabledModKeys.filter((k) => k !== mod.key)
                                  : [...prev.enabledModKeys, mod.key];
                                return { ...prev, enabledModKeys: next };
                              })
                            }
                            className="btn btn-ghost shrink-0 px-2 py-1 text-xs"
                          >
                            {enabled ? "Enabled" : "Disabled"}
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {reviewCrosshair || review.perfReview || review.gameplay || review.binds ? (
              <div className="flex flex-col gap-2">
                <span className="t-row">Settings</span>
                <div className="flex flex-col divide-y divide-edge border-y border-edge">
                  {reviewCrosshair ? (
                    <label className="flex cursor-pointer items-center justify-between gap-3 py-2.5">
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          data-testid="deadlock-import-opt-crosshair"
                          checked={draft.importCrosshair}
                          disabled={applying}
                          onChange={(event) =>
                            setDraft((prev) =>
                              prev ? { ...prev, importCrosshair: event.target.checked } : prev,
                            )
                          }
                        />
                        <span className="text-[13.5px] text-ink">Crosshair</span>
                      </span>
                      <span className="flex items-center gap-2 text-[12px] text-ink-muted">
                        <span
                          className="inline-block h-3 w-3 rounded-sm border border-edge"
                          style={{ backgroundColor: reviewCrosshair.color }}
                          aria-hidden="true"
                        />
                        {`Pip ${reviewCrosshair.pipWidth}×${reviewCrosshair.pipHeight}, gap ${reviewCrosshair.pipGap}`}
                      </span>
                    </label>
                  ) : null}

                  {review.perfReview ? (
                    <label className="flex cursor-pointer items-center justify-between gap-3 py-2.5">
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          data-testid="deadlock-import-opt-perf"
                          checked={draft.importPerf}
                          disabled={applying}
                          onChange={(event) =>
                            setDraft((prev) =>
                              prev ? { ...prev, importPerf: event.target.checked } : prev,
                            )
                          }
                        />
                        <span className="text-[13.5px] text-ink">Performance overrides</span>
                      </span>
                      <span className="t-meta">
                        {`${review.perfReview.matchedSettings.length + Object.keys(review.perfReview.extraConvars ?? {}).length} setting(s)`}
                      </span>
                    </label>
                  ) : null}

                  {review.gameplay ? (
                    <label className="flex cursor-pointer items-center justify-between gap-3 py-2.5">
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          data-testid="deadlock-import-opt-gameplay"
                          checked={draft.importGameplay}
                          disabled={applying}
                          onChange={(event) =>
                            setDraft((prev) =>
                              prev ? { ...prev, importGameplay: event.target.checked } : prev,
                            )
                          }
                        />
                        <span className="text-[13.5px] text-ink">Gameplay settings</span>
                      </span>
                      <span className="t-meta">
                        {`${countGameplayOverrides(review.gameplay)} setting(s)`}
                      </span>
                    </label>
                  ) : null}

                  {review.binds ? (
                    <label className="flex cursor-pointer items-center justify-between gap-3 py-2.5">
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          data-testid="deadlock-import-opt-binds"
                          checked={draft.importBinds}
                          disabled={applying}
                          onChange={(event) =>
                            setDraft((prev) =>
                              prev ? { ...prev, importBinds: event.target.checked } : prev,
                            )
                          }
                        />
                        <span className="text-[13.5px] text-ink">Keybinds</span>
                      </span>
                      <span className="t-meta">
                        {(() => {
                          const counts = countBindsOverrides(review.binds);
                          const parts: string[] = [];
                          if (counts.actions > 0) parts.push(`${counts.actions} action`);
                          if (counts.consoleBinds > 0) parts.push(`${counts.consoleBinds} console`);
                          if (counts.modes > 0) parts.push(`${counts.modes} cast mode`);
                          return parts.join(" · ");
                        })()}
                      </span>
                    </label>
                  ) : null}
                </div>
              </div>
            ) : null}

            {reviewCfgFiles.length > 0 ? (
              <div className="flex flex-col gap-2">
                <div>
                  <span className="t-row">Config &amp; console commands</span>
                  <p className="t-meta mt-0.5">
                    Review commands before checking a file to include it in the profile.
                  </p>
                </div>
                <div className="flex flex-col gap-2.5">
                  {reviewCfgFiles.map((cfg) => {
                    const checked = draft.selectedCfgPaths.includes(cfg.path);
                    return (
                      <div key={cfg.path} className="border border-edge p-2.5">
                        <label className="flex cursor-pointer items-center justify-between gap-2">
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              data-testid={`deadlock-import-cfg-${cfg.path}`}
                              checked={checked}
                              disabled={applying}
                              onChange={(event) => {
                                const on = event.target.checked;
                                setDraft((prev) => {
                                  if (!prev) return prev;
                                  const next = on
                                    ? [...prev.selectedCfgPaths, cfg.path]
                                    : prev.selectedCfgPaths.filter((p) => p !== cfg.path);
                                  return { ...prev, selectedCfgPaths: next };
                                });
                              }}
                            />
                            <code className="font-mono text-[12.5px] text-ink">{cfg.path}</code>
                          </span>
                          <span className="t-meta">{`${cfg.lineCount} line(s)`}</span>
                        </label>
                        <pre className="mt-2 max-h-28 overflow-auto bg-panel p-2 font-mono text-[11px] text-ink-muted">
                          {cfg.text.trimEnd()}
                        </pre>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <OperationError message={error} onDismiss={() => setError(null)} />

            {applying && progress ? (
              <p className="t-meta">
                <Loading>
                  {`${progress.stage === "extracting" ? "Extracting" : "Downloading"} ${progress.current} of ${progress.total}: ${progress.modName}…`}
                </Loading>
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 border-t border-edge pt-3">
              <button
                type="button"
                disabled={applying}
                onClick={() => void closeReview()}
                className="btn btn-ghost"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="deadlock-import-confirm"
                disabled={!canSubmit}
                onClick={handleApplyImport}
                className="btn btn-primary"
              >
                <DownloadSimple size={15} aria-hidden="true" />
                {applying ? "Importing…" : "Import"}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
