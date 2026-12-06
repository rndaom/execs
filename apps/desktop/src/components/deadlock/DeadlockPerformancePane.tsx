import { ArrowsClockwise, Eye, EyeSlash, FolderPlus, Package, Trash } from "@phosphor-icons/react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DeadlockConfigImportReview,
  DeadlockParticlePruning,
  DeadlockPerfConfig,
  DeadlockPerfModsConfig,
  DeadlockPerfOverrides,
  DeadlockPerfPreset,
  DeadlockProfileDetail,
} from "../../lib/bridge";
import {
  DEADLOCK_FOV_PREVIEW_SRC,
  DEADLOCK_PERF_PRESETS,
  DEADLOCK_PREVIEW_SPECS,
  type DeadlockPerfTab,
  deadlockPerfSummary,
  ENGINE_OVERRIDE_KEYS,
  effectiveAspectRatio,
  enabledPerfModsCount,
  HEALTH_BAR_TICKS_OFF,
  type OverrideKey,
  perfConfigsEqual,
  presetBaseValues,
  resolveDeadlockPerf,
  resolveDeadlockPerfMods,
  setPerfOverride,
  VISUALS_OVERRIDE_KEYS,
} from "../../lib/deadlock-perf-ui";
import { formatDeadlockBytes } from "../../lib/deadlock-ui";
import { Alert } from "../ui/Alert";
import { ApplyBar } from "../ui/ApplyBar";
import { BeforeAfterPreview } from "../ui/BeforeAfterPreview";
import { ChoiceChips } from "../ui/ChoiceChips";
import { ClassTabs } from "../ui/ClassTabs";
import { Disclosure } from "../ui/Disclosure";
import { Modal } from "../ui/Modal";
import { OptionTile } from "../ui/OptionTile";
import { PaneHeader } from "../ui/PaneHeader";
import { PaneSection } from "../ui/PaneSection";
import { Segmented } from "../ui/Segmented";
import { SliderRow } from "../ui/SliderRow";
import { Switch } from "../ui/Switch";
import { FovPreviewOverlay } from "./FovPreviewOverlay";

function PerfSettingRow({
  id,
  label,
  description,
  impact,
  overridden,
  previewId,
  previewOpen,
  onTogglePreview,
  control,
}: {
  id: string;
  label: string;
  description?: string;
  impact?: string;
  overridden?: boolean;
  previewId?: string;
  previewOpen?: boolean;
  onTogglePreview?: (id: string) => void;
  control: ReactNode;
}) {
  const previewSpec = previewId ? DEADLOCK_PREVIEW_SPECS[previewId] : undefined;
  return (
    <div className="perf-row">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span id={id} className="t-row">
              {label}
            </span>
            {impact ? <span className="badge">{impact}</span> : null}
            {overridden ? (
              <span className="badge badge-warn" title="Differs from selected preset">
                Override
              </span>
            ) : null}
          </div>
          {description ? <p className="t-meta mt-0.5">{description}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {previewSpec && onTogglePreview ? (
            <button
              type="button"
              data-testid={`deadlock-perf-preview-toggle-${previewSpec.settingId}`}
              aria-expanded={Boolean(previewOpen)}
              onClick={() => onTogglePreview(previewSpec.settingId)}
              className="btn btn-ghost"
            >
              {previewOpen ? (
                <EyeSlash size={14} aria-hidden="true" />
              ) : (
                <Eye size={14} aria-hidden="true" />
              )}
              {previewOpen ? "Hide preview" : "Preview"}
            </button>
          ) : null}
          {control}
        </div>
      </div>

      {previewSpec && previewOpen ? (
        <div className="mt-3">
          <BeforeAfterPreview
            testId={`deadlock-perf-preview-${previewSpec.settingId}`}
            beforeLabel={previewSpec.beforeLabel}
            afterLabel={previewSpec.afterLabel}
            media={previewSpec.media}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Deadlock Performance pane organized into five focused sub-tabs:
 * Overview (presets + zooming FOV preview), Performance mods, Visuals,
 * Engine & pacing, and Import & cleanup.
 */
export function DeadlockPerformancePane({
  detail,
  active,
  running,
  busy,
  onSavePerfConfig,
  onRebuildPerfMods,
  onCleanDeadVideoKeys,
  onImportConfigDialog,
  onApplyConfigImport,
  onCancelConfigImport,
  onOpenInstalledMods,
  onDirtyChange,
}: {
  detail: DeadlockProfileDetail;
  active: boolean;
  running: boolean;
  busy: boolean;
  onSavePerfConfig: (config: DeadlockPerfConfig) => Promise<boolean>;
  onRebuildPerfMods?: () => Promise<boolean>;
  onCleanDeadVideoKeys: () => Promise<string[] | null>;
  onImportConfigDialog: () => Promise<DeadlockConfigImportReview | null>;
  onApplyConfigImport: (
    overrides: DeadlockPerfOverrides,
    extraConvars: Record<string, string>,
    packStagingId?: string | null,
    selectedPackVpks?: string[],
  ) => Promise<boolean>;
  onCancelConfigImport?: (stagingId: string) => Promise<void>;
  onOpenInstalledMods?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [view, setView] = useState<DeadlockPerfTab>("overview");
  const [draft, setDraft] = useState<DeadlockPerfConfig>(() => detail.performance);
  const lastSavedRef = useRef<{ id: string; perf: DeadlockPerfConfig }>({
    id: detail.id,
    perf: detail.performance,
  });
  const [openPreviewId, setOpenPreviewId] = useState<string | null>(null);
  const [importReview, setImportReview] = useState<DeadlockConfigImportReview | null>(null);
  const [includeExtraConvars, setIncludeExtraConvars] = useState(false);
  const [selectedPackVpks, setSelectedPackVpks] = useState<string[]>([]);
  const stagingIdRef = useRef<string | null>(null);
  const onCancelConfigImportRef = useRef(onCancelConfigImport);
  onCancelConfigImportRef.current = onCancelConfigImport;

  useEffect(() => {
    stagingIdRef.current = importReview?.packStagingId ?? null;
  }, [importReview]);

  const dismissImportReview = useCallback(() => {
    const stagingId = stagingIdRef.current;
    stagingIdRef.current = null;
    setImportReview(null);
    setSelectedPackVpks([]);
    if (stagingId) {
      void onCancelConfigImportRef.current?.(stagingId);
    }
  }, []);

  useEffect(() => {
    const prev = lastSavedRef.current;
    if (prev.id !== detail.id || !perfConfigsEqual(prev.perf, detail.performance)) {
      lastSavedRef.current = { id: detail.id, perf: detail.performance };
      setDraft(detail.performance);
    }
  }, [detail.id, detail.performance]);

  useEffect(() => {
    if (!active) {
      dismissImportReview();
      setOpenPreviewId(null);
    }
  }, [active, dismissImportReview]);

  useEffect(() => {
    return () => {
      const stagingId = stagingIdRef.current;
      stagingIdRef.current = null;
      if (stagingId) {
        void onCancelConfigImportRef.current?.(stagingId);
      }
    };
  }, []);

  const dirty = !perfConfigsEqual(draft, detail.performance);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const locked = running || busy;
  const { resolved, overriddenKeys, overviewCount, visualsCount, engineCount, overrideCount } =
    useMemo(() => {
      const resolvedPerf = resolveDeadlockPerf(draft);
      const base = presetBaseValues(draft.preset);
      const overridden = new Set<OverrideKey>();
      const isDiff = (key: OverrideKey) =>
        key === "aspectRatio" || key === "fullscreenGamma"
          ? Math.abs(resolvedPerf[key] - base[key]) > 0.005
          : resolvedPerf[key] !== base[key];

      let overview = 0;
      if (isDiff("aspectRatio")) {
        overridden.add("aspectRatio");
        overview = 1;
      }

      let visuals = 0;
      for (const key of VISUALS_OVERRIDE_KEYS) {
        if (isDiff(key)) {
          overridden.add(key);
          visuals += 1;
        }
      }

      let engine = 0;
      for (const key of ENGINE_OVERRIDE_KEYS) {
        if (isDiff(key)) {
          overridden.add(key);
          engine += 1;
        }
      }

      return {
        resolved: resolvedPerf,
        overriddenKeys: overridden,
        overviewCount: overview,
        visualsCount: visuals,
        engineCount: engine,
        overrideCount: overview + visuals + engine,
      };
    }, [draft]);
  const deadKeys = detail.performanceStatus.deadVideoKeys;
  const extraEntries = Object.entries(draft.extraConvars ?? {});
  const toolsCount = deadKeys.length + extraEntries.length;
  const perfMods = resolveDeadlockPerfMods(draft);
  const modsCount = enabledPerfModsCount(draft);
  const stalePerfMods = detail.mods.filter(
    (mod) => mod.source.kind === "perfMod" && (mod.clientMismatch || mod.packOutdated),
  );
  const hasClientMismatchPerfMods = stalePerfMods.some((mod) => mod.clientMismatch);

  function updateSetting<K extends OverrideKey>(
    key: K,
    value: ReturnType<typeof resolveDeadlockPerf>[K],
  ) {
    setDraft((curr) => setPerfOverride(curr, key, value));
  }

  function updatePerfMod<K extends keyof DeadlockPerfModsConfig>(
    key: K,
    value: DeadlockPerfModsConfig[K],
  ) {
    setDraft((curr) => {
      const nextMods: DeadlockPerfModsConfig = {
        ...resolveDeadlockPerfMods(curr),
        [key]: value,
      };
      return {
        ...curr,
        mods: nextMods,
      };
    });
  }

  function selectPreset(preset: DeadlockPerfPreset) {
    setDraft((curr) => ({
      preset,
      overrides: {},
      ...(curr.mods ? { mods: curr.mods } : {}),
      ...(curr.extraConvars && Object.keys(curr.extraConvars).length > 0
        ? { extraConvars: curr.extraConvars }
        : {}),
    }));
  }

  function selectTab(next: DeadlockPerfTab) {
    setOpenPreviewId(null);
    setView(next);
  }

  function togglePreview(settingId: string) {
    setOpenPreviewId((curr) => (curr === settingId ? null : settingId));
  }

  async function handleStartImport() {
    const review = await onImportConfigDialog();
    if (review) {
      setImportReview(review);
      setIncludeExtraConvars(false);
      setSelectedPackVpks((review.packVpks ?? []).map((entry) => entry.archivePath));
    }
  }

  async function handleConfirmImport() {
    if (!importReview) return;
    const extras = includeExtraConvars ? importReview.extraConvars : {};
    const packVpks = importReview.packVpks ?? [];
    const ok = await onApplyConfigImport(
      importReview.overridesPatch,
      extras,
      packVpks.length > 0 ? importReview.packStagingId : undefined,
      packVpks.length > 0 ? selectedPackVpks : undefined,
    );
    if (ok) {
      stagingIdRef.current = null;
      setImportReview(null);
      setSelectedPackVpks([]);
    }
  }

  const aspectDisplay = Number(effectiveAspectRatio(resolved.aspectRatio).toFixed(2));
  const aspectLabelSuffix = resolved.aspectRatio === 0 ? " (Stock)" : ":1";
  const fpsDisplayLabel = resolved.fpsMax === 0 ? "0 (Uncapped)" : String(resolved.fpsMax);

  return (
    <div data-testid="deadlock-settings-performance" className="min-w-0 text-left">
      <PaneHeader
        compact
        title="Performance"
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {overrideCount > 0 ? (
              <button
                type="button"
                data-testid="deadlock-perf-reset-overrides"
                disabled={locked}
                onClick={() => selectPreset(draft.preset)}
                className="text-link"
              >
                Reset overrides
              </button>
            ) : null}
            <span className="badge" data-testid="deadlock-perf-summary">
              {deadlockPerfSummary(draft)}
            </span>
          </div>
        }
      />

      {detail.performanceStatus.note ? (
        <Alert tone="info" testId="deadlock-perf-file-note" className="mb-4">
          <span>{detail.performanceStatus.note}</span>
        </Alert>
      ) : null}

      <div className="pane-views">
        <ClassTabs<DeadlockPerfTab>
          tabs={[
            {
              id: "overview",
              label: "Overview",
              meta: overviewCount > 0 ? overviewCount : undefined,
            },
            {
              id: "mods",
              label: "Performance mods",
              meta: stalePerfMods.length > 0 ? "Update" : modsCount > 0 ? modsCount : undefined,
            },
            {
              id: "visuals",
              label: "Visuals",
              meta: visualsCount > 0 ? visualsCount : undefined,
            },
            {
              id: "engine",
              label: "Engine & pacing",
              meta: engineCount > 0 ? engineCount : undefined,
            },
            {
              id: "tools",
              label: "Import & cleanup",
              meta: toolsCount > 0 ? toolsCount : undefined,
            },
          ]}
          selected={view}
          label="Performance sections"
          idPrefix="deadlock-perf-view"
          panelId="deadlock-perf-view-panel"
          onSelect={selectTab}
        />
      </div>

      <div
        id="deadlock-perf-view-panel"
        role="tabpanel"
        aria-labelledby={`deadlock-perf-view-${view}`}
      >
        {view === "overview" ? (
          <div className="pt-5">
            <section aria-labelledby="deadlock-perf-presets-heading">
              <h2 id="deadlock-perf-presets-heading" className="t-section">
                Preset
              </h2>
              <div
                id="deadlock-perf-presets"
                role="radiogroup"
                aria-labelledby="deadlock-perf-presets-heading"
                className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3"
              >
                {DEADLOCK_PERF_PRESETS.map((preset) => (
                  <OptionTile
                    key={preset.id}
                    id={`deadlock-preset-${preset.id}`}
                    name="deadlock-perf-preset"
                    value={preset.id}
                    testId={`deadlock-perf-preset-${preset.id}`}
                    title={preset.label}
                    description={preset.description}
                    meta={<span className="badge">{preset.tag}</span>}
                    selected={draft.preset === preset.id}
                    disabled={locked}
                    onSelect={() => selectPreset(preset.id)}
                  />
                ))}
              </div>
            </section>

            <PaneSection id="deadlock-perf-fov" title="Field of View">
              <div className="mt-3">
                <SliderRow
                  id="deadlock-fov-slider"
                  testId="deadlock-fov-slider"
                  label="Aspect ratio"
                  value={aspectDisplay}
                  inputValue={aspectDisplay}
                  min={1.78}
                  max={2.6}
                  step={0.02}
                  suffix={aspectLabelSuffix}
                  disabled={locked}
                  onChange={(val) => updateSetting("aspectRatio", val <= 1.78 ? 0 : val)}
                />
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="deadlock-fov-stock"
                    disabled={locked}
                    onClick={() => updateSetting("aspectRatio", 0)}
                    className={`btn ${resolved.aspectRatio === 0 ? "btn-primary" : "btn-ghost"}`}
                  >
                    Stock (16:9)
                  </button>
                  <button
                    type="button"
                    data-testid="deadlock-fov-wide"
                    disabled={locked}
                    onClick={() => updateSetting("aspectRatio", 2.15)}
                    className={`btn ${
                      Math.abs(resolved.aspectRatio - 2.15) < 0.02 ? "btn-primary" : "btn-ghost"
                    }`}
                  >
                    Wide (2.15)
                  </button>
                  <button
                    type="button"
                    data-testid="deadlock-fov-ultra"
                    disabled={locked}
                    onClick={() => updateSetting("aspectRatio", 2.35)}
                    className={`btn ${
                      Math.abs(resolved.aspectRatio - 2.35) < 0.02 ? "btn-primary" : "btn-ghost"
                    }`}
                  >
                    Ultra (2.35)
                  </button>
                  <button
                    type="button"
                    data-testid="deadlock-fov-max"
                    disabled={locked}
                    onClick={() => updateSetting("aspectRatio", 2.6)}
                    className={`btn ${
                      Math.abs(resolved.aspectRatio - 2.6) < 0.02 ? "btn-primary" : "btn-ghost"
                    }`}
                  >
                    Max (2.60)
                  </button>
                </div>
                <FovPreviewOverlay
                  aspectRatio={resolved.aspectRatio}
                  imageSrc={DEADLOCK_FOV_PREVIEW_SRC}
                />
              </div>
            </PaneSection>
          </div>
        ) : null}

        {view === "mods" ? (
          <div id="deadlock-perf-mods" className="pt-5">
            {stalePerfMods.length > 0 && onRebuildPerfMods ? (
              <Alert tone="warn" testId="deadlock-perf-mods-stale" className="mb-4">
                <span className="flex flex-wrap items-center justify-between gap-3">
                  <span className="min-w-52 flex-1">
                    {hasClientMismatchPerfMods
                      ? `Deadlock updated — rebuild your ${stalePerfMods.length} performance ${stalePerfMods.length === 1 ? "pack" : "packs"} to match the installed build.`
                      : `An updated builder is available for ${stalePerfMods.length} performance ${stalePerfMods.length === 1 ? "pack" : "packs"} — rebuild to apply the fix.`}
                  </span>
                  <button
                    type="button"
                    data-testid="deadlock-perf-rebuild-mods"
                    disabled={locked}
                    onClick={() => void onRebuildPerfMods()}
                    className="btn btn-primary shrink-0"
                  >
                    <ArrowsClockwise size={14} aria-hidden="true" />
                    Rebuild packs
                  </button>
                </span>
              </Alert>
            ) : null}

            <section aria-labelledby="deadlock-perf-mods-engine-heading">
              <h2 id="deadlock-perf-mods-engine-heading" className="eyebrow">
                Engine boosts
              </h2>
              <div className="mt-2">
                <PerfSettingRow
                  id="perf-mod-sound-cap"
                  label="Sound update cap"
                  description="Updates active 3D audio at 60 Hz instead of every frame. Looks and sounds the same."
                  impact="VPK mod"
                  control={
                    <Switch
                      checked={perfMods.soundUpdateCap}
                      disabled={locked}
                      label="Sound update cap"
                      testId="deadlock-perf-mod-sound-cap"
                      onChange={(next) => updatePerfMod("soundUpdateCap", next)}
                    />
                  }
                />
              </div>
            </section>

            <PaneSection id="deadlock-perf-mods-effects" title="Effects & map">
              <div className="mt-2">
                <PerfSettingRow
                  id="perf-mod-particles"
                  label="Particle pruning"
                  description="Strips glow, smoke, sparks, and map haze while keeping ability shapes and warnings."
                  impact="VPK mod"
                  control={
                    <Segmented
                      label="Particle pruning"
                      size="sm"
                      testIdPrefix="deadlock-perf-mod-particles"
                      value={perfMods.particlePruning}
                      disabled={locked}
                      options={[
                        { id: "off", label: "Off" },
                        { id: "standard", label: "Standard" },
                        { id: "reduced_tracers", label: "Reduced tracers" },
                      ]}
                      onChange={(val) =>
                        updatePerfMod("particlePruning", val as DeadlockParticlePruning)
                      }
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-mod-brighter-lighting"
                  label="Brighter lighting"
                  description="Removes vignette, base bloom, and lamp glow with flatter, brighter shadows."
                  impact="VPK mod"
                  control={
                    <Switch
                      checked={perfMods.brighterLighting}
                      disabled={locked}
                      label="Brighter lighting"
                      testId="deadlock-perf-mod-brighter-lighting"
                      onChange={(next) => updatePerfMod("brighterLighting", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-mod-low-detail-map"
                  label="Low detail map"
                  description="Caps world architecture textures to 64×64 to reduce VRAM use and stutter."
                  impact="VPK mod"
                  control={
                    <Switch
                      checked={perfMods.lowDetailMap}
                      disabled={locked}
                      label="Low detail map"
                      testId="deadlock-perf-mod-low-detail-map"
                      onChange={(next) => updatePerfMod("lowDetailMap", next)}
                    />
                  }
                />
              </div>
            </PaneSection>

            <div className="perf-row mt-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="t-meta min-w-52 flex-1">
                  Built from your installed Deadlock files and managed alongside your other mods.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {onOpenInstalledMods ? (
                    <button
                      type="button"
                      data-testid="deadlock-perf-open-mods"
                      onClick={onOpenInstalledMods}
                      className="btn btn-quiet"
                    >
                      <Package size={14} aria-hidden="true" />
                      Installed mods
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-testid="deadlock-perf-import-pack"
                    disabled={locked}
                    onClick={() => void handleStartImport()}
                    className="btn btn-ghost"
                  >
                    <FolderPlus size={14} aria-hidden="true" />
                    Import pack (.zip)…
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {view === "visuals" ? (
          <div className="pt-5">
            <section aria-labelledby="deadlock-perf-sharpness-heading">
              <h2 id="deadlock-perf-sharpness-heading" className="eyebrow">
                Sharpness & resolution
              </h2>
              <div className="mt-2">
                <PerfSettingRow
                  id="perf-renderscale"
                  label="Render scale"
                  impact={resolved.renderScale === 100 ? "Native" : `${resolved.renderScale}%`}
                  overridden={overriddenKeys.has("renderScale")}
                  previewId="renderScale"
                  previewOpen={openPreviewId === "renderScale"}
                  onTogglePreview={togglePreview}
                  control={
                    <div className="flex items-center gap-3">
                      <input
                        id="deadlock-render-scale"
                        data-testid="deadlock-perf-render-scale"
                        aria-label="Render scale"
                        type="range"
                        min={50}
                        max={100}
                        step={5}
                        value={resolved.renderScale}
                        disabled={locked}
                        onChange={(event) =>
                          updateSetting("renderScale", Number(event.target.value))
                        }
                        className="range w-32 sm:w-40"
                      />
                      <span className="tnum w-11 text-right text-[13px] font-medium text-ink">
                        {resolved.renderScale}%
                      </span>
                    </div>
                  }
                />

                <PerfSettingRow
                  id="perf-upscaling"
                  label="Upscaling"
                  description="Off avoids motion ghosting."
                  overridden={overriddenKeys.has("upscaling")}
                  control={
                    <ChoiceChips
                      label="Upscaling"
                      testId="deadlock-perf-upscaling"
                      chipTestIdPrefix="deadlock-perf-upscaling"
                      value={String(resolved.upscaling)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "Off" },
                        { id: "1", label: "FSR" },
                        { id: "2", label: "FSR 2" },
                        { id: "3", label: "FSR 3" },
                        { id: "4", label: "DLSS" },
                        { id: "5", label: "XeSS" },
                      ]}
                      onChange={(val) => updateSetting("upscaling", Number(val))}
                    />
                  }
                />

                {resolved.upscaling === 4 ? (
                  <>
                    <PerfSettingRow
                      id="perf-dlss-quality"
                      label="DLSS quality"
                      overridden={overriddenKeys.has("dlssSettingsMode")}
                      control={
                        <Segmented
                          label="DLSS quality"
                          size="sm"
                          testIdPrefix="deadlock-perf-dlss-mode"
                          value={String(resolved.dlssSettingsMode)}
                          disabled={locked}
                          options={[
                            { id: "0", label: "Auto" },
                            { id: "1", label: "Perf" },
                            { id: "2", label: "Balanced" },
                            { id: "3", label: "Quality" },
                            { id: "4", label: "DLAA" },
                          ]}
                          onChange={(val) => updateSetting("dlssSettingsMode", Number(val))}
                        />
                      }
                    />

                    <PerfSettingRow
                      id="perf-dlss-model"
                      label="DLSS model"
                      description="Transformer is sharper; CNN is slightly lighter."
                      overridden={overriddenKeys.has("dlssPreset")}
                      control={
                        <Segmented
                          label="DLSS model"
                          size="sm"
                          testIdPrefix="deadlock-perf-dlss-preset"
                          value={String(resolved.dlssPreset)}
                          disabled={locked}
                          options={[
                            { id: "6", label: "CNN" },
                            { id: "10", label: "Transformer" },
                          ]}
                          onChange={(val) => updateSetting("dlssPreset", Number(val))}
                        />
                      }
                    />
                  </>
                ) : null}

                {resolved.upscaling === 1 ? (
                  <PerfSettingRow
                    id="perf-fsr-sharpness"
                    label="FSR sharpness"
                    overridden={overriddenKeys.has("fsrRcasSharpness")}
                    control={
                      <div className="flex items-center gap-3">
                        <input
                          id="deadlock-fsr-sharpness"
                          data-testid="deadlock-perf-fsr-sharpness"
                          aria-label="FSR sharpness"
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={resolved.fsrRcasSharpness}
                          disabled={locked}
                          onChange={(event) =>
                            updateSetting("fsrRcasSharpness", Number(event.target.value))
                          }
                          className="range w-32 sm:w-40"
                        />
                        <span className="tnum w-11 text-right text-[13px] font-medium text-ink">
                          {resolved.fsrRcasSharpness}%
                        </span>
                      </div>
                    }
                  />
                ) : null}

                {resolved.upscaling === 2 ? (
                  <PerfSettingRow
                    id="perf-fsr2-sharpness"
                    label="FSR 2 sharpness"
                    overridden={overriddenKeys.has("fsr2Sharpness")}
                    control={
                      <div className="flex items-center gap-3">
                        <input
                          id="deadlock-fsr2-sharpness"
                          data-testid="deadlock-perf-fsr2-sharpness"
                          aria-label="FSR 2 sharpness"
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={resolved.fsr2Sharpness}
                          disabled={locked}
                          onChange={(event) =>
                            updateSetting("fsr2Sharpness", Number(event.target.value))
                          }
                          className="range w-32 sm:w-40"
                        />
                        <span className="tnum w-11 text-right text-[13px] font-medium text-ink">
                          {resolved.fsr2Sharpness}%
                        </span>
                      </div>
                    }
                  />
                ) : null}

                <PerfSettingRow
                  id="perf-aa"
                  label="Anti-aliasing"
                  description="Off is sharpest."
                  overridden={overriddenKeys.has("antialiasing")}
                  previewId="antialiasing"
                  previewOpen={openPreviewId === "antialiasing"}
                  onTogglePreview={togglePreview}
                  control={
                    <Segmented
                      label="Anti-aliasing"
                      size="sm"
                      testIdPrefix="deadlock-perf-aa"
                      value={String(resolved.antialiasing)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "Off" },
                        { id: "1", label: "FXAA" },
                      ]}
                      onChange={(val) => updateSetting("antialiasing", Number(val))}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-textures"
                  label="Texture detail"
                  overridden={overriddenKeys.has("textureMipBias")}
                  previewId="textureMipBias"
                  previewOpen={openPreviewId === "textureMipBias"}
                  onTogglePreview={togglePreview}
                  control={
                    <Segmented
                      label="Texture detail"
                      size="sm"
                      testIdPrefix="deadlock-perf-mip"
                      value={String(resolved.textureMipBias)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "Full" },
                        { id: "1", label: "High" },
                        { id: "2", label: "Med" },
                        { id: "3", label: "Low" },
                        { id: "4", label: "Lowest" },
                      ]}
                      onChange={(val) => updateSetting("textureMipBias", Number(val))}
                    />
                  }
                />
              </div>
            </section>

            <PaneSection id="deadlock-perf-lighting" title="Lighting & effects">
              <div className="mt-2">
                <PerfSettingRow
                  id="perf-shadows"
                  label="Shadows"
                  description="Medium keeps airborne drop-shadows."
                  impact="Medium recommended"
                  overridden={overriddenKeys.has("shadowQuality")}
                  previewId="shadowQuality"
                  previewOpen={openPreviewId === "shadowQuality"}
                  onTogglePreview={togglePreview}
                  control={
                    <Segmented
                      label="Shadow quality"
                      size="sm"
                      testIdPrefix="deadlock-perf-shadows"
                      value={String(resolved.shadowQuality)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "Low" },
                        { id: "1", label: "Medium" },
                        { id: "2", label: "High" },
                        { id: "3", label: "Ultra" },
                      ]}
                      onChange={(val) => updateSetting("shadowQuality", Number(val))}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-ssao"
                  label="Ambient occlusion"
                  description="Contact shadows in corners."
                  overridden={overriddenKeys.has("ssaoQuality")}
                  previewId="ssaoQuality"
                  previewOpen={openPreviewId === "ssaoQuality"}
                  onTogglePreview={togglePreview}
                  control={
                    <Segmented
                      label="Ambient occlusion"
                      size="sm"
                      testIdPrefix="deadlock-perf-ssao"
                      value={String(resolved.ssaoQuality)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "Off" },
                        { id: "1", label: "Low" },
                        { id: "2", label: "Med" },
                        { id: "3", label: "High" },
                        { id: "4", label: "Ultra" },
                      ]}
                      onChange={(val) => updateSetting("ssaoQuality", Number(val))}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-fog"
                  label="Fog"
                  overridden={overriddenKeys.has("fogQuality")}
                  control={
                    <Segmented
                      label="Fog quality"
                      size="sm"
                      testIdPrefix="deadlock-perf-fog"
                      value={String(resolved.fogQuality)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "Low" },
                        { id: "1", label: "High" },
                      ]}
                      onChange={(val) => updateSetting("fogQuality", Number(val))}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-bloom"
                  label="Bloom"
                  overridden={overriddenKeys.has("postBloom")}
                  previewId="postBloom"
                  previewOpen={openPreviewId === "postBloom"}
                  onTogglePreview={togglePreview}
                  control={
                    <Switch
                      checked={resolved.postBloom}
                      disabled={locked}
                      label="Bloom"
                      testId="deadlock-perf-bloom"
                      onChange={(next) => updateSetting("postBloom", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-effects-bloom"
                  label="Effects bloom"
                  description="Glow on abilities."
                  overridden={overriddenKeys.has("effectsBloom")}
                  control={
                    <Switch
                      checked={resolved.effectsBloom}
                      disabled={locked}
                      label="Effects bloom"
                      testId="deadlock-perf-effects-bloom"
                      onChange={(next) => updateSetting("effectsBloom", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-area-lights"
                  label="Area lights"
                  overridden={overriddenKeys.has("areaLights")}
                  control={
                    <Switch
                      checked={resolved.areaLights}
                      disabled={locked}
                      label="Area lights"
                      testId="deadlock-perf-area-lights"
                      onChange={(next) => updateSetting("areaLights", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-dof"
                  label="Depth of field"
                  overridden={overriddenKeys.has("depthOfField")}
                  control={
                    <Switch
                      checked={resolved.depthOfField}
                      disabled={locked}
                      label="Depth of field"
                      testId="deadlock-perf-dof"
                      onChange={(next) => updateSetting("depthOfField", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-color-correction"
                  label="Color correction"
                  description="Off removes dark color grading for flatter contrast."
                  overridden={overriddenKeys.has("colorCorrection")}
                  control={
                    <Switch
                      checked={resolved.colorCorrection}
                      disabled={locked}
                      label="Color correction"
                      testId="deadlock-perf-color-correction"
                      onChange={(next) => updateSetting("colorCorrection", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-light-sensitivity"
                  label="Reduce flashing effects"
                  description="Softens intense ability and hit flashes."
                  overridden={overriddenKeys.has("lightSensitivityMode")}
                  control={
                    <Switch
                      checked={resolved.lightSensitivityMode}
                      disabled={locked}
                      label="Reduce flashing effects"
                      testId="deadlock-perf-light-sensitivity"
                      onChange={(next) => updateSetting("lightSensitivityMode", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-gamma"
                  label="Fullscreen brightness"
                  description="Exclusive fullscreen only. Lower gamma is brighter."
                  overridden={overriddenKeys.has("fullscreenGamma")}
                  control={
                    <div className="flex items-center gap-3">
                      <input
                        id="deadlock-fullscreen-gamma"
                        data-testid="deadlock-perf-gamma"
                        aria-label="Fullscreen brightness gamma"
                        type="range"
                        min={1.6}
                        max={2.6}
                        step={0.05}
                        value={Number(resolved.fullscreenGamma.toFixed(2))}
                        disabled={locked}
                        onChange={(event) =>
                          updateSetting("fullscreenGamma", Number(event.target.value))
                        }
                        className="range w-32 sm:w-40"
                      />
                      <span className="tnum w-11 text-right text-[13px] font-medium text-ink">
                        {resolved.fullscreenGamma.toFixed(2)}
                      </span>
                    </div>
                  }
                />
              </div>
            </PaneSection>
          </div>
        ) : null}

        {view === "engine" ? (
          <div className="pt-5">
            <section id="deadlock-perf-engine" aria-labelledby="deadlock-perf-engine-heading">
              <h2 id="deadlock-perf-engine-heading" className="eyebrow">
                Engine
              </h2>
              <div className="mt-2">
                <PerfSettingRow
                  id="perf-cloth"
                  label="Cloth simulation"
                  description="Capes and loose clothing."
                  impact="+2% CPU off"
                  overridden={overriddenKeys.has("clothSimulation")}
                  previewId="clothSimulation"
                  previewOpen={openPreviewId === "clothSimulation"}
                  onTogglePreview={togglePreview}
                  control={
                    <Switch
                      checked={resolved.clothSimulation}
                      disabled={locked}
                      label="Cloth simulation"
                      testId="deadlock-perf-cloth"
                      onChange={(next) => updateSetting("clothSimulation", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-postdata"
                  label="Skip unchanged entity updates"
                  impact="+3% CPU"
                  overridden={overriddenKeys.has("skipUnchangedEntityCallbacks")}
                  control={
                    <Switch
                      checked={resolved.skipUnchangedEntityCallbacks}
                      disabled={locked}
                      label="Skip unchanged entity updates"
                      testId="deadlock-perf-postdata"
                      onChange={(next) => updateSetting("skipUnchangedEntityCallbacks", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-hud-cache"
                  label="Cache HUD layers"
                  description="Skips redrawing static HUD."
                  impact="+1% render"
                  overridden={overriddenKeys.has("cacheHudLayers")}
                  control={
                    <Switch
                      checked={resolved.cacheHudLayers}
                      disabled={locked}
                      label="Cache HUD layers"
                      testId="deadlock-perf-hud-cache"
                      onChange={(next) => updateSetting("cacheHudLayers", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-ragdoll"
                  label="Hero ragdoll duration"
                  overridden={overriddenKeys.has("ragdollDuration")}
                  control={
                    <Segmented
                      label="Hero ragdoll duration"
                      size="sm"
                      testIdPrefix="deadlock-perf-ragdoll"
                      value={String(resolved.ragdollDuration)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "0s" },
                        { id: "1", label: "1s" },
                        { id: "2", label: "2s" },
                        { id: "5", label: "5s (Stock)" },
                      ]}
                      onChange={(val) => updateSetting("ragdollDuration", Number(val))}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-hp-ticks"
                  label="Health bar ticks"
                  description="Off saves ~1% FPS and pairs with custom HP bars."
                  overridden={overriddenKeys.has("healthBarTickAmount")}
                  control={
                    <Segmented
                      label="Health bar ticks"
                      size="sm"
                      testIdPrefix="deadlock-perf-hpticks"
                      value={String(resolved.healthBarTickAmount)}
                      disabled={locked}
                      options={[
                        { id: String(HEALTH_BAR_TICKS_OFF), label: "Off" },
                        { id: "100", label: "100" },
                        { id: "200", label: "200" },
                        { id: "250", label: "250 (Stock)" },
                        { id: "500", label: "500" },
                      ]}
                      onChange={(val) => updateSetting("healthBarTickAmount", Number(val))}
                    />
                  }
                />
              </div>
            </section>

            <PaneSection id="deadlock-perf-pacing" title="Frame pacing & network">
              <div className="mt-2">
                <div className="perf-row">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label htmlFor="deadlock-fps-slider" className="t-row">
                      Frame rate cap
                    </label>
                    <output
                      htmlFor="deadlock-fps-slider"
                      className="tnum min-w-20 rounded-md border border-edge-strong bg-panel px-3 py-1 text-center text-[15px] font-medium text-ink"
                    >
                      {fpsDisplayLabel}
                    </output>
                  </div>
                  <input
                    id="deadlock-fps-slider"
                    data-testid="deadlock-perf-fps-slider"
                    type="range"
                    min={60}
                    max={1000}
                    step={10}
                    value={resolved.fpsMax === 0 ? 1000 : resolved.fpsMax}
                    disabled={locked}
                    onChange={(event) => updateSetting("fpsMax", Number(event.target.value))}
                    className="range mt-3 block w-full"
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    {[0, 144, 240, 360, 480, 1000].map((cap) => (
                      <button
                        key={cap}
                        type="button"
                        data-testid={`deadlock-perf-fps-${cap}`}
                        disabled={locked}
                        onClick={() => updateSetting("fpsMax", cap)}
                        className={`btn ${resolved.fpsMax === cap ? "btn-primary" : "btn-ghost"}`}
                      >
                        {cap === 0 ? "Uncapped" : cap}
                      </button>
                    ))}
                  </div>
                </div>

                <PerfSettingRow
                  id="perf-low-latency"
                  label="Low latency"
                  description="Reflex / Anti-Lag 2."
                  overridden={overriddenKeys.has("lowLatency")}
                  control={
                    <Segmented
                      label="Low latency"
                      size="sm"
                      testIdPrefix="deadlock-perf-low-latency"
                      value={String(resolved.lowLatency)}
                      disabled={locked}
                      options={[
                        { id: "0", label: "Off" },
                        { id: "1", label: "On" },
                        { id: "2", label: "On + Boost" },
                      ]}
                      onChange={(val) => updateSetting("lowLatency", Number(val))}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-vsync"
                  label="Vertical sync"
                  overridden={overriddenKeys.has("vsync")}
                  control={
                    <Switch
                      checked={resolved.vsync}
                      disabled={locked}
                      label="Vertical sync"
                      testId="deadlock-perf-vsync"
                      onChange={(next) => updateSetting("vsync", next)}
                    />
                  }
                />

                <PerfSettingRow
                  id="perf-rate"
                  label="Network rate"
                  overridden={overriddenKeys.has("networkRate")}
                  control={
                    <Segmented
                      label="Network rate"
                      size="sm"
                      testIdPrefix="deadlock-perf-rate"
                      value={String(resolved.networkRate)}
                      disabled={locked}
                      options={[
                        { id: "786432", label: "786432 (Stock)" },
                        { id: "1000000", label: "1000000" },
                        { id: "196608", label: "196608" },
                      ]}
                      onChange={(val) => updateSetting("networkRate", Number(val))}
                    />
                  }
                />
              </div>
            </PaneSection>
          </div>
        ) : null}

        {view === "tools" ? (
          <div id="deadlock-perf-tools" className="pt-5">
            <div className="perf-row">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <p className="t-row">Dead video.txt lines</p>
                  <p data-testid="deadlock-dead-keys-status" className="t-meta mt-0.5">
                    {deadKeys.length > 0
                      ? `${deadKeys.length} ignored ${
                          deadKeys.length === 1 ? "line" : "lines"
                        } in video.txt.`
                      : "No dead lines in video.txt."}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="deadlock-clean-dead-video"
                  disabled={locked || deadKeys.length === 0}
                  onClick={() => void onCleanDeadVideoKeys()}
                  className="btn btn-ghost"
                >
                  <Trash size={14} aria-hidden="true" />
                  Clean up
                </button>
              </div>
              {deadKeys.length > 0 ? (
                <Disclosure
                  profileId={detail.id}
                  storageKey="deadlock-dead-video-keys"
                  summary={`View ${deadKeys.length} ignored keys`}
                  className="mt-2"
                >
                  <ul className="mt-2 grid gap-1 font-mono text-[12px] text-ink-muted sm:grid-cols-2">
                    {deadKeys.map((key) => (
                      <li key={key}>{key}</li>
                    ))}
                  </ul>
                </Disclosure>
              ) : null}
            </div>

            <div className="perf-row">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <p className="t-row">Import community config or pack</p>
                  <p className="t-meta mt-0.5">
                    gameinfo.gi, video.txt, .cfg, or CompLock .zip pack.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="deadlock-import-config"
                  disabled={locked}
                  onClick={() => void handleStartImport()}
                  className="btn btn-ghost"
                >
                  <FolderPlus size={14} aria-hidden="true" />
                  Import…
                </button>
              </div>
            </div>

            {extraEntries.length > 0 ? (
              <div className="perf-row" data-testid="deadlock-extra-convars-row">
                <Disclosure
                  profileId={detail.id}
                  storageKey="deadlock-extra-convars"
                  summary={`Imported extra ConVars (${extraEntries.length})`}
                >
                  <div className="mt-3 space-y-2">
                    {extraEntries.map(([key, val]) => (
                      <div
                        key={key}
                        className="flex flex-wrap items-center justify-between gap-2 border-b border-edge pb-2 last:border-b-0 last:pb-0"
                      >
                        <span className="font-mono text-[12px] text-ink">
                          {key} <span className="text-ink-muted">= {val}</span>
                        </span>
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => {
                            setDraft((curr) => {
                              const next = { ...(curr.extraConvars ?? {}) };
                              delete next[key];
                              return { ...curr, extraConvars: next };
                            });
                          }}
                          className="btn btn-quiet"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                    <div className="pt-1">
                      <button
                        type="button"
                        data-testid="deadlock-clear-extra-convars"
                        disabled={locked}
                        onClick={() =>
                          setDraft((curr) => ({
                            ...curr,
                            extraConvars: {},
                          }))
                        }
                        className="btn btn-quiet"
                      >
                        Clear all extra ConVars
                      </button>
                    </div>
                  </div>
                </Disclosure>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {dirty ? (
        <ApplyBar
          testId="deadlock-perf-apply"
          status={
            <span data-testid="deadlock-perf-dirty-status">Unsaved changes for {detail.name}</span>
          }
          actionLabel="Apply settings"
          lockedLabel="Close Deadlock to apply"
          running={running}
          locked={locked}
          dirty={dirty}
          extra={
            <button
              type="button"
              data-testid="deadlock-perf-revert"
              disabled={locked}
              onClick={() => setDraft(detail.performance)}
              className="btn btn-ghost"
            >
              Revert
            </button>
          }
          onApply={() => void onSavePerfConfig(draft)}
        />
      ) : null}

      <Modal
        open={importReview !== null && active}
        title={importReview ? `Import from ${importReview.fileName}` : ""}
        description={
          importReview
            ? `Parsed as ${importReview.fileKind}. Review extracted overrides before applying.`
            : undefined
        }
        testId="deadlock-import-review-modal"
        className="fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto sm:p-6"
        onClose={dismissImportReview}
      >
        {importReview ? (
          <div className="mt-4 space-y-4">
            {importReview.pgiSectionWarnings.length > 0 ? (
              <Alert tone="warn" testId="deadlock-import-pgi-warnings">
                <span className="flex flex-col gap-1">
                  {importReview.pgiSectionWarnings.map((warning) => (
                    <span key={warning}>{warning}</span>
                  ))}
                </span>
              </Alert>
            ) : null}

            {importReview.blockedConvars.length > 0 ? (
              <p className="t-meta">
                Skipped blocked ConVars (gameinfo_cannot_override):{" "}
                <span className="font-mono text-ink">{importReview.blockedConvars.join(", ")}</span>
              </p>
            ) : null}

            {importReview.skippedHardwareKeys.length > 0 ? (
              <p className="t-meta">
                Preserved hardware/display keys:{" "}
                <span className="font-mono text-ink">
                  {importReview.skippedHardwareKeys.join(", ")}
                </span>
              </p>
            ) : null}

            {importReview.ignoredKeys.length > 0 ? (
              <p className="t-meta">
                Skipped dead setting.* keys:{" "}
                <span className="font-mono text-ink">{importReview.ignoredKeys.join(", ")}</span>
              </p>
            ) : null}

            {(importReview.packVpks ?? []).length > 0 ? (
              <div className="surface p-3" data-testid="deadlock-import-pack-vpks">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="eyebrow">
                      Mods in pack ({selectedPackVpks.length}/{(importReview.packVpks ?? []).length}
                      )
                    </p>
                    <p className="t-meta mt-0.5">
                      Installed as normal profile mods in Installed mods.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-quiet"
                      disabled={locked}
                      onClick={() =>
                        setSelectedPackVpks(
                          (importReview.packVpks ?? []).map((entry) => entry.archivePath),
                        )
                      }
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="btn btn-quiet"
                      disabled={locked || selectedPackVpks.length === 0}
                      onClick={() => setSelectedPackVpks([])}
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <ul className="mt-2 space-y-2">
                  {(importReview.packVpks ?? []).map((entry) => {
                    const checked = selectedPackVpks.includes(entry.archivePath);
                    return (
                      <li
                        key={entry.archivePath}
                        className="flex flex-wrap items-center justify-between gap-2 border-b border-edge pb-2 last:border-b-0 last:pb-0"
                      >
                        <label className="flex cursor-pointer items-center gap-2 text-[13.5px] font-medium text-ink">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={locked}
                            onChange={(event) => {
                              setSelectedPackVpks((curr) =>
                                event.target.checked
                                  ? [...curr, entry.archivePath]
                                  : curr.filter((p) => p !== entry.archivePath),
                              );
                            }}
                          />
                          <span>{entry.title}</span>
                        </label>
                        <span className="t-meta tnum font-mono">
                          {entry.filesCount} {entry.filesCount === 1 ? "file" : "files"} ·{" "}
                          {formatDeadlockBytes(entry.bytes)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {importReview.matchedSettings.length > 0 ? (
              <div className="surface p-3">
                <p className="eyebrow">Matched settings ({importReview.matchedSettings.length})</p>
                <ul className="mt-2 space-y-2">
                  {importReview.matchedSettings.map((item) => (
                    <li
                      key={`${item.targetFile}:${item.settingId}`}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-edge pb-2 last:border-b-0 last:pb-0"
                    >
                      <span className="t-body">
                        {item.label} <span className="t-meta font-mono">({item.targetFile})</span>
                      </span>
                      <span className="tnum font-mono text-[12px] text-ink-muted">
                        {item.currentValue} →{" "}
                        <strong className="text-ink">{item.importedValue}</strong>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (importReview.packVpks ?? []).length === 0 ? (
              <p className="t-meta">No curated settings matched this file.</p>
            ) : null}

            {Object.keys(importReview.extraConvars).length > 0 ? (
              <div className="surface p-3">
                <label className="flex cursor-pointer items-center gap-2 text-[13.5px] font-medium text-ink">
                  <input
                    type="checkbox"
                    data-testid="deadlock-import-include-extra"
                    checked={includeExtraConvars}
                    onChange={(event) => setIncludeExtraConvars(event.target.checked)}
                  />
                  Also import {Object.keys(importReview.extraConvars).length} extra gameinfo.gi
                  ConVar(s)
                </label>
                <ul className="mt-2 space-y-1 font-mono text-[12px] text-ink-muted">
                  {Object.entries(importReview.extraConvars).map(([k, v]) => (
                    <li key={k}>
                      {k} = {v}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="flex justify-end gap-2 border-t border-edge pt-3">
              <button type="button" className="btn btn-ghost" onClick={dismissImportReview}>
                Cancel
              </button>
              <button
                type="button"
                data-testid="deadlock-import-confirm"
                disabled={
                  locked ||
                  (importReview.matchedSettings.length === 0 &&
                    selectedPackVpks.length === 0 &&
                    (!includeExtraConvars || Object.keys(importReview.extraConvars).length === 0))
                }
                onClick={() => void handleConfirmImport()}
                className="btn btn-primary"
              >
                {(importReview.packVpks ?? []).length > 0
                  ? "Apply imported pack"
                  : "Apply imported overrides"}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
