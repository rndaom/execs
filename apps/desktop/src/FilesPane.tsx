import { X } from "@phosphor-icons/react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FilesEditor } from "./components/FilesEditor";
import { FilesReference } from "./components/FilesReference";
import {
  ContextMenu,
  ContextMenuItem,
  type ContextMenuPosition,
  ContextMenuSeparator,
} from "./components/ui/ContextMenu";
import { Loading } from "./components/ui/Spinner";
import { useAppStatus } from "./hooks/useAppStatus";
import { AutosaveActivity } from "./hooks/useAutosave";
import { useFilesAnalysis } from "./hooks/useFilesAnalysis";
import { type FilesContext, type FilesSource, invokeErrorMessage } from "./lib/bridge";
import { copyToClipboard } from "./lib/copy-ui";
import {
  type CfgDestination,
  cfgDestinations,
  cfgLayerRoot,
  cfgPathCollision,
  newCfgPathIn,
} from "./lib/files-create";
import type { DirtyFileDraft, FilesDraftStore } from "./lib/files-drafts";
import { editorTextBytes } from "./lib/files-limits";
import { CLASS_CFG_NAMES } from "./lib/files-reference";
import {
  blockingFindingsForFile,
  type CfgFinding,
  cfgFileMeta,
  cfgFiles,
  hitAnalysisLimit,
} from "./lib/files-ui";
import type { SettingsTab } from "./lib/settings-ui";
import { Page } from "./scene/panel/Page";
import { PanelFind, PanelGroup, PanelPick, PanelTabs } from "./scene/panel/Panel";
import "./files.css";

type NewCfgKind = "startup" | "class" | "helper";
const NEW_CFG_KINDS: { id: NewCfgKind; label: string; name: string }[] = [
  { id: "startup", label: "Startup", name: "autoexec" },
  { id: "class", label: "Class", name: "scout" },
  { id: "helper", label: "Helper", name: "my_config" },
];

type FilesPaneProps = {
  profileId: string | null;
  files: { path: string; text: string; source?: FilesSource }[];
  context?: FilesContext | null;
  onNavigate?: (tab: SettingsTab) => void;
  gameRunning?: boolean;
  recoveryAvailable?: boolean;
  limited?: boolean;
  hudId: string | null;
  reviewTarget?: { id: number; path: string; line: number } | null;
  draftStore: FilesDraftStore;
  closeReady?: boolean;
  onSave: (path: string, text: string, submission?: DirtyFileDraft) => Promise<boolean>;
};
export function FilesPane(props: FilesPaneProps) {
  return <ProfileFilesPane key={props.profileId} {...props} />;
}
function ProfileFilesPane({
  profileId,
  files,
  context,
  onNavigate,
  gameRunning,
  recoveryAvailable,
  limited,
  hudId,
  reviewTarget,
  draftStore,
  closeReady = true,
  onSave,
}: FilesPaneProps) {
  const active = useContext(AutosaveActivity);
  const { running: statusRunning, busy, setError } = useAppStatus();
  const running = gameRunning ?? statusRunning;
  const [revision, refresh] = useState(0);
  const [picked, setPicked] = useState<string | null>(() => draftStore.selected(profileId));
  const [panel, setPanel] = useState<"problems" | "reference" | "new" | "saveAs" | null>(null);
  const [fileMenu, setFileMenu] = useState<(ContextMenuPosition & { path: string }) | null>(null);
  const [scope, setScope] = useState<"current" | "all">("current");
  const [findingType, setFindingType] = useState<"issues" | "catalog">("issues");
  const [query, setQuery] = useState("");
  const [newKind, setNewKind] = useState<NewCfgKind>("startup");
  const [newName, setNewName] = useState("autoexec");
  const normalizedNewName = newName.replace(/\.cfg$/i, "");
  const [newFolder, setNewFolder] = useState("");
  const [newCustomFolder, setNewCustomFolder] = useState("");
  const [saveAsName, setSaveAsName] = useState("");
  const [saveAsFolder, setSaveAsFolder] = useState("");
  const [saveAsCustomFolder, setSaveAsCustomFolder] = useState("");
  const [command, setCommand] = useState<string | null>(null);
  const [target, setTarget] = useState<{
    id: number;
    line?: number;
    from?: number;
    to?: number;
    focusOnly?: boolean;
  }>();
  const [reviewConflict, setReviewConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const identity = useRef(0);
  const actionId = useRef(0);
  const reviewedTarget = useRef<number | null>(null);
  const newCfgName = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (panel !== "new" || newKind !== "helper" || !active) return;
    const frame = requestAnimationFrame(() => {
      newCfgName.current?.focus({ preventScroll: true });
      newCfgName.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [panel, active, newKind]);
  for (const file of files) draftStore.read(profileId, file.path, file.text, file.source);
  draftStore.markMissing(profileId, new Set(files.map((file) => file.path)));
  const documents = draftStore.documents(profileId);
  const listed = cfgFiles(documents, hudId);
  const selected =
    picked && listed.some((file) => file.path === picked)
      ? picked
      : (listed.find((file) => file.editable && /(?:^|\/)autoexec\.cfg$/i.test(file.path))?.path ??
        listed.find((file) => file.editable)?.path ??
        listed[0]?.path ??
        null);
  const meta = selected ? cfgFileMeta(selected, hudId) : null;
  const state = selected ? draftStore.state(profileId, selected) : null;
  const draft = state?.text ?? "";
  const recovering = state?.missingReviewed === true && recoveryAvailable === true;
  const editable = meta?.editable === true;
  const dirtyDocuments = draftStore.dirty().filter((doc) => doc.profile === profileId);
  // Capture every document once. A change in any source or draft invalidates all prior ranges.
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision represents mutations in the session store.
  const snapshot = useMemo(
    () => ({
      profile: profileId,
      hudId,
      layer: context?.layer ?? "vanilla",
      files: draftStore.documents(profileId).map(({ path, text }) => ({ path, text })),
      identity: `${profileId}:${++identity.current}`,
    }),
    [profileId, files, hudId, context?.layer, revision, draftStore],
  );
  const analysis = useFilesAnalysis(snapshot, active);
  const findings = [
    ...new Map(
      (analysis.result?.findings ?? []).map((finding) => [findingKey(finding), finding]),
    ).values(),
  ];
  const blocking = blockingFindingsForFile(findings, selected);
  const canSave =
    !!selected &&
    editable &&
    state?.dirty &&
    !state.conflict &&
    !saving &&
    !running &&
    (!busy || recovering) &&
    !!analysis.result &&
    !hitAnalysisLimit(analysis.result) &&
    blocking.length === 0 &&
    closeReady;
  const links = analysis.links;
  const typedFindings = findings.filter((finding) =>
    import.meta.env.DEV && findingType === "catalog"
      ? finding.tier === "info"
      : finding.tier !== "info",
  );
  const shownFindings = typedFindings.filter((finding) =>
    scope === "all" ? true : finding.file === selected,
  );
  const currentFindingCount = findings.filter(
    (finding) => finding.file === selected && finding.tier !== "info",
  ).length;
  const filtered = listed.filter(
    (file) => !query || file.path.toLowerCase().includes(query.toLowerCase()),
  );
  const layer = context?.layer ?? "vanilla";
  const destinationOptions = withHelpersDestination(
    cfgDestinations(
      listed.filter((file) => file.editable).map((file) => file.path),
      layer,
    ),
    layer,
  );
  const creation = newCfgPathIn(
    newName,
    newKind === "helper" ? chosenFolder(newFolder, newCustomFolder) : "",
    layer,
  );
  const creationCollision = creation.path
    ? cfgPathCollision(
        creation.path,
        listed.map((file) => file.path),
      )
    : null;
  const saveAsTarget = newCfgPathIn(
    saveAsName,
    chosenFolder(saveAsFolder, saveAsCustomFolder),
    layer,
  );
  const saveAsCollision = saveAsTarget.path
    ? cfgPathCollision(
        saveAsTarget.path,
        listed.map((file) => file.path),
      )
    : null;
  const canOpenSaveAs =
    !!selected && !!context && context.profileId === profileId && !saving && closeReady;
  const canSaveAs = canOpenSaveAs && !running && !busy;
  const canSaveShortcut =
    !!selected &&
    editable &&
    !!state?.dirty &&
    !state.conflict &&
    !saving &&
    !running &&
    (!busy || recovering) &&
    closeReady;
  const basenameCounts = listed.reduce((counts, file) => {
    const name = file.path.split("/").pop()?.toLowerCase() ?? file.path.toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  }, new Map<string, number>());
  const groups = (["Your files", "Created by execs", "Read-only"] as const).map((group) => ({
    group,
    files: filtered.filter((file) =>
      group === "Read-only"
        ? !file.editable
        : group === "Created by execs"
          ? file.origin === "app"
          : file.editable && file.origin !== "app",
    ),
  }));
  const visiblePaths = groups.flatMap((group) => group.files.map((file) => file.path));
  const menuFile = fileMenu ? listed.find((file) => file.path === fileMenu.path) : null;
  const menuState = menuFile ? draftStore.state(profileId, menuFile.path) : null;
  const menuOwner = menuFile?.origin === "app" ? owningPane(menuFile.path) : null;
  const menuLinks = fileMenu
    ? links.flatMap((link) => [
        ...(link.file === fileMenu.path
          ? [
              {
                link,
                incoming: false,
                path: link.target,
                line: link.targetLine ?? 1,
              },
            ]
          : []),
        ...(link.target === fileMenu.path
          ? [{ link, incoming: true, path: link.file, line: link.line }]
          : []),
      ])
    : [];
  function pick(path: string, line?: number, from?: number, to?: number) {
    draftStore.select(profileId, path);
    setPicked(path);
    setReviewConflict(false);
    setTarget({ id: ++actionId.current, line, from, to });
  }
  useEffect(() => {
    if (!active || !reviewTarget || reviewedTarget.current === reviewTarget.id) return;
    const file = listed.find(
      (candidate) => candidate.path.toLowerCase() === reviewTarget.path.toLowerCase(),
    );
    if (!file) return;
    reviewedTarget.current = reviewTarget.id;
    draftStore.select(profileId, file.path);
    setPicked(file.path);
    setReviewConflict(false);
    setTarget({ id: ++actionId.current, line: reviewTarget.line });
    setScope("current");
    setFindingType("issues");
    setPanel("problems");
  }, [active, reviewTarget, listed, draftStore, profileId]);
  function openFileMenu(event: ReactMouseEvent<HTMLButtonElement>, path: string) {
    event.preventDefault();
    setFileMenu({ path, x: event.clientX, y: event.clientY });
  }
  function openFileMenuFromButton(event: ReactMouseEvent<HTMLButtonElement>, path: string) {
    const bounds = event.currentTarget.getBoundingClientRect();
    setFileMenu({ path, x: bounds.right, y: bounds.bottom + 4 });
  }
  function openNewCfg() {
    setPanel("new");
  }
  function openSaveAs(path = selected) {
    if (!path) return;
    const source = draftStore.state(profileId, path);
    if (!source) return;
    const base =
      path
        .split("/")
        .pop()
        ?.replace(/\.cfg$/i, "") || "config";
    const folder = cfgFolderWithinLayer(path, layer);
    const known = destinationOptions.some((destination) => destination.id === folder);
    const preferredFolder = known ? folder : "__custom__";
    const preferredCustom = known ? "" : folder;
    let copyBase = `${base}_copy`;
    if (!newCfgPathIn(copyBase, folder, layer).path) {
      copyBase = `copy_${base.replace(/^\.+/, "") || "config"}`;
    }
    let candidate = copyBase;
    let attempt = 1;
    while (
      cfgPathCollision(
        newCfgPathIn(candidate, folder, layer).path ?? "",
        listed.map((file) => file.path),
      )
    ) {
      attempt += 1;
      candidate = `${copyBase}_${attempt}`;
    }
    pick(path);
    setSaveAsName(candidate);
    setSaveAsFolder(preferredFolder);
    setSaveAsCustomFolder(preferredCustom);
    setPanel("saveAs");
    setFileMenu(null);
  }
  function moveFileFocus(event: ReactKeyboardEvent<HTMLButtonElement>, path: string) {
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      const bounds = event.currentTarget.getBoundingClientRect();
      setFileMenu({ path, x: bounds.left + 24, y: bounds.top + 24 });
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const current = visiblePaths.indexOf(path);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? visiblePaths.length - 1
          : event.key === "ArrowDown"
            ? Math.min(current + 1, visiblePaths.length - 1)
            : Math.max(current - 1, 0);
    const nextPath = visiblePaths[next];
    if (!nextPath) return;
    pick(nextPath);
    requestAnimationFrame(() => {
      [...document.querySelectorAll<HTMLButtonElement>("[data-testid=files-item]")]
        .find((button) => button.dataset.path === nextPath)
        ?.focus({ preventScroll: true });
    });
  }
  async function copyPath(path: string) {
    if ((await copyToClipboard(path)) === "failed") setError("Could not copy the file path.");
  }
  function update(text: string) {
    if (!selected || !editable || !closeReady) return;
    if (editorTextBytes(text) === null) {
      setError("This cfg exceeds the 1 MiB editing limit. The previous draft is retained.");
      return;
    }
    draftStore.edit(profileId, selected, text);
    refresh((value) => value + 1);
  }
  async function save(all = false, requestedPath = selected) {
    const requestedState = requestedPath ? draftStore.state(profileId, requestedPath) : null;
    const requestedMeta = requestedPath ? cfgFileMeta(requestedPath, hudId) : null;
    const requestedRecovering =
      requestedState?.missingReviewed === true && recoveryAvailable === true;
    if (
      savingRef.current ||
      running ||
      (busy && !requestedRecovering) ||
      !closeReady ||
      (!all && (!requestedMeta?.editable || !requestedState?.dirty || requestedState.conflict)) ||
      (analysis.result && hitAnalysisLimit(analysis.result))
    )
      return;
    const submissions = draftStore
      .dirty()
      .filter((doc) => doc.profile === profileId && (all || doc.path === requestedPath));
    savingRef.current = true;
    setSaving(true);
    try {
      for (const submission of submissions) {
        if (
          analysis.result &&
          blockingFindingsForFile(analysis.result.findings, submission.path).length
        ) {
          pick(submission.path);
          setPanel("problems");
          break;
        }
        if (draftStore.state(profileId, submission.path)?.conflict) {
          pick(submission.path);
          setReviewConflict(true);
          break;
        }
        if (!(await onSave(submission.path, submission.text, submission))) break;
        draftStore.acknowledge(profileId, submission.path, submission.text);
      }
    } catch (error) {
      setError(invokeErrorMessage(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
      refresh((value) => value + 1);
    }
  }
  async function saveAs() {
    if (
      !canSaveAs ||
      savingRef.current ||
      !selected ||
      !context ||
      !saveAsTarget.path ||
      saveAsCollision
    )
      return;
    const sourcePath = selected;
    const sourceState = draftStore.state(profileId, sourcePath);
    if (!sourceState) return;
    const submittedText = sourceState.text;
    const sourceRevision = sourceState.revision;
    const destinationPath = saveAsTarget.path;
    draftStore.create(
      profileId,
      destinationPath,
      { ...context, sha256: null, librarySha256: null },
      submittedText,
    );
    const submission = draftStore
      .dirty()
      .find((document) => document.profile === profileId && document.path === destinationPath);
    if (!submission) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (!(await onSave(destinationPath, submittedText, submission))) {
        draftStore.discard(profileId, destinationPath);
        return;
      }
      draftStore.acknowledge(profileId, destinationPath, submittedText);
      const latestSource = draftStore.state(profileId, sourcePath);
      const newerText =
        latestSource && latestSource.revision !== sourceRevision ? latestSource.text : null;
      if (sourceState.dirty) draftStore.discard(profileId, sourcePath);
      if (newerText !== null && newerText !== submittedText) {
        draftStore.edit(profileId, destinationPath, newerText);
      }
      pick(destinationPath);
      setPanel(null);
    } catch (error) {
      draftStore.discard(profileId, destinationPath);
      setError(invokeErrorMessage(error));
    } finally {
      savingRef.current = false;
      setSaving(false);
      refresh((value) => value + 1);
    }
  }
  function create() {
    if (!context || !creation.path || context.profileId !== profileId || !closeReady) return;
    const existing = creationCollision;
    if (existing) pick(existing);
    else {
      draftStore.create(profileId, creation.path, {
        ...context,
        sha256: null,
        librarySha256: null,
      });
      pick(creation.path);
      refresh((value) => value + 1);
    }
    setPanel(null);
  }
  const shortcuts = useRef<(event: KeyboardEvent) => void>(() => {});
  shortcuts.current = (event) => {
    if (
      event.defaultPrevented ||
      !(event.ctrlKey || event.metaKey) ||
      event.altKey ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "s") {
      event.preventDefault();
      if (event.shiftKey) {
        if (canOpenSaveAs) openSaveAs();
      } else if (canSaveShortcut) void save();
    } else if (key === "n" && !event.shiftKey) {
      event.preventDefault();
      openNewCfg();
    }
  };
  // The editor handles these itself while it has focus.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => shortcuts.current(event);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);
  const status = running
    ? "TF2 running · Save locked"
    : !editable
      ? "Read-only"
      : state?.conflict
        ? "Changed outside execs"
        : analysis.error
          ? "Analysis unavailable"
          : !analysis.result
            ? "Checking…"
            : blocking.length
              ? `${blocking.length} blocking ${blocking.length === 1 ? "issue" : "issues"}`
              : hitAnalysisLimit(analysis.result)
                ? "Too much to check, so saving is off"
                : limited
                  ? "Files incomplete"
                  : "No blocking issues";
  const className = (name: string) =>
    name === "heavyweapons" ? "Heavy" : name.charAt(0).toUpperCase() + name.slice(1);
  const toggle = (tool: "problems" | "reference", label: string) => (
    <button
      type="button"
      className="page-word"
      aria-pressed={panel === tool}
      onClick={() => setPanel(panel === tool ? null : tool)}
    >
      {label}
    </button>
  );
  return (
    <Page
      fill
      title="Files"
      testId="settings-files"
      actions={
        <>
          {dirtyDocuments.length > 1 && (
            <button
              type="button"
              className="panel-link"
              disabled={
                running || busy || saving || !analysis.result || hitAnalysisLimit(analysis.result)
              }
              onClick={() => void save(true)}
            >
              Save all {dirtyDocuments.length}
            </button>
          )}
          <button
            type="button"
            data-testid="files-new"
            className="panel-link"
            aria-expanded={panel === "new"}
            title="New cfg (Ctrl+N)"
            onClick={() => setPanel(panel === "new" ? null : "new")}
          >
            New cfg
          </button>
        </>
      }
    >
      <div className="files">
        <aside aria-label="Profile files" className="files-side">
          {panel === "new" ? (
            <section className="files-form" aria-label="New cfg">
              <FormTitle title="New cfg" close="Close new cfg" onClose={() => setPanel(null)} />
              <PanelPick
                label="When this cfg runs"
                options={NEW_CFG_KINDS}
                value={newKind}
                onPick={(kind) => {
                  setNewKind(kind);
                  setNewName(NEW_CFG_KINDS.find(({ id }) => id === kind)?.name ?? "");
                }}
              />
              {newKind === "class" && (
                <PanelPick
                  label="TF2 class"
                  wrap="words"
                  options={CLASS_CFG_NAMES.map((name) => ({ id: name, label: className(name) }))}
                  value={normalizedNewName}
                  onPick={setNewName}
                />
              )}
              {newKind === "helper" && (
                <CfgTargetFields
                  id="new-cfg"
                  name={newName}
                  inputRef={newCfgName}
                  onName={setNewName}
                  folder={newFolder}
                  onFolder={setNewFolder}
                  customFolder={newCustomFolder}
                  onCustomFolder={setNewCustomFolder}
                  destinations={destinationOptions}
                />
              )}
              <p
                className={`panel-note break-all ${creation.error ? "text-danger" : ""}`}
                title={creation.path ?? undefined}
              >
                {!context
                  ? "Waiting for profile…"
                  : creation.error
                    ? creation.error
                    : creationCollision
                      ? `Already exists: ${creationCollision}`
                      : creation.path}
              </p>
              {!creation.error && !creationCollision && (
                <p className="panel-note">
                  {newKind === "startup"
                    ? "Runs when TF2 starts."
                    : newKind === "class"
                      ? `Runs when you play ${className(normalizedNewName)}.`
                      : "Runs when another cfg calls it."}
                </p>
              )}
              <button
                type="button"
                className="btn btn-ghost"
                disabled={!context || !!creation.error || !closeReady}
                onClick={create}
              >
                {creationCollision ? `Open ${creationCollision.split("/").pop()}` : "Start editing"}
              </button>
            </section>
          ) : panel === "saveAs" ? (
            <section className="files-form" aria-label="Save as new cfg">
              <FormTitle
                title="Save as new cfg"
                close="Close Save as"
                onClose={() => setPanel(null)}
              />
              <CfgTargetFields
                id="save-as"
                name={saveAsName}
                onName={setSaveAsName}
                folder={saveAsFolder}
                onFolder={setSaveAsFolder}
                customFolder={saveAsCustomFolder}
                onCustomFolder={setSaveAsCustomFolder}
                destinations={destinationOptions}
              />
              <p
                className={`panel-note break-all ${saveAsTarget.error || saveAsCollision ? "text-danger" : ""}`}
                title={saveAsTarget.path ?? undefined}
              >
                {!context
                  ? "Waiting for profile…"
                  : saveAsTarget.error
                    ? saveAsTarget.error
                    : saveAsCollision
                      ? `Already exists: ${saveAsCollision}`
                      : saveAsTarget.path}
              </p>
              {running && <p className="panel-note">Close TF2 to save this copy.</p>}
              {saveAsCollision ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    pick(saveAsCollision);
                    setPanel(null);
                  }}
                >
                  Open existing
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="files-save-as-confirm"
                  className="btn btn-ghost"
                  disabled={!canSaveAs || !!saveAsTarget.error}
                  onClick={() => void saveAs()}
                >
                  {saving ? "Saving…" : "Save new cfg"}
                </button>
              )}
            </section>
          ) : (
            <>
              <PanelFind term={query} placeholder="Search files" onTerm={setQuery} />
              <div data-testid="files-list" className="files-list">
                {limited && <p className="panel-note">Some files could not be loaded.</p>}
                {groups.map(({ group, files: groupFiles }) =>
                  groupFiles.length === 0 ? null : (
                    <PanelGroup key={group} title={group}>
                      {groupFiles.map((file) => {
                        const dirty = draftStore.state(profileId, file.path)?.dirty;
                        const name = file.path.split("/").pop();
                        const detail = [
                          (basenameCounts.get(name?.toLowerCase() ?? "") ?? 0) > 1
                            ? fileParentLabel(file.path)
                            : null,
                          dirty ? "Unsaved" : null,
                        ].filter(Boolean);
                        return (
                          <button
                            type="button"
                            key={file.path}
                            data-testid="files-item"
                            data-path={file.path}
                            data-origin={file.origin}
                            data-active={selected === file.path}
                            className="files-row"
                            aria-label={`${name}${dirty ? ", unsaved" : ""}${file.editable ? "" : ", read-only"}. ${file.path}`}
                            aria-current={selected === file.path ? "true" : undefined}
                            tabIndex={
                              selected === file.path ||
                              (!visiblePaths.includes(selected ?? "") &&
                                visiblePaths[0] === file.path)
                                ? 0
                                : -1
                            }
                            title={file.path}
                            onClick={() => pick(file.path)}
                            onContextMenu={(event) => openFileMenu(event, file.path)}
                            onKeyDown={(event) => moveFileFocus(event, file.path)}
                          >
                            <span>{name}</span>
                            {detail.length > 0 && <small>{detail.join(" · ")}</small>}
                          </button>
                        );
                      })}
                    </PanelGroup>
                  ),
                )}
                {filtered.length === 0 && (
                  <p className="panel-note">
                    {query ? `Nothing found for "${query}".` : "No cfg files yet."}
                  </p>
                )}
              </div>
            </>
          )}
        </aside>

        {selected ? (
          <FilesEditor
            profileId={profileId}
            path={selected}
            value={draft}
            readOnly={!editable || !closeReady}
            active={active}
            onChange={update}
            onSave={() => void save()}
            onSaveAs={() => openSaveAs()}
            onNewCfg={openNewCfg}
            canSave={canSave}
            canSaveShortcut={canSaveShortcut}
            canSaveAs={canOpenSaveAs}
            onShowProblems={() => {
              setScope("current");
              setPanel("problems");
            }}
            onShowHelp={() => setPanel("reference")}
            files={snapshot.files}
            target={target}
            onCommandChange={setCommand}
            title={
              <>
                <h2 title={selected}>{selected.split("/").pop()}</h2>
                {state?.dirty ? <small>Unsaved</small> : editable ? null : <small>Read-only</small>}
              </>
            }
            actions={
              <>
                <button
                  type="button"
                  data-testid="files-actions"
                  className="page-word"
                  aria-label="More file actions"
                  aria-haspopup="menu"
                  onClick={(event) => openFileMenuFromButton(event, selected)}
                >
                  More
                </button>
                {editable && (
                  <>
                    {state?.dirty && (
                      <button
                        type="button"
                        className="page-word"
                        aria-label="Discard file"
                        disabled={saving}
                        onClick={() => {
                          draftStore.discard(profileId, selected);
                          refresh((value) => value + 1);
                        }}
                      >
                        Discard
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="files-save"
                      className="btn btn-primary"
                      disabled={!canSave}
                      onClick={() => void save()}
                    >
                      {saving ? "Saving…" : state?.missingReviewed ? "Restore file" : "Save"}
                    </button>
                  </>
                )}
              </>
            }
            statusStart={
              <div className="files-tools">
                {toggle(
                  "problems",
                  `Problems${currentFindingCount ? ` ${currentFindingCount}` : ""}`,
                )}
                {toggle("reference", "Help")}
                <span
                  role="status"
                  data-testid="files-lint-badge"
                  className={
                    status === "No blocking issues"
                      ? "sr-only"
                      : `truncate ${blocking.length ? "text-warn" : ""}`
                  }
                >
                  {status}
                </span>
              </div>
            }
          >
            {analysis.error && (
              <div role="alert" className="files-notice">
                <p>{analysis.error}</p>
                <button type="button" className="panel-link" onClick={analysis.retry}>
                  Try again
                </button>
              </div>
            )}
            {state?.conflict && (
              <div role="alert" className="files-notice">
                <p>
                  {state.missing
                    ? "This source was removed."
                    : "This source changed outside execs."}{" "}
                  <small>Your draft is still here. Compare before saving.</small>
                </p>
                <button
                  type="button"
                  className="panel-link"
                  aria-expanded={reviewConflict}
                  onClick={() => setReviewConflict(!reviewConflict)}
                >
                  Compare current source
                </button>
              </div>
            )}
            {state?.conflict && reviewConflict && (
              <section className="files-compare" aria-label="Compare current source">
                <div>
                  <header className="files-heading">
                    <h3>Current source</h3>
                    <button
                      type="button"
                      className="panel-link"
                      onClick={() => {
                        draftStore.discard(profileId, selected);
                        refresh((value) => value + 1);
                      }}
                    >
                      Use current source
                    </button>
                  </header>
                  <pre>{state.missing ? "Source no longer exists" : state.source}</pre>
                </div>
                <div>
                  <header className="files-heading">
                    <h3>Your draft</h3>
                    <button
                      type="button"
                      className="panel-link"
                      disabled={state.missing && state.currentExpected?.sha256 !== null}
                      onClick={() => {
                        draftStore.reviewCurrent(profileId, selected);
                        setReviewConflict(false);
                        refresh((value) => value + 1);
                      }}
                    >
                      {state.missing ? "Review draft for restoration" : "Keep draft"}
                    </button>
                  </header>
                  <pre>{draft}</pre>
                </div>
              </section>
            )}
            {(panel === "problems" || panel === "reference") && (
              <section
                aria-label={panel === "problems" ? "Problems" : "Help"}
                className="files-tool"
              >
                <button
                  type="button"
                  className="files-close"
                  aria-label={`Close ${panel === "problems" ? "Problems" : "Help"}`}
                  onClick={() => setPanel(null)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
                {panel === "problems" ? (
                  <>
                    <div className="files-scope">
                      <PanelTabs
                        label="Problem scope"
                        selected={scope}
                        tabs={[
                          {
                            id: "current",
                            label: `This file ${typedFindings.filter((finding) => finding.file === selected).length}`,
                          },
                          { id: "all", label: `All files ${typedFindings.length}` },
                        ]}
                        onSelect={(id) => setScope(id === "all" ? "all" : "current")}
                      />
                      {import.meta.env.DEV && (
                        <PanelTabs
                          label="Finding type"
                          selected={findingType}
                          tabs={[
                            { id: "issues", label: "Issues" },
                            { id: "catalog", label: "Catalog gaps" },
                          ]}
                          onSelect={(id) => setFindingType(id === "catalog" ? "catalog" : "issues")}
                        />
                      )}
                    </div>
                    {import.meta.env.DEV && findingType === "catalog" && (
                      <p className="panel-note">
                        Not in the reference. That alone doesn&apos;t make them wrong.
                      </p>
                    )}
                    {!analysis.result ? (
                      <p className="panel-note">{analysis.error ?? <Loading>Checking…</Loading>}</p>
                    ) : shownFindings.length === 0 ? (
                      <p className="panel-note">
                        {findingType === "catalog" ? "No catalog gaps here." : "No issues here."}
                      </p>
                    ) : (
                      <ul className="panel-rows">
                        {shownFindings.map((finding) => (
                          <FindingRow
                            key={findingKey(finding)}
                            finding={finding}
                            selected={selected}
                            onOpen={() =>
                              pick(finding.file, finding.line, finding.from, finding.to)
                            }
                          />
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <FilesReference command={command} />
                )}
              </section>
            )}
          </FilesEditor>
        ) : (
          <p className="panel-note">No cfg files in this profile.</p>
        )}
      </div>
      {fileMenu && menuFile && (
        <ContextMenu
          label={`${menuFile.path.split("/").pop()} actions`}
          position={fileMenu}
          onClose={() => setFileMenu(null)}
        >
          <ContextMenuItem
            onSelect={() => {
              pick(menuFile.path);
              setFileMenu(null);
            }}
          >
            Open
          </ContextMenuItem>
          {menuFile.editable && (
            <ContextMenuItem
              detail="Ctrl+S"
              disabled={
                !menuState?.dirty ||
                menuState.conflict ||
                saving ||
                running ||
                busy ||
                !analysis.result ||
                hitAnalysisLimit(analysis.result) ||
                blockingFindingsForFile(findings, menuFile.path).length > 0
              }
              onSelect={() => {
                void save(false, menuFile.path);
                setFileMenu(null);
              }}
            >
              Save
            </ContextMenuItem>
          )}
          <ContextMenuItem
            detail="Ctrl+Shift+S"
            disabled={!canOpenSaveAs}
            onSelect={() => openSaveAs(menuFile.path)}
          >
            Save as new cfg…
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              pick(menuFile.path);
              setScope("current");
              setPanel("problems");
              setFileMenu(null);
            }}
          >
            Show problems
          </ContextMenuItem>
          {menuLinks.length > 0 && <ContextMenuSeparator />}
          {menuLinks.map(({ link, incoming, path, line }) => (
            <ContextMenuItem
              key={`${incoming}:${link.file}:${link.line}:${link.kind}:${link.target}:${link.targetLine}:${link.deferred}`}
              data-testid="files-source-link"
              data-direction={incoming ? "incoming" : "outgoing"}
              data-deferred={link.deferred}
              disabled={!path}
              detail={path ? `Line ${line}${link.deferred ? " · key or alias" : ""}` : undefined}
              title={
                path
                  ? `${path}:${line}${link.deferred ? " (runs from a bind or alias)" : ""}`
                  : "The target file was not found"
              }
              onSelect={() => {
                if (path) pick(path, line);
                setFileMenu(null);
              }}
            >
              {path
                ? `${incoming ? "Used by" : link.kind === "exec" ? "Open" : "Alias in"} ${path.split("/").pop()}`
                : `${link.label}: not found`}
            </ContextMenuItem>
          ))}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() => {
              void copyPath(menuFile.path);
              setFileMenu(null);
            }}
          >
            Copy path
          </ContextMenuItem>
          {menuOwner && onNavigate && (
            <ContextMenuItem
              onSelect={() => {
                onNavigate(menuOwner.tab);
                setFileMenu(null);
              }}
            >
              {menuOwner.label}
            </ContextMenuItem>
          )}
          {menuState?.dirty && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                disabled={saving}
                onSelect={() => {
                  draftStore.discard(profileId, menuFile.path);
                  refresh((value) => value + 1);
                  setFileMenu(null);
                }}
              >
                Discard changes
              </ContextMenuItem>
            </>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() => {
              openNewCfg();
              setFileMenu(null);
            }}
            detail="Ctrl+N"
          >
            New cfg…
          </ContextMenuItem>
        </ContextMenu>
      )}
    </Page>
  );
}

export function FormTitle({
  title,
  close,
  onClose,
}: {
  title: string;
  close: string;
  onClose: () => void;
}) {
  return (
    <header className="files-heading">
      <h2>{title}</h2>
      <button type="button" className="files-close" aria-label={close} onClick={onClose}>
        <X size={15} aria-hidden="true" />
      </button>
    </header>
  );
}

function CfgTargetFields({
  id,
  name,
  inputRef,
  onName,
  folder,
  onFolder,
  customFolder,
  onCustomFolder,
  destinations,
}: {
  id: string;
  name: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  onName: (value: string) => void;
  folder: string;
  onFolder: (value: string) => void;
  customFolder: string;
  onCustomFolder: (value: string) => void;
  destinations: readonly CfgDestination[];
}) {
  return (
    <>
      <label className="panel-titled" htmlFor={`${id}-name`}>
        File name
        <input
          ref={inputRef}
          id={`${id}-name`}
          className="panel-field"
          value={name}
          onChange={(event) => onName(event.target.value)}
        />
      </label>
      <PanelPick
        title
        label="Location"
        wrap="words"
        options={[
          ...destinations.slice(0, 6).map((destination) => ({
            id: destination.id,
            label: destination.id ? destination.label : "Root",
            title: destination.path,
          })),
          { id: "__custom__", label: "Custom" },
        ]}
        value={folder}
        onPick={onFolder}
      />
      {folder === "__custom__" && (
        <label className="panel-titled" htmlFor={`${id}-folder`}>
          Folder
          <input
            id={`${id}-folder`}
            className="panel-field"
            placeholder="practice/server"
            value={customFolder}
            onChange={(event) => onCustomFolder(event.target.value)}
          />
        </label>
      )}
    </>
  );
}

function chosenFolder(folder: string, customFolder: string) {
  return folder === "__custom__" ? customFolder : folder;
}

function withHelpersDestination(destinations: CfgDestination[], layer: "vanilla" | "comfig") {
  if (destinations.some((destination) => destination.id.toLowerCase() === "helpers")) {
    return destinations;
  }
  return [
    destinations[0],
    {
      id: "helpers",
      label: "helpers",
      path: `${cfgLayerRoot(layer)}/helpers`,
    },
    ...destinations.slice(1),
  ].filter((destination): destination is CfgDestination => !!destination);
}

function cfgFolderWithinLayer(path: string, layer: "vanilla" | "comfig") {
  const normalized = path.replaceAll("\\", "/");
  const root = cfgLayerRoot(layer);
  const prefix = `${root}/`;
  if (!normalized.toLowerCase().startsWith(prefix.toLowerCase())) return "";
  const relative = normalized.slice(prefix.length);
  return relative.split("/").slice(0, -1).join("/");
}

function fileParentLabel(path: string) {
  const normalized = path.replaceAll("\\", "/");
  const parent = normalized.split("/").slice(0, -1).join("/");
  if (parent.toLowerCase() === "tf/cfg") return "CFG";
  if (parent.toLowerCase() === "tf/cfg/overrides") return "Overrides";
  const relative = parent.replace(/^tf\/cfg\/overrides\//i, "").replace(/^tf\/cfg\//i, "");
  return relative || parent.split("/").slice(-2).join("/");
}

function owningPane(path: string): { tab: SettingsTab; label: string } {
  if (path.includes("execs_binds")) return { tab: "binds", label: "Open Binds" };
  if (path.includes("execs_gameplay")) return { tab: "gameplay", label: "Open Gameplay" };
  if (path.includes("execs_preload")) return { tab: "mods", label: "Open Mods" };
  return { tab: "comfig", label: "Open Graphics" };
}

export function FindingRow({
  finding,
  selected,
  onOpen,
}: {
  finding: CfgFinding;
  selected: string | null;
  onOpen: () => void;
}) {
  const location =
    finding.file === selected
      ? `Line ${finding.line}, column ${finding.col}`
      : `${finding.file.split("/").pop()}:${finding.line}:${finding.col}`;
  return (
    <li data-testid="files-finding" data-tier={finding.tier} data-advisory={finding.advisory}>
      <button type="button" className="files-finding" onClick={onOpen}>
        <span>{location}</span>
        <span>
          {findingMessage(finding.message)}
          {finding.via && <small>Via {finding.via}</small>}
        </span>
        <span>
          {finding.advisory
            ? "Advisory"
            : finding.tier === "block"
              ? "Save restriction"
              : finding.tier === "info"
                ? "Catalog gap"
                : "Warning"}
        </span>
      </button>
    </li>
  );
}

export function findingKey(finding: CfgFinding) {
  return `${finding.file}:${finding.line}:${finding.col}:${finding.ruleId}:${finding.via ?? ""}`;
}
function findingMessage(message: string) {
  let offset = 0;
  const parts = [];
  for (const match of message.matchAll(/`([^`]*)`/g)) {
    parts.push(message.slice(offset, match.index));
    parts.push(<code key={`code:${match.index}`}>{match[1]}</code>);
    offset = match.index + match[0].length;
  }
  parts.push(message.slice(offset));
  return parts;
}
