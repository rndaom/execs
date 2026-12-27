import { useEffect, useState } from "react";
import type { DeadlockPageHost } from "../../deadlock-scene/panel/host";
import type { DeadlockGameplayConfig } from "../../lib/bridge";
import {
  DAMAGE_TEXT_MODE_OPTIONS,
  DEADLOCK_ALT_CAST_MS_MAX,
  DEADLOCK_ALT_CAST_MS_MIN,
  DEADLOCK_SENSITIVITY_MAX,
  DEADLOCK_SENSITIVITY_MIN,
  DEADLOCK_SENSITIVITY_RATIO_MAX,
  DEADLOCK_SENSITIVITY_RATIO_MIN,
  effectiveGameplayValue,
  formatGameplayFloat,
  GAMEPLAY_NAMES,
  PAGE_KEYS,
  parseBoundedFloat,
  TELEMETRY_SHOW_OPTIONS,
} from "../../lib/deadlock-gameplay-ui";
import { Page, PageColumn, PageColumns } from "../../scene/panel/Page";
import {
  PanelGroup,
  PanelLine,
  PanelPick,
  PanelSetting,
  PanelSlide,
  PanelSwitch,
} from "../../scene/panel/Panel";

type KeysOf<Value> = {
  [Key in keyof DeadlockGameplayConfig]-?: NonNullable<DeadlockGameplayConfig[Key]> extends Value
    ? Key
    : never;
}[keyof DeadlockGameplayConfig];
type NumberKey = KeysOf<number>;
type SwitchKey = KeysOf<boolean>;

const picks = (options: readonly { value: number; label: string }[]) =>
  options.map(({ value, label }) => ({ id: value, label }));

/** How Deadlock is played: the mouse, the controls, the shop and what the game tells. */
export function DeadlockGameplayPage({
  host,
}: {
  host: Pick<DeadlockPageHost, "detail" | "gameplay" | "blocked">;
}) {
  const { detail, blocked } = host;
  const { draft, patch, replace } = host.gameplay;
  const status = detail.gameplayStatus;
  const disabled = blocked !== null;
  const own = PAGE_KEYS.filter((key) => draft[key] !== undefined);
  const missing =
    !status.userConvarsFound &&
    !status.remoteUserConvarsFound &&
    !status.heroSettingsFound &&
    !status.machineConvarsFound;

  const way = (key: keyof DeadlockGameplayConfig) => ({
    changed: draft[key] !== undefined,
    back: "Back to Deadlock's own",
    blocked,
    onBack: () => patch({ [key]: undefined }),
  });
  const toggle = (key: SwitchKey, note?: string) => (
    <PanelSetting {...way(key)}>
      <PanelSwitch
        label={GAMEPLAY_NAMES[key]}
        note={note}
        on={effectiveGameplayValue(draft, status.live, key)}
        disabled={disabled}
        onChange={(on) => patch({ [key]: on })}
      />
    </PanelSetting>
  );
  const pick = (key: NumberKey, options: readonly { value: number; label: string }[]) => (
    <PanelSetting {...way(key)}>
      <PanelPick
        title
        label={GAMEPLAY_NAMES[key]}
        options={picks(options)}
        value={effectiveGameplayValue(draft, status.live, key)}
        disabled={disabled}
        onPick={(value) => patch({ [key]: value })}
      />
    </PanelSetting>
  );
  const time = (key: NumberKey) => {
    const value = effectiveGameplayValue(draft, status.live, key);
    return (
      <PanelSetting {...way(key)}>
        <PanelSlide
          wide
          label={GAMEPLAY_NAMES[key]}
          value={value}
          min={DEADLOCK_ALT_CAST_MS_MIN}
          max={DEADLOCK_ALT_CAST_MS_MAX}
          step={10}
          shown={`${value} ms`}
          disabled={disabled}
          onChange={(next) => patch({ [key]: next })}
        />
      </PanelSetting>
    );
  };
  const exact = (key: NumberKey, min: number, max: number) => (
    <PanelSetting {...way(key)}>
      <ExactNumber
        key={detail.id}
        label={GAMEPLAY_NAMES[key]}
        value={effectiveGameplayValue(draft, status.live, key)}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(value) => patch({ [key]: value })}
      />
    </PanelSetting>
  );
  return (
    <Page
      title="Gameplay"
      testId="deadlock-gameplay"
      actions={
        own.length > 0 ? (
          <button
            type="button"
            className="panel-link"
            disabled={disabled}
            title={blocked ?? undefined}
            onClick={() => {
              const rest = { ...draft };
              for (const key of own) delete rest[key];
              replace(rest, "Gameplay changes");
            }}
          >
            All back to Deadlock's own
          </button>
        ) : null
      }
    >
      {missing ? (
        <p className="panel-note text-warn" role="status">
          Start Deadlock once, so that it makes its settings files.
        </p>
      ) : null}
      <PageColumns>
        <PageColumn>
          <PanelGroup title="Mouse">
            {exact("mouseSensitivity", DEADLOCK_SENSITIVITY_MIN, DEADLOCK_SENSITIVITY_MAX)}
            {exact(
              "mouseSensitivityYScale",
              DEADLOCK_SENSITIVITY_RATIO_MIN,
              DEADLOCK_SENSITIVITY_RATIO_MAX,
            )}
            {exact(
              "mouseZoomSensitivityRatio",
              DEADLOCK_SENSITIVITY_RATIO_MIN,
              DEADLOCK_SENSITIVITY_RATIO_MAX,
            )}
            {toggle("invertY")}
          </PanelGroup>
          <PanelGroup title="Movement">
            {toggle("crouchIsToggle")}
            {toggle("autoMantleForward")}
            {toggle("autoMantleBackward")}
            {toggle("autoMantleInAir")}
          </PanelGroup>
        </PageColumn>
        <PageColumn>
          <PanelGroup title="Weapons and abilities">
            {toggle("autoFire")}
            {toggle("cancelWithAbilityKey", "Press it again to stop a channeled ability.")}
          </PanelGroup>
          <PanelGroup title="Alternate cast">
            {time("altCastHoldMs")}
            {time("altCastDoubleTapMs")}
          </PanelGroup>
          <PanelGroup title="Shop">
            {toggle("quickbuyEnabled")}
            {toggle("quickbuyAutoBuy")}
            {toggle("autoQueueBuild")}
            {toggle("shopFocusSearch")}
          </PanelGroup>
          <PanelGroup title="Game">
            {toggle("muteUnfocused")}
            {toggle("streamingMode")}
            {toggle("consoleEnabled")}
          </PanelGroup>
        </PageColumn>
        <PageColumn>
          <PanelGroup title="On screen">
            {pick("damageTextMode", DAMAGE_TEXT_MODE_OPTIONS)}
            {toggle("showUnitDistance")}
            {toggle("speedometerEnabled")}
            {toggle("clampHudUltrawide")}
          </PanelGroup>
          <PanelGroup title="Performance and network">
            {pick("telemetryFpsShow", TELEMETRY_SHOW_OPTIONS)}
            {pick("telemetryPingShow", TELEMETRY_SHOW_OPTIONS)}
            {pick("telemetryNetShow", TELEMETRY_SHOW_OPTIONS)}
            {toggle("telemetryNetDetailed")}
          </PanelGroup>
        </PageColumn>
      </PageColumns>
    </Page>
  );
}

/** The typed text stays while it is edited; what was kept shows once the field is left. */
function ExactNumber({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => {
    if (disabled) setTyped(null);
  }, [disabled]);
  return (
    <PanelLine label={label}>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        className="panel-number tnum"
        value={typed ?? formatGameplayFloat(value)}
        disabled={disabled}
        aria-invalid={
          typed !== null && parseBoundedFloat(typed, min, max) === null ? true : undefined
        }
        onChange={(event) => {
          const text = event.target.value;
          setTyped(text);
          const number = parseBoundedFloat(text, min, max);
          if (number !== null && !text.trim().endsWith(".")) onChange(number);
        }}
        onBlur={() => setTyped(null)}
      />
    </PanelLine>
  );
}
