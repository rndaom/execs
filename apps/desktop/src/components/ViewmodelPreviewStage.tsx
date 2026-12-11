import { nearestViewmodelStop, type ViewmodelFovStop } from "../lib/tf2-previews-math";

export type ViewmodelCaptureFrames = {
  background: string;
  rightNormal: Record<ViewmodelFovStop, string>;
  rightMin: Record<ViewmodelFovStop, string>;
  leftNormal: Record<ViewmodelFovStop, string>;
  leftMin: Record<ViewmodelFovStop, string>;
};

/**
 * Live first-person TF2 viewmodel stage driven directly by the In game
 * controls: viewmodel FOV, Draw viewmodel, Min viewmodels, Left-handed
 * viewmodels, and Transparent viewmodels.
 */
export function ViewmodelPreviewStage({
  viewmodelFov,
  draw,
  minmode,
  flip,
  transparent,
  frames,
}: {
  viewmodelFov: number;
  draw: boolean;
  minmode: boolean;
  flip: boolean;
  transparent: boolean;
  frames: ViewmodelCaptureFrames;
}) {
  const stop = nearestViewmodelStop(viewmodelFov);
  const bank = flip
    ? minmode
      ? frames.leftMin
      : frames.leftNormal
    : minmode
      ? frames.rightMin
      : frames.rightNormal;
  const activeSrc = bank[stop];

  const statusParts: string[] = [];
  if (!draw) {
    statusParts.push("Hidden");
  } else {
    statusParts.push(`FOV ${Math.round(viewmodelFov)}°`);
    statusParts.push(minmode ? "Min viewmodels" : "Standard height");
    if (flip) statusParts.push("Left-handed");
    if (transparent) statusParts.push("Transparent");
  }

  return (
    <div data-testid="viewmodel-preview-stage" className="mb-5">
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
    </div>
  );
}
