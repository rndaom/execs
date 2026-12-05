import { ArrowDown, ArrowSquareOut, ArrowUp, FolderPlus, Package } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { Api } from "../../lib/api";
import {
  type DeadlockArchiveVpkEntry,
  type DeadlockInstall,
  type DeadlockLibrary,
  type DeadlockProfileDetail,
  type GameBananaSection,
  openExternal,
} from "../../lib/bridge";
import {
  type DeadlockModsTask,
  deadlockInstalledFileIds,
  deadlockModAsBrowseRecord,
  deadlockModSourceLabel,
  formatDeadlockBytes,
  formatDeadlockModMeta,
  gameInfoModeLabel,
  moveModId,
} from "../../lib/deadlock-ui";
import type { ModInstallResult } from "../../lib/mods-ui";
import { GameBananaBrowser } from "../GameBananaBrowser";
import { Alert } from "../ui/Alert";
import { ClassTabs } from "../ui/ClassTabs";
import { Disclosure } from "../ui/Disclosure";
import { Modal } from "../ui/Modal";
import { OptionTile } from "../ui/OptionTile";
import { PaneHeader } from "../ui/PaneHeader";
import { PaneSection } from "../ui/PaneSection";
import { Switch } from "../ui/Switch";

export type DeadlockStagedPrompt = {
  stagingId: string;
  archiveName: string;
  displayName: string;
  entries: DeadlockArchiveVpkEntry[];
};

/**
 * Deadlock Mods pane matching TF2's Mods workspace: compact header with Import mod…,
 * underlined ClassTabs for Browse / Installed mods / Mod setup, flat ModList rows,
 * Modal removal confirmation, and hairline PaneSection settings for gameinfo.gi.
 */
export function DeadlockModsPane({
  api,
  active,
  install,
  library,
  detail,
  running,
  busy,
  initialTask = "browse",
  stagedPrompt = null,
  onConfirmStaged,
  onCancelStaged,
  onImportMod,
  onToggleMod,
  onReorderMods,
  onRemoveMod,
  onInstallGameBanana,
  onInstallGameBananaMany,
  onAdoptLiveGameinfo,
  onResetGameinfoToStock,
  onChangeInstall,
}: {
  api: Api;
  active: boolean;
  install: DeadlockInstall;
  library: DeadlockLibrary | null;
  detail: DeadlockProfileDetail;
  running: boolean;
  busy: boolean;
  initialTask?: DeadlockModsTask;
  stagedPrompt?: DeadlockStagedPrompt | null;
  onConfirmStaged?: (selectedPaths: string[]) => Promise<void>;
  onCancelStaged?: () => Promise<void>;
  onImportMod: () => Promise<void>;
  onToggleMod: (modId: string, enabled: boolean) => Promise<void>;
  onReorderMods: (modIds: string[]) => Promise<void>;
  onRemoveMod: (modId: string) => Promise<void>;
  onInstallGameBanana: (
    id: number,
    fileId: number,
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onInstallGameBananaMany?: (
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onAdoptLiveGameinfo: () => Promise<void>;
  onResetGameinfoToStock: () => Promise<void>;
  onChangeInstall: () => void;
}) {
  const [task, setTask] = useState<DeadlockModsTask>(initialTask);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [selectedStagedPaths, setSelectedStagedPaths] = useState<string[]>([]);

  useEffect(() => {
    setTask(initialTask);
  }, [initialTask]);

  useEffect(() => {
    if (!stagedPrompt) {
      setSelectedStagedPaths([]);
      return;
    }
    setSelectedStagedPaths([]);
  }, [stagedPrompt]);

  useEffect(() => {
    if (!active) setConfirmRemoveId(null);
  }, [active]);

  const locked = running || busy;
  const modIds = detail.mods.map((m) => m.id);
  const installed = detail.mods.map(deadlockModAsBrowseRecord);
  const installedFileIds = deadlockInstalledFileIds(detail.mods);
  const gameinfo = detail.gameinfoCheck ?? library?.gameinfo ?? null;
  const confirmMod = confirmRemoveId
    ? (detail.mods.find((m) => m.id === confirmRemoveId) ?? null)
    : null;

  return (
    <div data-testid="deadlock-settings-mods" className="min-w-0 text-left">
      <PaneHeader
        compact
        title="Mods"
        actions={
          <button
            type="button"
            data-testid="deadlock-mods-import"
            disabled={locked}
            onClick={() => void onImportMod()}
            className="btn btn-ghost"
          >
            <FolderPlus size={15} aria-hidden="true" />
            Import mod…
          </button>
        }
      />

      <div className="pane-views">
        <ClassTabs
          tabs={[
            { id: "browse", label: "Browse" },
            { id: "installed", label: "Installed mods", meta: detail.mods.length },
            {
              id: "setup",
              label: "Mod setup",
              meta: gameinfo?.pgiMismatch ? "Update" : undefined,
            },
          ]}
          selected={task}
          label="Mod tasks"
          idPrefix="deadlock-mods-task"
          panelId="deadlock-mods-panel"
          onSelect={setTask}
        />
      </div>

      {gameinfo?.pgiMismatch ? (
        <Alert tone="warn" testId="deadlock-pgi-mismatch" className="mt-4">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-56 flex-1">
              Deadlock updated gameinfo.gi (live PGIVersion{" "}
              <code className="font-mono text-ink">{gameinfo.livePgiVersion ?? "unknown"}</code>,
              profile recorded{" "}
              <code className="font-mono text-ink">{gameinfo.profilePgiVersion ?? "unknown"}</code>
              ).
            </span>
            <span className="flex shrink-0 flex-wrap gap-2">
              <button
                type="button"
                data-testid="deadlock-adopt-gameinfo"
                disabled={busy}
                onClick={() => void onAdoptLiveGameinfo()}
                className="btn btn-ghost"
              >
                Adopt live gameinfo.gi
              </button>
              <button
                type="button"
                data-testid="deadlock-reset-gameinfo"
                disabled={locked}
                onClick={() => void onResetGameinfoToStock()}
                className="btn btn-primary"
              >
                Reset to stock + addons
              </button>
            </span>
          </span>
        </Alert>
      ) : null}

      <div
        id="deadlock-mods-panel"
        role="tabpanel"
        aria-labelledby={`deadlock-mods-task-${task}`}
        className="mt-4"
      >
        <div hidden={task !== "browse"}>
          <GameBananaBrowser
            api={api}
            game="deadlock"
            active={active && task === "browse"}
            installed={installed}
            installedFileIds={installedFileIds}
            locked={locked}
            running={running}
            onInstall={onInstallGameBanana}
            onInstallMany={onInstallGameBananaMany}
            onManageInstalled={() => setTask("installed")}
          />
        </div>

        <div hidden={task !== "installed"} className="max-w-[var(--content-max)]">
          <PaneSection
            first
            title={<span className="sr-only">Installed mods</span>}
            description={`${detail.mods.length} ${detail.mods.length === 1 ? "mod" : "mods"} in game/citadel/addons · pak01 overrides pak02.`}
          >
            {detail.conflicts.length > 0 ? (
              <div data-testid="deadlock-mod-conflicts" className="mt-4 border-y border-edge py-3">
                <Disclosure
                  profileId={detail.id}
                  storageKey="deadlock-mod-conflicts"
                  summary={
                    <span className="flex items-center gap-2">
                      <span className="badge badge-warn">{detail.conflicts.length} overlaps</span>
                      <span className="t-row">Shared asset paths between enabled mods</span>
                    </span>
                  }
                >
                  <div className="mt-3 flex flex-col gap-2 border-t border-edge pt-3">
                    {detail.conflicts.map((conflict) => (
                      <div
                        key={`${conflict.winnerId}-${conflict.loserId}`}
                        className="border-b border-edge py-2 last:border-b-0"
                      >
                        <p className="t-body text-ink">
                          <strong>{conflict.winnerName}</strong>{" "}
                          <span className="t-meta font-mono">
                            (pak{String(conflict.winnerSlot).padStart(2, "0")})
                          </span>{" "}
                          overrides <strong>{conflict.loserName}</strong>{" "}
                          <span className="t-meta font-mono">
                            (pak{String(conflict.loserSlot).padStart(2, "0")})
                          </span>{" "}
                          · <span className="t-meta">{conflict.sharedCount} shared path(s)</span>
                        </p>
                        {conflict.samplePaths.length > 0 ? (
                          <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-ink-faint">
                            {conflict.samplePaths.slice(0, 5).map((sample) => (
                              <li key={sample} className="truncate">
                                {sample}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </Disclosure>
              </div>
            ) : null}

            {detail.mods.length === 0 ? (
              <div
                data-testid="deadlock-mods-empty"
                className="mt-5 flex items-start gap-4 border-y border-edge py-8"
              >
                <Package size={28} className="shrink-0 text-ink-muted" aria-hidden="true" />
                <div>
                  <h3 className="t-row">Make this profile yours</h3>
                  <p className="t-meta mt-1">Browse GameBanana or import a mod you already have.</p>
                  <button
                    type="button"
                    className="btn btn-ghost mt-4"
                    onClick={() => setTask("browse")}
                  >
                    Browse mods
                  </button>
                </div>
              </div>
            ) : (
              <ul data-testid="deadlock-mods-list" className="mt-2 list-none p-0">
                {detail.mods.map((mod, index) => {
                  const gbSource = mod.source.kind === "gameBanana" ? mod.source : null;
                  return (
                    <li
                      key={mod.id}
                      data-testid={`deadlock-mod-${mod.id}`}
                      className="flex min-h-20 flex-wrap items-center gap-x-4 gap-y-2 border-b border-edge py-4 last:border-b-0"
                    >
                      <span
                        data-testid={`deadlock-mod-slot-${mod.id}`}
                        className={`grid h-11 w-11 shrink-0 place-items-center rounded-md border border-edge bg-panel font-mono text-[11px] tnum ${
                          mod.slot !== null ? "text-ink" : "text-ink-faint"
                        }`}
                      >
                        {mod.slot !== null ? `pak${String(mod.slot).padStart(2, "0")}` : "Off"}
                      </span>

                      <span className="min-w-48 flex-1">
                        <span className="t-row block break-words">{mod.name}</span>
                        <span className="t-meta mt-0.5 block">
                          {formatDeadlockModMeta(mod)} · {deadlockModSourceLabel(mod.source)}
                        </span>
                        {mod.clientMismatch && mod.builtForClient ? (
                          <span
                            data-testid={`deadlock-mod-mismatch-${mod.id}`}
                            className="t-meta mt-1 block text-warn"
                          >
                            Built for build {mod.builtForClient}
                          </span>
                        ) : null}
                        {mod.conflictCount > 0 ? (
                          <span className="t-meta mt-1 block text-warn">
                            {mod.conflictCount} overlap{mod.conflictCount === 1 ? "" : "s"}
                          </span>
                        ) : null}
                      </span>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          data-testid={`deadlock-mod-up-${mod.id}`}
                          aria-label={`Move ${mod.name} higher in load order`}
                          disabled={locked || index === 0}
                          onClick={() => void onReorderMods(moveModId(modIds, mod.id, -1))}
                          className="btn btn-quiet p-2"
                        >
                          <ArrowUp size={15} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-testid={`deadlock-mod-down-${mod.id}`}
                          aria-label={`Move ${mod.name} lower in load order`}
                          disabled={locked || index === detail.mods.length - 1}
                          onClick={() => void onReorderMods(moveModId(modIds, mod.id, 1))}
                          className="btn btn-quiet p-2"
                        >
                          <ArrowDown size={15} aria-hidden="true" />
                        </button>
                      </div>

                      <Switch
                        checked={mod.enabled}
                        disabled={locked}
                        label={`Enable ${mod.name}`}
                        testId={`deadlock-mod-toggle-${mod.id}`}
                        onChange={(next) => void onToggleMod(mod.id, next)}
                      />

                      {gbSource ? (
                        <button
                          type="button"
                          className="btn btn-quiet p-2"
                          aria-label={`${mod.name} on GameBanana`}
                          title="Open on GameBanana"
                          onClick={() => void openExternal(gbSource.pageUrl)}
                        >
                          <ArrowSquareOut size={15} aria-hidden="true" />
                        </button>
                      ) : null}

                      <button
                        type="button"
                        data-testid={`deadlock-mod-remove-${mod.id}`}
                        className="btn btn-ghost"
                        aria-label={`Remove ${mod.name}`}
                        disabled={locked}
                        onClick={() => setConfirmRemoveId(mod.id)}
                      >
                        Remove
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </PaneSection>
        </div>

        <div hidden={task !== "setup"} className="max-w-[var(--pane-max)]">
          <PaneSection
            first
            title="gameinfo.gi"
            description="Controls how Deadlock mounts pakNN_dir.vpk addons from game/citadel/addons."
          >
            {gameinfo ? (
              <div className="mt-4 border-t border-edge" data-testid="deadlock-gameinfo-card">
                <div className="grid items-center gap-3 border-b border-edge py-4 sm:grid-cols-[180px_minmax(0,1fr)]">
                  <p className="t-row">Search paths</p>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span data-testid="deadlock-gameinfo-mode" className="t-body text-ink">
                        {gameInfoModeLabel(gameinfo.mode)}
                      </span>
                      <span className={`badge ${gameinfo.addonsEnabled ? "badge-ok" : ""}`}>
                        {gameinfo.addonsEnabled ? "citadel/addons enabled" : "Addons off"}
                      </span>
                    </div>
                    {!gameinfo.pgiMismatch ? (
                      <div className="flex flex-wrap gap-2">
                        {gameinfo.mode === "custom" ? (
                          <button
                            type="button"
                            disabled={locked}
                            onClick={() => void onResetGameinfoToStock()}
                            className="btn btn-ghost"
                          >
                            Reset to stock
                          </button>
                        ) : null}
                        {gameinfo.liveIsCustom ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onAdoptLiveGameinfo()}
                            className="btn btn-ghost"
                          >
                            Adopt live custom file
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="grid items-center gap-3 border-b border-edge py-4 sm:grid-cols-[180px_minmax(0,1fr)]">
                  <p className="t-row">PGIVersion</p>
                  <p className="t-meta font-mono text-ink-muted">
                    {gameinfo.livePgiVersion ?? "Unknown"}
                  </p>
                </div>
              </div>
            ) : null}
          </PaneSection>

          <PaneSection title="Install">
            <div className="mt-4 border-t border-edge">
              <div className="grid items-center gap-3 border-b border-edge py-4 sm:grid-cols-[180px_minmax(0,1fr)]">
                <p className="t-row">Deadlock location</p>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                  <p
                    data-testid="deadlock-install-path"
                    className="t-meta min-w-0 flex-1 break-all text-ink"
                  >
                    {install.path}
                  </p>
                  <button
                    type="button"
                    data-testid="deadlock-change-install"
                    disabled={locked}
                    onClick={onChangeInstall}
                    className="btn btn-ghost shrink-0"
                  >
                    Change install…
                  </button>
                </div>
              </div>

              <div className="grid items-center gap-3 border-b border-edge py-4 sm:grid-cols-[180px_minmax(0,1fr)]">
                <p className="t-row">Client build</p>
                <p data-testid="deadlock-client-version" className="t-meta text-ink-muted">
                  {install.clientVersion ?? "Unknown"}
                </p>
              </div>

              <div className="grid items-center gap-3 py-4 sm:grid-cols-[180px_minmax(0,1fr)]">
                <p className="t-row">Write lock</p>
                <p data-testid="deadlock-lock-status" className="t-meta text-ink-muted">
                  {running
                    ? "Deadlock is running — writes are locked."
                    : "Deadlock is closed — ready."}
                </p>
              </div>
            </div>
          </PaneSection>
        </div>
      </div>

      <Modal
        open={confirmMod !== null && active}
        title={confirmMod ? `Remove ${confirmMod.name}?` : ""}
        onClose={() => setConfirmRemoveId(null)}
      >
        <p className="t-body text-ink-muted">
          Removes this mod from the active profile and frees its pak slot on disk.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setConfirmRemoveId(null)}>
            Cancel
          </button>
          <button
            type="button"
            data-testid={confirmMod ? `deadlock-mod-confirm-remove-${confirmMod.id}` : undefined}
            className="btn btn-danger"
            disabled={locked || !confirmMod}
            onClick={() => {
              if (!confirmMod) return;
              const id = confirmMod.id;
              setConfirmRemoveId(null);
              void onRemoveMod(id);
            }}
          >
            Remove
          </button>
        </div>
      </Modal>

      <Modal
        open={stagedPrompt !== null && active}
        title={stagedPrompt ? `Choose files from ${stagedPrompt.displayName}` : ""}
        description={
          stagedPrompt
            ? `${stagedPrompt.archiveName} contains ${stagedPrompt.entries.length} .vpk mods. Select which ones to install.`
            : undefined
        }
        testId="deadlock-vpk-choice"
        className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6"
        onClose={() => {
          if (!locked) void onCancelStaged?.();
        }}
      >
        {stagedPrompt ? (
          <>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                className="btn btn-quiet"
                disabled={locked}
                onClick={() =>
                  setSelectedStagedPaths(stagedPrompt.entries.map((entry) => entry.archivePath))
                }
              >
                Select all
              </button>
              <button
                type="button"
                className="btn btn-quiet"
                disabled={locked || selectedStagedPaths.length === 0}
                onClick={() => setSelectedStagedPaths([])}
              >
                Clear
              </button>
            </div>
            <fieldset
              aria-label="Mods in archive"
              className="m-0 mt-2 grid max-h-[55vh] gap-2 overflow-y-auto border-0 p-0 pb-4"
            >
              {stagedPrompt.entries.map((entry, index) => {
                const selected = selectedStagedPaths.includes(entry.archivePath);
                const metaParts = [
                  `${entry.filesCount} ${entry.filesCount === 1 ? "file" : "files"}`,
                  formatDeadlockBytes(entry.bytes),
                ];
                if (entry.builtForClient) {
                  metaParts.push(`Build ${entry.builtForClient}`);
                }
                return (
                  <OptionTile
                    key={entry.archivePath}
                    id={`deadlock-vpk-choice-${index}`}
                    type="checkbox"
                    value={entry.archivePath}
                    testId={`deadlock-vpk-entry-${index}`}
                    selected={selected}
                    disabled={locked}
                    title={entry.title}
                    description={<span className="font-mono break-all">{entry.archivePath}</span>}
                    meta={<span className="t-meta tnum">{metaParts.join(" · ")}</span>}
                    onSelect={() =>
                      setSelectedStagedPaths((current) =>
                        current.includes(entry.archivePath)
                          ? current.filter((path) => path !== entry.archivePath)
                          : [...current, entry.archivePath],
                      )
                    }
                  />
                );
              })}
            </fieldset>
            <div className="flex flex-wrap justify-end gap-2 border-t border-edge pt-3">
              <button
                type="button"
                className="btn btn-quiet"
                disabled={locked}
                onClick={() => void onCancelStaged?.()}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="deadlock-vpk-install-selected"
                className="btn btn-primary"
                disabled={locked || selectedStagedPaths.length === 0}
                onClick={() => void onConfirmStaged?.(selectedStagedPaths)}
              >
                Install selected ({selectedStagedPaths.length})
              </button>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  );
}
