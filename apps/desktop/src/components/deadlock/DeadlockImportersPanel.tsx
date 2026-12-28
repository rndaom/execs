import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import type { Api } from "../../lib/api";
import {
  type DeadlockImportModEntry,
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
import { PageColumn, PageColumns } from "../../scene/panel/Page";
import {
  PanelGroup,
  PanelItem,
  PanelLine,
  PanelPick,
  PanelRows,
  PanelSwitch,
} from "../../scene/panel/Panel";
import { Alert } from "../ui/Alert";
import { Modal } from "../ui/Modal";
import { OperationError } from "../ui/OperationError";
import { Loading } from "../ui/Spinner";

/** Other mod managers, files and share codes, each looked through before anything is imported. */
export function DeadlockImportersPanel({
  api,
  active,
  profileId,
  running,
  busy,
  onBeforeReplace,
  onImported,
  onImportFailed,
}: {
  api: Api;
  active: boolean;
  /** The active profile, or null while there is none. */
  profileId: string | null;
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
  const [target, setTarget] = useState<string | null>(null);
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

  /** `into` is the profile that was active when the import began. */
  function openReview(next: DeadlockSetupImportReview, into: string | null) {
    setError(null);
    setReview(next);
    setTarget(into);
    setDraft(createInitialImportDraft(next, into !== null));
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
      openReview(next, profileId);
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
      if (next) openReview(next, profileId);
    } catch (err) {
      setError(invokeErrorMessage(err));
    } finally {
      setInspecting(false);
    }
  }

  async function handleInspectShareCode(event: FormEvent) {
    event.preventDefault();
    const trimmed = shareCode.trim();
    if (!trimmed) return;
    setError(null);
    setInspecting(true);
    try {
      const next = await api.inspectDeadlockShareCode(trimmed);
      openReview(next, profileId);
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
      const result = await api.applyDeadlockSetupImport(selection, target);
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
  const profileKey = draft?.selectedProfileKey ?? null;
  const reviewMods = review ? orderedReviewMods(review, profileKey) : [];
  const reviewCrosshair = review ? effectiveReviewCrosshair(review, profileKey) : null;
  const reviewCfgFiles = review ? effectiveReviewCfgFiles(review, profileKey) : [];
  const selectableMods = reviewMods.filter((mod) => isImportModSelectable(mod.status));
  const canSubmit =
    review !== null &&
    draft !== null &&
    !running &&
    !busy &&
    !applying &&
    hasAnythingSelected(review, draft) &&
    (draft.targetMode === "active" || draft.profileName.trim().length > 0);
  const update = (change: Partial<DeadlockImportReviewDraft>) =>
    setDraft((current) => (current ? { ...current, ...change } : current));
  const takeMod = (mod: DeadlockImportModEntry, taken: boolean) =>
    setDraft((current) => {
      if (!current) return current;
      const without = (keys: string[]) => keys.filter((key) => key !== mod.key);
      const selected = without(current.selectedModKeys);
      const enabled = without(current.enabledModKeys);
      return {
        ...current,
        selectedModKeys: taken ? [...selected, mod.key] : selected,
        enabledModKeys: taken && mod.enabled ? [...enabled, mod.key] : enabled,
      };
    });

  return (
    <div data-testid="deadlock-importers-panel">
      {error && !review ? (
        <OperationError message={error} onDismiss={() => setError(null)} className="mt-4" />
      ) : null}

      <PageColumns>
        <PageColumn>
          <PanelGroup
            title="On this computer"
            action={
              <button
                type="button"
                data-testid="deadlock-importers-rescan"
                className="panel-link"
                disabled={scanning || inspecting || applying}
                onClick={() => void scanManagers()}
              >
                Refresh
              </button>
            }
          >
            {scanning && !scannedOnce ? (
              <p className="panel-note">
                <Loading>Looking for Deadlock Mod Manager and Grimoire…</Loading>
              </p>
            ) : managers.length === 0 ? (
              <p data-testid="deadlock-importers-no-managers" className="panel-note">
                Deadlock Mod Manager and Grimoire weren't found. If yours is somewhere else, import
                its folder.
              </p>
            ) : (
              <PanelRows testId="deadlock-importers-managers-list">
                {managers.map((manager) => (
                  <PanelItem
                    key={`${manager.kind}-${manager.rootPath}`}
                    testId={`deadlock-detected-manager-${manager.kind}`}
                    name={manager.name}
                    note={
                      <>
                        {manager.summary}
                        <br />
                        {manager.rootPath}
                      </>
                    }
                    end={
                      <button
                        type="button"
                        data-testid={`deadlock-inspect-manager-${manager.kind}`}
                        className="panel-link"
                        aria-label={`Import from ${manager.name}`}
                        disabled={locked}
                        onClick={() => void handleInspectManager(manager)}
                      >
                        Import…
                      </button>
                    }
                  />
                ))}
              </PanelRows>
            )}
          </PanelGroup>
        </PageColumn>
        <PageColumn>
          <PanelGroup title="Shared setups">
            <PanelRows>
              <PanelItem
                name="From a file"
                note="A shared setup as ZIP, 7z or RAR, or a profile from another mod manager"
                end={
                  <button
                    type="button"
                    data-testid="deadlock-import-pick-file"
                    className="panel-link"
                    aria-label="Import from a file"
                    disabled={locked}
                    onClick={() => void handlePickDialog("file")}
                  >
                    Import…
                  </button>
                }
              />
              <PanelItem
                name="From a folder"
                note="With mods, configs, a crosshair or keybinds"
                end={
                  <button
                    type="button"
                    data-testid="deadlock-import-pick-folder"
                    className="panel-link"
                    aria-label="Import from a folder"
                    disabled={locked}
                    onClick={() => void handlePickDialog("folder")}
                  >
                    Import…
                  </button>
                }
              />
            </PanelRows>
          </PanelGroup>
        </PageColumn>
        <PageColumn>
          <PanelGroup title="Share code">
            <form className="mt-3" onSubmit={(event) => void handleInspectShareCode(event)}>
              <input
                type="text"
                aria-label="Share code"
                data-testid="deadlock-share-code-input"
                className="panel-field"
                value={shareCode}
                disabled={locked}
                placeholder="mp1:…"
                onChange={(event) => setShareCode(event.target.value)}
              />
              <p className="panel-note">From Grimoire. Its mods come from GameBanana.</p>
              <button
                type="submit"
                data-testid="deadlock-share-code-inspect"
                className="btn btn-ghost mt-3"
                disabled={locked || shareCode.trim().length === 0}
              >
                {inspecting ? "Reading…" : "Import…"}
              </button>
            </form>
          </PanelGroup>
        </PageColumn>
      </PageColumns>

      <Modal
        open={active && review !== null && draft !== null}
        title={review ? `Import from ${importSourceKindLabel(review.sourceKind)}` : "Import"}
        description={review?.sourceLabel}
        testId="deadlock-setup-import-modal"
        className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6"
        onClose={() => void closeReview()}
      >
        {review && draft ? (
          <>
            {running ? (
              <Alert tone="warn" className="mt-4">
                Close Deadlock to import this.
              </Alert>
            ) : null}
            {(review.warnings ?? []).map((warning) => (
              <p key={warning} className="panel-note text-warn">
                {warning}
              </p>
            ))}

            <PanelGroup title="Import into">
              {target !== null ? (
                <PanelPick
                  label="Import into"
                  options={[
                    { id: "new", label: "A new profile" },
                    { id: "active", label: "This profile" },
                  ]}
                  value={draft.targetMode}
                  disabled={applying}
                  onPick={(targetMode) => update({ targetMode })}
                />
              ) : null}
              {draft.targetMode === "new" ? (
                <>
                  <PanelLine label="Name">
                    <input
                      type="text"
                      data-testid="deadlock-import-profile-name"
                      className="panel-field max-w-[320px]"
                      maxLength={80}
                      value={draft.profileName}
                      disabled={applying}
                      onChange={(event) => update({ profileName: event.target.value })}
                    />
                  </PanelLine>
                  <PanelSwitch
                    label="Switch to it afterwards"
                    on={draft.activateNew}
                    disabled={applying}
                    onChange={(activateNew) => update({ activateNew })}
                  />
                </>
              ) : null}
              {(review.profiles ?? []).length > 1 ? (
                <PanelLine label="Profile there">
                  <select
                    data-testid="deadlock-import-source-profile"
                    className="panel-field max-w-[320px]"
                    value={draft.selectedProfileKey ?? ""}
                    disabled={applying}
                    onChange={(event) =>
                      setDraft((current) =>
                        current
                          ? applySourceProfileChoice(review, current, event.target.value)
                          : current,
                      )
                    }
                  >
                    {(review.profiles ?? []).map((profile) => (
                      <option key={profile.key} value={profile.key}>
                        {profile.active ? `${profile.name} (in use)` : profile.name}
                      </option>
                    ))}
                  </select>
                </PanelLine>
              ) : null}
            </PanelGroup>

            {reviewMods.length > 0 ? (
              <PanelGroup
                title={`Mods (${draft.selectedModKeys.length} of ${reviewMods.length})`}
                action={
                  <span className="panel-actions">
                    <button
                      type="button"
                      className="panel-link"
                      disabled={applying || selectableMods.length === 0}
                      onClick={() =>
                        update({
                          selectedModKeys: selectableMods.map(({ key }) => key),
                          enabledModKeys: selectableMods
                            .filter(({ enabled }) => enabled)
                            .map(({ key }) => key),
                        })
                      }
                    >
                      All
                    </button>
                    <button
                      type="button"
                      className="panel-link"
                      disabled={applying || draft.selectedModKeys.length === 0}
                      onClick={() => update({ selectedModKeys: [], enabledModKeys: [] })}
                    >
                      None
                    </button>
                  </span>
                }
              >
                <PanelRows testId="deadlock-import-mods-list">
                  {reviewMods.map((mod) => {
                    const taken = draft.selectedModKeys.includes(mod.key);
                    const enabled = draft.enabledModKeys.includes(mod.key);
                    const status = importModStatusLabel(mod.status);
                    const facts = [mod.author, mod.fileName, formatImportBytes(mod.bytes)];
                    return (
                      <Include
                        key={mod.key}
                        name={mod.name}
                        note={
                          <>
                            <span className={status.tone === "warn" ? "text-warn" : undefined}>
                              {status.text}
                            </span>
                            {facts.filter(Boolean).map((fact) => ` · ${fact}`)}
                            {mod.note ? (
                              <>
                                <br />
                                {mod.note}
                              </>
                            ) : null}
                          </>
                        }
                        taken={taken}
                        disabled={applying || !isImportModSelectable(mod.status)}
                        onTake={(next) => takeMod(mod, next)}
                        end={
                          taken ? (
                            <button
                              type="button"
                              className="panel-link"
                              aria-label={`${mod.name} is ${enabled ? "on" : "off"} after the import`}
                              title="On or off after the import"
                              disabled={applying}
                              onClick={() =>
                                update({
                                  enabledModKeys: enabled
                                    ? draft.enabledModKeys.filter((key) => key !== mod.key)
                                    : [...draft.enabledModKeys, mod.key],
                                })
                              }
                            >
                              {enabled ? "On" : "Off"}
                            </button>
                          ) : null
                        }
                      />
                    );
                  })}
                </PanelRows>
              </PanelGroup>
            ) : null}

            {reviewCrosshair || review.perfReview || review.gameplay || review.binds ? (
              <PanelGroup title="Settings">
                <PanelRows>
                  {reviewCrosshair ? (
                    <Include
                      name="Crosshair"
                      testId="deadlock-import-opt-crosshair"
                      taken={draft.importCrosshair}
                      disabled={applying}
                      onTake={(importCrosshair) => update({ importCrosshair })}
                      end={
                        <span className="panel-note mt-0! flex items-center gap-2">
                          <i
                            aria-hidden="true"
                            className="inline-block size-3 rounded-sm"
                            style={{ backgroundColor: reviewCrosshair.color }}
                          />
                          {`${reviewCrosshair.pipWidth}×${reviewCrosshair.pipHeight}, gap ${reviewCrosshair.pipGap}`}
                        </span>
                      }
                    />
                  ) : null}
                  {review.perfReview ? (
                    <Include
                      name="Graphics"
                      testId="deadlock-import-opt-perf"
                      taken={draft.importPerf}
                      disabled={applying}
                      onTake={(importPerf) => update({ importPerf })}
                      end={settingCount(
                        review.perfReview.matchedSettings.length +
                          Object.keys(review.perfReview.extraConvars ?? {}).length,
                      )}
                    />
                  ) : null}
                  {review.gameplay ? (
                    <Include
                      name="Gameplay"
                      testId="deadlock-import-opt-gameplay"
                      taken={draft.importGameplay}
                      disabled={applying}
                      onTake={(importGameplay) => update({ importGameplay })}
                      end={settingCount(countGameplayOverrides(review.gameplay))}
                    />
                  ) : null}
                  {review.binds ? (
                    <Include
                      name="Binds"
                      testId="deadlock-import-opt-binds"
                      taken={draft.importBinds}
                      disabled={applying}
                      onTake={(importBinds) => update({ importBinds })}
                      end={settingCount(
                        Object.values(countBindsOverrides(review.binds)).reduce(
                          (sum, count) => sum + count,
                          0,
                        ),
                      )}
                    />
                  ) : null}
                </PanelRows>
              </PanelGroup>
            ) : null}

            {reviewCfgFiles.length > 0 ? (
              <PanelGroup title="Configs">
                <p className="panel-note">Their commands run in Deadlock. Read them first.</p>
                <PanelRows>
                  {reviewCfgFiles.map((cfg) => (
                    <Include
                      key={cfg.path}
                      name={cfg.path}
                      note={`${cfg.lineCount} ${cfg.lineCount === 1 ? "line" : "lines"}`}
                      testId={`deadlock-import-cfg-${cfg.path}`}
                      taken={draft.selectedCfgPaths.includes(cfg.path)}
                      disabled={applying}
                      onTake={(taken) =>
                        update({
                          selectedCfgPaths: taken
                            ? [...draft.selectedCfgPaths, cfg.path]
                            : draft.selectedCfgPaths.filter((path) => path !== cfg.path),
                        })
                      }
                    >
                      <pre className="mt-2 max-h-32 overflow-auto font-mono text-[12px] text-ink-muted">
                        {cfg.text.trimEnd()}
                      </pre>
                    </Include>
                  ))}
                </PanelRows>
              </PanelGroup>
            ) : null}

            <OperationError message={error} onDismiss={() => setError(null)} className="mt-4" />

            <div className="mt-5 flex items-center justify-end gap-2">
              {applying && progress ? (
                <p className="panel-note mt-0! min-w-0 flex-1 truncate" role="status">
                  <Loading>
                    {`${progress.stage === "extracting" ? "Extracting" : "Downloading"} ${progress.current} of ${progress.total}: ${progress.modName}`}
                  </Loading>
                </p>
              ) : null}
              <button
                type="button"
                className="btn btn-ghost"
                disabled={applying}
                onClick={() => void closeReview()}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="deadlock-import-confirm"
                className="btn btn-primary"
                disabled={!canSubmit}
                onClick={handleApplyImport}
              >
                {applying ? "Importing…" : "Import"}
              </button>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  );
}

const settingCount = (count: number) => (
  <span className="panel-note mt-0!">{`${count} ${count === 1 ? "setting" : "settings"}`}</span>
);

/** One thing found in the setup, taken along when it is ticked. */
function Include({
  name,
  note,
  end,
  taken,
  disabled,
  testId,
  onTake,
  children,
}: {
  name: string;
  note?: ReactNode;
  end?: ReactNode;
  taken: boolean;
  disabled: boolean;
  testId?: string;
  onTake: (taken: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <PanelItem
      name={
        <label className="flex items-center gap-2.5">
          <input
            type="checkbox"
            data-testid={testId}
            className="accent-[var(--color-brand)]"
            checked={taken}
            disabled={disabled}
            onChange={(event) => onTake(event.target.checked)}
          />
          <span className={disabled ? "text-ink-faint" : undefined}>{name}</span>
        </label>
      }
      note={note ? <span className="block pl-[23px]">{note}</span> : undefined}
      end={end}
    >
      {children}
    </PanelItem>
  );
}
