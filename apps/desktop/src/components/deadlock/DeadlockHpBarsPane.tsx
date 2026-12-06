import { ArrowCounterClockwise, ArrowUp } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DeadlockHpBarConfig, DeadlockProfileDetail } from "../../lib/bridge";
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
import type { DeadlockHudTask } from "../../lib/deadlock-ui";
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
    <div className="perf-row">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <label htmlFor={`${id}-hex`} className="t-row">
            {label}
          </label>
          {description ? <p className="t-meta mt-0.5">{description}</p> : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <fieldset
            className="m-0 flex items-center gap-1 border-0 p-0"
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

/**
 * Deadlock HP Bars builder pane: pairs one interactive "Live Combat Strip"
 * stage with three focused control views (Style, Colors, Ticks & feedback) and
 * compiles directly into a profile-managed `execs HP Bars` addon VPK.
 */
export function DeadlockHpBarsPane({
  detail,
  active,
  running,
  busy,
  onSaveHpBars,
  onReorderMods,
  onOpenInstalledMods,
  onDirtyChange,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  onSaveHpBars: (config: DeadlockHpBarConfig) => Promise<void>;
  onReorderMods?: (modIds: string[]) => Promise<void>;
  onOpenInstalledMods?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [hudTask, setHudTask] = useState<DeadlockHudTask>("hpbars");
  const [view, setView] = useState<DeadlockHpBarTab>("style");
  const [draft, setDraft] = useState<DeadlockHpBarConfig>(() => cloneHpBarConfig(detail.hpBars));
  const [demoSignal, setDemoSignal] = useState<CombatDemoSignal | null>(null);
  const demoSeqRef = useRef(0);

  const profileId = detail.id;
  const savedJson = useMemo(() => JSON.stringify(detail.hpBars), [detail.hpBars]);

  useEffect(() => {
    void profileId;
    setDraft(cloneHpBarConfig(JSON.parse(savedJson) as DeadlockHpBarConfig));
  }, [profileId, savedJson]);

  const dirty = useMemo(() => !hpBarConfigsEqual(draft, detail.hpBars), [draft, detail.hpBars]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (!active) {
      setDemoSignal(null);
    }
  }, [active]);

  const locked = running || busy;
  const hpBarsMod = detail.mods.find((m) => m.id === EXECS_DEADLOCK_HPBARS_MOD_ID) ?? null;
  const matchedPresetId = matchingHpBarPresetId(draft);
  const summary = deadlockHpBarsSummary(draft, hpBarsMod?.pakName);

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

  const hudTabs = useMemo(() => [{ id: "hpbars" as const, label: "HP Bars" }], []);

  const sectionOptions = useMemo(
    () => [
      { id: "style" as const, label: "Presets & shape" },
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
    <div data-testid="deadlock-hud-pane">
      <PaneHeader
        title="HUD"
        lede={summary}
        actions={
          draft.enabled ? (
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
          ) : null
        }
      />

      <div className="mb-5">
        <ClassTabs
          tabs={hudTabs}
          selected={hudTask}
          onSelect={setHudTask}
          label="HUD views"
          idPrefix="deadlock-hud-tab"
        />
      </div>

      <div data-testid="deadlock-hpbars-pane">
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

        {/* Single interactive Live Combat Strip stage */}
        <HpBarCombatStage config={draft} demoSignal={demoSignal} />

        <div className="mt-6">
          <Segmented
            label="HP bar builder sections"
            value={view}
            options={sectionOptions}
            onChange={setView}
          />
        </div>

        {view === "style" ? (
          <div className="mt-6 space-y-7">
            <PaneSection id="deadlock-hpbars-presets" title="Starter presets">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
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
              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Bar shape</span>
                    <p className="t-meta mt-0.5">
                      Flat and rounded use clean CSS; beveled and slanted compile custom vector
                      masks.
                    </p>
                  </div>
                  <Segmented
                    label="Bar shape"
                    value={draft.shape}
                    options={HPBAR_SHAPE_OPTIONS.map((o) => ({ id: o.value, label: o.label }))}
                    disabled={locked}
                    onChange={(shape) => patchDraft({ shape })}
                  />
                </div>
              </div>

              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Fill finish</span>
                    <p className="t-meta mt-0.5">
                      Solid flat removes Valve&apos;s mottled health bar texture for sharper
                      contrast.
                    </p>
                  </div>
                  <Segmented
                    label="Fill finish"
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

              <div className="perf-row">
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

              <div className="perf-row">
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

              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Outline thickness</span>
                  </div>
                  <Segmented
                    label="Outline thickness"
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
          <div className="mt-6 space-y-7">
            <PaneSection id="deadlock-hpbars-palettes" title="Quick palettes">
              <ChoiceChips
                label="Color palettes"
                value={
                  HPBAR_COLOR_PALETTES.find(
                    (p) =>
                      p.colors.enemyColor.toUpperCase() === draft.enemyColor.toUpperCase() &&
                      p.colors.allyColor.toUpperCase() === draft.allyColor.toUpperCase() &&
                      p.colors.neutralColor.toUpperCase() === draft.neutralColor.toUpperCase() &&
                      p.colors.shieldColor.toUpperCase() === draft.shieldColor.toUpperCase() &&
                      p.colors.damageDeltaColor.toUpperCase() ===
                        draft.damageDeltaColor.toUpperCase() &&
                      p.colors.healingColor.toUpperCase() === draft.healingColor.toUpperCase() &&
                      p.colors.missingBgColor.toUpperCase() === draft.missingBgColor.toUpperCase(),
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
          <div className="mt-6 space-y-7">
            <PaneSection id="deadlock-hpbars-ticks" title="Ticks & readouts">
              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Tick spacing (HP)</span>
                    <p className="t-meta mt-0.5">
                      Health per small notch. Toggle 900 / 3,200 HP on the stage to check late-game
                      density.
                    </p>
                  </div>
                  <Segmented
                    label="Tick spacing"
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
                <div className="perf-row">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <span className="t-row">Tick line style</span>
                    </div>
                    <Segmented
                      label="Tick line style"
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

              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">HP numbers</span>
                    <p className="t-meta mt-0.5">
                      Show remaining numeric HP beside enemy and neutral bars.
                    </p>
                  </div>
                  <Segmented
                    label="HP numbers"
                    value={draft.hpValueMode}
                    options={HPBAR_VALUE_MODE_OPTIONS.map((o) => ({ id: o.value, label: o.label }))}
                    disabled={locked}
                    onChange={(hpValueMode) =>
                      patchDraft({ hpValueMode }, hpValueMode === "on_damage" ? "hit" : undefined)
                    }
                  />
                </div>
              </div>

              {draft.hpValueMode !== "hidden" ? (
                <div className="perf-row">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <span className="t-row">Show ally HP numbers</span>
                    </div>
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

              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Hero nameplates</span>
                  </div>
                  <Segmented
                    label="Hero nameplates"
                    value={draft.heroNameMode}
                    options={HPBAR_NAME_MODE_OPTIONS.map((o) => ({ id: o.value, label: o.label }))}
                    disabled={locked}
                    onChange={(heroNameMode) => patchDraft({ heroNameMode })}
                  />
                </div>
              </div>
            </PaneSection>

            <PaneSection id="deadlock-hpbars-motion" title="Combat feedback">
              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Hit wiggle</span>
                    <p className="t-meta mt-0.5">
                      Turn off to keep bars completely steady during sustained fire.
                    </p>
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

              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Damage trail speed</span>
                    <p className="t-meta mt-0.5">
                      How fast the recent-damage chunk catches up to current HP.
                    </p>
                  </div>
                  <Segmented
                    label="Damage trail speed"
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

              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Critical low-HP flash</span>
                    <p className="t-meta mt-0.5">
                      Steady keeps the red outline without Deadlock&apos;s pulsing scale throb.
                    </p>
                  </div>
                  <Segmented
                    label="Critical low-HP flash"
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

              <div className="perf-row">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <span className="t-row">Stamina pips</span>
                    <p className="t-meta mt-0.5">
                      Show small stamina pips above heroes when they dash.
                    </p>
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

        <ApplyBar
          status={hpBarApplyStatus(draft, detail.hpBars)}
          actionLabel={dirty && !draft.enabled ? "Restore stock" : "Apply HP bars"}
          lockedLabel="Close Deadlock to apply"
          running={running}
          locked={locked}
          dirty={dirty}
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
    </div>
  );
}
