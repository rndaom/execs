import { useEffect, useState } from "react";
import { type HudBackupApi, type HudBackups, useHudBackups } from "../hooks/useHudBackups";
import type { Api } from "../lib/api";
import { formatStorageBytes } from "../lib/app-settings-ui";
import type { HudBackup, HudCatalogEntry } from "../lib/bridge";
import { PanelGroup, PanelItem, PanelRows } from "../scene/panel/Panel";
import { ContextMenu, ContextMenuItem, type ContextMenuPosition } from "./ui/ContextMenu";
import { Modal } from "./ui/Modal";
import { Loading } from "./ui/Spinner";

export type { HudBackupApi } from "../hooks/useHudBackups";

export function HudBackupStorage({
  api,
  ready,
  onChanged,
}: {
  api: HudBackupApi & Partial<Pick<Api, "getHudCatalog">>;
  ready: boolean;
  onChanged: () => void;
}) {
  const [catalog, setCatalog] = useState<HudCatalogEntry[]>([]);
  // Only for the names: without it the copies go by their folder.
  useEffect(() => {
    let cancelled = false;
    api
      .getHudCatalog?.()
      .then(({ entries }) => {
        if (!cancelled) setCatalog(entries);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);
  const backups = useHudBackups(api, ready, catalog, onChanged);
  const { loading, busy, load } = backups;
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div aria-busy={busy || loading} data-testid="hud-backup-storage">
      <PanelGroup
        title="Kept HUDs"
        action={
          <button
            type="button"
            className="panel-link"
            disabled={busy || loading}
            onClick={() => void load()}
          >
            Refresh
          </button>
        }
      >
        {loading ? (
          <p className="panel-note">
            <Loading>Reading kept HUDs…</Loading>
          </p>
        ) : null}
        <HudBackupList backups={backups} />
      </PanelGroup>
      <HudBackupReview backups={backups} onConfirm={() => void backups.perform()} />
    </div>
  );
}

/** Every kept copy with its actions, and what came of the last one. */
function HudBackupList({ backups }: { backups: HudBackups }) {
  const { report, nameOf, loading, busy, ready, result, setReview } = backups;
  const error = backups.error ?? backups.unread;
  const [menu, setMenu] = useState<(ContextMenuPosition & { backup: HudBackup }) | null>(null);
  return (
    <>
      {report ? (
        <>
          <PanelRows>
            {report.backups.map((backup) => (
              <PanelItem
                key={backup.id}
                name={nameOf(backup)}
                note={`${backup.location} · ${
                  backup.modifiedAt === null
                    ? "Date unavailable"
                    : new Date(backup.modifiedAt * 1000).toLocaleDateString()
                } · ${formatStorageBytes(backup.bytes)}`}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY, backup });
                }}
              >
                <div className="panel-actions">
                  <button
                    type="button"
                    className="panel-link"
                    disabled={!ready || busy || loading}
                    onClick={() => setReview({ backup, action: "restore" })}
                    aria-label={`Save the files of ${nameOf(backup)}`}
                  >
                    Save its files…
                  </button>
                  <button
                    type="button"
                    className="panel-link"
                    disabled={!ready || busy || loading}
                    onClick={() => setReview({ backup, action: "delete" })}
                    aria-label={`Delete ${nameOf(backup)}`}
                  >
                    Delete…
                  </button>
                </div>
              </PanelItem>
            ))}
          </PanelRows>
          {!loading && report.backups.length === 0 ? (
            <p className="panel-note">No kept HUDs.</p>
          ) : null}
          {report.unreadable.length ? (
            <p className="panel-note text-error">
              Could not be read: {report.unreadable.join(", ")}.
            </p>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="panel-note text-error">
          {error}
        </p>
      ) : null}
      {result ? (
        <p className="panel-note break-words" role="status">
          {result}
        </p>
      ) : null}
      {menu ? (
        <ContextMenu label={nameOf(menu.backup)} position={menu} onClose={() => setMenu(null)}>
          <ContextMenuItem
            disabled={!ready || busy || loading}
            onSelect={() => {
              setReview({ backup: menu.backup, action: "restore" });
              setMenu(null);
            }}
          >
            Save its files…
          </ContextMenuItem>
          <ContextMenuItem
            disabled={!ready || busy || loading}
            onSelect={() => {
              setReview({ backup: menu.backup, action: "delete" });
              setMenu(null);
            }}
          >
            Delete…
          </ContextMenuItem>
        </ContextMenu>
      ) : null}
    </>
  );
}

/** The question before a copy is deleted or written somewhere else. */
export function HudBackupReview({
  backups,
  onConfirm,
}: {
  backups: HudBackups;
  onConfirm: () => void;
}) {
  const { review, nameOf, setReview, ready, busy } = backups;
  const name = review ? nameOf(review.backup) : "";
  return (
    <Modal
      open={review !== null}
      title={review?.action === "delete" ? `Delete ${name}?` : "Save its files?"}
      onClose={() => setReview(null)}
      testId="hud-backup-review"
    >
      <p className="t-body text-ink-muted">
        {review?.action === "delete"
          ? `This cannot be undone. It frees ${formatStorageBytes(review.backup.bytes)}; your HUD and profiles stay.`
          : `${name} is copied to a new folder in a place you choose.`}
      </p>
      <div className="mt-6 flex justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={() => setReview(null)}>
          Cancel
        </button>
        <button
          type="button"
          className={review?.action === "delete" ? "btn btn-danger" : "btn btn-primary"}
          disabled={!ready || busy}
          onClick={onConfirm}
          data-testid="hud-backup-confirm"
        >
          {review?.action === "delete" ? "Delete" : "Choose a folder"}
        </button>
      </div>
    </Modal>
  );
}
