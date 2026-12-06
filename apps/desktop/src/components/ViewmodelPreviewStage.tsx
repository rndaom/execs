import { lazy, Suspense, useEffect, useState } from "react";
import type { DecodedSourceModel } from "../lib/bridge";
import { invokeErrorMessage } from "../lib/bridge";
import { skinFamilyLabel, TF2_VIEWMODEL_PRESETS } from "../lib/model-viewer-ui";
import { nearestViewmodelStop, type ViewmodelFovStop } from "../lib/tf2-previews-math";
import { Segmented } from "./ui/Segmented";
import { Loading } from "./ui/Spinner";

const SourceModelCanvas = lazy(() => import("./SourceModelCanvas"));

export type ViewmodelCaptureFrames = {
  background: string;
  rightNormal: Record<ViewmodelFovStop, string>;
  rightMin: Record<ViewmodelFovStop, string>;
  leftNormal: Record<ViewmodelFovStop, string>;
  leftMin: Record<ViewmodelFovStop, string>;
};

type StageMode = "capture" | "model3d";
type CameraView = "firstPerson" | "orbit";
type ModelVisibility = "shown" | "hands" | "hidden";

/**
 * Live first-person TF2 viewmodel stage driven directly by the In game
 * controls: viewmodel FOV, Draw viewmodel, Min viewmodels, Left-handed
 * viewmodels, and Transparent viewmodels. Supports both real in-game TF2
 * captures and an interactive 3D Source model viewport decoded directly from
 * the player's own TF2 install.
 */
export function ViewmodelPreviewStage({
  viewmodelFov,
  draw,
  minmode,
  flip,
  transparent,
  frames,
  loadStockModel,
}: {
  viewmodelFov: number;
  draw: boolean;
  minmode: boolean;
  flip: boolean;
  transparent: boolean;
  frames: ViewmodelCaptureFrames;
  /** Optional local TF2 3D model loader; enables the interactive 3D view mode. */
  loadStockModel?: (modelPath: string) => Promise<DecodedSourceModel>;
}) {
  const [mode, setMode] = useState<StageMode>("capture");
  const [presetId, setPresetId] = useState(TF2_VIEWMODEL_PRESETS[0].id);
  const [skinIndex, setSkinIndex] = useState(0);
  const [cameraView, setCameraView] = useState<CameraView>("firstPerson");
  const [visibility, setVisibility] = useState<ModelVisibility>("shown");
  const [decoded, setDecoded] = useState<DecodedSourceModel | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activePreset =
    TF2_VIEWMODEL_PRESETS.find((p) => p.id === presetId) ?? TF2_VIEWMODEL_PRESETS[0];

  useEffect(() => {
    if (mode !== "model3d" || !loadStockModel) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadStockModel(activePreset.modelPath)
      .then((model) => {
        if (cancelled) return;
        setDecoded(model);
        setSkinIndex((prev) => (prev < model.skinFamilies.length ? prev : 0));
      })
      .catch((err) => {
        if (!cancelled) {
          setDecoded(null);
          setError(invokeErrorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, loadStockModel, activePreset.modelPath]);

  const stop = nearestViewmodelStop(viewmodelFov);
  const bank = flip
    ? minmode
      ? frames.leftMin
      : frames.leftNormal
    : minmode
      ? frames.rightMin
      : frames.rightNormal;
  const activeSrc = bank[stop];

  const effectiveVisibility: ModelVisibility = draw ? visibility : "hidden";

  const statusParts: string[] = [];
  if (!draw) {
    statusParts.push("Hidden");
  } else {
    statusParts.push(`FOV ${Math.round(viewmodelFov)}°`);
    statusParts.push(minmode ? "Min viewmodels" : "Standard height");
    if (flip) statusParts.push("Left-handed");
    if (transparent) statusParts.push("Transparent");
    if (mode === "model3d" && visibility === "hands") statusParts.push("Hands only");
  }

  return (
    <div data-testid="viewmodel-preview-stage" className="mb-5 space-y-2.5">
      {loadStockModel ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented<StageMode>
            label="Preview mode"
            size="sm"
            testIdPrefix="viewmodel-stage-mode"
            value={mode}
            options={[
              { id: "capture", label: "In-game capture" },
              { id: "model3d", label: "3D model" },
            ]}
            onChange={setMode}
          />
          {mode === "model3d" ? (
            <div className="flex flex-wrap items-center gap-2">
              <label className="sr-only" htmlFor="viewmodel-3d-weapon">
                Weapon model
              </label>
              <select
                id="viewmodel-3d-weapon"
                data-testid="viewmodel-3d-weapon"
                value={activePreset.id}
                onChange={(e) => setPresetId(e.target.value)}
                className="field py-1 pr-7 pl-2.5 text-[12px] text-ink"
              >
                {TF2_VIEWMODEL_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.classLabel} — {preset.weaponLabel}
                  </option>
                ))}
              </select>
              {decoded && decoded.skinFamilies.length > 1 ? (
                <Segmented<string>
                  label="Team skin"
                  size="sm"
                  testIdPrefix="viewmodel-3d-skin"
                  value={String(skinIndex)}
                  options={decoded.skinFamilies.slice(0, 2).map((_, idx) => ({
                    id: String(idx),
                    label: skinFamilyLabel(idx, decoded.skinFamilies.length),
                  }))}
                  onChange={(v) => setSkinIndex(Number(v))}
                />
              ) : null}
              <Segmented<ModelVisibility>
                label="Viewmodel parts"
                size="sm"
                testIdPrefix="viewmodel-3d-parts"
                value={effectiveVisibility}
                options={[
                  { id: "shown", label: "All" },
                  { id: "hands", label: "Hands" },
                  { id: "hidden", label: "Off" },
                ]}
                onChange={setVisibility}
              />
              <Segmented<CameraView>
                label="Camera angle"
                size="sm"
                testIdPrefix="viewmodel-3d-camera"
                value={cameraView}
                options={[
                  { id: "firstPerson", label: "First-person" },
                  { id: "orbit", label: "Orbit" },
                ]}
                onChange={setCameraView}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {mode === "model3d" && loadStockModel ? (
        <div className="surface viewmodel-stage">
          {loading ? (
            <div className="flex h-full items-center justify-center">
              <Loading>Loading {activePreset.weaponLabel}…</Loading>
            </div>
          ) : error ? (
            <div className="flex h-full items-center justify-center px-6 text-center">
              <p className="t-meta text-warn">{error}</p>
            </div>
          ) : decoded ? (
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center">
                  <Loading>Starting 3D viewer…</Loading>
                </div>
              }
            >
              <SourceModelCanvas
                model={decoded}
                skinIndex={skinIndex}
                viewmodelMode={{
                  firstPerson: cameraView === "firstPerson",
                  fov: viewmodelFov,
                  minmode,
                  flip,
                  transparent,
                  visibility: effectiveVisibility,
                }}
                className="h-full w-full border-0"
                testId="viewmodel-3d-canvas"
              />
            </Suspense>
          ) : null}

          <span
            className="before-after-tag before-after-tag-left"
            data-testid="viewmodel-preview-tag"
          >
            {statusParts.join(" · ")}
          </span>
          <span className="before-after-tag before-after-tag-right">
            Drag to orbit · Scroll to zoom
          </span>
        </div>
      ) : (
        <div className="surface viewmodel-stage">
          <img
            src={frames.background}
            alt="TF2 first-person sightline on pl_upward without a viewmodel"
            draggable={false}
            className="h-full w-full object-cover select-none"
          />
          {draw ? (
            <img
              src={activeSrc}
              alt={`Soldier Rocket Launcher viewmodel at ${stop}° FOV${minmode ? " in minmode" : ""}${flip ? ", left-handed" : ""}${transparent ? ", transparent" : ""}`}
              data-testid="viewmodel-preview-weapon"
              data-stop={stop}
              data-minmode={minmode ? "true" : "false"}
              data-flip={flip ? "true" : "false"}
              data-transparent={transparent ? "true" : "false"}
              draggable={false}
              style={{ opacity: transparent ? 0.56 : 1 }}
              className="viewmodel-stage-layer h-full w-full object-cover select-none"
            />
          ) : null}

          <span
            className="before-after-tag before-after-tag-left"
            data-testid="viewmodel-preview-tag"
          >
            {statusParts.join(" · ")}
          </span>
          {draw && Math.abs(viewmodelFov - stop) > 1 ? (
            <span className="before-after-tag before-after-tag-right tnum">
              Nearest capture: {stop}°
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
