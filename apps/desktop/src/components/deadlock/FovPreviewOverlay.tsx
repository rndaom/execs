import {
  effectiveAspectRatio,
  estimatedHorizontalFov,
  fovZoomScale,
  horizontalGainPct,
  stockFrameWidthPct,
} from "../../lib/deadlock-perf-ui";

/**
 * Interactive Field of View preview: optically zooms the wide capture so
 * Stock 16:9 crops tightly to the stock frame and higher r_aspectratio values
 * zoom out to reveal wider peripheral framing, with a subtle dashed 16:9 guide
 * when wider than stock.
 */
export function FovPreviewOverlay({
  aspectRatio,
  imageSrc,
}: {
  aspectRatio: number;
  imageSrc?: string;
}) {
  const effective = effectiveAspectRatio(aspectRatio);
  const stockWidthPct = stockFrameWidthPct(aspectRatio);
  const gainPct = horizontalGainPct(aspectRatio);
  const horizFov = estimatedHorizontalFov(aspectRatio);
  const zoom = fovZoomScale(aspectRatio);
  const isWide = gainPct > 0;

  return (
    <div data-testid="deadlock-fov-preview" className="mt-4">
      <div className="surface fov-stage">
        {imageSrc ? (
          <img
            src={imageSrc}
            alt="Field of view preview"
            data-testid="deadlock-fov-image"
            data-zoom={zoom.toFixed(3)}
            draggable={false}
            style={{ transform: `scale(${zoom.toFixed(4)})` }}
            className="fov-image h-full w-full object-cover select-none"
          />
        ) : (
          <div className="fov-grid" aria-hidden="true">
            <div className="fov-horizon" />
            <div className="fov-reticle" />
          </div>
        )}

        {isWide ? (
          <div
            data-testid="deadlock-fov-stock-frame"
            className="fov-stock-frame"
            style={{ width: `${stockWidthPct}%`, height: `${stockWidthPct}%` }}
          >
            <span className="fov-stock-label">16:9</span>
          </div>
        ) : null}
      </div>

      <div className="tnum mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-muted">
        <span>
          <strong className="font-medium text-ink">{effective.toFixed(2)}:1</strong> · ~{horizFov}°
          horizontal FOV
        </span>
        <span data-testid="deadlock-fov-gain" className={isWide ? "text-brand font-medium" : ""}>
          {isWide ? `+${gainPct}% wider than stock` : "Stock 16:9"}
        </span>
      </div>
    </div>
  );
}
