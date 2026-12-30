import { Check, Copy } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Modal } from "./components/ui/Modal";
import { Loading } from "./components/ui/Spinner";
import { useAppStatus } from "./hooks/useAppStatus";
import { useAutosave } from "./hooks/useAutosave";
import { useCopyFeedback } from "./hooks/useCopyFeedback";
import { useExplicitDraft } from "./hooks/useExplicitDraft";
import { draftRecordKey, useSeededDraft } from "./hooks/useSeededDraft";
import { copyButtonLabel } from "./lib/copy-ui";
import {
  addLaunchPreset,
  appendLaunchOption,
  buildLaunchPreset,
  forbiddenLaunchNotice,
  type LaunchGame,
  type LaunchOption,
  type LaunchPresetValues,
  type LaunchSteamSync,
  launchOptionGroups,
  launchPresetValue,
  launchSteamCopy,
  launchSteamState,
  removeGroups,
  removeLaunchPreset,
  type SteamWriteStatus,
  strippedLaunchNotice,
  strippedLaunchTokens,
  TF2_LAUNCH,
} from "./lib/launch-ui";
import { useFoundSetting } from "./scene/panel/found";
import { Page } from "./scene/panel/Page";
import { PanelHint, PanelPill, PanelPills } from "./scene/panel/Panel";
import { useKept } from "./scene/panel/useKept";
import "./launch.css";

const NO_VALUES: LaunchPresetValues = { refresh: "", width: "", height: "", displayIndex: "" };

/** The numbers an option is made of. */
const FIELDS: Partial<
  Record<LaunchOption["kind"], readonly { key: keyof LaunchPresetValues; label: string }[]>
> = {
  refresh: [{ key: "refresh", label: "Hz" }],
  resolution: [
    { key: "width", label: "Width" },
    { key: "height", label: "Height" },
  ],
  displayindex: [{ key: "displayIndex", label: "Monitor, from 0" }],
};

export function LaunchPane({
  game = TF2_LAUNCH,
  profileId = null,
  active = true,
  value,
  saved,
  steamWrite,
  steamSync = null,
  lastSave,
  onChange,
  onSave,
  savesItself = false,
  onRefresh,
  locked = false,
  onWriteSteam,
  onAdoptSteam,
}: {
  game?: LaunchGame;
  profileId?: string | null;
  active?: boolean;
  value: string;
  /** What the profile holds; the field is a draft of it. */
  saved: string;
  steamWrite?: SteamWriteStatus | null;
  /** The backend's comparison of the active profile with Steam's saved copy. */
  steamSync?: LaunchSteamSync | null;
  /** What was sent to the backend last save and what came back. */
  lastSave?: { sent: string; saved: string } | null;
  onChange: (value: string) => void;
  /** The existing queued save reports its outcome and owns the error toast. */
  onSave: () => Promise<boolean>;
  /** Whoever holds the options saves them a moment later, so this page doesn't. */
  savesItself?: boolean;
  /** Reads again what Steam has. Without it a save does that. */
  onRefresh?: () => Promise<boolean>;
  /** The options can't be changed at the moment. */
  locked?: boolean;
  onWriteSteam?: (reviewToken: string) => Promise<boolean>;
  onAdoptSteam?: (reviewToken: string) => Promise<boolean>;
}) {
  const { running, busy } = useAppStatus();
  // An option that needs numbers, until they are filled in.
  const [composer, setComposer] = useSeededDraft<{
    presetId: string | null;
    values: LaunchPresetValues;
  }>(
    { presetId: null, values: NO_VALUES },
    JSON.stringify,
    draftRecordKey(profileId, "launch-option"),
  );
  const { presetId, values } = composer;
  const selectedPreset = game.options.find((preset) => preset.id === presetId) ?? null;
  const composerPending = presetId !== null;
  useExplicitDraft(composerPending);
  const [more, setMore] = useState(false);
  const [tried, setTried] = useState<string | null>(null);
  // The player's own options that were just turned off, so they can be turned on again.
  const [dropped, setDropped] = useState<{ profileId: string | null; texts: string[] }>({
    profileId,
    texts: [],
  });
  // What an option was set to before it was turned off.
  const before = useRef<{ profileId: string | null; texts: Record<string, string> }>({
    profileId,
    texts: {},
  });
  const [steamReview, setSteamReview] = useState<LaunchSteamSync | null>(null);
  useEffect(() => {
    if (!active) setSteamReview(null);
  }, [active]);
  useEffect(() => {
    // A reviewed pair belongs to exactly one profile and saved string.
    void profileId;
    void saved;
    setSteamReview(null);
  }, [profileId, saved]);
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useSeededDraft<boolean>(
    false,
    String,
    draftRecordKey(profileId, "launch-retry", value),
  );
  const retryPending = useRef(false);
  const current = useRef({ profileId, value });
  current.current = { profileId, value };
  const form = useRef<HTMLFormElement>(null);
  const found = useFoundSetting("Launch options");
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens once for each found option.
  useEffect(() => {
    if (found && game.options.some(({ label }) => label === found.name)) setMore(true);
  }, [found]);
  useEffect(() => {
    if (presetId) form.current?.querySelector("input")?.focus();
  }, [presetId]);
  const steamState = launchSteamState(value, saved, steamSync, steamWrite ?? null);
  const steamSettled = steamState === "in-steam" || steamState === "no-account";
  const steamOpen = steamState === "steam-open";
  // Both strings are known and saved, so the player can compare before choosing.
  const steamDiffers =
    value === saved &&
    steamSync !== null &&
    steamSync.profileOptions === saved &&
    !steamSync.inSync &&
    steamSync.steamOptions !== null;
  const { feedback, copy } = useCopyFeedback();
  // Typing is a draft: the lock defers the write, it does not lock the field.
  const { flush } = useAutosave({
    dirty: !savesItself && value !== saved,
    locked: running,
    token: value,
    save: onSave,
  });

  // The backend strips these on save; flagging them as you type means the
  // textarea never silently changes under the user.
  const forbidden = game.forbidden(value);
  const stripped = lastSave ? strippedLaunchTokens(lastSave.sent, lastSave.saved, game) : [];
  const groups = launchOptionGroups(value);
  // Half a quoted text can't be told apart into options; the pills wait as they were.
  const readable = useRef({ profileId, value });
  if (groups !== null || readable.current.profileId !== profileId)
    readable.current = { profileId, value };
  const known = readable.current.value;
  const pillsLocked = locked || groups === null;
  const savedIds = game.options.filter((preset) => game.present(saved, preset)).map(({ id }) => id);
  const wasOn = useKept(profileId ?? "", savedIds);
  const shown = game.options.filter(
    (preset) =>
      more ||
      !game.common ||
      game.common.has(preset.id) ||
      wasOn.has(preset.id) ||
      preset.id === presetId ||
      game.present(known, preset),
  );
  const ownNow = (launchOptionGroups(known) ?? [])
    .map(({ text }) => text)
    .filter((text) => !game.options.some((preset) => game.present(text, preset)));
  const own = [
    ...new Set([...ownNow, ...(dropped.profileId === profileId ? dropped.texts : [])]),
  ].sort();
  // What the game keeps on doing although the option is gone.
  const lasting = new Set(
    game.options
      .filter(
        (preset) =>
          wasOn.has(preset.id) &&
          !game.present(known, preset) &&
          game.conflict(known, preset) === null,
      )
      .map(({ id }) => game.remembered[id])
      .filter((text) => text !== undefined),
  );
  const triedPreset = game.options.find(({ id }) => id === (tried ?? presetId));
  const closeComposer = () => {
    const pill = form.current?.parentElement?.querySelector<HTMLElement>(
      `[data-testid="launch-option-${presetId}"]`,
    );
    setComposer({ presetId: null, values: NO_VALUES });
    pill?.focus();
  };
  const allowSmallResolution =
    groups?.some((group) => group.text.toLowerCase() === "-small") ?? false;
  const builtOption = selectedPreset
    ? buildLaunchPreset(selectedPreset, values, allowSmallResolution)
    : null;

  function togglePreset(preset: LaunchOption) {
    if (before.current.profileId !== profileId) before.current = { profileId, texts: {} };
    const { texts } = before.current;
    const was = texts[preset.id];
    if (game.present(value, preset)) {
      texts[preset.id] = (launchOptionGroups(value) ?? [])
        .map(({ text }) => text)
        .filter((text) => game.present(text, preset))
        .join(" ");
      onChange(removeLaunchPreset(value, preset, game));
    } else if (preset.kind === "flag")
      onChange(addLaunchPreset(value, preset, was ?? preset.token, game));
    else if (preset.id === presetId) closeComposer();
    else {
      const given = (was && launchPresetValue(was, preset, game)?.match(/\d+/g)) || [];
      const values = { ...NO_VALUES };
      FIELDS[preset.kind]?.forEach(({ key }, index) => {
        values[key] = given[index] ?? "";
      });
      setComposer({ presetId: preset.id, values });
    }
  }

  function toggleOwn(text: string) {
    if (!ownNow.includes(text)) {
      onChange(appendLaunchOption(value, text));
      return;
    }
    setDropped({
      profileId,
      texts: [...(dropped.profileId === profileId ? dropped.texts : []), text],
    });
    onChange(removeGroups(value, (group) => group === text));
  }

  async function retrySteamWrite(reviewToken?: string) {
    if (retryPending.current || running || busy || value !== saved || composerPending) return;
    retryPending.current = true;
    setRetrying(true);
    setRetryFailed(false);
    const sent = value;
    const owner = profileId;
    const stillCurrent = () =>
      current.current.profileId === owner && current.current.value === sent;
    try {
      const applied =
        onWriteSteam && reviewToken
          ? await onWriteSteam(reviewToken)
          : await (onRefresh ?? onSave)();
      if (stillCurrent()) setRetryFailed(applied !== true);
    } catch {
      // SettingsHost owns the detailed error. Do not publish a second toast.
      if (stillCurrent()) setRetryFailed(true);
    } finally {
      retryPending.current = false;
      setRetrying(false);
    }
  }

  const readsAgain = steamOpen || (steamState === "no-account" && onRefresh !== undefined);
  const checking = readsAgain || retryFailed || steamState === "write-failed";
  const writeSteam =
    steamSettled && !readsAgain && !retryFailed ? null : (
      <button
        type="button"
        data-testid="launch-steam-retry"
        className="panel-link"
        disabled={running || busy || retrying || value !== saved || composerPending}
        title={
          running
            ? `Available after ${game.name} closes.`
            : composerPending
              ? "Fill in or close the option first."
              : value !== saved
                ? "Wait for the profile save to finish."
                : steamOpen
                  ? "execs writes Steam's options only while Steam is closed. Close Steam, then refresh."
                  : "Review the current Steam options before replacing them."
        }
        onClick={() => {
          // With Steam open nothing can be written: only re-read its state.
          if (onWriteSteam && steamSync && !readsAgain) setSteamReview(steamSync);
          else void retrySteamWrite();
        }}
      >
        {retrying ? (
          <Loading>Checking Steam…</Loading>
        ) : readsAgain ? (
          "Refresh"
        ) : checking ? (
          "Try again"
        ) : (
          "Use this profile's options"
        )}
      </button>
    );
  const adoptSteam =
    onAdoptSteam &&
    steamSync?.reviewToken &&
    !steamSync.inSync &&
    steamSync.steamOptions !== null ? (
      <button
        type="button"
        data-testid="launch-steam-adopt"
        className="panel-link"
        disabled={running || busy || retrying || value !== saved || composerPending}
        onClick={() => {
          const token = steamSync.reviewToken;
          if (token) void onAdoptSteam(token);
        }}
      >
        Use Steam's options
      </button>
    ) : null;

  return (
    <Page title="Launch options" testId="settings-launch">
      <Modal
        open={steamReview !== null}
        title="Replace Steam launch options?"
        onClose={() => setSteamReview(null)}
      >
        <p className="t-body text-ink-muted">
          This replaces Steam's options with this profile's saved options. Steam must be closed
          first.
        </p>
        <dl className="t-meta mt-4 grid gap-2">
          <div>
            <dt>Steam now</dt>
            <dd className="mt-0.5 break-all text-ink">
              {steamReview?.steamOptions || "No launch options"}
            </dd>
          </div>
          <div>
            <dt>This profile</dt>
            <dd className="mt-0.5 break-all text-ink">
              {steamReview?.profileOptions || "No launch options"}
            </dd>
          </div>
        </dl>
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setSteamReview(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!steamReview?.reviewToken}
            onClick={() => {
              const token = steamReview?.reviewToken;
              setSteamReview(null);
              if (token) void retrySteamWrite(token);
            }}
          >
            Replace Steam options
          </button>
        </div>
      </Modal>
      <PanelPills label="Options">
        {shown.map((preset) => (
          <PanelPill
            key={preset.id}
            name={preset.label}
            value={launchPresetValue(known, preset, game)}
            on={game.present(known, preset)}
            open={FIELDS[preset.kind] ? preset.id === presetId : undefined}
            disabled={pillsLocked}
            testId={`launch-option-${preset.id}`}
            onToggle={() => togglePreset(preset)}
            onTry={(here) => setTried(here ? preset.id : null)}
          />
        ))}
        {own.map((text) => (
          <PanelPill
            key={text}
            name={text}
            on={ownNow.includes(text)}
            disabled={pillsLocked}
            onToggle={() => toggleOwn(text)}
          />
        ))}
        {game.common && !more ? (
          <li>
            <button
              type="button"
              className="page-word launch-more"
              data-testid="launch-more"
              onClick={() => setMore(true)}
            >
              More
            </button>
          </li>
        ) : null}
      </PanelPills>
      {selectedPreset ? (
        <form
          ref={form}
          className="launch-values"
          aria-label={selectedPreset.label}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeComposer();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            if (!builtOption || pillsLocked) return;
            onChange(addLaunchPreset(value, selectedPreset, builtOption, game));
            closeComposer();
          }}
        >
          {FIELDS[selectedPreset.kind]?.map(({ key, label }) => (
            <label key={key}>
              {label}
              <input
                data-testid={`launch-value-${key.toLowerCase()}`}
                value={values[key] ?? ""}
                onChange={(event) =>
                  setComposer({ presetId, values: { ...values, [key]: event.target.value } })
                }
                inputMode="numeric"
                className="panel-number tnum"
                autoComplete="off"
              />
            </label>
          ))}
          <button
            type="submit"
            data-testid="launch-add-submit"
            className="btn btn-primary"
            disabled={pillsLocked || !builtOption}
          >
            Add
          </button>
        </form>
      ) : null}
      <PanelHint testId="launch-hint">
        {triedPreset ? (
          <>
            <code>{triedPreset.kind === "resolution" ? "-w -h" : triedPreset.token}</code>
            {triedPreset.detail}
          </>
        ) : null}
      </PanelHint>
      <div className="launch-string">
        <textarea
          id="launch-options"
          data-testid="launch-options"
          aria-label="Launch string"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={savesItself ? () => void onSave() : flush}
          disabled={locked}
          aria-describedby={forbidden.length > 0 ? "launch-forbidden" : undefined}
          aria-invalid={forbidden.length > 0 ? true : undefined}
          rows={Math.min(5, Math.ceil((value.length + 1) / 90))}
          spellCheck={false}
          placeholder="No launch options"
        />
        <button
          type="button"
          data-testid="launch-copy"
          title="Copy launch options"
          onClick={() => void copy(value)}
        >
          {feedback === "copied" ? <Check size={20} /> : <Copy size={20} />}
          <span aria-live="polite" className={feedback === "failed" ? undefined : "sr-only"}>
            {copyButtonLabel(feedback, "Copy launch options")}
          </span>
        </button>
      </div>
      {groups === null ? (
        <p className="panel-note" data-testid="launch-text-only">
          These options can only be changed as text.
        </p>
      ) : null}
      {forbidden.length > 0 ? (
        <p
          role="alert"
          id="launch-forbidden"
          data-testid="launch-forbidden"
          className="panel-note text-warn"
        >
          {forbiddenLaunchNotice(forbidden)}
        </p>
      ) : null}
      {stripped.length > 0 ? (
        <p className="panel-note" data-testid="launch-stripped">
          {strippedLaunchNotice(stripped)}
        </p>
      ) : null}
      {lasting.size > 0 ? (
        <p className="panel-note" data-testid="launch-remembered">
          {[...lasting].join(" ")}
        </p>
      ) : null}
      <div className="launch-steam" data-differs={steamDiffers || undefined}>
        <p
          data-testid="launch-steam-status"
          aria-live="polite"
          className={retryFailed || steamState === "write-failed" ? "text-warn" : undefined}
        >
          {steamState === "in-steam" && !retrying && !retryFailed ? <Check size={16} /> : null}
          {retrying
            ? "Checking whether Steam can be updated…"
            : retryFailed
              ? "Could not confirm the Steam update. Try again, or paste the options into Steam yourself."
              : launchSteamCopy(steamState, running, game)}
        </p>
        {steamDiffers ? (
          <code data-testid="launch-steam-compare">
            {steamSync?.steamOptions || "No launch options"}
          </code>
        ) : null}
        {writeSteam || adoptSteam ? (
          <div className="panel-actions">
            {writeSteam}
            {adoptSteam}
          </div>
        ) : null}
      </div>
    </Page>
  );
}
