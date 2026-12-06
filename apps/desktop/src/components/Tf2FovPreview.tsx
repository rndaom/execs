import {
  tf2ActualHorizontalFov,
  tf2FovGainPct,
  tf2FovZoomScale,
  tf2StockFramePct,
} from "../lib/tf2-previews-math";

/**
 * Interactive TF2 World FOV stage: optically zooms a 90° capture so 75° crops
 * tightly to stock framing and higher fov_desired values pull back to reveal
 * wider peripheral awareness, with a subtle 75° stock reference frame.
 */
export function Tf2FovPreview({
  worldFov,
  weaponFov,
  imageSrc,
}: {
  worldFov: number;
  weaponFov: number;
  imageSrc: string;
}) {
  const zoom = tf2FovZoomScale(worldFov);
  const stockPct = tf2StockFramePct(worldFov);
  const gainPct = tf2FovGainPct(worldFov);
  const horiz16x9 = tf2ActualHorizontalFov(worldFov);
  const isWide = gainPct > 0;

  return (
    <aside
      className="surface hero-preview mt-6 self-start overflow-hidden"
      aria-label="Field of view values"
      data-testid="tf2-fov-preview"
    >
      <div className="fov-stage border-0 rounded-none border-b border-edge">
        <img
          src={imageSrc}
          alt="TF2 World field of view preview on pl_upward"
          data-testid="tf2-fov-image"
          data-zoom={zoom.toFixed(3)}
          draggable={false}
          style={{ transform: `scale(${zoom.toFixed(4)})` }}
          className="fov-image h-full w-full object-cover select-none"
        />
        {isWide ? (
          <div
            data-testid="tf2-fov-stock-frame"
            className="fov-stock-frame"
            style={{ width: `${stockPct}%`, height: `${stockPct}%` }}
          >
            <span className="fov-stock-label">75° stock</span>
          </div>
        ) : null}
        <span className="before-after-tag before-after-tag-left tnum">{Math.round(worldFov)}°</span>
        <span className="before-after-tag before-after-tag-right tnum">
          {isWide ? `+${gainPct}% wider` : "Stock"}
        </span>
      </div>

      <div className="p-4">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="t-section">Field of view</h2>
          <span className="t-meta tnum">~{horiz16x9}° on 16:9</span>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-edge pt-3">
          <div>
            <dt className="t-meta">World</dt>
            <dd className="tnum t-row mt-0.5">{worldFov}°</dd>
          </div>
          <div>
            <dt className="t-meta">Weapon</dt>
            <dd className="tnum t-row mt-0.5">{weaponFov}°</dd>
          </div>
        </dl>
      </div>
    </aside>
  );
}
