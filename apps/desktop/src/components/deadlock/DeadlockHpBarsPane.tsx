import { ArrowCounterClockwise, ArrowUp, Package } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Api } from "../../lib/api";
import type {
  DeadlockCrosshairConfig,
  DeadlockHpBarConfig,
  DeadlockProfileDetail,
  GameBananaSection,
} from "../../lib/bridge";
import {
  cloneDeadlockCrosshairConfig,
  deadlockCrosshairConfigsEqual,
  deadlockCrosshairSummary,
  stockDeadlockCrosshairConfig,
} from "../../lib/deadlock-crosshair-ui";
import {
  classifyHpBarsOverlap,
  cloneHpBarConfig,
  DEADLOCK_HPBAR_MAX_HEIGHT_PCT,
  DEADLOCK_HPBAR_MAX_WIDTH_PCT,
  DEADLOCK_HPBAR_MIN_HEIGHT_PCT,
  DEADLOCK_HPBAR_MIN_WIDTH_PCT,
  DEADLOCK_HPBAR_PRESETS,
  type DeadlockHpBarTab,
  deadlockHpBarsSummary,
  EXECS_DEADLOCK_HPBARS_MOD_ID,
  HPBAR_COLOR_PALETTES,
  HPBAR_CRITICAL_PULSE_OPTIONS,
  HPBAR_NAME_MODE_OPTIONS,
  HPBAR_SHAPE_OPTIONS,
  HPBAR_TICK_AMOUNT_OPTIONS,
  HPBAR_TICK_STYLE_OPTIONS,
  HPBAR_TRAIL_SPEED_OPTIONS,
  HPBAR_VALUE_MODE_OPTIONS,
  hpBarApplyStatus,
  hpBarConfigsEqual,
  matchingHpBarPresetId,
  moveModAbove,
  normalizeHexInput,
  stockHpBarConfig,
} from "../../lib/deadlock-hpbars-ui";
import {
  DEADLOCK_HUD_CATEGORY_ID,
  type DeadlockHudTask,
  deadlockInstalledFileIds,
  deadlockModAsBrowseRecord,
} from "../../lib/deadlock-ui";
import type { ModInstallResult } from "../../lib/mods-ui";
import { GameBananaBrowser } from "../GameBananaBrowser";
import { Alert } from "../ui/Alert";
import { ApplyBar } from "../ui/ApplyBar";
import { ChoiceChips } from "../ui/ChoiceChips";
import { ClassTabs } from "../ui/ClassTabs";
import { OptionTile } from "../ui/OptionTile";
import { PaneHeader } from "../ui/PaneHeader";
import { PaneSection } from "../ui/PaneSection";
import { Segmented } from "../ui/Segmented";
import { SliderRow } from "../ui/SliderRow";
import { Switch } from "../ui/Switch";
import { DeadlockCrosshairBuilder } from "./DeadlockCrosshairBuilder";
import {
  type CombatDemoKind,
  type CombatDemoSignal,
  HpBarCombatStage,
  HpBarVisual,
} from "./HpBarCombatStage";

type ColorFieldKey =
  | "borderColor"
  | "enemyColor"
  | "allyColor"
  | "neutralColor"
  | "shieldColor"
  | "damageDeltaColor"
  | "healingColor"
  | "missingBgColor";

function ColorSettingRow({
  id,
  label,
  description,
  value,
  swatches,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description?: string;
  value: string;
  swatches: readonly string[];
  disabled: boolean;
  onChange: (hex: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => {
    setText(value);
  }, [value]);

  function commitHex(raw: string) {
    const normalized = normalizeHexInput(raw);
    if (normalized) {
      setText(normalized);
      if (normalized !== value) onChange(normalized);
    } else {
      setText(value);
    }
  }

  return (
    <div className="hpbar-inspector-row">
      <div className="min-w-0">
        <label htmlFor={`${id}-hex`} className="t-row">
          {label}
        </label>
        {description ? <p className="t-meta mt-0.5">{description}</p> : null}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <fieldset
          className="m-0 flex items-center gap-1.5 border-0 p-0"
          aria-label={`${label} quick swatches`}
        >
          {swatches.map((hex) => {
            const active = hex.toUpperCase() === value.toUpperCase();
            return (
              <button
                key={hex}
                type="button"
                disabled={disabled}
                title={hex}
                aria-label={`Set ${label} to ${hex}`}
                aria-pressed={active}
                onClick={() => onChange(hex)}
                className={`hpbar-swatch ${active ? "hpbar-swatch-active" : ""}`}
                style={{ backgroundColor: hex }}
              />
            );
          })}
        </fieldset>

        <div className="flex items-center gap-2">
          <label className="hpbar-color-picker" title={`Pick custom ${label.toLowerCase()}`}>
            <span className="sr-only">{label} color picker</span>
            <input
              type="color"
              disabled={disabled}
              value={value.toLowerCase()}
              onChange={(e) => {
                const next = normalizeHexInput(e.target.value);
                if (next) onChange(next);
              }}
              className="hpbar-color-native"
            />
          </label>

          <input
            id={`${id}-hex`}
            data-testid={id}
            type="text"
            inputMode="text"
            maxLength={7}
            disabled={disabled}
            value={text}
            onChange={(e) => {
              const raw = e.target.value;
              setText(raw);
              const normalized = normalizeHexInput(raw);
              if (normalized && normalized !== value) {
                onChange(normalized);
              }
            }}
            onBlur={() => commitHex(text)}
            className="input tnum w-24 font-mono text-[12.5px]"
          />
        </div>
      </div>
    </div>
  );
}

const NOOP_INSTALL = async (): Promise<ModInstallResult> => false;
const NOOP_SAVE_CROSSHAIR = async (): Promise<void> => {};

/**
 * Deadlock HUD pane:
 * - HP Bars: pairs an interactive 3D Hideout preview with a compact tabbed
 *   inspector and compiles directly into a profile-managed `execs HP Bars` VPK.
 * - Crosshair: live reticle builder that patches `citadel_hero_settings.lst`
 *   and `machine_convars.vcfg` (`citadel_crosshair_hit_marker_duration`).
 * - HUD mods: browse and install Deadlock HUD mods from GameBanana's HUD
 *   category (`31713`) and its subcategories as `.vpk` addons.
 */
export function DeadlockHpBarsPane({
  api,
  detail,
  active,
  running,
  busy,
  initialTask = "hpbars",
  onSaveHpBars,
  onSaveCrosshair = NOOP_SAVE_CROSSHAIR,
  onInstallGameBanana = NOOP_INSTALL,
  onInstallGameBananaMany,
  onReorderMods,
  onOpenInstalledMods,
  onDirtyChange,
}: {
  api?: Api;
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  initialTask?: DeadlockHudTask;
  onSaveHpBars: (config: DeadlockHpBarConfig) => Promise<void>;
  onSaveCrosshair?: (config: DeadlockCrosshairConfig) => Promise<void>;
  onInstallGameBanana?: (
    id: number,
    fileId: number,
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onInstallGameBananaMany?: (
    id: number,
    fileIds: number[],
    section: GameBananaSection,
  ) => Promise<ModInstallResult>;
  onReorderMods?: (modIds: string[]) => Promise<void>;
  onOpenInstalledMods?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [hudTask, setHudTask] = useState<DeadlockHudTask>(initialTask);
  const [view, setView] = useState<DeadlockHpBarTab>("style");
  const [draft, setDraft] = useState<DeadlockHpBarConfig>(() => cloneHpBarConfig(detail.hpBars));
  const [crosshairDraft, setCrosshairDraft] = useState<DeadlockCrosshairConfig>(() =>
    cloneDeadlockCrosshairConfig(detail.crosshair),
  );
  const [demoSignal, setDemoSignal] = useState<CombatDemoSignal | null>(null);
  const demoSeqRef = useRef(0);

  useEffect(() => {
    setHudTask(initialTask);
  }, [initialTask]);

  const profileId = detail.id;
  const savedJson = useMemo(() => JSON.stringify(detail.hpBars), [detail.hpBars]);
  const savedCrosshairJson = useMemo(() => JSON.stringify(detail.crosshair), [detail.crosshair]);

  useEffect(() => {
    void profileId;
    setDraft(cloneHpBarConfig(JSON.parse(savedJson) as DeadlockHpBarConfig));
  }, [profileId, savedJson]);

  useEffect(() => {
    void profileId;
    setCrosshairDraft(
      cloneDeadlockCrosshairConfig(JSON.parse(savedCrosshairJson) as DeadlockCrosshairConfig),
    );
  }, [profileId, savedCrosshairJson]);

  const dirty = useMemo(() => !hpBarConfigsEqual(draft, detail.hpBars), [draft, detail.hpBars]);
  const crosshairDirty = useMemo(
    () => !deadlockCrosshairConfigsEqual(crosshairDraft, detail.crosshair),
    [crosshairDraft, detail.crosshair],
  );
  const anyDirty = dirty || crosshairDirty;

  useEffect(() => {
    onDirtyChange?.(anyDirty);
  }, [anyDirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (!active || hudTask !== "hpbars") {
      setDemoSignal(null);
    }
  }, [active, hudTask]);

  const locked = running || busy;
  const hpBarsMod = detail.mods.find((m) => m.id === EXECS_DEADLOCK_HPBARS_MOD_ID) ?? null;
  const outdated =
    detail.hpBars.enabled && Boolean(hpBarsMod?.clientMismatch || hpBarsMod?.packOutdated);
  const matchedPresetId = matchingHpBarPresetId(draft);
  const summary =
    hudTask === "crosshair"
      ? deadlockCrosshairSummary(crosshairDraft)
      : deadlockHpBarsSummary(draft, hpBarsMod?.pakName);
  const installed = useMemo(() => detail.mods.map(deadlockModAsBrowseRecord), [detail.mods]);
  const installedFileIds = useMemo(() => deadlockInstalledFileIds(detail.mods), [detail.mods]);

  const overlapState = useMemo(() => classifyHpBarsOverlap(detail.conflicts), [detail.conflicts]);

  function triggerDemo(kind: CombatDemoKind) {
    demoSeqRef.current += 1;
    setDemoSignal({ seq: demoSeqRef.current, kind });
  }

  function patchDraft(patch: Partial<DeadlockHpBarConfig>, demo?: CombatDemoKind) {
    setDraft((curr) => ({
      ...curr,
      enabled: true,
      ...patch,
    }));
    if (demo) triggerDemo(demo);
  }

  function setColor(key: ColorFieldKey, hex: string, demo?: CombatDemoKind) {
    patchDraft({ [key]: hex }, demo);
  }

  function applyPreset(presetId: (typeof DEADLOCK_HPBAR_PRESETS)[number]["id"]) {
    const preset = DEADLOCK_HPBAR_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setDraft(cloneHpBarConfig(preset.config));
    if (preset.config.enabled) {
      triggerDemo("hit");
    }
  }

  function handleResetStock() {
    setDraft(stockHpBarConfig());
  }

  function handleMoveAboveWinner(winnerId: string) {
    if (!onReorderMods) return;
    const nextIds = moveModAbove(
      detail.mods.map((m) => m.id),
      EXECS_DEADLOCK_HPBARS_MOD_ID,
      winnerId,
    );
    void onReorderMods(nextIds);
  }

  const hudTabs = useMemo(
    () => [
      { id: "hpbars" as const, label: "HP Bars" },
      { id: "crosshair" as const, label: "Crosshair" },
      { id: "mods" as const, label: "HUD mods" },
    ],
    [],
  );

  const sectionOptions = useMemo(
    () => [
      { id: "style" as const, label: "Style" },
      { id: "colors" as const, label: "Colors" },
      { id: "feedback" as const, label: "Ticks & feedback" },
    ],
    [],
  );

  const overridingNames =
    overlapState?.kind === "overriding"
      ? overlapState.loserNames.length === 1
        ? overlapState.loserNames[0]
        : `${overlapState.loserNames.slice(0, -1).join(", ")} and ${overlapState.loserNames[overlapState.loserNames.length - 1]}`
      : "";

  return (
    <div data-testid="deadlock-hud-pane" className="min-w-0 text-left">
      <PaneHeader
        compact
        title="HUD"
        lede={summary}
        actions={
          <>
            {hpBarsMod && onOpenInstalledMods ? (
              <button
                type="button"
                data-testid="deadlock-hud-open-mods"
                onClick={onOpenInstalledMods}
                className="btn btn-ghost"
              >
                <Package size={14} aria-hidden="true" />
                Show in Mods
              </button>
            ) : null}
            {hudTask === "hpbars" && draft.enabled ? (
              <button
                type="button"
                data-testid="deadlock-hpbars-reset-stock"
                disabled={locked}
                onClick={handleResetStock}
                className="btn btn-ghost"
              >
                <ArrowCounterClockwise size={14} aria-hidden="true" />
                Reset to stock
              </button>
            ) : null}
            {hudTask === "crosshair" && crosshairDraft.enabled ? (
              <button
                type="button"
                data-testid="deadlock-crosshair-reset-stock"
                disabled={locked}
                onClick={() => setCrosshairDraft(stockDeadlockCrosshairConfig())}
                className="btn btn-ghost"
              >
                <ArrowCounterClockwise size={14} aria-hidden="true" />
                Reset to stock
              </button>
            ) : null}
          </>
        }
      />

      <div className="pane-views">
        <ClassTabs
          tabs={hudTabs}
          selected={hudTask}
          onSelect={setHudTask}
          label="HUD views"
          idPrefix="deadlock-hud-tab"
          panelId="deadlock-hud-panel"
        />
      </div>

      <div
        id="deadlock-hud-panel"
        role="tabpanel"
        aria-labelledby={`deadlock-hud-tab-${hudTask}`}
        className="mt-4"
      >
        <div
          data-testid="deadlock-hpbars-pane"
          hidden={hudTask !== "hpbars"}
          className="hpbar-pane-shell"
        >
          {hpBarsMod && !hpBarsMod.enabled ? (
            <Alert tone="warn" className="mb-4" testId="deadlock-hpbars-disabled-warning">
              <span>
                execs HP Bars is disabled in Installed mods, so its styles and ConVars are inactive.{" "}
                {onOpenInstalledMods ? (
                  <button
                    type="button"
                    onClick={onOpenInstalledMods}
                    className="text-link inline align-baseline"
                  >
                    Open Mods
                  </button>
                ) : null}
              </span>
            </Alert>
          ) : null}

          {overlapState?.kind === "overriding" ? (
            <Alert tone="info" className="mb-4" testId="deadlock-hpbars-override-note">
              <span>
                Your custom HP bars override only {overridingNames}&apos;s overhead bars — the rest
                keeps working.{" "}
                {onOpenInstalledMods ? (
                  <button
                    type="button"
                    data-testid="deadlock-hpbars-open-mods"
                    onClick={onOpenInstalledMods}
                    className="text-link inline align-baseline"
                  >
                    Show in Mods
                  </button>
                ) : null}
              </span>
            </Alert>
          ) : null}

          {overlapState?.kind === "hidden" ? (
            <Alert tone="warn" className="mb-4" testId="deadlock-hpbars-conflict-warning">
              <span className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {overlapState.winnerName} (pak{String(overlapState.winnerSlot).padStart(2, "0")})
                  loads ahead of execs HP Bars and hides your custom bars.{" "}
                  {onOpenInstalledMods ? (
                    <button
                      type="button"
                      data-testid="deadlock-hpbars-open-mods"
                      onClick={onOpenInstalledMods}
                      className="text-link inline align-baseline"
                    >
                      Show in Mods
                    </button>
                  ) : null}
                </span>
                {onReorderMods ? (
                  <button
                    type="button"
                    data-testid="deadlock-hpbars-move-above"
                    disabled={locked}
                    onClick={() => handleMoveAboveWinner(overlapState.winnerId)}
                    className="btn btn-ghost"
                  >
                    <ArrowUp size={13} aria-hidden="true" />
                    Move above {overlapState.winnerName}
                  </button>
                ) : null}
              </span>
            </Alert>
          ) : null}

          <div className="hpbar-workbench">
            {/* Left column: sticky interactive 3D Hideout viewport */}
            <HpBarCombatStage
              api={api}
              config={draft}
              demoSignal={demoSignal}
              active={active && hudTask === "hpbars"}
            />

            {/* Right column: compact inspector panel */}
            <div className="hpbar-inspector">
              <div className="hpbar-inspector-tabs">
                <Segmented
                  label="HP bar builder sections"
                  value={view}
                  options={sectionOptions}
                  onChange={setView}
                />
              </div>

              {view === "style" ? (
                <div className="mt-5 space-y-6">
                  <PaneSection id="deadlock-hpbars-presets" title="Starter presets">
                    <div className="hpbar-preset-grid">
                      {DEADLOCK_HPBAR_PRESETS.map((preset) => (
                        <OptionTile
                          key={preset.id}
                          id={`deadlock-hpbar-preset-${preset.id}`}
                          name="deadlock-hpbar-preset"
                          value={preset.id}
                          testId={`deadlock-hpbar-preset-${preset.id}`}
                          title={preset.label}
                          description={preset.detail}
                          selected={matchedPresetId === preset.id}
                          disabled={locked}
                          onSelect={() => applyPreset(preset.id)}
                        >
                          <div className="hpbar-preset-swatch" aria-hidden="true">
                            <HpBarVisual
                              config={preset.config}
                              team="enemy"
                              hp={660}
                              trailHp={790}
                              maxHp={900}
                              shield={120}
                              compact
                            />
                          </div>
                        </OptionTile>
                      ))}
                    </div>
                  </PaneSection>

                  <PaneSection id="deadlock-hpbars-geometry" title="Shape & frame">
                    <div className="hpbar-inspector-row">
                      <span className="t-row block">Bar shape</span>
                      <p className="t-meta mt-0.5">
                        Flat and rounded use CSS; beveled and slanted compile vector masks.
                      </p>
                      <div className="mt-2">
                        <Segmented
                          label="Bar shape"
                          size="sm"
                          value={draft.shape}
                          options={HPBAR_SHAPE_OPTIONS.map((o) => ({
                            id: o.value,
                            label: o.label,
                          }))}
                          disabled={locked}
                          onChange={(shape) => patchDraft({ shape })}
                        />
                      </div>
                    </div>

                    <div className="hpbar-inspector-row">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <span className="t-row">Fill finish</span>
                        </div>
                        <Segmented
                          label="Fill finish"
                          size="sm"
                          value={draft.flatFill ? "flat" : "stock"}
                          options={[
                            { id: "flat", label: "Solid flat" },
                            { id: "stock", label: "Stock texture" },
                          ]}
                          disabled={locked}
                          onChange={(mode) => patchDraft({ flatFill: mode === "flat" })}
                        />
                      </div>
                    </div>

                    <div className="hpbar-inspector-row">
                      <SliderRow
                        id="deadlock-hpbar-width"
                        testId="deadlock-hpbar-width"
                        label="Width"
                        value={draft.widthPct}
                        min={DEADLOCK_HPBAR_MIN_WIDTH_PCT}
                        max={DEADLOCK_HPBAR_MAX_WIDTH_PCT}
                        step={2}
                        suffix="%"
                        disabled={locked}
                        onChange={(widthPct) => patchDraft({ widthPct })}
                      />
                    </div>

                    <div className="hpbar-inspector-row">
                      <SliderRow
                        id="deadlock-hpbar-height"
                        testId="deadlock-hpbar-height"
                        label="Height"
                        value={draft.heightPct}
                        min={DEADLOCK_HPBAR_MIN_HEIGHT_PCT}
                        max={DEADLOCK_HPBAR_MAX_HEIGHT_PCT}
                        step={2}
                        suffix="%"
                        disabled={locked}
                        onChange={(heightPct) => patchDraft({ heightPct })}
                      />
                    </div>

                    <div className="hpbar-inspector-row">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <span className="t-row">Outline</span>
                        </div>
                        <Segmented
                          label="Outline thickness"
                          size="sm"
                          value={String(draft.borderPx)}
                          options={[
                            { id: "0", label: "None" },
                            { id: "1", label: "1 px" },
                            { id: "2", label: "2 px" },
                            { id: "3", label: "3 px" },
                          ]}
                          disabled={locked}
                          onChange={(v) => patchDraft({ borderPx: Number(v) })}
                        />
                      </div>
                    </div>

                    {draft.borderPx > 0 ? (
                      <ColorSettingRow
                        id="deadlock-hpbar-border-color"
                        label="Outline color"
                        value={draft.borderColor}
                        swatches={["#070709", "#100F12", "#262328", "#F2EFEB"]}
                        disabled={locked}
                        onChange={(hex) => setColor("borderColor", hex)}
                      />
                    ) : null}
                  </PaneSection>
                </div>
              ) : null}

              {view === "colors" ? (
                <div className="mt-5 space-y-6">
                  <PaneSection id="deadlock-hpbars-palettes" title="Quick palettes">
                    <ChoiceChips
                      label="Color palettes"
                      value={
                        HPBAR_COLOR_PALETTES.find(
                          (p) =>
                            p.colors.enemyColor.toUpperCase() === draft.enemyColor.toUpperCase() &&
                            p.colors.allyColor.toUpperCase() === draft.allyColor.toUpperCase() &&
                            p.colors.neutralColor.toUpperCase() ===
                              draft.neutralColor.toUpperCase() &&
                            p.colors.shieldColor.toUpperCase() ===
                              draft.shieldColor.toUpperCase() &&
                            p.colors.damageDeltaColor.toUpperCase() ===
                              draft.damageDeltaColor.toUpperCase() &&
                            p.colors.healingColor.toUpperCase() ===
                              draft.healingColor.toUpperCase() &&
                            p.colors.missingBgColor.toUpperCase() ===
                              draft.missingBgColor.toUpperCase(),
                        )?.id ?? ""
                      }
                      options={HPBAR_COLOR_PALETTES.map((p) => ({ id: p.id, label: p.label }))}
                      disabled={locked}
                      onChange={(id) => {
                        const palette = HPBAR_COLOR_PALETTES.find((p) => p.id === id);
                        if (palette) patchDraft({ ...palette.colors }, "hit");
                      }}
                    />
                  </PaneSection>

                  <PaneSection id="deadlock-hpbars-team-colors" title="Team fills">
                    <ColorSettingRow
                      id="deadlock-hpbar-enemy-color"
                      label="Enemy"
                      value={draft.enemyColor}
                      swatches={["#FD4949", "#FF3B4E", "#E85D04", "#FF3B6B", "#FF59D6"]}
                      disabled={locked}
                      onChange={(hex) => setColor("enemyColor", hex)}
                    />
                    <ColorSettingRow
                      id="deadlock-hpbar-ally-color"
                      label="Ally"
                      value={draft.allyColor}
                      swatches={["#FFEFD7", "#6CD99A", "#38B6FF", "#3CE0D0", "#95E06C"]}
                      disabled={locked}
                      onChange={(hex) => setColor("allyColor", hex, "ally")}
                    />
                    <ColorSettingRow
                      id="deadlock-hpbar-neutral-color"
                      label="Neutral & troopers"
                      value={draft.neutralColor}
                      swatches={["#5BEFB5", "#63F5C8", "#C77DFF", "#F2E9E4", "#E7B659"]}
                      disabled={locked}
                      onChange={(hex) => setColor("neutralColor", hex, "neutral")}
                    />
                  </PaneSection>

                  <PaneSection id="deadlock-hpbars-layer-colors" title="Combat layers">
                    <ColorSettingRow
                      id="deadlock-hpbar-shield-color"
                      label="Shield & barrier"
                      value={draft.shieldColor}
                      swatches={["#FCB43D", "#FFD15C", "#74C0FC", "#E29AFD", "#FFFFFF"]}
                      disabled={locked}
                      onChange={(hex) => setColor("shieldColor", hex, "shield")}
                    />
                    <ColorSettingRow
                      id="deadlock-hpbar-delta-color"
                      label="Damage flash"
                      description="Trailing chunk shown right after a hit lands."
                      value={draft.damageDeltaColor}
                      swatches={["#FFE55B", "#FFFFFF", "#FF9F1C", "#FF6B6B"]}
                      disabled={locked}
                      onChange={(hex) => setColor("damageDeltaColor", hex, "hit")}
                    />
                    <ColorSettingRow
                      id="deadlock-hpbar-healing-color"
                      label="Healing"
                      value={draft.healingColor}
                      swatches={["#5FFF80", "#9BF6FF", "#7BF1A8", "#B7F556"]}
                      disabled={locked}
                      onChange={(hex) => setColor("healingColor", hex, "heal")}
                    />
                    <ColorSettingRow
                      id="deadlock-hpbar-missing-color"
                      label="Empty bar backdrop"
                      value={draft.missingBgColor}
                      swatches={["#0B0A0D", "#181518", "#2B181A", "#242228"]}
                      disabled={locked}
                      onChange={(hex) => setColor("missingBgColor", hex)}
                    />
                  </PaneSection>
                </div>
              ) : null}

              {view === "feedback" ? (
                <div className="mt-5 space-y-6">
                  <PaneSection id="deadlock-hpbars-ticks" title="Ticks & readouts">
                    <div className="hpbar-inspector-row">
                      <span className="t-row block">Tick spacing (HP)</span>
                      <p className="t-meta mt-0.5">
                        Toggle 900 / 3,200 HP in the scene to check late-game density.
                      </p>
                      <div className="mt-2">
                        <Segmented
                          label="Tick spacing"
                          size="sm"
                          value={String(draft.tickAmount)}
                          options={HPBAR_TICK_AMOUNT_OPTIONS.map((o) => ({
                            id: String(o.value),
                            label: o.label,
                          }))}
                          disabled={locked}
                          onChange={(v) => {
                            const amount = Number(v);
                            patchDraft({
                              tickAmount: amount,
                              tickStyle:
                                amount === 0
                                  ? "hidden"
                                  : draft.tickStyle === "hidden"
                                    ? "full"
                                    : draft.tickStyle,
                            });
                          }}
                        />
                      </div>
                    </div>

                    {draft.tickAmount > 0 ? (
                      <div className="hpbar-inspector-row">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="t-row">Tick line style</span>
                          <Segmented
                            label="Tick line style"
                            size="sm"
                            value={draft.tickStyle}
                            options={HPBAR_TICK_STYLE_OPTIONS.map((o) => ({
                              id: o.value,
                              label: o.label,
                            }))}
                            disabled={locked}
                            onChange={(tickStyle) => patchDraft({ tickStyle })}
                          />
                        </div>
                      </div>
                    ) : null}

                    <div className="hpbar-inspector-row">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="t-row">HP numbers</span>
                        <Segmented
                          label="HP numbers"
                          size="sm"
                          value={draft.hpValueMode}
                          options={HPBAR_VALUE_MODE_OPTIONS.map((o) => ({
                            id: o.value,
                            label: o.label,
                          }))}
                          disabled={locked}
                          onChange={(hpValueMode) =>
                            patchDraft(
                              { hpValueMode },
                              hpValueMode === "on_damage" ? "hit" : undefined,
                            )
                          }
                        />
                      </div>
                    </div>

                    {draft.hpValueMode !== "hidden" ? (
                      <div className="hpbar-inspector-row">
                        <div className="flex items-center justify-between gap-3">
                          <span className="t-row">Show ally HP numbers</span>
                          <Switch
                            checked={draft.showAllyHpValue}
                            disabled={locked}
                            label="Show ally HP numbers"
                            testId="deadlock-hpbar-ally-value"
                            onChange={(showAllyHpValue) => patchDraft({ showAllyHpValue }, "ally")}
                          />
                        </div>
                      </div>
                    ) : null}

                    <div className="hpbar-inspector-row">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="t-row">Hero nameplates</span>
                        <Segmented
                          label="Hero nameplates"
                          size="sm"
                          value={draft.heroNameMode}
                          options={HPBAR_NAME_MODE_OPTIONS.map((o) => ({
                            id: o.value,
                            label: o.label,
                          }))}
                          disabled={locked}
                          onChange={(heroNameMode) => patchDraft({ heroNameMode })}
                        />
                      </div>
                    </div>
                  </PaneSection>

                  <PaneSection id="deadlock-hpbars-motion" title="Combat feedback">
                    <div className="hpbar-inspector-row">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <span className="t-row">Hit wiggle</span>
                          <p className="t-meta mt-0.5">Keep bars steady under sustained fire.</p>
                        </div>
                        <Switch
                          checked={draft.damageWiggle}
                          disabled={locked}
                          label="Hit wiggle"
                          testId="deadlock-hpbar-wiggle"
                          onChange={(damageWiggle) => patchDraft({ damageWiggle }, "hit")}
                        />
                      </div>
                    </div>

                    <div className="hpbar-inspector-row">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="t-row">Damage trail speed</span>
                        <Segmented
                          label="Damage trail speed"
                          size="sm"
                          value={draft.damageTrailSpeed}
                          options={HPBAR_TRAIL_SPEED_OPTIONS.map((o) => ({
                            id: o.value,
                            label: o.label,
                          }))}
                          disabled={locked}
                          onChange={(damageTrailSpeed) => patchDraft({ damageTrailSpeed }, "hit")}
                        />
                      </div>
                    </div>

                    <div className="hpbar-inspector-row">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <span className="t-row">Critical low-HP flash</span>
                        <Segmented
                          label="Critical low-HP flash"
                          size="sm"
                          value={draft.criticalPulse}
                          options={HPBAR_CRITICAL_PULSE_OPTIONS.map((o) => ({
                            id: o.value,
                            label: o.label,
                          }))}
                          disabled={locked}
                          onChange={(criticalPulse) => patchDraft({ criticalPulse }, "critical")}
                        />
                      </div>
                    </div>

                    <div className="hpbar-inspector-row">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <span className="t-row">Stamina pips</span>
                          <p className="t-meta mt-0.5">Show dash stamina pips above heroes.</p>
                        </div>
                        <Switch
                          checked={draft.showStaminaPips}
                          disabled={locked}
                          label="Stamina pips"
                          testId="deadlock-hpbar-stamina"
                          onChange={(showStaminaPips) => patchDraft({ showStaminaPips })}
                        />
                      </div>
                    </div>
                  </PaneSection>
                </div>
              ) : null}
            </div>
          </div>

          <ApplyBar
            status={hpBarApplyStatus(draft, detail.hpBars, outdated)}
            actionLabel={dirty && !draft.enabled ? "Restore stock" : "Apply HP bars"}
            lockedLabel="Close Deadlock to apply"
            running={running}
            locked={locked}
            dirty={dirty || outdated}
            testId="deadlock-hpbars-apply"
            extra={
              dirty ? (
                <button
                  type="button"
                  data-testid="deadlock-hpbars-discard"
                  disabled={locked}
                  onClick={() => setDraft(cloneHpBarConfig(detail.hpBars))}
                  className="btn btn-quiet"
                >
                  Discard
                </button>
              ) : null
            }
            onApply={() => void onSaveHpBars(draft)}
          />
        </div>

        <div hidden={hudTask !== "crosshair"}>
          <DeadlockCrosshairBuilder
            detail={detail}
            draft={crosshairDraft}
            locked={locked}
            running={running}
            onDraftChange={setCrosshairDraft}
            onSave={onSaveCrosshair}
          />
        </div>

        <div data-testid="deadlock-hud-mods-pane" hidden={hudTask !== "mods"}>
          {api ? (
            <GameBananaBrowser
              api={api}
              game="deadlock"
              lockedSection="mod"
              rootCategory={DEADLOCK_HUD_CATEGORY_ID}
              searchPlaceholder="Search HUD mods on GameBanana…"
              sourceUrl={`https://gamebanana.com/mods/cats/${DEADLOCK_HUD_CATEGORY_ID}`}
              active={active && hudTask === "mods"}
              installed={installed}
              installedFileIds={installedFileIds}
              locked={locked}
              running={running}
              onInstall={onInstallGameBanana}
              onInstallMany={onInstallGameBananaMany}
              onManageInstalled={onOpenInstalledMods}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
