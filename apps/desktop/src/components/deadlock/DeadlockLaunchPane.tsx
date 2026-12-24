import { Check, CheckCircle, Copy, Info, Plus, WarningCircle, X } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useAutosave } from "../../hooks/useAutosave";
import { useCopyFeedback } from "../../hooks/useCopyFeedback";
import { useSeededDraft } from "../../hooks/useSeededDraft";
import type { DeadlockLaunchSyncStatus, DeadlockProfileDetail } from "../../lib/bridge";
import { copyButtonLabel } from "../../lib/copy-ui";
import {
  DEADLOCK_LAUNCH_PRESETS,
  deadlockForbiddenTokens,
  hasLaunchToken,
} from "../../lib/deadlock-ui";
import { appendLaunchOption, launchOptionGroups, removeLaunchOption } from "../../lib/launch-ui";
import { Alert } from "../ui/Alert";
import { Modal } from "../ui/Modal";
import { PaneHeader } from "../ui/PaneHeader";

/**
 * Deadlock Launch options pane matching TF2's LaunchPane: removable current
 * option chips, inline "+ Add option" preset picker, autosaving Launch string,
 * and Steam sync comparison with Modal confirmation.
 */
export function DeadlockLaunchPane({
  detail,
  active,
  launchSync,
  running,
  busy,
  onSaveLaunchOptions,
  onAdoptSteamLaunchOptions,
  onRefreshLaunchSync,
  onDirtyChange,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  launchSync: DeadlockLaunchSyncStatus | null;
  running: boolean;
  busy: boolean;
  onSaveLaunchOptions: (options: string, writeSteam: boolean) => Promise<boolean>;
  onAdoptSteamLaunchOptions: () => Promise<boolean>;
  onRefreshLaunchSync?: () => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useSeededDraft(detail.launchOptions, String, detail.id);
  const [saving, setSaving] = useState(false);
  const [accepted, setAccepted] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [steamReviewOpen, setSteamReviewOpen] = useState(false);
  const [checkingSteam, setCheckingSteam] = useState(false);
  const { feedback, copy } = useCopyFeedback();

  useEffect(() => {
    if (!active) {
      setSteamReviewOpen(false);
    }
  }, [active]);

  const saved = detail.launchOptions;
  const dirty = draft !== saved;
  // A pane's own autosave must not lock the field under someone still typing.
  const editLocked = busy && !saving;

  // Saving strips unsafe tokens, so the text that was sent becomes the text that was kept.
  useEffect(() => {
    if (accepted === null) return;
    setDraft((current) => (current === accepted ? saved : current));
    setAccepted(null);
  }, [accepted, saved, setDraft]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const { flush } = useAutosave({
    dirty,
    locked: running,
    token: draft,
    save: async () => {
      setSaving(true);
      try {
        const ok = await onSaveLaunchOptions(draft, false);
        if (ok) setAccepted(draft);
        return ok;
      } finally {
        setSaving(false);
      }
    },
  });

  const forbidden = deadlockForbiddenTokens(draft);
  const groups = launchOptionGroups(draft);
  const selectedPreset =
    DEADLOCK_LAUNCH_PRESETS.find((preset) => preset.id === selectedPresetId) ?? null;
  const firstAvailable = DEADLOCK_LAUNCH_PRESETS.find(
    (preset) => !hasLaunchToken(draft, preset.token),
  );
  const locked = running || busy;
  const steamAccountMissing = launchSync !== null && launchSync.steamOptions === null;
  const steamDiffers =
    launchSync !== null && !launchSync.inSync && launchSync.steamOptions !== null;
  const canWriteSteam =
    !locked && !dirty && launchSync !== null && !launchSync.steamRunning && !steamAccountMissing;

  return (
    <div data-testid="deadlock-settings-launch" className="min-w-0 text-left">
      <PaneHeader title="Launch options" />

      <Modal
        open={steamReviewOpen && active}
        title="Replace Steam launch options?"
        onClose={() => setSteamReviewOpen(false)}
      >
        <p className="t-body text-ink-muted">
          This replaces Steam&apos;s options for app 1422450 with this profile&apos;s saved options.
          Steam must be closed first.
        </p>
        <dl className="t-meta mt-4 grid gap-2">
          <div>
            <dt>Steam now</dt>
            <dd className="mt-0.5 break-all text-ink">
              {launchSync?.steamOptions || "No launch options"}
            </dd>
          </div>
          <div>
            <dt>This profile</dt>
            <dd className="mt-0.5 break-all text-ink">{saved || "No launch options"}</dd>
          </div>
        </dl>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setSteamReviewOpen(false)}>
            Cancel
          </button>
          <button
            type="button"
            data-testid="deadlock-launch-confirm-steam"
            className="btn btn-primary"
            disabled={!canWriteSteam}
            onClick={() => {
              setSteamReviewOpen(false);
              void onSaveLaunchOptions(saved, true);
            }}
          >
            Replace Steam options
          </button>
        </div>
      </Modal>

      <div className="max-w-[980px]">
        <section aria-labelledby="deadlock-launch-tokens-label">
          <h2 id="deadlock-launch-tokens-label" className="t-section">
            Current options
          </h2>
          <div className="surface mt-3 flex min-h-16 flex-wrap items-center gap-2 p-3">
            {groups ? (
              groups.map((group) => (
                <button
                  key={`${group.start}:${group.text}`}
                  type="button"
                  data-launch-token
                  disabled={editLocked}
                  aria-label={`Remove ${group.text}`}
                  className="btn btn-ghost max-w-full gap-3 bg-panel-raised text-left"
                  onClick={() => setDraft(removeLaunchOption(draft, group))}
                >
                  <span className="min-w-0 whitespace-pre-wrap break-all">{group.text}</span>
                  <X size={13} aria-hidden="true" className="shrink-0" />
                </button>
              ))
            ) : (
              <p className="t-meta">Edit this command sequence in the launch string below.</p>
            )}
            <button
              type="button"
              data-testid="deadlock-launch-add-open"
              className="btn btn-ghost"
              disabled={editLocked || adding || groups === null || !firstAvailable}
              aria-expanded={adding}
              onClick={() => {
                setSelectedPresetId(firstAvailable?.id ?? null);
                setAdding(true);
              }}
            >
              <Plus size={15} aria-hidden="true" /> Add option
            </button>
          </div>

          {adding ? (
            <form
              className="surface mt-3 p-4"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setAdding(false);
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                if (!selectedPreset || hasLaunchToken(draft, selectedPreset.token)) return;
                setDraft(appendLaunchOption(draft, selectedPreset.token));
                setAdding(false);
                setSelectedPresetId(null);
              }}
            >
              <fieldset>
                <legend className="t-row">Choose an option</legend>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {DEADLOCK_LAUNCH_PRESETS.map((preset) => {
                    const present = hasLaunchToken(draft, preset.token);
                    const selected = selectedPresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`deadlock-preset-${preset.id}`}
                        aria-pressed={selected}
                        disabled={present || editLocked}
                        onClick={() => setSelectedPresetId(preset.id)}
                        className={`min-h-12 rounded border px-3 py-2 text-left text-sm ${
                          selected
                            ? "border-brand bg-brand/10 text-ink ring-1 ring-brand"
                            : "border-edge text-ink-muted hover:border-edge-strong hover:text-ink"
                        } disabled:cursor-not-allowed disabled:opacity-50`}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span>{preset.label}</span>
                          {selected ? (
                            <span aria-hidden="true" className="size-1.5 rounded-full bg-brand" />
                          ) : null}
                        </span>
                        <span className="t-meta block font-mono">{preset.token}</span>
                        <span className="t-meta block">{preset.detail}</span>
                        {present ? <span className="t-meta block">Already added</span> : null}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
              <div className="mt-4 flex gap-2">
                <button
                  type="submit"
                  data-testid="deadlock-launch-add-submit"
                  className="btn btn-primary"
                  disabled={!selectedPreset || hasLaunchToken(draft, selectedPreset.token)}
                >
                  Add option
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setAdding(false);
                    setSelectedPresetId(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : null}

          <div className="mt-6 flex items-center justify-between gap-3">
            <label className="t-section" htmlFor="deadlock-launch-input">
              Launch string
            </label>
            <button
              type="button"
              data-testid="deadlock-launch-copy"
              onClick={() => void copy(draft)}
              className="btn btn-ghost"
            >
              {feedback === "copied" ? <Check size={15} weight="bold" /> : <Copy size={15} />}
              <span aria-live="polite">{copyButtonLabel(feedback, "Copy launch options")}</span>
            </button>
          </div>
          <textarea
            id="deadlock-launch-input"
            data-testid="deadlock-launch-input"
            rows={2}
            spellCheck={false}
            value={draft}
            disabled={editLocked}
            onBlur={() => void flush()}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="-novid -console"
            className={`surface mt-3 min-h-20 w-full resize-y bg-bg px-4 py-3 text-[14px] leading-7 text-ink placeholder:text-ink-faint focus:outline-none ${
              forbidden.length > 0 ? "border-warn/70" : ""
            }`}
          />

          {forbidden.length > 0 ? (
            <Alert tone="warn" testId="deadlock-launch-forbidden" className="mt-3">
              <span className="flex items-start gap-2">
                <WarningCircle
                  aria-hidden="true"
                  size={16}
                  weight="fill"
                  className="mt-0.5 shrink-0"
                />
                <span>Unsafe tokens are stripped on save: {forbidden.join(", ")}</span>
              </span>
            </Alert>
          ) : null}
        </section>

        <section
          className="section"
          data-testid="deadlock-launch-sync"
          aria-labelledby="deadlock-launch-steam-heading"
        >
          <h2 id="deadlock-launch-steam-heading" className="t-section">
            Steam
          </h2>
          <p className="t-meta mt-1 flex items-center gap-2" aria-live="polite">
            {!launchSync ? (
              <Info size={16} aria-hidden="true" className="shrink-0" />
            ) : launchSync.inSync ? (
              <CheckCircle
                size={16}
                className="shrink-0 text-ok"
                weight="fill"
                aria-hidden="true"
              />
            ) : launchSync.steamRunning || steamDiffers ? (
              <WarningCircle size={16} className="shrink-0 text-warn" aria-hidden="true" />
            ) : (
              <Info size={16} aria-hidden="true" className="shrink-0" />
            )}
            {!launchSync
              ? "Checking Steam sync…"
              : launchSync.steamRunning
                ? "Close Steam to write these launch options to Steam."
                : launchSync.steamOptions === null
                  ? "No Steam account config found for app 1422450."
                  : launchSync.inSync
                    ? "These launch options are set in Steam."
                    : "Profile and Steam launch options differ."}
          </p>

          {steamDiffers && launchSync ? (
            <dl className="launch-compare surface mt-3">
              <div>
                <dt>This profile</dt>
                <dd>{saved || "No launch options"}</dd>
              </div>
              <div>
                <dt>Steam now</dt>
                <dd>{launchSync.steamOptions || "No launch options"}</dd>
              </div>
            </dl>
          ) : null}

          {!launchSync?.inSync ? (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="deadlock-launch-write-steam"
                disabled={!canWriteSteam}
                onClick={() => setSteamReviewOpen(true)}
                className="btn btn-ghost"
              >
                Write to Steam
              </button>
              {onRefreshLaunchSync && (launchSync?.steamRunning || steamAccountMissing) ? (
                <button
                  type="button"
                  data-testid="deadlock-launch-check-again"
                  disabled={busy || checkingSteam}
                  onClick={() => {
                    setCheckingSteam(true);
                    void onRefreshLaunchSync().finally(() => setCheckingSteam(false));
                  }}
                  className="btn btn-ghost"
                >
                  {checkingSteam ? "Checking…" : "Check again"}
                </button>
              ) : null}
              {steamDiffers ? (
                <button
                  type="button"
                  data-testid="deadlock-launch-adopt-steam"
                  disabled={locked || dirty}
                  onClick={() => void onAdoptSteamLaunchOptions()}
                  className="btn btn-ghost"
                >
                  Use Steam’s options
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
