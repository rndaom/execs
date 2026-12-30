import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import {
  type ClearReport,
  clearResultCopy,
  formatStorageBytes,
  type StorageReport,
  storageRows,
} from "../lib/app-settings-ui";
import { invokeErrorMessage, type TidyReport } from "../lib/bridge";
import { tidySummary } from "../lib/tidy-up-ui";
import {
  SettingsAction,
  SettingsActions,
  SettingsList,
  SettingsListItem,
  SettingsNote,
  SettingsRow,
} from "./AppSettingsParts";
import { type HudBackupApi, HudBackupStorage } from "./HudBackupStorage";
import { Modal } from "./ui/Modal";
import { Loading } from "./ui/Spinner";

/** Sizes the data directory and offers the one cleanup that never loses setup data. */
export function StorageUsage({
  api,
  ready = true,
  backupsEnabled = false,
  tidyBlockedReason = null,
  onTidyUp = (run) => void run(),
  children,
}: {
  api: Pick<Api, "getStorageUsage" | "clearDownloadCaches"> &
    Partial<HudBackupApi> &
    Partial<Pick<Api, "tidyUpAgain" | "getHudCatalog">>;
  /** Clearing waits for the native close listener, like other app-data writes. */
  ready?: boolean;
  backupsEnabled?: boolean;
  tidyBlockedReason?: string | null;
  /** Runs the tidy-up once unsaved edits are resolved. */
  onTidyUp?: (run: () => Promise<void>) => void;
  /** Where the data is, above its sizes. */
  children?: ReactNode;
}) {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [result, setResult] = useState<ClearReport | null>(null);
  const [tidying, setTidying] = useState(false);
  const [tidied, setTidied] = useState<TidyReport | null>(null);
  const [tidyRuns, setTidyRuns] = useState(0);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const next = await api.getStorageUsage();
      if (id !== request.current) return;
      setReport(next);
      setError(null);
    } catch (err) {
      if (id !== request.current) return;
      setError(invokeErrorMessage(err));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  async function clear() {
    setConfirming(false);
    setClearing(true);
    try {
      setResult(await api.clearDownloadCaches());
      setError(null);
    } catch (err) {
      setError(invokeErrorMessage(err));
    } finally {
      setClearing(false);
      void load();
    }
  }

  async function tidyUp() {
    if (!api.tidyUpAgain) return;
    setTidying(true);
    try {
      setTidied(await api.tidyUpAgain());
      setError(null);
    } catch (err) {
      setError(invokeErrorMessage(err));
    } finally {
      setTidying(false);
      setTidyRuns((runs) => runs + 1);
      void load();
    }
  }

  const clearable = report?.clearableBytes ?? 0;
  const rows = report ? storageRows(report) : [];
  const total = report ? formatStorageBytes(report.totalBytes) : null;
  const details = (
    <div data-testid="storage-usage" aria-busy={loading || clearing}>
      {children}
      {report ? (
        <>
          <SettingsList>
            {rows.map((row) => {
              const unread =
                row.unreadable > 0
                  ? `${row.unreadable} ${row.unreadable === 1 ? "item" : "items"} could not be read.`
                  : null;
              return (
                <SettingsListItem
                  key={row.id}
                  testId={`storage-${row.id}`}
                  name={
                    <>
                      <i className="app-share" data-share={row.id} aria-hidden="true" />
                      {row.label}
                    </>
                  }
                  note={[row.detail, unread].filter(Boolean).join(" ")}
                  value={`${unread ? "At least " : ""}${formatStorageBytes(row.bytes)}`}
                />
              );
            })}
          </SettingsList>
          {report.partial ? (
            <SettingsNote>Some sizes are incomplete because files could not be read.</SettingsNote>
          ) : null}
        </>
      ) : loading ? (
        <SettingsNote>
          <Loading>Measuring app data…</Loading>
        </SettingsNote>
      ) : null}
      {error ? (
        <p role="alert" className="t-meta mt-2 text-error">
          {error}
        </p>
      ) : null}
      <SettingsActions>
        <SettingsAction
          data-testid="storage-clear"
          disabled={!ready || clearing || loading || clearable === 0}
          onClick={() => setConfirming(true)}
        >
          {clearing ? (
            <Loading>Clearing downloads…</Loading>
          ) : clearable > 0 ? (
            `Clear downloads (${formatStorageBytes(clearable)})`
          ) : (
            "Clear downloads"
          )}
        </SettingsAction>
        {backupsEnabled && api.tidyUpAgain ? (
          <SettingsAction
            data-testid="storage-tidy-up"
            title={
              tidyBlockedReason ??
              "Remove or move leftovers from earlier versions of execs, as after an update."
            }
            disabled={!ready || tidying || clearing || loading || tidyBlockedReason !== null}
            onClick={() => onTidyUp(tidyUp)}
          >
            {tidying ? <Loading>Tidying up…</Loading> : "Tidy up again"}
          </SettingsAction>
        ) : null}
        {error && !report ? (
          <SettingsAction onClick={() => void load()}>Try again</SettingsAction>
        ) : null}
      </SettingsActions>
      {result ? (
        <SettingsNote aria-live="polite" data-testid="storage-clear-result">
          {clearResultCopy(result)}
        </SettingsNote>
      ) : null}
      {tidied ? (
        <SettingsNote aria-live="polite" data-testid="storage-tidy-result">
          {tidySummary(tidied)}
        </SettingsNote>
      ) : null}
      {backupsEnabled && api.getHudBackups && api.restoreHudBackup && api.deleteHudBackup ? (
        <HudBackupStorage
          key={tidyRuns}
          api={api as HudBackupApi}
          ready={ready && !clearing && !tidying}
          onChanged={() => void load()}
        />
      ) : null}
      <Modal
        open={confirming}
        title="Clear downloads?"
        testId="storage-clear-review"
        onClose={() => setConfirming(false)}
      >
        <p className="t-body text-ink-muted">
          This frees {formatStorageBytes(clearable)}. HUD lists, pictures and Casual setup's add-ons
          are downloaded again when you need them, so that takes a connection.
        </p>
        <p className="t-body mt-3 text-ink-muted">Your profiles and the sounds you added stay.</p>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="storage-clear-confirm"
            onClick={() => void clear()}
          >
            Clear downloads
          </button>
        </div>
      </Modal>
    </div>
  );
  return (
    <SettingsRow
      name="Storage"
      value={
        total ? (report?.partial ? `At least ${total}` : total) : loading ? "Measuring…" : "Unknown"
      }
      startOpen={error !== null}
      picture={
        <div className="app-bar" aria-hidden="true">
          {rows.map(({ id, bytes }) => (
            <i key={id} className="app-share" data-share={id} style={{ flexGrow: bytes }} />
          ))}
        </div>
      }
    >
      {details}
    </SettingsRow>
  );
}
