import {
  ClipboardText,
  Copy,
  Crosshair,
  Lightning,
  MagnifyingGlassPlus,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DeadlockCrosshairConfig, DeadlockProfileDetail } from "../../lib/bridge";
import { type CopyFeedback, copyButtonLabel, copyToClipboard } from "../../lib/copy-ui";
import {
  CROSSHAIR_FILL_SWATCHES,
  CROSSHAIR_OUTLINE_SWATCHES,
  CROSSHAIR_STAGE_BACKDROPS,
  type CrosshairBackdropId,
  type CrosshairPreviewZoom,
  cloneDeadlockCrosshairConfig,
  DEADLOCK_CROSSHAIR_LIMITS,
  DEADLOCK_CROSSHAIR_PRESETS,
  DEFAULT_DEADLOCK_HITMARKER_MS,
  type DeadlockCrosshairTab,
  deadlockCrosshairApplyStatus,
  deadlockCrosshairConfigsEqual,
  encodeDeadlockCrosshairCode,
  matchingCrosshairPresetId,
  parseDeadlockCrosshairInput,
  stockDeadlockCrosshairConfig,
} from "../../lib/deadlock-crosshair-ui";
import { normalizeHexInput } from "../../lib/deadlock-hpbars-ui";
import { Alert } from "../ui/Alert";
import { ApplyBar } from "../ui/ApplyBar";
import { OptionTile } from "../ui/OptionTile";
import { PaneSection } from "../ui/PaneSection";
import { Segmented } from "../ui/Segmented";
import { SliderRow } from "../ui/SliderRow";
import { Switch } from "../ui/Switch";

/**
 * Pure SVG Deadlock reticle renderer shared by the interactive preview stage
 * and the compact starter preset thumbnails.
 */
export function DeadlockCrosshairVisual({
  config,
  bloomPx = 0,
  hitmarkerActive = false,
  zoom = 1,
  compact = false,
}: {
  config: DeadlockCrosshairConfig;
  bloomPx?: number;
  hitmarkerActive?: boolean;
  zoom?: CrosshairPreviewZoom;
  compact?: boolean;
}) {
  const size = compact ? 52 : 220;
  const half = size / 2;
  const scale = compact ? 0.65 : zoom;

  const pipOp = config.pipOpacityPct / 100;
  const pipOutOp = config.pipOutlineOpacityPct / 100;
  const dotOp = config.dotOpacityPct / 100;
  const dotOutOp = config.dotOutlineOpacityPct / 100;

  const showPips = config.pipWidth > 0 && config.pipHeight > 0 && (pipOp > 0 || pipOutOp > 0);
  const showDot = config.dotSize > 0 && (dotOp > 0 || dotOutOp > 0);

  // Deadlock adds a base hero gap (~4 px) unless Collapse hero gap is enabled.
  const baseHeroGap = config.pipGapCollapse ? 0 : 4;
  const gap = Math.max(-6, config.pipGap + baseHeroGap + (config.pipGapStatic ? 0 : bloomPx));
  const pw = config.pipWidth;
  const ph = config.pipHeight;
  const pob = config.pipOutlineBorder;
  const pog = config.pipOutlineGap;

  // Four cardinal pip rects around (0, 0) in local reticle coordinates.
  const pips = [
    { id: "top", x: -pw / 2, y: -(gap + ph), w: pw, h: ph },
    { id: "bottom", x: -pw / 2, y: gap, w: pw, h: ph },
    { id: "left", x: -(gap + ph), y: -pw / 2, w: ph, h: pw },
    { id: "right", x: gap, y: -pw / 2, w: ph, h: pw },
  ];

  const dotR = config.dotSize / 2;
  const dob = config.dotOutlineBorder;
  const dog = config.dotOutlineGap;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="xhair-svg"
      aria-hidden="true"
    >
      <g transform={`translate(${half} ${half}) scale(${scale})`}>
        {/* Hitmarker X ticks */}
        {!compact && hitmarkerActive && config.hitMarkerDurationMs > 0 ? (
          <g
            stroke="#FFFFFF"
            strokeWidth={1.6}
            strokeLinecap="round"
            opacity={0.94}
            data-testid="deadlock-xhair-hitmarker"
          >
            <line x1={-12} y1={-12} x2={-6} y2={-6} />
            <line x1={12} y1={-12} x2={6} y2={-6} />
            <line x1={-12} y1={12} x2={-6} y2={6} />
            <line x1={12} y1={12} x2={6} y2={6} />
          </g>
        ) : null}

        {/* Cardinal line outlines */}
        {showPips && pob > 0 && pipOutOp > 0 ? (
          <g fill="none" stroke={config.outlineColor} strokeWidth={pob} opacity={pipOutOp}>
            {pips.map((p) => (
              <rect
                key={`po-${p.id}`}
                x={p.x - pog - pob / 2}
                y={p.y - pog - pob / 2}
                width={p.w + (pog + pob / 2) * 2}
                height={p.h + (pog + pob / 2) * 2}
                shapeRendering="crispEdges"
              />
            ))}
          </g>
        ) : null}

        {/* Cardinal line fills */}
        {showPips && pipOp > 0 ? (
          <g fill={config.color} opacity={pipOp}>
            {pips.map((p) => (
              <rect
                key={`pf-${p.id}`}
                x={p.x}
                y={p.y}
                width={p.w}
                height={p.h}
                shapeRendering="crispEdges"
              />
            ))}
          </g>
        ) : null}

        {/* Center dot outline */}
        {showDot && dob > 0 && dotOutOp > 0 ? (
          <circle
            cx={0}
            cy={0}
            r={dotR + dog + dob / 2}
            fill="none"
            stroke={config.outlineColor}
            strokeWidth={dob}
            opacity={dotOutOp}
          />
        ) : null}

        {/* Center dot fill */}
        {showDot && dotOp > 0 ? (
          <circle cx={0} cy={0} r={dotR} fill={config.color} opacity={dotOp} />
        ) : null}
      </g>
    </svg>
  );
}

function CrosshairColorRow({
  id,
  label,
  value,
  swatches,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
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
      <label htmlFor={`${id}-hex`} className="t-row block">
        {label}
      </label>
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

/**
 * Deadlock Crosshair builder tab inside HUD:
 * - Left sticky live reticle stage over switchable Deadlock map backdrops with
 *   1x/2x zoom, click/button firing bloom & hitmarker test, and share/paste codes.
 * - Right compact inspector (`Presets`, `Lines`, `Dot & hitmarker`).
 * - Applies in-place to `remote/cfg/citadel_hero_settings.lst` (and
 *   `machine_convars.vcfg` for hitmarker duration) with `.orig` revert support.
 */
export function DeadlockCrosshairBuilder({
  detail,
  draft,
  locked,
  running,
  onDraftChange,
  onSave,
}: {
  detail: DeadlockProfileDetail;
  draft: DeadlockCrosshairConfig;
  locked: boolean;
  running: boolean;
  onDraftChange: (next: DeadlockCrosshairConfig) => void;
  onSave: (config: DeadlockCrosshairConfig) => Promise<void>;
}) {
  const [view, setView] = useState<DeadlockCrosshairTab>("presets");
  const [backdropId, setBackdropId] = useState<CrosshairBackdropId>("bright");
  const [zoom, setZoom] = useState<CrosshairPreviewZoom>(1);
  const [bloomPx, setBloomPx] = useState(0);
  const [hitmarkerActive, setHitmarkerActive] = useState(false);
  const [copied, setCopied] = useState<CopyFeedback>("idle");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);

  const bloomTimerRef = useRef<number | null>(null);
  const hitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (bloomTimerRef.current !== null) window.clearTimeout(bloomTimerRef.current);
      if (hitTimerRef.current !== null) window.clearTimeout(hitTimerRef.current);
    };
  }, []);

  const triggerFireTest = useCallback(
    (withHitmarker: boolean) => {
      if (!draft.pipGapStatic) {
        setBloomPx(11);
        if (bloomTimerRef.current !== null) window.clearTimeout(bloomTimerRef.current);
        bloomTimerRef.current = window.setTimeout(() => {
          setBloomPx(0);
          bloomTimerRef.current = null;
        }, 280);
      }
      if (withHitmarker && draft.hitMarkerDurationMs > 0) {
        setHitmarkerActive(true);
        if (hitTimerRef.current !== null) window.clearTimeout(hitTimerRef.current);
        hitTimerRef.current = window.setTimeout(
          () => {
            setHitmarkerActive(false);
            hitTimerRef.current = null;
          },
          Math.max(120, draft.hitMarkerDurationMs),
        );
      }
    },
    [draft.pipGapStatic, draft.hitMarkerDurationMs],
  );

  const dirty = useMemo(
    () => !deadlockCrosshairConfigsEqual(draft, detail.crosshair),
    [draft, detail.crosshair],
  );

  const matchedPresetId = matchingCrosshairPresetId(draft);
  const backdrop =
    CROSSHAIR_STAGE_BACKDROPS.find((b) => b.id === backdropId) ?? CROSSHAIR_STAGE_BACKDROPS[0];

  function patchDraft(patch: Partial<DeadlockCrosshairConfig>) {
    onDraftChange({
      ...draft,
      enabled: true,
      ...patch,
    });
  }

  function applyPreset(presetId: (typeof DEADLOCK_CROSSHAIR_PRESETS)[number]["id"]) {
    const preset = DEADLOCK_CROSSHAIR_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    onDraftChange(cloneDeadlockCrosshairConfig(preset.config));
  }

  function handleApplyPaste() {
    const parsed = parseDeadlockCrosshairInput(pasteText);
    if (!parsed) {
      setPasteError("Paste a DLX1 code, citadel_hero_settings.lst lines, or crosshair convars.");
      return;
    }
    setPasteError(null);
    setPasteOpen(false);
    setPasteText("");
    onDraftChange(parsed);
  }

  const sectionOptions = useMemo(
    () => [
      { id: "presets" as const, label: "Presets" },
      { id: "lines" as const, label: "Lines" },
      { id: "dot" as const, label: "Dot & hit" },
    ],
    [],
  );

  const readoutText = useMemo(() => {
    const parts = [
      draft.pipWidth > 0 && draft.pipHeight > 0 && draft.pipOpacityPct > 0
        ? `Lines ${draft.pipWidth}×${draft.pipHeight} · Gap ${draft.pipGap}`
        : "Lines off",
      draft.dotSize > 0 && draft.dotOpacityPct > 0 ? `Dot ${draft.dotSize}px` : "Dot off",
      draft.pipGapStatic ? "Static" : "Dynamic",
      draft.hitMarkerDurationMs === 0 ? "Hitmarker off" : `Hit ${draft.hitMarkerDurationMs}ms`,
    ];
    return parts.join(" · ");
  }, [draft]);

  const L = DEADLOCK_CROSSHAIR_LIMITS;

  return (
    <div data-testid="deadlock-crosshair-pane" className="hpbar-pane-shell">
      {!detail.crosshairStatus.heroSettingsFound ? (
        <Alert tone="warn" className="mb-4" testId="deadlock-crosshair-no-steam-warning">
          No Deadlock Steam userdata folder was found for this account yet. Saving keeps your
          reticle in this profile; launch Deadlock once and re-apply to write{" "}
          <code>citadel_hero_settings.lst</code>.
        </Alert>
      ) : null}

      <div className="hpbar-workbench">
        {/* Left column: sticky live reticle stage */}
        <div className="hpbar-stage-column">
          <div
            data-testid="deadlock-crosshair-stage"
            data-backdrop={backdrop.id}
            data-zoom={zoom}
            className={`surface hpbar-stage hpbar-stage-3d ${backdrop.id === "neutral" ? "hpbar-stage-neutral" : ""}`}
          >
            {backdrop.imageSrc ? (
              <>
                <img
                  src={backdrop.imageSrc}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  style={{ objectPosition: backdrop.objectPosition ?? "50% 50%" }}
                  className="xhair-stage-bg"
                />
                <div className="xhair-stage-scrim" aria-hidden="true" />
              </>
            ) : null}

            {/* Top stage controls */}
            <div className="hpbar-stage-top">
              <fieldset className="hpbar-stage-pills" aria-label="Crosshair backdrop">
                {CROSSHAIR_STAGE_BACKDROPS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`xhair-backdrop-${item.id}`}
                    aria-pressed={backdropId === item.id}
                    onClick={() => setBackdropId(item.id)}
                    className={`hpbar-stage-pill ${backdropId === item.id ? "hpbar-stage-pill-active" : ""}`}
                  >
                    {item.label}
                  </button>
                ))}
              </fieldset>

              <fieldset className="hpbar-stage-pills" aria-label="Preview zoom">
                {([1, 2] as const).map((z) => (
                  <button
                    key={z}
                    type="button"
                    data-testid={`xhair-zoom-${z}`}
                    aria-pressed={zoom === z}
                    onClick={() => setZoom(z)}
                    className={`hpbar-stage-pill tnum ${zoom === z ? "hpbar-stage-pill-active" : ""}`}
                  >
                    {z === 2 ? <MagnifyingGlassPlus size={12} aria-hidden="true" /> : null}
                    {z}×
                  </button>
                ))}
              </fieldset>
            </div>

            {/* Interactive reticle target area */}
            <button
              type="button"
              data-testid="deadlock-crosshair-fire-area"
              onClick={() => triggerFireTest(true)}
              title="Click to test firing spread and hitmarker"
              aria-label="Test crosshair firing bloom and hitmarker"
              className="xhair-stage-center"
            >
              <DeadlockCrosshairVisual
                config={draft}
                bloomPx={bloomPx}
                hitmarkerActive={hitmarkerActive}
                zoom={zoom}
              />
            </button>

            <div className="hpbar-stage-hint" aria-hidden="true">
              <span>
                {draft.themed
                  ? "Themed hero reticles override basic reticle on supported heroes"
                  : "Click preview to test firing spread and hitmarker"}
              </span>
              <span className="tnum">{draft.enabled ? "Custom" : "Stock"}</span>
            </div>
          </div>

          {/* Interactive action bar */}
          <div className="hpbar-stage-bar">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="xhair-action-fire"
                onClick={() => triggerFireTest(true)}
                className="btn btn-quiet"
              >
                <Crosshair size={13} aria-hidden="true" />
                Test fire
              </button>
              <button
                type="button"
                data-testid="xhair-action-hitmarker"
                disabled={draft.hitMarkerDurationMs === 0}
                onClick={() => triggerFireTest(true)}
                className="btn btn-quiet"
              >
                <Lightning size={13} aria-hidden="true" />
                Hitmarker
              </button>
              <button
                type="button"
                data-testid="xhair-action-copy"
                onClick={async () => {
                  setCopied(await copyToClipboard(encodeDeadlockCrosshairCode(draft)));
                  window.setTimeout(() => setCopied("idle"), 1800);
                }}
                className="btn btn-quiet"
              >
                <Copy size={13} aria-hidden="true" />
                {copyButtonLabel(copied, "Copy code")}
              </button>
              <button
                type="button"
                data-testid="xhair-action-paste-toggle"
                aria-expanded={pasteOpen}
                onClick={() => {
                  setPasteOpen((open) => !open);
                  setPasteError(null);
                }}
                className="btn btn-quiet"
              >
                <ClipboardText size={13} aria-hidden="true" />
                Paste code
              </button>
            </div>

            <span data-testid="deadlock-crosshair-readout" className="t-meta tnum">
              {readoutText}
            </span>
          </div>

          {pasteOpen ? (
            <div className="surface mt-3 p-3" data-testid="xhair-paste-panel">
              <label htmlFor="deadlock-xhair-paste-input" className="t-row block">
                Import reticle code or config lines
              </label>
              <p className="t-meta mt-0.5">
                Accepts <code>DLX1:</code> codes, <code>citadel_hero_settings.lst</code> lines, or{" "}
                <code>citadel_crosshair_*</code> commands.
              </p>
              <textarea
                id="deadlock-xhair-paste-input"
                data-testid="xhair-paste-input"
                rows={3}
                value={pasteText}
                onChange={(e) => {
                  setPasteText(e.target.value);
                  setPasteError(null);
                }}
                placeholder="DLX1:... or crosshair_pip_width = &quot;2&quot;"
                className="input mt-2 w-full font-mono text-[12px]"
              />
              {pasteError ? (
                <p className="mt-1.5 text-[12px] text-warn" role="alert">
                  {pasteError}
                </p>
              ) : null}
              <div className="mt-2.5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPasteOpen(false);
                    setPasteError(null);
                  }}
                  className="btn btn-quiet"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="xhair-paste-apply"
                  disabled={locked || !pasteText.trim()}
                  onClick={handleApplyPaste}
                  className="btn btn-ghost"
                >
                  Load into editor
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* Right column: tabbed reticle inspector */}
        <div className="hpbar-inspector">
          <div className="hpbar-inspector-tabs">
            <Segmented
              label="Crosshair builder sections"
              value={view}
              options={sectionOptions}
              onChange={setView}
            />
          </div>

          {view === "presets" ? (
            <div className="mt-5 space-y-6">
              <PaneSection id="deadlock-xhair-presets" title="Starter presets">
                <div className="hpbar-preset-grid">
                  {DEADLOCK_CROSSHAIR_PRESETS.map((preset) => (
                    <OptionTile
                      key={preset.id}
                      id={`deadlock-xhair-preset-${preset.id}`}
                      name="deadlock-xhair-preset"
                      value={preset.id}
                      testId={`deadlock-xhair-preset-${preset.id}`}
                      title={preset.label}
                      description={preset.detail}
                      selected={matchedPresetId === preset.id}
                      disabled={locked}
                      onSelect={() => applyPreset(preset.id)}
                    >
                      <div className="xhair-preset-swatch" aria-hidden="true">
                        <DeadlockCrosshairVisual config={preset.config} compact />
                      </div>
                    </OptionTile>
                  ))}
                </div>
              </PaneSection>

              <PaneSection id="deadlock-xhair-colors" title="Colors">
                <CrosshairColorRow
                  id="deadlock-xhair-color"
                  label="Fill color"
                  value={draft.color}
                  swatches={CROSSHAIR_FILL_SWATCHES}
                  disabled={locked}
                  onChange={(color) => patchDraft({ color })}
                />
                <CrosshairColorRow
                  id="deadlock-xhair-outline-color"
                  label="Border color"
                  value={draft.outlineColor}
                  swatches={CROSSHAIR_OUTLINE_SWATCHES}
                  disabled={locked}
                  onChange={(outlineColor) => patchDraft({ outlineColor })}
                />
              </PaneSection>

              <PaneSection id="deadlock-xhair-behavior" title="Behavior">
                <div className="hpbar-inspector-row">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <span className="t-row">Reticle motion</span>
                      <p className="t-meta mt-0.5">
                        Static locks pips while firing, zooming, and using abilities.
                      </p>
                    </div>
                    <Segmented
                      label="Reticle motion"
                      size="sm"
                      value={draft.pipGapStatic ? "static" : "dynamic"}
                      options={[
                        { id: "static", label: "Static" },
                        { id: "dynamic", label: "Dynamic" },
                      ]}
                      disabled={locked}
                      onChange={(mode) => patchDraft({ pipGapStatic: mode === "static" })}
                    />
                  </div>
                </div>

                <div className="hpbar-inspector-row">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <span className="t-row">Collapse hero gap</span>
                      <p className="t-meta mt-0.5">
                        Zero out each hero&apos;s default gap so every hero shares the same spacing.
                      </p>
                    </div>
                    <Switch
                      checked={draft.pipGapCollapse}
                      disabled={locked}
                      label="Collapse hero gap"
                      testId="deadlock-xhair-collapse"
                      onChange={(pipGapCollapse) => patchDraft({ pipGapCollapse })}
                    />
                  </div>
                </div>

                <div className="hpbar-inspector-row">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <span className="t-row">Themed hero reticles</span>
                      <p className="t-meta mt-0.5">
                        Use Valve&apos;s hero-specific themed reticles where available.
                      </p>
                    </div>
                    <Switch
                      checked={draft.themed}
                      disabled={locked}
                      label="Themed hero reticles"
                      testId="deadlock-xhair-themed"
                      onChange={(themed) => patchDraft({ themed })}
                    />
                  </div>
                </div>
              </PaneSection>
            </div>
          ) : null}

          {view === "lines" ? (
            <div className="mt-5 space-y-6">
              <PaneSection id="deadlock-xhair-lines-geo" title="Crosshair lines">
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-pip-width"
                    testId="deadlock-xhair-pip-width"
                    label="Line width"
                    value={draft.pipWidth}
                    min={L.pipWidth.min}
                    max={L.pipWidth.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(pipWidth) => patchDraft({ pipWidth })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-pip-height"
                    testId="deadlock-xhair-pip-height"
                    label="Line length"
                    value={draft.pipHeight}
                    min={L.pipHeight.min}
                    max={L.pipHeight.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(pipHeight) => patchDraft({ pipHeight })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-pip-gap"
                    testId="deadlock-xhair-pip-gap"
                    label="Line gap"
                    value={draft.pipGap}
                    min={L.pipGap.min}
                    max={L.pipGap.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(pipGap) => patchDraft({ pipGap })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-pip-opacity"
                    testId="deadlock-xhair-pip-opacity"
                    label="Line opacity"
                    value={draft.pipOpacityPct}
                    min={L.opacityPct.min}
                    max={L.opacityPct.max}
                    step={5}
                    suffix="%"
                    disabled={locked}
                    onChange={(pipOpacityPct) => patchDraft({ pipOpacityPct })}
                  />
                </div>
              </PaneSection>

              <PaneSection id="deadlock-xhair-lines-border" title="Line border">
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-pip-border"
                    testId="deadlock-xhair-pip-border"
                    label="Border thickness"
                    value={draft.pipOutlineBorder}
                    min={L.outlineBorder.min}
                    max={L.outlineBorder.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(pipOutlineBorder) => patchDraft({ pipOutlineBorder })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-pip-border-gap"
                    testId="deadlock-xhair-pip-border-gap"
                    label="Border gap"
                    value={draft.pipOutlineGap}
                    min={L.outlineGap.min}
                    max={L.outlineGap.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(pipOutlineGap) => patchDraft({ pipOutlineGap })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-pip-border-opacity"
                    testId="deadlock-xhair-pip-border-opacity"
                    label="Border opacity"
                    value={draft.pipOutlineOpacityPct}
                    min={L.opacityPct.min}
                    max={L.opacityPct.max}
                    step={5}
                    suffix="%"
                    disabled={locked}
                    onChange={(pipOutlineOpacityPct) => patchDraft({ pipOutlineOpacityPct })}
                  />
                </div>
              </PaneSection>
            </div>
          ) : null}

          {view === "dot" ? (
            <div className="mt-5 space-y-6">
              <PaneSection id="deadlock-xhair-dot-geo" title="Center dot">
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-dot-size"
                    testId="deadlock-xhair-dot-size"
                    label="Dot size"
                    value={draft.dotSize}
                    min={L.dotSize.min}
                    max={L.dotSize.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(dotSize) => patchDraft({ dotSize })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-dot-opacity"
                    testId="deadlock-xhair-dot-opacity"
                    label="Dot opacity"
                    value={draft.dotOpacityPct}
                    min={L.opacityPct.min}
                    max={L.opacityPct.max}
                    step={5}
                    suffix="%"
                    disabled={locked}
                    onChange={(dotOpacityPct) => patchDraft({ dotOpacityPct })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-dot-border"
                    testId="deadlock-xhair-dot-border"
                    label="Dot border"
                    value={draft.dotOutlineBorder}
                    min={L.outlineBorder.min}
                    max={L.outlineBorder.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(dotOutlineBorder) => patchDraft({ dotOutlineBorder })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-dot-border-gap"
                    testId="deadlock-xhair-dot-border-gap"
                    label="Dot border gap"
                    value={draft.dotOutlineGap}
                    min={L.outlineGap.min}
                    max={L.outlineGap.max}
                    step={1}
                    suffix=" px"
                    disabled={locked}
                    onChange={(dotOutlineGap) => patchDraft({ dotOutlineGap })}
                  />
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-dot-border-opacity"
                    testId="deadlock-xhair-dot-border-opacity"
                    label="Dot border opacity"
                    value={draft.dotOutlineOpacityPct}
                    min={L.opacityPct.min}
                    max={L.opacityPct.max}
                    step={5}
                    suffix="%"
                    disabled={locked}
                    onChange={(dotOutlineOpacityPct) => patchDraft({ dotOutlineOpacityPct })}
                  />
                </div>
              </PaneSection>

              <PaneSection id="deadlock-xhair-hitmarker" title="Hitmarker">
                <div className="hpbar-inspector-row">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="t-row">Quick preset</span>
                    <Segmented
                      label="Hitmarker duration preset"
                      size="sm"
                      value={
                        draft.hitMarkerDurationMs === 0
                          ? "off"
                          : draft.hitMarkerDurationMs === DEFAULT_DEADLOCK_HITMARKER_MS
                            ? "stock"
                            : draft.hitMarkerDurationMs === 200
                              ? "long"
                              : "custom"
                      }
                      options={[
                        { id: "off", label: "Off" },
                        { id: "stock", label: "100 ms" },
                        { id: "long", label: "200 ms" },
                      ]}
                      disabled={locked}
                      onChange={(preset) => {
                        const ms = preset === "off" ? 0 : preset === "long" ? 200 : 100;
                        patchDraft({ hitMarkerDurationMs: ms });
                      }}
                    />
                  </div>
                </div>
                <div className="hpbar-inspector-row">
                  <SliderRow
                    id="deadlock-xhair-hitmarker-ms"
                    testId="deadlock-xhair-hitmarker-ms"
                    label="Hitmarker duration"
                    value={draft.hitMarkerDurationMs}
                    min={L.hitMarkerDurationMs.min}
                    max={L.hitMarkerDurationMs.max}
                    step={10}
                    suffix=" ms"
                    disabled={locked}
                    onChange={(hitMarkerDurationMs) => patchDraft({ hitMarkerDurationMs })}
                  />
                  <p className="t-meta mt-1">
                    Writes <code>citadel_crosshair_hit_marker_duration</code> to{" "}
                    <code>machine_convars.vcfg</code>. Set to 0 ms to hide hitmarkers.
                  </p>
                </div>
              </PaneSection>
            </div>
          ) : null}
        </div>
      </div>

      <ApplyBar
        status={deadlockCrosshairApplyStatus(draft, detail.crosshair, detail.crosshairStatus)}
        actionLabel={dirty && !draft.enabled ? "Restore stock" : "Apply crosshair"}
        lockedLabel="Close Deadlock to apply"
        running={running}
        locked={locked}
        dirty={dirty}
        testId="deadlock-crosshair-apply"
        extra={
          dirty ? (
            <button
              type="button"
              data-testid="deadlock-crosshair-discard"
              disabled={locked}
              onClick={() => onDraftChange(cloneDeadlockCrosshairConfig(detail.crosshair))}
              className="btn btn-quiet"
            >
              Discard
            </button>
          ) : null
        }
        onApply={() => void onSave(draft)}
      />
    </div>
  );
}

export function resetDeadlockCrosshairToStock(): DeadlockCrosshairConfig {
  return stockDeadlockCrosshairConfig();
}
