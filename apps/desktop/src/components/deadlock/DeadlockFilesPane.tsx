import { X } from "@phosphor-icons/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FindingRow, FormTitle, findingKey } from "../../FilesPane";
import type { DeadlockCfgFile, DeadlockProfileDetail } from "../../lib/bridge";
import { lintDeadlockGameinfo } from "../../lib/deadlock-gameinfo-lint";
import {
  DEADLOCK_COMPLETION_CATALOG,
  lintDeadlockCfgFiles,
  normalizeNewDeadlockCfgName,
  validateDeadlockCfgPath,
} from "../../lib/deadlock-ui";
import { blockingFindingsForFile } from "../../lib/files-ui";
import { useFoundSetting } from "../../scene/panel/found";
import { Page } from "../../scene/panel/Page";
import { PanelFind, PanelGroup } from "../../scene/panel/Panel";
import { FilesEditor } from "../FilesEditor";
import { Modal } from "../ui/Modal";
import { GameinfoNotice, UseDeadlocksGameinfo } from "./Gameinfo";
import "../../files.css";

const isCfg = (file: DeadlockCfgFile) => file.path.toLowerCase().endsWith(".cfg");
const GAMEINFO = "gameinfo.gi";
const isGameinfo = (file: DeadlockCfgFile) => file.path === GAMEINFO;
const fileName = (path: string) => path.split("/").pop() ?? path;

export function DeadlockFilesPane({
  detail,
  active,
  running,
  busy,
  onSaveFile,
  onDeleteFile,
  onDirtyChange,
  open = null,
  onRepairGameinfo,
  onResetGameinfo,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  onSaveFile: (path: string, text: string) => Promise<boolean>;
  onDeleteFile: (path: string) => Promise<boolean>;
  onDirtyChange?: (dirty: boolean) => void;
  /** A file to open, asked for on another page. */
  open?: { path: string } | null;
  onRepairGameinfo: () => Promise<unknown>;
  onResetGameinfo: () => Promise<void>;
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

  const found = useFoundSetting("Files");
  useEffect(() => {
    const path = found?.name === GAMEINFO ? GAMEINFO : open?.path;
    if (!path) return;
    setPanel(null);
    setQuery("");
    setSelectedPath(path);
  }, [found, open]);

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
    cfgFiles.find((f) => !f.readOnly && isCfg(f)) ??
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
  const groups = [
    { title: "Your files", files: filteredFiles.filter((file) => !file.readOnly) },
    {
      title: "Game settings",
      files: filteredFiles.filter((file) => file.readOnly && !isCfg(file)),
    },
    {
      title: "Deadlock's own",
      files: filteredFiles.filter((file) => file.readOnly && isCfg(file)),
    },
  ];
  const listed = groups.flatMap(({ files }) => files.map((file) => file.path));

  const lintInput = useMemo(
    () =>
      cfgFiles
        .filter((file) => !file.readOnly && isCfg(file))
        .map((file) => ({
          ...file,
          text: drafts[file.path] ?? file.text,
        })),
    [cfgFiles, drafts],
  );
  const lintResult = useMemo(() => lintDeadlockCfgFiles(lintInput), [lintInput]);
  const visibleFindings = useMemo(() => {
    if (!currentFile || currentFile.readOnly) return [];
    return isGameinfo(currentFile)
      ? lintDeadlockGameinfo(currentFile.path, currentText)
      : lintResult.findings.filter((f) => f.file === currentFile.path);
  }, [lintResult.findings, currentFile, currentText]);
  const currentBlocking = useMemo(
    () => blockingFindingsForFile(visibleFindings, currentFile?.path ?? null),
    [visibleFindings, currentFile],
  );

  const locked = running || busy;
  const canSaveCurrent =
    Boolean(currentFile) &&
    !currentFile?.readOnly &&
    !locked &&
    isDirty &&
    currentBlocking.length === 0;
  // Both write the file again, so what is typed in it is saved or discarded first.
  const gameinfoBlocked = running
    ? "Close Deadlock first"
    : busy
      ? "Saving…"
      : isDirty
        ? "Save or discard your changes first"
        : null;
  const existingPaths = cfgFiles.map((f) => f.path);
  const newPathProblem =
    panel === "new" ? validateDeadlockCfgPath(newPathInput, existingPaths) : null;

  const status = running
    ? "Deadlock running · Save locked"
    : currentFile?.readOnly
      ? "Read-only"
      : currentBlocking.length
        ? `${currentBlocking.length} blocking ${currentBlocking.length === 1 ? "issue" : "issues"}`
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

  function openNew() {
    if (locked) return;
    setNewPathInput(
      existingPaths.some((path) => path.toLowerCase() === "autoexec.cfg")
        ? "custom.cfg"
        : "autoexec.cfg",
    );
    setPanel("new");
  }

  function pick(path: string) {
    setConfirmDeletePath(null);
    setSelectedPath(path);
  }

  function moveFileFocus(event: ReactKeyboardEvent<HTMLButtonElement>, path: string) {
    const at = listed.indexOf(path);
    const next = {
      ArrowDown: listed[Math.min(at + 1, listed.length - 1)],
      ArrowUp: listed[Math.max(at - 1, 0)],
      Home: listed[0],
      End: listed[listed.length - 1],
    }[event.key];
    if (!next) return;
    event.preventDefault();
    pick(next);
    const rows = event.currentTarget.closest(".files-list")?.querySelectorAll("button");
    rows?.[listed.indexOf(next)]?.focus();
  }

  const shortcuts = useRef<(event: KeyboardEvent) => void>(() => {});
  shortcuts.current = (event) => {
    if (
      event.defaultPrevented ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      event.shiftKey ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    const key = event.key.toLowerCase();
    if (key !== "s" && key !== "n") return;
    event.preventDefault();
    if (key === "s") void handleSaveCurrent();
    else openNew();
  };
  // The editor handles these itself while it has focus.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => shortcuts.current(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  const editable = Boolean(currentFile && !currentFile.readOnly);
  const showProblems = panel === "problems" && editable;

  return (
    <Page
      fill
      title="Files"
      testId="deadlock-settings-files"
      actions={
        <button
          type="button"
          data-testid="deadlock-files-new"
          className="panel-link"
          aria-expanded={panel === "new"}
          title="New cfg (Ctrl+N)"
          disabled={locked}
          onClick={() => (panel === "new" ? setPanel(null) : openNew())}
        >
          New cfg
        </button>
      }
    >
      <div className="files">
        <aside aria-label="Profile files" className="files-side">
          {panel === "new" ? (
            <form
              data-testid="deadlock-files-new-form"
              className="files-form"
              aria-label="New cfg"
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreateNew();
              }}
            >
              <FormTitle title="New cfg" close="Close new cfg" onClose={() => setPanel(null)} />
              <label className="panel-titled" htmlFor="deadlock-new-cfg-name">
                File name
                <input
                  id="deadlock-new-cfg-name"
                  data-testid="deadlock-new-cfg-name"
                  className="panel-field"
                  value={newPathInput}
                  disabled={locked}
                  placeholder="autoexec.cfg"
                  spellCheck={false}
                  onChange={(event) => setNewPathInput(event.target.value)}
                />
              </label>
              {newPathProblem ? (
                <p
                  data-testid="deadlock-new-cfg-error"
                  className="panel-note break-words text-danger"
                >
                  {newPathProblem}
                </p>
              ) : (
                <>
                  <p className="panel-note break-all">
                    game/citadel/cfg/{normalizeNewDeadlockCfgName(newPathInput)}
                  </p>
                  {normalizeNewDeadlockCfgName(newPathInput).toLowerCase() === "autoexec.cfg" ? (
                    <p className="panel-note">Runs when Deadlock starts.</p>
                  ) : null}
                </>
              )}
              <button
                type="submit"
                data-testid="deadlock-new-cfg-create"
                disabled={locked || Boolean(newPathProblem)}
                className="btn btn-ghost"
              >
                Create
              </button>
            </form>
          ) : (
            <>
              <PanelFind term={query} placeholder="Search files" onTerm={setQuery} />
              <div className="files-list">
                {groups.map(({ title, files }) =>
                  files.length > 0 ? (
                    <PanelGroup key={title} title={title}>
                      {files.map((file) => {
                        const selected = file.path === currentFile?.path;
                        const dirty =
                          !file.readOnly && (drafts[file.path] ?? file.text) !== file.text;
                        const detail = [
                          file.path.split("/").slice(0, -1).join("/"),
                          dirty ? "Unsaved" : "",
                        ].filter(Boolean);
                        return (
                          <button
                            type="button"
                            key={file.path}
                            data-testid={`deadlock-file-${file.path}`}
                            data-active={selected}
                            data-setting={isGameinfo(file) ? GAMEINFO : undefined}
                            className="files-row"
                            aria-label={`${fileName(file.path)}${dirty ? ", unsaved" : ""}${file.readOnly ? ", read-only" : ""}. ${file.path}`}
                            aria-current={selected ? "true" : undefined}
                            tabIndex={
                              selected ||
                              (!listed.includes(currentFile?.path ?? "") && listed[0] === file.path)
                                ? 0
                                : -1
                            }
                            title={file.path}
                            onClick={() => pick(file.path)}
                            onKeyDown={(event) => moveFileFocus(event, file.path)}
                          >
                            <span>{fileName(file.path)}</span>
                            {detail.length > 0 ? <small>{detail.join(" · ")}</small> : null}
                          </button>
                        );
                      })}
                    </PanelGroup>
                  ) : title === "Your files" && !trimmedQuery ? (
                    <PanelGroup key={title} title={title}>
                      <p className="panel-note" data-testid="deadlock-files-empty">
                        No cfg files yet.
                      </p>
                    </PanelGroup>
                  ) : null,
                )}
                {trimmedQuery && filteredFiles.length === 0 ? (
                  <p className="panel-note" data-testid="deadlock-files-empty">
                    Nothing found for "{query.trim()}".
                  </p>
                ) : null}
              </div>
            </>
          )}
        </aside>

        {currentFile ? (
          <FilesEditor
            profileId={detail.id}
            path={currentFile.path}
            value={currentText}
            readOnly={currentFile.readOnly || busy}
            active={active}
            files={lintInput}
            catalog={DEADLOCK_COMPLETION_CATALOG}
            target={jumpTarget}
            canSave={canSaveCurrent}
            canSaveShortcut={canSaveCurrent}
            onNewCfg={openNew}
            onShowProblems={() => {
              if (editable) setPanel("problems");
            }}
            onChange={(nextText) =>
              setDrafts((curr) => ({ ...curr, [currentFile.path]: nextText }))
            }
            onSave={() => void handleSaveCurrent()}
            title={
              <>
                <h2 title={currentFile.path}>{fileName(currentFile.path)}</h2>
                {isDirty ? <small>Unsaved</small> : editable ? null : <small>Read-only</small>}
              </>
            }
            actions={
              editable ? (
                <>
                  {isGameinfo(currentFile) ? (
                    detail.gameinfo.state === "game" ? null : (
                      <UseDeadlocksGameinfo
                        className="page-word"
                        blocked={gameinfoBlocked}
                        onReset={onResetGameinfo}
                      />
                    )
                  ) : (
                    <button
                      type="button"
                      data-testid="deadlock-file-delete"
                      className="page-word"
                      disabled={locked}
                      onClick={() => setConfirmDeletePath(currentFile.path)}
                    >
                      Delete
                    </button>
                  )}
                  {isDirty ? (
                    <button
                      type="button"
                      className="page-word"
                      aria-label="Discard file"
                      disabled={busy}
                      onClick={discardCurrent}
                    >
                      Discard
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-testid="deadlock-file-save"
                    className="btn btn-primary"
                    disabled={!canSaveCurrent}
                    onClick={() => void handleSaveCurrent()}
                  >
                    Save
                  </button>
                </>
              ) : null
            }
            statusStart={
              <div className="files-tools">
                {editable ? (
                  <button
                    type="button"
                    data-testid="deadlock-files-problems-toggle"
                    className="page-word"
                    aria-pressed={showProblems}
                    onClick={() => setPanel(showProblems ? null : "problems")}
                  >
                    Problems{visibleFindings.length ? ` ${visibleFindings.length}` : ""}
                  </button>
                ) : null}
                <span
                  role="status"
                  className={
                    status === "No blocking issues"
                      ? "sr-only"
                      : `truncate ${currentBlocking.length ? "text-warn" : ""}`
                  }
                >
                  {status}
                </span>
              </div>
            }
          >
            {isGameinfo(currentFile) && !showProblems ? (
              <GameinfoNotice
                gameinfo={detail.gameinfo}
                blocked={gameinfoBlocked}
                onRepair={onRepairGameinfo}
              />
            ) : null}
            {showProblems ? (
              <section
                aria-label="Problems"
                data-testid="deadlock-files-findings"
                className="files-tool"
              >
                <button
                  type="button"
                  className="files-close"
                  aria-label="Close Problems"
                  onClick={() => setPanel(null)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
                {visibleFindings.length === 0 ? (
                  <p className="panel-note">No issues here.</p>
                ) : (
                  <ul className="panel-rows">
                    {visibleFindings.map((finding) => (
                      <FindingRow
                        key={findingKey(finding)}
                        finding={finding}
                        selected={currentFile.path}
                        onOpen={() =>
                          setJumpTarget({
                            id: Date.now(),
                            line: finding.line,
                            from: finding.from,
                            to: finding.to,
                          })
                        }
                      />
                    ))}
                  </ul>
                )}
              </section>
            ) : null}
          </FilesEditor>
        ) : (
          <p className="panel-note">No cfg files in this profile.</p>
        )}
      </div>

      <Modal
        open={confirmDeletePath !== null && active}
        title={confirmDeletePath ? `Delete ${fileName(confirmDeletePath)}?` : ""}
        onClose={() => setConfirmDeletePath(null)}
      >
        <p className="t-body text-ink-muted">
          Removes <span className="font-mono text-ink">{confirmDeletePath}</span> from this profile
          and your Deadlock folder.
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
    </Page>
  );
}
