import type { CSSProperties } from "react";
import type { DeadlockHpBarConfig } from "../../lib/bridge";
import {
  computeHpBarTicks,
  damageTrailDurationMs,
  hpBarClipPath,
} from "../../lib/deadlock-hpbars-ui";
import "./hp-bar.css";

export type HpBarTeam = "enemy" | "ally" | "neutral";

export const HP_BAR_CRITICAL = 0.25;

/** What the game itself paints where no pack is installed. */
const OWN = {
  enemy: { back: "#100F12", line: "rgb(80 2 2 / 0.6)" },
  ally: { back: "rgb(4 37 23)", line: "rgb(4 37 23 / 0.8)" },
  neutral: { back: "#100F12", line: "rgb(4 37 23 / 0.8)" },
};
const NAME = { enemy: "#D96060", ally: "#FFEFD7", neutral: "#C2FFE8" };
const VALUE = { enemy: "#FFA0A0", ally: "#FFEFD7", neutral: "#A0FFE2" };

const px = (value: number) => `calc(var(--u) * ${value})`;

function corners(config: DeadlockHpBarConfig, height: number) {
  return config.shape === "rounded" ? Math.min(9, Math.floor(height / 2)) : 0;
}

/**
 * How far inside the bar's right end the number ends. The game aligns it to the panel around the
 * bar, which the pack keeps at least 100 wide, and moves a hero's bar 13 to the right in there.
 */
function valueInset(config: DeadlockHpBarConfig, team: HpBarTeam, width: number) {
  const panel = config.enabled ? Math.max(100, width + 26) : 100;
  const moved = team === "neutral" ? 0 : 13;
  const margin = (team === "ally" ? 20 : 10) + 4;
  return (width + moved - panel) / 2 + margin;
}

/** Deadlock's bar over a head, with the sizes of the game's own layout. */
export function HpBarVisual({
  config,
  team,
  hp,
  trailHp = hp,
  maxHp,
  shield = 0,
  healAmt = 0,
  wiggling = false,
  recentlyHit = false,
  playerName = "Kestrel",
  heroName = "Wraith",
  scale = 1,
  bare = false,
}: {
  config: DeadlockHpBarConfig;
  team: HpBarTeam;
  hp: number;
  trailHp?: number;
  maxHp: number;
  shield?: number;
  /** Health that is on its way back, drawn after what is there. */
  healAmt?: number;
  wiggling?: boolean;
  recentlyHit?: boolean;
  playerName?: string;
  heroName?: string;
  scale?: number;
  /** Only the bar, for small pictures. */
  bare?: boolean;
}) {
  const own = config.enabled ? null : OWN[team];
  const wide = config.widthPct / 100;
  const tall = config.heightPct / 100;
  const width = Math.round(79 * wide);
  const height = Math.round(18 * tall);
  const border = config.enabled ? config.borderPx : 0;
  const clipPath = hpBarClipPath(config.shape);
  const radius = corners(config, height);
  const critical = team !== "neutral" && hp > 0 && hp / maxHp <= HP_BAR_CRITICAL;
  const edge = critical && config.criticalPulse !== "off" ? "#FF4D4D" : config.borderColor;
  const back = own?.back ?? config.missingBgColor;

  // The game keeps the stock bar's fill inside its slanted plate; the pack's shapes fill it whole.
  const inner: CSSProperties =
    config.shape === "stock"
      ? {
          top: px(Math.max(1, 3.5 * tall)),
          left: px(Math.max(2, 6 * wide)),
          width: px(Math.round(69 * wide)),
          height: px(Math.round(12 * tall)),
          clipPath,
        }
      : { inset: px(border), clipPath, borderRadius: px(Math.max(0, radius - border)) };

  const lost = Math.max(0, trailHp - hp);
  const whole = Math.max(maxHp, hp + healAmt + shield + lost);
  const part = (amount: number) => `${(Math.max(0, amount) / whole) * 100}%`;
  const textured = config.flatFill ? undefined : "";
  const color = { enemy: config.enemyColor, ally: config.allyColor, neutral: config.neutralColor }[
    team
  ];

  const ticks = computeHpBarTicks(maxHp, config.tickAmount, config.tickStyle);
  const many = maxHp >= 4000;
  const line = (major: boolean): CSSProperties => {
    const style = own ? "stock" : config.tickStyle;
    const thick = { full: [1.5, 2.5], subtle: [1, 1.5], stock: many ? [1, 1.5] : [2, 2] };
    const [small, large] = thick[style === "hidden" ? "stock" : style];
    return {
      width: px(major ? large : small),
      height: major || style === "full" ? "100%" : style === "subtle" ? "50%" : px(8 * tall),
      background: own?.line ?? config.borderColor,
      opacity: own ? 1 : style === "full" ? 0.82 : style === "subtle" ? 0.44 : 0.72,
    };
  };

  const shown =
    config.hpValueMode !== "hidden" &&
    (team !== "ally" || config.showAllyHpValue) &&
    (config.hpValueMode === "always" || recentlyHit);
  const dressed = !bare;
  return (
    <div
      className="hpb"
      data-wiggle={(dressed && wiggling && config.damageWiggle) || undefined}
      data-pulse={(dressed && critical && config.criticalPulse === "stock") || undefined}
      style={
        {
          "--u": `${scale}px`,
          "--w": width,
          "--h": height,
          "--name": NAME[team],
          "--enemy": config.enemyColor,
        } as CSSProperties
      }
    >
      {dressed && config.showStaminaPips && team !== "neutral" ? (
        <div className="hpb-pips" aria-hidden="true" data-testid="hp-bar-stamina">
          {[true, true, false].map((full, place) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: three fixed places.
            <svg key={place} viewBox="0 0 8 12" aria-hidden="true">
              <path d="M0 0h3.4L8 6l-4.6 6H0l3.6-6z" fill={full ? color : "#100F12"} />
            </svg>
          ))}
        </div>
      ) : null}
      {dressed && config.heroNameMode !== "hidden" ? (
        <div className="hpb-name">{config.heroNameMode === "hero" ? heroName : playerName}</div>
      ) : null}
      <div className="hpb-bar" data-testid="hp-bar">
        <div
          className="hpb-frame"
          style={{
            clipPath,
            borderRadius: px(radius),
            background: border > 0 && config.shape !== "stock" ? edge : back,
          }}
        >
          <div className="hpb-inner" style={{ ...inner, background: back }}>
            <i data-textured={textured} style={{ width: part(hp), backgroundColor: color }} />
            {healAmt > 0 ? (
              <i
                data-textured={textured}
                style={{ width: part(healAmt), backgroundColor: config.healingColor }}
              />
            ) : null}
            {shield > 0 ? (
              <i style={{ width: part(shield), backgroundColor: config.shieldColor }} />
            ) : null}
            <i
              data-textured={textured}
              style={{
                width: part(lost),
                backgroundColor: config.damageDeltaColor,
                transition:
                  lost > 0
                    ? undefined
                    : `width ${damageTrailDurationMs(config.damageTrailSpeed)}ms linear`,
              }}
            />
          </div>
          {ticks.length > 0 ? (
            <div className="hpb-lines" aria-hidden="true" style={inner}>
              {ticks.map(({ pct, major }) => (
                <i key={pct} style={{ left: `${(pct * maxHp) / whole}%`, ...line(major) }} />
              ))}
            </div>
          ) : null}
          {border > 0 && clipPath && config.shape === "stock" ? (
            <svg
              className="hpb-lines"
              viewBox="0 0 329 90"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path
                d="M329 0V87.5L.4 88V35.6Z"
                fill="none"
                stroke={edge}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
          ) : null}
        </div>
        {dressed && shown ? (
          <span
            className="hpb-value tnum"
            style={{ color: VALUE[team], right: px(valueInset(config, team, width)) }}
          >
            {Math.round(hp)}
          </span>
        ) : null}
      </div>
      {dressed && critical && team === "enemy" && config.criticalPulse !== "off" ? (
        <span className="hpb-critical">Critical</span>
      ) : null}
    </div>
  );
}
