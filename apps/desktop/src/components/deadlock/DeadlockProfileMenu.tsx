import { DotsThree, DownloadSimple, FolderOpen, Plus } from "@phosphor-icons/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DeadlockLibrary } from "../../lib/bridge";
import { Caret } from "../ui/Caret";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ui/ContextMenu";
import { Loading } from "../ui/Spinner";

/**
 * Header profile menu for Deadlock: switch profiles, save current live setup,
 * create an empty profile, rename/delete profiles, or change install folder.
 */
export function DeadlockProfileMenu({
  library,
  loadFailed = false,
  running,
  busy,
  openRequest = 0,
  onSwitch,
  onCapture,
  onCreate,
  onRename,
  onDelete,
  onImportSetup,
  onChangeInstall,
}: {
  library: DeadlockLibrary | null;
  loadFailed?: boolean;
  running: boolean;
  busy: boolean;
  openRequest?: number;
  onSwitch: (id: string) => Promise<void>;
  onCapture: (name: string) => Promise<boolean>;
  onCreate: (name: string) => Promise<boolean>;
  onRename: (id: string, name: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
  onImportSetup?: () => void;
  onChangeInstall: () => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const summaryRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [draftName, setDraftName] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [actions, setActions] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const positionMenu = useCallback(() => {
    const panel = panelRef.current;
    if (!detailsRef.current?.open || !summaryRef.current || !panel) return;
    const anchor = summaryRef.current.getBoundingClientRect();
    const top = Math.max(16, Math.min(anchor.bottom + 10, window.innerHeight - 96));
    const left = Math.max(16, Math.min(anchor.left, window.innerWidth - panel.offsetWidth - 16));
    panel.style.setProperty("--profile-menu-top", `${top}px`);
    panel.style.setProperty("--profile-menu-left", `${left}px`);
  }, []);

  useLayoutEffect(positionMenu);
  useEffect(() => {
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    return () => {
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
    };
  }, [positionMenu]);

  useEffect(() => {
    if (openRequest === 0 || !detailsRef.current) return;
    detailsRef.current.open = true;
    positionMenu();
    const firstProfileAction = detailsRef.current.querySelector<HTMLButtonElement>(
      "li button:not(:disabled)",
    );
    (firstProfileAction ?? summaryRef.current)?.focus();
  }, [openRequest, positionMenu]);

  useEffect(() => {
    function close(restoreFocus: boolean) {
      const node = detailsRef.current;
      if (!node?.open) return;
      node.open = false;
      setActions(null);
      setConfirmDeleteId(null);
      setNewOpen(false);
      if (restoreFocus) summaryRef.current?.focus();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || !detailsRef.current?.open) return;
      event.preventDefault();
      close(true);
    }
    function onPointerDown(event: PointerEvent) {
      const node = detailsRef.current;
      if (!node?.open || !(event.target instanceof Node) || node.contains(event.target)) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[role="menu"][aria-label="Deadlock profile actions"]')
      ) {
        return;
      }
      close(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);

  const activeProfile = library?.profiles.find((p) => p.id === library.activeProfileId) ?? null;
  const actionsProfile = actions
    ? (library?.profiles.find((p) => p.id === actions.id) ?? null)
    : null;
  const trimmedDraft = draftName.trim();
  const canSaveCurrent =
    trimmedDraft.length > 0 && trimmedDraft.length <= 80 && !running && !busy && library !== null;
  const trimmedNew = newProfileName.trim();
  const canCreateNew =
    trimmedNew.length > 0 && trimmedNew.length <= 80 && !running && !busy && library !== null;

  return (
    <details
      ref={detailsRef}
      onToggle={positionMenu}
      data-testid="deadlock-profile-library"
      className="group relative"
    >
      <summary
        ref={summaryRef}
        className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-ink hover:bg-panel [&::-webkit-details-marker]:hidden"
      >
        <span className="hidden text-ink-faint sm:inline">Profile</span>
        <strong className="max-w-40 truncate font-medium text-ink">
          {activeProfile?.name ?? "Profiles"}
        </strong>
        <Caret />
        {activeProfile ? (
          <span data-testid="deadlock-profile-active" className="badge hidden md:inline-flex">
            Active
          </span>
        ) : null}
      </summary>

      <div ref={panelRef} className="profile-menu-panel overlay p-1.5 text-left">
        <div className="flex items-center justify-between gap-4 px-2.5 pt-1.5 pb-2">
          <div className="min-w-0">
            <p className="t-row">Profiles</p>
            <p data-testid="deadlock-profile-library-status" className="t-meta">
              {library ? (
                `${library.profiles.length} saved`
              ) : loadFailed ? (
                "Could not load profiles"
              ) : (
                <Loading>Loading profiles…</Loading>
              )}
            </p>
          </div>
          {library ? (
            <button
              type="button"
              data-testid="deadlock-menu-new-open"
              disabled={running || busy}
              title={running ? "Close Deadlock to create a profile." : undefined}
              onClick={() => setNewOpen((open) => !open)}
              className="btn btn-ghost"
            >
              <Plus size={14} aria-hidden="true" />
              New profile
            </button>
          ) : null}
        </div>
        {running ? (
          <p className="px-2.5 pb-2 text-[12px] text-ink-faint">
            Close Deadlock to create or switch profiles.
          </p>
        ) : null}

        {newOpen && library && !running ? (
          <form
            className="flex gap-2 border-t border-edge px-1 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canCreateNew) return;
              void onCreate(trimmedNew).then((ok) => {
                if (ok) {
                  setNewProfileName("");
                  setNewOpen(false);
                  if (detailsRef.current) detailsRef.current.open = false;
                }
              });
            }}
          >
            <label className="sr-only" htmlFor="deadlock-menu-empty-profile">
              Empty profile name
            </label>
            <input
              id="deadlock-menu-empty-profile"
              type="text"
              data-testid="deadlock-menu-new-name"
              value={newProfileName}
              maxLength={80}
              disabled={running || busy}
              onChange={(event) => setNewProfileName(event.target.value)}
              placeholder="New empty profile…"
              className="input min-w-0 flex-1 text-[13.5px] placeholder:text-ink-faint"
            />
            <button
              type="submit"
              data-testid="deadlock-menu-create"
              disabled={!canCreateNew}
              className="btn btn-ghost"
            >
              Create
            </button>
          </form>
        ) : null}

        {library && library.profiles.length > 0 ? (
          <ul className="max-h-60 overflow-y-auto border-t border-edge py-1">
            {library.profiles.map((profile) => {
              const active = library.activeProfileId === profile.id;
              const isRenaming = renaming?.id === profile.id;
              const confirmingDelete = confirmDeleteId === profile.id;
              return (
                <li
                  key={profile.id}
                  className={`menu-row ${active ? "menu-row-current" : ""}`}
                  onContextMenu={(event) => {
                    if (busy || renaming) return;
                    event.preventDefault();
                    setActions({ id: profile.id, x: event.clientX, y: event.clientY });
                  }}
                >
                  {isRenaming ? (
                    <form
                      className="flex flex-1 items-center gap-1.5"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const name = renaming.name.trim();
                        if (!name || running || busy) return;
                        void onRename(profile.id, name).then((ok) => {
                          if (ok) setRenaming(null);
                        });
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.preventDefault();
                        setRenaming(null);
                      }}
                    >
                      <input
                        type="text"
                        aria-label="New profile name"
                        value={renaming.name}
                        disabled={running || busy}
                        onChange={(event) =>
                          setRenaming({ id: profile.id, name: event.target.value })
                        }
                        maxLength={80}
                        className="input min-w-0 flex-1 text-[13px]"
                      />
                      <button
                        type="submit"
                        disabled={running || busy || !renaming.name.trim()}
                        className="btn btn-primary px-2.5 py-1"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn btn-quiet px-2 py-1"
                        onClick={() => setRenaming(null)}
                      >
                        Cancel
                      </button>
                    </form>
                  ) : confirmingDelete ? (
                    <div className="flex flex-1 items-center justify-between gap-2">
                      <span className="t-meta truncate text-ink">Delete {profile.name}?</span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={running || busy}
                          className="btn btn-danger px-2.5 py-1 text-[12px]"
                          onClick={() => {
                            void onDelete(profile.id).then((ok) => {
                              if (ok) setConfirmDeleteId(null);
                            });
                          }}
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          className="btn btn-quiet px-2 py-1 text-[12px]"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        data-testid={`deadlock-profile-switch-${profile.id}`}
                        disabled={active || running || busy}
                        onClick={() => {
                          if (detailsRef.current) detailsRef.current.open = false;
                          void onSwitch(profile.id);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                      >
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            active ? "bg-brand" : "bg-edge-strong"
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate">{profile.name}</span>
                        <span className="text-[12px] text-ink-faint">
                          {active ? "Current" : "Switch"}
                        </span>
                      </button>
                      <button
                        type="button"
                        title={`Actions for ${profile.name}`}
                        aria-label={`More actions for ${profile.name}`}
                        aria-haspopup="menu"
                        aria-expanded={actions?.id === profile.id}
                        disabled={busy}
                        onClick={(event) => {
                          const bounds = event.currentTarget.getBoundingClientRect();
                          setActions({
                            id: profile.id,
                            x: bounds.right - 200,
                            y: bounds.bottom + 4,
                          });
                        }}
                        className="rounded-md p-1.5 text-ink-faint hover:bg-edge hover:text-ink disabled:opacity-40"
                      >
                        <DotsThree size={16} weight="bold" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : library ? (
          <p className="t-meta border-t border-edge px-2.5 py-3">No saved profiles yet.</p>
        ) : null}

        {library && !running ? (
          <form
            className="flex gap-2 border-t border-edge px-1 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSaveCurrent) return;
              void onCapture(trimmedDraft).then((ok) => {
                if (ok) {
                  setDraftName("");
                  if (detailsRef.current) detailsRef.current.open = false;
                }
              });
            }}
          >
            <label className="sr-only" htmlFor="deadlock-menu-new-profile">
              Profile name
            </label>
            <input
              id="deadlock-menu-new-profile"
              type="text"
              data-testid="deadlock-menu-profile-name"
              value={draftName}
              maxLength={80}
              disabled={running || busy}
              onChange={(event) => setDraftName(event.target.value)}
              placeholder="Save current as…"
              className="input min-w-0 flex-1 text-[13.5px] placeholder:text-ink-faint"
            />
            <button
              type="submit"
              data-testid="deadlock-menu-capture"
              disabled={!canSaveCurrent}
              className="btn btn-ghost"
            >
              Save
            </button>
          </form>
        ) : null}

        <div className="border-t border-edge pt-1">
          {onImportSetup ? (
            <button
              type="button"
              data-testid="deadlock-menu-import-setup"
              disabled={busy}
              onClick={() => {
                if (detailsRef.current) detailsRef.current.open = false;
                onImportSetup();
              }}
              className="menu-row w-full"
            >
              <DownloadSimple size={15} aria-hidden="true" />
              Import setup…
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy || running}
            onClick={() => {
              if (detailsRef.current) detailsRef.current.open = false;
              onChangeInstall();
            }}
            className="menu-row w-full"
          >
            <FolderOpen size={15} aria-hidden="true" />
            Change install
          </button>
        </div>
      </div>

      {actions && actionsProfile ? (
        <ContextMenu
          position={{ x: actions.x, y: actions.y }}
          label="Deadlock profile actions"
          onClose={() => setActions(null)}
        >
          <ContextMenuItem
            disabled={running || busy}
            onSelect={() => {
              setConfirmDeleteId(null);
              setRenaming({ id: actionsProfile.id, name: actionsProfile.name });
              setActions(null);
            }}
          >
            Rename…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            className="text-error"
            disabled={running || busy}
            onSelect={() => {
              setRenaming(null);
              setConfirmDeleteId(actionsProfile.id);
              setActions(null);
            }}
          >
            Delete…
          </ContextMenuItem>
        </ContextMenu>
      ) : null}
    </details>
  );
}
