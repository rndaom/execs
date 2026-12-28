import { Trash } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import { Modal } from "./components/ui/Modal";
import { Loading } from "./components/ui/Spinner";
import { useAppStatus } from "./hooks/useAppStatus";
import { useAutosave } from "./hooks/useAutosave";
import { useCopyFeedback } from "./hooks/useCopyFeedback";
import { useExplicitDraft } from "./hooks/useExplicitDraft";
import { draftRecordKey, useSeededDraft } from "./hooks/useSeededDraft";
import { copyButtonLabel } from "./lib/copy-ui";
import {
  appendLaunchOption,
  buildLaunchPreset,
  forbiddenLaunchNotice,
  type LaunchGame,
  type LaunchPresetValues,
  type LaunchSteamSync,
  launchOptionGroups,
  launchSteamCopy,
  launchSteamState,
  rememberedLaunchOptions,
  removeLaunchOption,
  type SteamWriteStatus,
  searchLaunchPresets,
  strippedLaunchNotice,
  strippedLaunchTokens,
  TF2_LAUNCH,
} from "./lib/launch-ui";
import { useFoundSetting } from "./scene/panel/found";
import { Page, PageColumn, PageColumns } from "./scene/panel/Page";
import {
  PanelFind,
  PanelGroup,
  PanelItem,
  PanelLine,
  PanelRow,
  PanelRows,
} from "./scene/panel/Panel";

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
  const [composer, setComposer] = useSeededDraft<{
    open: boolean;
    presetId: string | null;
    values: LaunchPresetValues;
  }>(
    { open: false, presetId: null, values: { refresh: "", width: "", height: "" } },
    JSON.stringify,
    draftRecordKey(profileId, "launch-option"),
  );
  const { open: adding, presetId, values } = composer;
  const [catalogQuery, setCatalogQuery] = useState("");
  const selectedPreset = game.options.find((preset) => preset.id === presetId) ?? null;
  const composerPending = presetId !== null;
  useExplicitDraft(composerPending);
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
  const catalog = useRef<HTMLFormElement>(null);
  const valuesId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const tokenContainer = useRef<HTMLDivElement>(null);
  const focusAfterRemove = useRef<number | null>(null);
  const wasAdding = useRef(false);
  // A found option that is not in use yet is in the list of those to add.
  const found = useFoundSetting("Launch options");
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens once for each found option.
  useEffect(() => {
    const preset = game.options.find(({ label }) => label === found?.name);
    if (!preset || game.present(value, preset) || launchOptionGroups(value) === null) return;
    setCatalogQuery("");
    if (!adding) setComposer({ ...composer, open: true });
  }, [found]);
  useEffect(() => {
    if (adding) {
      const form = catalog.current;
      if (form?.contains(document.activeElement)) return;
      // The first choice can be far down; keep the search above it in view.
      (
        form?.querySelector<HTMLElement>(".panel-rows button:not(:disabled)") ??
        form?.querySelector("input")
      )?.focus({ preventScroll: true });
      form?.scrollIntoView?.({ block: "start" });
    } else if (wasAdding.current) addButton.current?.focus();
    wasAdding.current = adding;
  }, [adding]);
  useEffect(() => {
    if (focusAfterRemove.current === null) return;
    const tokens = tokenContainer.current?.querySelectorAll<HTMLButtonElement>("button");
    const next = tokens?.[focusAfterRemove.current] ?? addButton.current;
    focusAfterRemove.current = null;
    next?.focus();
  });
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
  const offered = searchLaunchPresets(catalogQuery, game).filter(
    (preset) => !game.present(value, preset),
  );
  const remembered = rememberedLaunchOptions(value, game);
  const firstAvailablePresetId = game.options.find((preset) => !game.present(value, preset))?.id;
  const closeComposer = () =>
    setComposer({
      open: false,
      presetId: null,
      values: { refresh: "", width: "", height: "", displayIndex: "" },
    });
  const allowSmallResolution =
    groups?.some((group) => group.text.toLowerCase() === "-small") ?? false;
  const builtOption = selectedPreset
    ? buildLaunchPreset(selectedPreset, values, allowSmallResolution)
    : null;
  const updateValue = (key: keyof LaunchPresetValues, next: string) =>
    setComposer({ ...composer, values: { ...values, [key]: next } });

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
              ? "Add or cancel the option first."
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
      <PageColumns>
        <PageColumn>
          <PanelGroup
            title="Current options"
            action={
              <button
                type="button"
                ref={addButton}
                data-testid="launch-add-open"
                className="panel-link"
                disabled={locked || adding || groups === null || !firstAvailablePresetId}
                title={
                  groups === null
                    ? "Edit this command sequence in the launch string below."
                    : !firstAvailablePresetId
                      ? "All guided options are already added."
                      : undefined
                }
                onClick={() =>
                  setComposer({
                    open: true,
                    presetId: null,
                    values: { refresh: "", width: "", height: "", displayIndex: "" },
                  })
                }
                aria-expanded={adding}
              >
                Add option
              </button>
            }
          >
            {groups === null ? (
              <p className="panel-note">Edit this command sequence in the launch string below.</p>
            ) : groups.length === 0 ? (
              <p className="panel-note">No launch options.</p>
            ) : (
              <div ref={tokenContainer}>
                <PanelRows testId="launch-current">
                  {groups.map((group, index) => {
                    const label = game.options.find((preset) =>
                      game.present(group.text, preset),
                    )?.label;
                    return (
                      <PanelItem
                        key={`${group.start}:${group.text}`}
                        name={label ?? group.text}
                        note={label ? group.text : null}
                        end={
                          <button
                            type="button"
                            className="btn btn-quiet p-2"
                            aria-label={`Remove ${label ?? group.text}`}
                            title="Remove"
                            disabled={locked}
                            onClick={() => {
                              focusAfterRemove.current = index;
                              onChange(removeLaunchOption(value, group));
                            }}
                          >
                            <Trash size={16} />
                          </button>
                        }
                      />
                    );
                  })}
                </PanelRows>
              </div>
            )}
            {remembered.length > 0 ? (
              <p className="panel-note" data-testid="launch-remembered">
                {game.name} remembers {remembered.join(", ")} after removal. Change{" "}
                {remembered.length === 1 ? "it" : "them"} back in {game.name}.
              </p>
            ) : null}
          </PanelGroup>
          {adding ? (
            <form
              ref={catalog}
              className="scroll-mt-4"
              aria-label="Add option"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeComposer();
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !builtOption ||
                  !selectedPreset ||
                  game.present(value, selectedPreset) ||
                  game.conflict(value, selectedPreset)
                )
                  return;
                onChange(appendLaunchOption(value, builtOption));
                closeComposer();
              }}
            >
              <PanelGroup title="Add option">
                <PanelFind
                  term={catalogQuery}
                  placeholder="Search options"
                  onTerm={setCatalogQuery}
                />
                {offered.length === 0 ? (
                  <p className="panel-note">Nothing found for "{catalogQuery.trim()}".</p>
                ) : null}
                <div className="max-h-[max(220px,42vh)] overflow-y-auto pr-3">
                  <PanelRows testId="launch-catalog">
                    {offered.map((preset) => {
                      const conflict = game.conflict(value, preset);
                      const blocked = conflict ? `Remove ${conflict} first` : null;
                      const token = preset.kind === "resolution" ? "-w / -h" : preset.token;
                      return (
                        <PanelRow
                          key={preset.id}
                          name={preset.label}
                          note={`${token} · ${blocked ?? preset.detail}`}
                          on={presetId === preset.id}
                          blocked={blocked}
                          onPick={() => setComposer({ ...composer, presetId: preset.id })}
                        />
                      );
                    })}
                  </PanelRows>
                </div>
                {selectedPreset?.kind === "refresh" ? (
                  <PanelLine label="Refresh rate (Hz)">
                    <input
                      data-testid="launch-value-refresh"
                      value={values.refresh}
                      onChange={(event) => updateValue("refresh", event.target.value)}
                      inputMode="numeric"
                      className="panel-number tnum"
                      autoComplete="off"
                    />
                  </PanelLine>
                ) : null}
                {selectedPreset?.kind === "resolution" ? (
                  <>
                    {(["width", "height"] as const).map((key) => (
                      <PanelLine key={key} label={key === "width" ? "Width (px)" : "Height (px)"}>
                        <input
                          data-testid={`launch-value-${key}`}
                          value={values[key]}
                          onChange={(event) => updateValue(key, event.target.value)}
                          inputMode="numeric"
                          aria-describedby={valuesId}
                          className="panel-number tnum"
                          autoComplete="off"
                        />
                      </PanelLine>
                    ))}
                    <p id={valuesId} className="panel-note">
                      Prefer TF2&apos;s video settings; these flags can set an unsupported mode.{" "}
                      {allowSmallResolution
                        ? "With -small, heights from 360 px are available."
                        : "Add -small first for heights below 480 px."}
                    </p>
                  </>
                ) : null}
                {selectedPreset?.kind === "displayindex" ? (
                  <PanelLine label="Display index (0–16)">
                    <input
                      data-testid="launch-value-displayindex"
                      value={values.displayIndex ?? ""}
                      onChange={(event) => updateValue("displayIndex", event.target.value)}
                      inputMode="numeric"
                      className="panel-number tnum"
                      autoComplete="off"
                    />
                  </PanelLine>
                ) : null}
                {selectedPreset ? <p className="panel-note">{selectedPreset.detail}</p> : null}
                {selectedPreset && game.remembered[selectedPreset.id] ? (
                  <p className="panel-note" data-testid="launch-remembered-preset">
                    {game.remembered[selectedPreset.id]}
                  </p>
                ) : null}
                <div className="mt-3 flex gap-2">
                  <button
                    type="submit"
                    data-testid="launch-add-submit"
                    className="btn btn-primary"
                    disabled={
                      locked ||
                      !builtOption ||
                      !selectedPreset ||
                      game.present(value, selectedPreset) ||
                      game.conflict(value, selectedPreset) !== null
                    }
                  >
                    Add option
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={closeComposer}>
                    Cancel
                  </button>
                </div>
              </PanelGroup>
            </form>
          ) : null}
          <PanelGroup
            title="Launch string"
            action={
              <button
                type="button"
                data-testid="launch-copy"
                className="panel-link"
                onClick={() => void copy(value)}
              >
                <span aria-live="polite">{copyButtonLabel(feedback, "Copy launch options")}</span>
              </button>
            }
          >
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
              rows={3}
              spellCheck={false}
              className="panel-field resize-y leading-6"
            />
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
          </PanelGroup>
        </PageColumn>
        <PageColumn>
          <PanelGroup title="Steam">
            <p
              data-testid="launch-steam-status"
              aria-live="polite"
              className={retryFailed || steamState === "write-failed" ? "text-warn" : undefined}
            >
              {retrying
                ? "Checking whether Steam can be updated…"
                : retryFailed
                  ? "Could not confirm the Steam update. Try again, or paste the options into Steam yourself."
                  : launchSteamCopy(steamState, running, game)}
            </p>
            {steamDiffers ? (
              <PanelRows testId="launch-steam-compare">
                <PanelItem
                  name="This profile"
                  note={saved || "No launch options"}
                  end={checking ? null : writeSteam}
                />
                <PanelItem
                  name="Steam now"
                  note={steamSync?.steamOptions || "No launch options"}
                  end={adoptSteam}
                />
              </PanelRows>
            ) : null}
            {(steamDiffers && !checking) ||
            (!writeSteam && (steamDiffers || !adoptSteam)) ? null : (
              <div className="panel-actions mt-2">
                {writeSteam}
                {steamDiffers ? null : adoptSteam}
              </div>
            )}
          </PanelGroup>
          {steamState === "steam-open" ||
          steamState === "write-failed" ||
          steamState === "no-account" ? (
            <PanelGroup title="Apply through Steam">
              <ol
                className="panel-note mt-0 list-decimal space-y-1 pl-4"
                data-testid="launch-steps"
              >
                <li>Open {game.title} in your Steam Library.</li>
                <li>Open Properties, then General → Launch Options.</li>
                <li>Paste the launch string.</li>
              </ol>
            </PanelGroup>
          ) : null}
        </PageColumn>
      </PageColumns>
    </Page>
  );
}
