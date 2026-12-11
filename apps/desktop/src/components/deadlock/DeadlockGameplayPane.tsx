import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { DeadlockGameplayConfig, DeadlockProfileDetail } from "../../lib/bridge";
import {
  clearGameplayField,
  cloneDeadlockGameplayConfig,
  countManagedGameplayFields,
  DAMAGE_TEXT_MODE_OPTIONS,
  DEADLOCK_ALT_CAST_MS_MAX,
  DEADLOCK_ALT_CAST_MS_MIN,
  DEADLOCK_CAMERA_FOV_MAX,
  DEADLOCK_CAMERA_FOV_MIN,
  DEADLOCK_SENSITIVITY_MAX,
  DEADLOCK_SENSITIVITY_MIN,
  DEADLOCK_SENSITIVITY_RATIO_MAX,
  DEADLOCK_SENSITIVITY_RATIO_MIN,
  type DeadlockGameplayKey,
  deadlockGameplayConfigsEqual,
  effectiveGameplayValue,
  emptyDeadlockGameplayConfig,
  formatGameplayFloat,
  HERO_NAME_MODE_OPTIONS,
  parseBoundedFloat,
  setGameplayField,
  TELEMETRY_SHOW_OPTIONS,
} from "../../lib/deadlock-gameplay-ui";
import { Alert } from "../ui/Alert";
import { ApplyBar } from "../ui/ApplyBar";
import { PaneHeader } from "../ui/PaneHeader";
import { PaneSection } from "../ui/PaneSection";
import { Segmented } from "../ui/Segmented";
import { SliderRow } from "../ui/SliderRow";
import { Switch } from "../ui/Switch";

function GameplaySettingRow({
  id,
  label,
  description,
  overridden,
  onReset,
  disabled,
  control,
}: {
  id: string;
  label: string;
  description?: string;
  overridden: boolean;
  onReset: () => void;
  disabled?: boolean;
  control: ReactNode;
}) {
  return (
    <div className="perf-row">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span id={id} className="t-row">
              {label}
            </span>
            {overridden ? (
              <span
                className="inline-block h-1.5 w-1.5 rounded-full bg-brand"
                title="Managed by this profile"
                aria-hidden="true"
              />
            ) : null}
          </div>
          {description ? <p className="t-meta mt-0.5">{description}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {overridden ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onReset}
              className="btn btn-quiet px-2 py-1 text-[12px]"
              title={`Keep Deadlock's own value for ${label}`}
              aria-label={`Reset ${label}`}
            >
              <ArrowCounterClockwise size={13} aria-hidden="true" />
            </button>
          ) : null}
          {control}
        </div>
      </div>
    </div>
  );
}

function SensitivityField({
  id,
  testId,
  label,
  value,
  min,
  max,
  overridden,
  resetKey,
  disabled,
  onChange,
  onReset,
}: {
  id: string;
  testId: string;
  label: string;
  value: number;
  min: number;
  max: number;
  overridden: boolean;
  resetKey: string;
  disabled?: boolean;
  onChange: (next: number) => void;
  onReset: () => void;
}) {
  const formatted = formatGameplayFloat(value);
  const [text, setText] = useState(formatted);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    void resetKey;
    if (!focused) {
      setText(formatGameplayFloat(value));
    }
  }, [value, resetKey, focused]);

  return (
    <div className="min-w-0">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <label htmlFor={id} className="t-row flex items-center gap-2">
          {label}
          {overridden ? (
            <span
              className="inline-block h-1.5 w-1.5 rounded-full bg-brand"
              title="Managed by this profile"
              aria-hidden="true"
            />
          ) : null}
        </label>
        {overridden ? (
          <button
            type="button"
            disabled={disabled}
            onClick={onReset}
            className="btn btn-quiet px-1.5 py-0.5 text-[12px]"
            title={`Keep Deadlock's own value for ${label}`}
            aria-label={`Reset ${label}`}
          >
            <ArrowCounterClockwise size={13} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <input
        id={id}
        data-testid={testId}
        type="text"
        inputMode="decimal"
        disabled={disabled}
        value={text}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          const parsed = parseBoundedFloat(text, min, max);
          if (parsed !== null) {
            onChange(parsed);
            setText(formatGameplayFloat(parsed));
          } else {
            setText(formatGameplayFloat(value));
          }
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const parsed = parseBoundedFloat(raw, min, max);
          if (parsed !== null && !raw.trim().endsWith(".")) {
            onChange(parsed);
          }
        }}
        className="field field-mono mt-1.5 w-full"
      />
    </div>
  );
}

export function DeadlockGameplayPane({
  detail,
  active,
  running,
  busy,
  onSaveGameplay,
  onDirtyChange,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  onSaveGameplay: (config: DeadlockGameplayConfig) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const saved = detail.gameplay;
  const live = detail.gameplayStatus.live;
  const [draft, setDraft] = useState<DeadlockGameplayConfig>(() =>
    cloneDeadlockGameplayConfig(saved),
  );
  const [saving, setSaving] = useState(false);

  const savedKey = useMemo(() => JSON.stringify(saved), [saved]);
  useEffect(() => {
    void detail.id;
    void savedKey;
    setDraft(cloneDeadlockGameplayConfig(saved));
  }, [detail.id, savedKey, saved]);

  const dirty = useMemo(() => !deadlockGameplayConfigsEqual(draft, saved), [draft, saved]);
  const managedCount = useMemo(() => countManagedGameplayFields(draft), [draft]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  const locked = running || busy || saving;
  const noFilesFound =
    !detail.gameplayStatus.userConvarsFound &&
    !detail.gameplayStatus.remoteUserConvarsFound &&
    !detail.gameplayStatus.heroSettingsFound &&
    !detail.gameplayStatus.machineConvarsFound;

  function setField<K extends DeadlockGameplayKey>(
    key: K,
    value: Required<DeadlockGameplayConfig>[K],
  ) {
    setDraft((curr) => setGameplayField(curr, key, value));
  }

  function resetField<K extends DeadlockGameplayKey>(key: K) {
    setDraft((curr) => clearGameplayField(curr, key));
  }

  function val<K extends DeadlockGameplayKey>(key: K): Required<DeadlockGameplayConfig>[K] {
    return effectiveGameplayValue(draft, live, key);
  }

  function isOverridden(key: DeadlockGameplayKey): boolean {
    return draft[key] !== undefined;
  }

  async function handleSave() {
    setSaving(true);
    try {
      await onSaveGameplay(cloneDeadlockGameplayConfig(draft));
    } finally {
      setSaving(false);
    }
  }

  function handleDiscard() {
    setDraft(cloneDeadlockGameplayConfig(saved));
  }

  const cameraFov = val("cameraFov");
  const altCastHoldMs = val("altCastHoldMs");
  const altCastDoubleTapMs = val("altCastDoubleTapMs");

  return (
    <section
      data-testid="deadlock-gameplay-pane"
      aria-hidden={!active}
      className="min-w-0 text-left"
    >
      <PaneHeader
        title="Gameplay"
        actions={
          managedCount > 0 ? (
            <button
              type="button"
              data-testid="deadlock-gameplay-reset-all"
              disabled={locked}
              onClick={() => setDraft(emptyDeadlockGameplayConfig())}
              className="btn btn-ghost"
            >
              Reset all ({managedCount})
            </button>
          ) : undefined
        }
      />

      {noFilesFound ? (
        <div className="mb-4">
          <Alert tone="warn">
            Launch Deadlock once so Steam creates its settings files before profile overrides can
            write there.
          </Alert>
        </div>
      ) : null}

      <PaneSection id="deadlock-gameplay-mouse" title="Mouse & aim" as="fieldset" first>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          <SensitivityField
            id="dl-gp-sens"
            testId="deadlock-gameplay-sensitivity"
            label="Mouse sensitivity"
            value={val("mouseSensitivity")}
            min={DEADLOCK_SENSITIVITY_MIN}
            max={DEADLOCK_SENSITIVITY_MAX}
            overridden={isOverridden("mouseSensitivity")}
            resetKey={`${detail.id}:${savedKey}`}
            disabled={locked}
            onChange={(v) => setField("mouseSensitivity", v)}
            onReset={() => resetField("mouseSensitivity")}
          />
          <SensitivityField
            id="dl-gp-sens-y"
            testId="deadlock-gameplay-sensitivity-y"
            label="Y-axis scaling"
            value={val("mouseSensitivityYScale")}
            min={DEADLOCK_SENSITIVITY_RATIO_MIN}
            max={DEADLOCK_SENSITIVITY_RATIO_MAX}
            overridden={isOverridden("mouseSensitivityYScale")}
            resetKey={`${detail.id}:${savedKey}`}
            disabled={locked}
            onChange={(v) => setField("mouseSensitivityYScale", v)}
            onReset={() => resetField("mouseSensitivityYScale")}
          />
          <SensitivityField
            id="dl-gp-sens-zoom"
            testId="deadlock-gameplay-sensitivity-zoom"
            label="Zoom sensitivity ratio"
            value={val("mouseZoomSensitivityRatio")}
            min={DEADLOCK_SENSITIVITY_RATIO_MIN}
            max={DEADLOCK_SENSITIVITY_RATIO_MAX}
            overridden={isOverridden("mouseZoomSensitivityRatio")}
            resetKey={`${detail.id}:${savedKey}`}
            disabled={locked}
            onChange={(v) => setField("mouseZoomSensitivityRatio", v)}
            onReset={() => resetField("mouseZoomSensitivityRatio")}
          />
        </div>
        <div className="mt-2">
          <GameplaySettingRow
            id="dl-gp-invert-y"
            label="Invert Y-axis"
            overridden={isOverridden("invertY")}
            onReset={() => resetField("invertY")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-invert-y"
                label="Invert Y-axis"
                checked={val("invertY")}
                disabled={locked}
                onChange={(next) => setField("invertY", next)}
              />
            }
          />
        </div>
      </PaneSection>

      <PaneSection id="deadlock-gameplay-camera" title="Camera & comfort" as="fieldset">
        <div className="mt-3 grid gap-3">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <SliderRow
                id="dl-gp-fov"
                testId="deadlock-gameplay-fov"
                label="Camera FOV"
                value={cameraFov}
                min={DEADLOCK_CAMERA_FOV_MIN}
                max={DEADLOCK_CAMERA_FOV_MAX}
                suffix="°"
                disabled={locked}
                onChange={(next) => setField("cameraFov", next)}
              />
            </div>
            {isOverridden("cameraFov") ? (
              <button
                type="button"
                disabled={locked}
                onClick={() => resetField("cameraFov")}
                className="btn btn-quiet mt-0.5 px-2 py-1 text-[12px]"
                title="Keep Deadlock's own value for Camera FOV"
                aria-label="Reset Camera FOV"
              >
                <ArrowCounterClockwise size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {([90, 100, 110] as const).map((fov) => (
              <button
                key={fov}
                type="button"
                data-testid={`deadlock-gameplay-fov-${fov}`}
                disabled={locked}
                onClick={() => setField("cameraFov", fov)}
                className={`btn ${cameraFov === fov ? "btn-primary" : "btn-ghost"}`}
              >
                {fov === 90 ? "90° Stock" : `${fov}°`}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-2">
          <GameplaySettingRow
            id="dl-gp-shake"
            label="Reduce camera shake"
            overridden={isOverridden("reduceCameraShake")}
            onReset={() => resetField("reduceCameraShake")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-reduce-shake"
                label="Reduce camera shake"
                checked={val("reduceCameraShake")}
                disabled={locked}
                onChange={(next) => setField("reduceCameraShake", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-flashing"
            label="Reduce flashing effects"
            overridden={isOverridden("lightSensitivityMode")}
            onReset={() => resetField("lightSensitivityMode")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-light-sensitivity"
                label="Reduce flashing effects"
                checked={val("lightSensitivityMode")}
                disabled={locked}
                onChange={(next) => setField("lightSensitivityMode", next)}
              />
            }
          />
        </div>
      </PaneSection>

      <PaneSection id="deadlock-gameplay-controls" title="Controls & movement" as="fieldset">
        <div className="mt-1">
          <GameplaySettingRow
            id="dl-gp-toggle-zoom"
            label="Toggle zoom (ADS)"
            overridden={isOverridden("zoomIsToggle")}
            onReset={() => resetField("zoomIsToggle")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-zoom-toggle"
                label="Toggle zoom (ADS)"
                checked={val("zoomIsToggle")}
                disabled={locked}
                onChange={(next) => setField("zoomIsToggle", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-toggle-crouch"
            label="Toggle crouch"
            overridden={isOverridden("crouchIsToggle")}
            onReset={() => resetField("crouchIsToggle")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-crouch-toggle"
                label="Toggle crouch"
                checked={val("crouchIsToggle")}
                disabled={locked}
                onChange={(next) => setField("crouchIsToggle", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-cancel-ability"
            label="Cancel with ability key"
            description="Press the same ability key again to cancel channeled abilities."
            overridden={isOverridden("cancelWithAbilityKey")}
            onReset={() => resetField("cancelWithAbilityKey")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-cancel-ability"
                label="Cancel with ability key"
                checked={val("cancelWithAbilityKey")}
                disabled={locked}
                onChange={(next) => setField("cancelWithAbilityKey", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-autofire"
            label="Auto-fire"
            overridden={isOverridden("autoFire")}
            onReset={() => resetField("autoFire")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-auto-fire"
                label="Auto-fire"
                checked={val("autoFire")}
                disabled={locked}
                onChange={(next) => setField("autoFire", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-mantle-fwd"
            label="Auto-mantle forward"
            overridden={isOverridden("autoMantleForward")}
            onReset={() => resetField("autoMantleForward")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-mantle-forward"
                label="Auto-mantle forward"
                checked={val("autoMantleForward")}
                disabled={locked}
                onChange={(next) => setField("autoMantleForward", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-mantle-back"
            label="Auto-mantle backward"
            overridden={isOverridden("autoMantleBackward")}
            onReset={() => resetField("autoMantleBackward")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-mantle-backward"
                label="Auto-mantle backward"
                checked={val("autoMantleBackward")}
                disabled={locked}
                onChange={(next) => setField("autoMantleBackward", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-mantle-air"
            label="Auto-mantle in air"
            overridden={isOverridden("autoMantleInAir")}
            onReset={() => resetField("autoMantleInAir")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-mantle-air"
                label="Auto-mantle in air"
                checked={val("autoMantleInAir")}
                disabled={locked}
                onChange={(next) => setField("autoMantleInAir", next)}
              />
            }
          />
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <SliderRow
                id="dl-gp-altcast-hold"
                testId="deadlock-gameplay-altcast-hold"
                label="Alt-cast hold time"
                value={altCastHoldMs}
                min={DEADLOCK_ALT_CAST_MS_MIN}
                max={DEADLOCK_ALT_CAST_MS_MAX}
                step={10}
                suffix=" ms"
                disabled={locked}
                onChange={(next) => setField("altCastHoldMs", next)}
              />
            </div>
            {isOverridden("altCastHoldMs") ? (
              <button
                type="button"
                disabled={locked}
                onClick={() => resetField("altCastHoldMs")}
                className="btn btn-quiet mt-0.5 px-2 py-1 text-[12px]"
                aria-label="Reset Alt-cast hold time"
              >
                <ArrowCounterClockwise size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <SliderRow
                id="dl-gp-altcast-dt"
                testId="deadlock-gameplay-altcast-doubletap"
                label="Alt-cast double-tap window"
                value={altCastDoubleTapMs}
                min={DEADLOCK_ALT_CAST_MS_MIN}
                max={DEADLOCK_ALT_CAST_MS_MAX}
                step={10}
                suffix=" ms"
                disabled={locked}
                onChange={(next) => setField("altCastDoubleTapMs", next)}
              />
            </div>
            {isOverridden("altCastDoubleTapMs") ? (
              <button
                type="button"
                disabled={locked}
                onClick={() => resetField("altCastDoubleTapMs")}
                className="btn btn-quiet mt-0.5 px-2 py-1 text-[12px]"
                aria-label="Reset Alt-cast double-tap window"
              >
                <ArrowCounterClockwise size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      </PaneSection>

      <PaneSection id="deadlock-gameplay-combat" title="Combat, HUD & shop" as="fieldset">
        <div className="mt-1">
          <GameplaySettingRow
            id="dl-gp-damage-text"
            label="Damage numbers"
            overridden={isOverridden("damageTextMode")}
            onReset={() => resetField("damageTextMode")}
            disabled={locked}
            control={
              <Segmented
                label="Damage numbers"
                size="sm"
                testIdPrefix="deadlock-gameplay-damage-text"
                value={String(val("damageTextMode"))}
                disabled={locked}
                options={DAMAGE_TEXT_MODE_OPTIONS.map((o) => ({
                  id: String(o.value),
                  label: o.label,
                }))}
                onChange={(next) => setField("damageTextMode", Number(next))}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-hero-names"
            label="Name above health bars"
            overridden={isOverridden("heroNameMode")}
            onReset={() => resetField("heroNameMode")}
            disabled={locked}
            control={
              <Segmented
                label="Name above health bars"
                size="sm"
                testIdPrefix="deadlock-gameplay-hero-names"
                value={String(val("heroNameMode"))}
                disabled={locked}
                options={HERO_NAME_MODE_OPTIONS.map((o) => ({
                  id: String(o.value),
                  label: o.label,
                }))}
                onChange={(next) => setField("heroNameMode", Number(next))}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-hp-values"
            label="Show health numbers"
            overridden={isOverridden("showHealthValue")}
            onReset={() => resetField("showHealthValue")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-show-hp"
                label="Show health numbers"
                checked={val("showHealthValue")}
                disabled={locked}
                onChange={(next) => setField("showHealthValue", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-ally-hp"
            label="Show ally health numbers"
            overridden={isOverridden("showAllyHealthValue")}
            onReset={() => resetField("showAllyHealthValue")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-ally-hp"
                label="Show ally health numbers"
                checked={val("showAllyHealthValue")}
                disabled={locked}
                onChange={(next) => setField("showAllyHealthValue", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-unit-dist"
            label="Show distance on unit indicators"
            overridden={isOverridden("showUnitDistance")}
            onReset={() => resetField("showUnitDistance")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-unit-distance"
                label="Show distance on unit indicators"
                checked={val("showUnitDistance")}
                disabled={locked}
                onChange={(next) => setField("showUnitDistance", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-speedometer"
            label="Speedometer HUD"
            overridden={isOverridden("speedometerEnabled")}
            onReset={() => resetField("speedometerEnabled")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-speedometer"
                label="Speedometer HUD"
                checked={val("speedometerEnabled")}
                disabled={locked}
                onChange={(next) => setField("speedometerEnabled", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-quickbuy"
            label="Quickbuy"
            overridden={isOverridden("quickbuyEnabled")}
            onReset={() => resetField("quickbuyEnabled")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-quickbuy"
                label="Quickbuy"
                checked={val("quickbuyEnabled")}
                disabled={locked}
                onChange={(next) => setField("quickbuyEnabled", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-autobuy"
            label="Auto-buy queued items at shop"
            overridden={isOverridden("quickbuyAutoBuy")}
            onReset={() => resetField("quickbuyAutoBuy")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-autobuy"
                label="Auto-buy queued items at shop"
                checked={val("quickbuyAutoBuy")}
                disabled={locked}
                onChange={(next) => setField("quickbuyAutoBuy", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-autoqueue"
            label="Auto-queue build items"
            overridden={isOverridden("autoQueueBuild")}
            onReset={() => resetField("autoQueueBuild")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-autoqueue"
                label="Auto-queue build items"
                checked={val("autoQueueBuild")}
                disabled={locked}
                onChange={(next) => setField("autoQueueBuild", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-shop-search"
            label="Focus search on shop open"
            overridden={isOverridden("shopFocusSearch")}
            onReset={() => resetField("shopFocusSearch")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-shop-search"
                label="Focus search on shop open"
                checked={val("shopFocusSearch")}
                disabled={locked}
                onChange={(next) => setField("shopFocusSearch", next)}
              />
            }
          />
        </div>
      </PaneSection>

      <PaneSection id="deadlock-gameplay-telemetry" title="Telemetry & interface" as="fieldset">
        <div className="mt-1">
          <GameplaySettingRow
            id="dl-gp-tel-fps"
            label="Show FPS & frame time"
            overridden={isOverridden("telemetryFpsShow")}
            onReset={() => resetField("telemetryFpsShow")}
            disabled={locked}
            control={
              <Segmented
                label="Show FPS and frame time"
                size="sm"
                testIdPrefix="deadlock-gameplay-telemetry-fps"
                value={String(val("telemetryFpsShow"))}
                disabled={locked}
                options={TELEMETRY_SHOW_OPTIONS.map((o) => ({
                  id: String(o.value),
                  label: o.label,
                }))}
                onChange={(next) => setField("telemetryFpsShow", Number(next))}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-tel-ping"
            label="Show ping"
            overridden={isOverridden("telemetryPingShow")}
            onReset={() => resetField("telemetryPingShow")}
            disabled={locked}
            control={
              <Segmented
                label="Show ping"
                size="sm"
                testIdPrefix="deadlock-gameplay-telemetry-ping"
                value={String(val("telemetryPingShow"))}
                disabled={locked}
                options={TELEMETRY_SHOW_OPTIONS.map((o) => ({
                  id: String(o.value),
                  label: o.label,
                }))}
                onChange={(next) => setField("telemetryPingShow", Number(next))}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-tel-net"
            label="Show network issues"
            overridden={isOverridden("telemetryNetShow")}
            onReset={() => resetField("telemetryNetShow")}
            disabled={locked}
            control={
              <Segmented
                label="Show network issues"
                size="sm"
                testIdPrefix="deadlock-gameplay-telemetry-net"
                value={String(val("telemetryNetShow"))}
                disabled={locked}
                options={TELEMETRY_SHOW_OPTIONS.map((o) => ({
                  id: String(o.value),
                  label: o.label,
                }))}
                onChange={(next) => setField("telemetryNetShow", Number(next))}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-tel-detailed"
            label="Detailed network telemetry"
            description="Show packet loss and jitter on a second line."
            overridden={isOverridden("telemetryNetDetailed")}
            onReset={() => resetField("telemetryNetDetailed")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-telemetry-detailed"
                label="Detailed network telemetry"
                checked={val("telemetryNetDetailed")}
                disabled={locked}
                onChange={(next) => setField("telemetryNetDetailed", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-21x9"
            label="Clamp HUD on ultrawide (21:9)"
            overridden={isOverridden("clampHudUltrawide")}
            onReset={() => resetField("clampHudUltrawide")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-clamp-hud"
                label="Clamp HUD on ultrawide"
                checked={val("clampHudUltrawide")}
                disabled={locked}
                onChange={(next) => setField("clampHudUltrawide", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-streamer"
            label="Streamer mode"
            overridden={isOverridden("streamingMode")}
            onReset={() => resetField("streamingMode")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-streamer"
                label="Streamer mode"
                checked={val("streamingMode")}
                disabled={locked}
                onChange={(next) => setField("streamingMode", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-mute-unfocused"
            label="Mute audio when unfocused"
            overridden={isOverridden("muteUnfocused")}
            onReset={() => resetField("muteUnfocused")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-mute-unfocused"
                label="Mute audio when unfocused"
                checked={val("muteUnfocused")}
                disabled={locked}
                onChange={(next) => setField("muteUnfocused", next)}
              />
            }
          />
          <GameplaySettingRow
            id="dl-gp-console"
            label="Enable developer console"
            overridden={isOverridden("consoleEnabled")}
            onReset={() => resetField("consoleEnabled")}
            disabled={locked}
            control={
              <Switch
                testId="deadlock-gameplay-console"
                label="Enable developer console"
                checked={val("consoleEnabled")}
                disabled={locked}
                onChange={(next) => setField("consoleEnabled", next)}
              />
            }
          />
        </div>
      </PaneSection>

      {dirty ? (
        <ApplyBar
          status={
            managedCount === 0
              ? "Restore Deadlock's own gameplay values"
              : `${managedCount} gameplay ${managedCount === 1 ? "setting" : "settings"} managed by this profile`
          }
          actionLabel={saving ? "Saving…" : "Apply"}
          lockedLabel="Close Deadlock to apply"
          running={running}
          locked={locked}
          dirty={dirty}
          testId="deadlock-gameplay-apply"
          extra={
            <button
              type="button"
              data-testid="deadlock-gameplay-discard"
              disabled={busy || saving}
              onClick={handleDiscard}
              className="btn btn-ghost"
            >
              Discard
            </button>
          }
          onApply={handleSave}
        />
      ) : null}
    </section>
  );
}
