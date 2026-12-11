import { FileCode, FilePlus, MagnifyingGlass, WarningCircle, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DeadlockCfgFile, DeadlockProfileDetail } from "../../lib/bridge";
import {
  DEADLOCK_COMPLETION_CATALOG,
  lintDeadlockCfgFiles,
  normalizeNewDeadlockCfgName,
  validateDeadlockCfgPath,
} from "../../lib/deadlock-ui";
import { blockingFindingsForFile, findingTierClass } from "../../lib/files-ui";
import { FilesEditor } from "../FilesEditor";
import { Modal } from "../ui/Modal";

/**
 * Deadlock user `.cfg` workspace matching TF2's Files pane: unified split
 * surface with file filter rail, inline New cfg form, CodeMirror editor,
 * bottom Problems toggle/drawer, and Modal delete confirmation.
 */
export function DeadlockFilesPane({
  detail,
  active,
  running,
  busy,
  onSaveFile,
  onDeleteFile,
  onDirtyChange,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  onSaveFile: (path: string, text: string) => Promise<boolean>;
  onDeleteFile: (path: string) => Promise<boolean>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const cfgFiles: DeadlockCfgFile[] = detail.cfgFiles;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<"new" | "problems" | null>(null);
  const [newPathInput, setNewPathInput] = useState("autoexec.cfg");
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<
    { id: number; line?: number; from?: number; to?: number } | undefined
  >(undefined);
  const profileId = detail.id;
  const profileIdRef = useRef(profileId);
  profileIdRef.current = profileId;

  function dropDraftPath(path: string) {
    const lower = path.toLowerCase();
    setDrafts((curr) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [key, value] of Object.entries(curr)) {
        if (key.toLowerCase() === lower) {
          changed = true;
        } else {
          next[key] = value;
        }
      }
      return changed ? next : curr;
    });
  }

  useEffect(() => {
    void profileId;
    setDrafts({});
    setConfirmDeletePath(null);
    setPanel(null);
    setQuery("");
    setSelectedPath(null);
  }, [profileId]);

  useEffect(() => {
    if (!active) setConfirmDeletePath(null);
  }, [active]);

  const anyDirty = useMemo(
    () => cfgFiles.some((file) => !file.readOnly && (drafts[file.path] ?? file.text) !== file.text),
    [cfgFiles, drafts],
  );

  useEffect(() => {
    onDirtyChange?.(anyDirty);
  }, [anyDirty, onDirtyChange]);

  const currentFile =
    (selectedPath ? cfgFiles.find((f) => f.path === selectedPath) : undefined) ??
    cfgFiles.find((f) => !f.readOnly && f.path.toLowerCase() === "autoexec.cfg") ??
    cfgFiles.find((f) => !f.readOnly) ??
    cfgFiles.find((f) => f.path.toLowerCase() === "user_convars_0_slot0.vcfg") ??
    cfgFiles[0] ??
    null;
  const currentText = currentFile ? (drafts[currentFile.path] ?? currentFile.text) : "";
  const isDirty = currentFile && !currentFile.readOnly ? currentText !== currentFile.text : false;

  const trimmedQuery = query.trim().toLowerCase();
  const filteredFiles = useMemo(
    () =>
      trimmedQuery
        ? cfgFiles.filter((file) => file.path.toLowerCase().includes(trimmedQuery))
        : cfgFiles,
    [cfgFiles, trimmedQuery],
  );
  const profileCfgs = useMemo(
    () => filteredFiles.filter((file) => !file.readOnly),
    [filteredFiles],
  );
  const gameSettingsFiles = useMemo(
    () =>
      filteredFiles.filter((file) => file.readOnly && !file.path.toLowerCase().endsWith(".cfg")),
    [filteredFiles],
  );
  const valveCfgs = useMemo(
    () => filteredFiles.filter((file) => file.readOnly && file.path.toLowerCase().endsWith(".cfg")),
    [filteredFiles],
  );

  const lintInput = useMemo(
    () =>
      cfgFiles
        .filter((file) => !file.readOnly && file.path.toLowerCase().endsWith(".cfg"))
        .map((file) => ({
          ...file,
          text: drafts[file.path] ?? file.text,
        })),
    [cfgFiles, drafts],
  );
  const lintResult = useMemo(() => lintDeadlockCfgFiles(lintInput), [lintInput]);
  const currentBlocking = useMemo(
    () =>
      currentFile && !currentFile.readOnly
        ? blockingFindingsForFile(lintResult.findings, currentFile.path)
        : [],
    [lintResult.findings, currentFile],
  );
  const visibleFindings = useMemo(
    () =>
      currentFile && !currentFile.readOnly
        ? lintResult.findings.filter((f) => f.file === currentFile.path)
        : [],
    [lintResult.findings, currentFile],
  );

  const locked = running || busy;
  const canSaveCurrent =
    Boolean(currentFile) &&
    !currentFile?.readOnly &&
    !locked &&
    isDirty &&
    currentBlocking.length === 0;
  const existingPaths = cfgFiles.map((f) => f.path);
  const newPathProblem =
    panel === "new" ? validateDeadlockCfgPath(newPathInput, existingPaths) : null;

  const lintStatus = currentBlocking.length
    ? `${currentBlocking.length} blocking ${currentBlocking.length === 1 ? "issue" : "issues"}`
    : visibleFindings.length
      ? `${visibleFindings.length} advisory ${visibleFindings.length === 1 ? "note" : "notes"}`
      : "No blocking issues";

  async function handleSaveCurrent() {
    if (!currentFile || !canSaveCurrent) return;
    const saved = await onSaveFile(currentFile.path, currentText);
    if (saved) {
      setDrafts((curr) => {
        const next = { ...curr };
        delete next[currentFile.path];
        return next;
      });
    }
  }

  async function handleCreateNew() {
    if (locked || newPathProblem) return;
    const activeProfile = profileId;
    const nextPath = normalizeNewDeadlockCfgName(newPathInput);
    const saved = await onSaveFile(nextPath, `// ${nextPath}\n`);
    if (saved && profileIdRef.current === activeProfile) {
      dropDraftPath(nextPath);
      setPanel(null);
      setNewPathInput("custom.cfg");
      setSelectedPath(nextPath);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDeletePath || locked) return;
    const activeProfile = profileId;
    const target = confirmDeletePath;
    setConfirmDeletePath(null);
    const deleted = await onDeleteFile(target);
    if (deleted && profileIdRef.current === activeProfile) {
      dropDraftPath(target);
      setSelectedPath((curr) => (curr?.toLowerCase() === target.toLowerCase() ? null : curr));
    }
  }

  function discardCurrent() {
    if (!currentFile) return;
    setDrafts((curr) => {
      const next = { ...curr };
      delete next[currentFile.path];
      return next;
    });
  }

  const showProblems = panel === "problems" && Boolean(currentFile && !currentFile.readOnly);

  function renderFileButton(file: DeadlockCfgFile) {
    const selected = file.path === currentFile?.path;
    const dirty = !file.readOnly && (drafts[file.path] ?? file.text) !== file.text;
    const name = file.path.split("/").pop() ?? file.path;
    return (
      <button
        type="button"
        key={file.path}
        data-testid={`deadlock-file-${file.path}`}
        data-active={selected}
        aria-current={selected ? "true" : undefined}
        title={file.path}
        onClick={() => {
          setConfirmDeletePath(null);
          setSelectedPath(file.path);
        }}
        className={`flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left transition-colors duration-150 hover:bg-panel-raised ${
          selected ? "bg-panel-raised text-ink" : "text-ink-muted"
        }`}
      >
        <FileCode size={15} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm text-ink">
          {name}
          {dirty ? (
            <>
              <span aria-hidden="true"> •</span>
              <span className="sr-only"> Unsaved</span>
            </>
          ) : null}
        </span>
      </button>
    );
  }

  return (
    <section
      data-testid="deadlock-settings-files"
      className="flex min-h-0 min-w-0 flex-col gap-3 text-left"
    >
      <header className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h1 className="t-pane" data-pane-heading tabIndex={-1}>
          Files
        </h1>
      </header>

      <div className="surface grid min-w-0 overflow-hidden min-[720px]:grid-cols-[200px_minmax(0,1fr)]">
        <aside
          aria-label="Profile files"
          className="min-w-0 border-edge border-b min-[720px]:border-r min-[720px]:border-b-0"
        >
          <div className="flex items-center gap-1.5 border-edge border-b p-2">
            <label className="sr-only" htmlFor="deadlock-files-search">
              Filter files by path
            </label>
            <div className="relative min-w-0 flex-1">
              <MagnifyingGlass
                size={14}
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-ink-muted"
              />
              <input
                id="deadlock-files-search"
                type="search"
                className="input w-full py-1.5 pr-2 pl-7"
                placeholder="Filter files"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setQuery("");
                }}
              />
            </div>
            <button
              type="button"
              data-testid="deadlock-files-new"
              disabled={locked}
              className={`flex shrink-0 items-center gap-1 rounded px-2 py-1.5 text-xs transition-colors duration-150 hover:bg-panel-raised hover:text-ink focus-visible:outline disabled:opacity-50 ${
                panel === "new" ? "bg-panel-raised text-ink" : "text-ink-muted"
              }`}
              aria-label="New cfg"
              aria-expanded={panel === "new"}
              onClick={() => {
                setNewPathInput(
                  existingPaths.some((p) => p.toLowerCase() === "autoexec.cfg")
                    ? "custom.cfg"
                    : "autoexec.cfg",
                );
                setPanel(panel === "new" ? null : "new");
              }}
            >
              <FilePlus size={15} aria-hidden="true" />
              <span>New cfg</span>
            </button>
          </div>

          {panel === "new" ? (
            <form
              data-testid="deadlock-files-new-form"
              className="p-3"
              aria-label="New cfg"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreateNew();
              }}
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="t-row">New cfg</h3>
                <button
                  type="button"
                  className="rounded p-1.5 text-ink-muted hover:bg-panel-raised hover:text-ink focus-visible:outline"
                  aria-label="Close new cfg"
                  onClick={() => setPanel(null)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <label className="sr-only" htmlFor="deadlock-new-cfg-name">
                Cfg file path
              </label>
              <input
                id="deadlock-new-cfg-name"
                data-testid="deadlock-new-cfg-name"
                type="text"
                value={newPathInput}
                disabled={locked}
                onChange={(event) => setNewPathInput(event.target.value)}
                placeholder="autoexec.cfg"
                className="input w-full font-mono text-xs"
              />
              {newPathProblem ? (
                <p
                  data-testid="deadlock-new-cfg-error"
                  className="t-meta mt-2 break-words text-error"
                >
                  {newPathProblem}
                </p>
              ) : (
                <p className="t-meta mt-2">
                  game/citadel/cfg — citadel_*.cfg and *.vcfg stay untouched.
                </p>
              )}
              <button
                type="submit"
                data-testid="deadlock-new-cfg-create"
                disabled={locked || Boolean(newPathProblem)}
                className="btn btn-primary mt-3 w-full"
              >
                Create
              </button>
            </form>
          ) : (
            <div className="py-2">
              {(!trimmedQuery || profileCfgs.length > 0) && (
                <div className="mb-2 last:mb-0">
                  <h3 className="px-3 py-1 text-[11px] font-medium text-ink-muted">Profile cfgs</h3>
                  {profileCfgs.length > 0 ? (
                    profileCfgs.map(renderFileButton)
                  ) : (
                    <p className="t-meta px-3 py-2" data-testid="deadlock-files-empty">
                      No user cfg files yet.
                    </p>
                  )}
                </div>
              )}
              {gameSettingsFiles.length > 0 ? (
                <div className="mb-2 last:mb-0">
                  <h3 className="px-3 py-1 text-[11px] font-medium text-ink-muted">
                    Game settings
                  </h3>
                  {gameSettingsFiles.map(renderFileButton)}
                </div>
              ) : null}
              {valveCfgs.length > 0 ? (
                <div className="mb-2 last:mb-0">
                  <h3 className="px-3 py-1 text-[11px] font-medium text-ink-muted">Deadlock</h3>
                  {valveCfgs.map(renderFileButton)}
                </div>
              ) : null}
              {trimmedQuery && filteredFiles.length === 0 ? (
                <p className="t-meta px-3 py-2" data-testid="deadlock-files-empty">
                  No matching files.
                </p>
              ) : null}
            </div>
          )}
        </aside>

        <div className="min-w-0">
          <div className="flex min-h-11 min-w-0 items-center gap-2 border-edge border-b bg-bg px-3">
            <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
              <FileCode size={15} className="shrink-0 text-ink-muted" aria-hidden="true" />
              <span className="truncate">
                {currentFile?.path.split("/").pop() ?? "No file open"}
              </span>
              {isDirty ? (
                <>
                  <span className="text-ink-muted" aria-hidden="true">
                    •
                  </span>
                  <span className="sr-only">Unsaved</span>
                </>
              ) : null}
              {currentFile?.readOnly ? <span className="t-meta shrink-0">Read-only</span> : null}
            </div>

            {currentFile && !currentFile.readOnly ? (
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  data-testid="deadlock-file-delete"
                  disabled={locked}
                  onClick={() => setConfirmDeletePath(currentFile.path)}
                  className="btn btn-ghost"
                >
                  Delete
                </button>
                {isDirty ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={locked}
                    onClick={discardCurrent}
                  >
                    Discard
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="deadlock-file-save"
                  disabled={!canSaveCurrent}
                  onClick={() => void handleSaveCurrent()}
                  className="btn btn-primary"
                >
                  Save
                </button>
              </div>
            ) : null}
          </div>

          {currentFile ? (
            <FilesEditor
              profileId={detail.id}
              path={currentFile.path}
              value={currentText}
              readOnly={currentFile.readOnly || locked}
              active={active}
              compact={showProblems}
              files={lintInput}
              catalog={DEADLOCK_COMPLETION_CATALOG}
              target={jumpTarget}
              canSave={canSaveCurrent}
              canSaveShortcut={canSaveCurrent}
              onShowProblems={() => {
                if (!currentFile.readOnly) setPanel("problems");
              }}
              onChange={(nextText) =>
                setDrafts((curr) => ({ ...curr, [currentFile.path]: nextText }))
              }
              onSave={() => void handleSaveCurrent()}
              statusStart={
                currentFile.readOnly ? (
                  <span className="px-1 text-ink-muted">Read-only</span>
                ) : (
                  <div className="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="deadlock-files-problems-toggle"
                      className={`flex items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors duration-150 hover:bg-panel-raised hover:text-ink focus-visible:outline ${
                        showProblems ? "bg-panel-raised text-ink" : "text-ink-muted"
                      }`}
                      aria-pressed={showProblems}
                      onClick={() => setPanel(showProblems ? null : "problems")}
                    >
                      <WarningCircle size={14} aria-hidden="true" />
                      <span>
                        Problems{visibleFindings.length ? ` ${visibleFindings.length}` : ""}
                      </span>
                    </button>
                    <span
                      role="status"
                      className={
                        lintStatus === "No blocking issues"
                          ? "sr-only"
                          : "truncate px-1 text-ink-muted"
                      }
                    >
                      {lintStatus}
                    </span>
                  </div>
                )
              }
            />
          ) : (
            <p className="t-meta min-h-80 p-4">No cfg files in this profile.</p>
          )}

          {showProblems ? (
            <section
              className="border-edge border-t bg-bg px-3 py-2"
              data-testid="deadlock-files-findings"
              aria-label="Problems"
            >
              {visibleFindings.length === 0 ? (
                <p className="t-meta">No problems in this file.</p>
              ) : (
                <ul className="m-0 max-h-40 list-none space-y-1.5 overflow-y-auto p-0">
                  {visibleFindings.map((finding, idx) => (
                    <li
                      key={`${finding.ruleId}-${finding.file}-${finding.line}-${finding.col}-${finding.message}`}
                      className="flex flex-wrap items-center justify-between gap-2 py-1"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={`badge shrink-0 ${findingTierClass(finding.tier)}`}>
                          {finding.tier}
                        </span>
                        <span className="t-meta text-ink">{finding.message}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setJumpTarget({
                            id: Date.now() + idx,
                            line: finding.line,
                            from: finding.from,
                            to: finding.to,
                          })
                        }
                        className="t-meta shrink-0 font-mono text-brand hover:underline"
                      >
                        L{finding.line}:{finding.col}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </div>
      </div>

      <Modal
        open={confirmDeletePath !== null && active}
        title={confirmDeletePath ? `Delete ${confirmDeletePath.split("/").pop()}?` : ""}
        onClose={() => setConfirmDeletePath(null)}
      >
        <p className="t-body text-ink-muted">
          Removes <span className="font-mono text-ink">{confirmDeletePath}</span> from this profile
          and your live Deadlock folder.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setConfirmDeletePath(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="deadlock-file-confirm-delete"
            className="btn btn-danger"
            disabled={locked || !confirmDeletePath}
            onClick={() => void handleConfirmDelete()}
          >
            Delete file
          </button>
        </div>
      </Modal>
    </section>
  );
}
