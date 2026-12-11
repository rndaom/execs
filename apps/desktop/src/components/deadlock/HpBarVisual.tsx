import { type CSSProperties, useMemo } from "react";
import type { DeadlockHpBarConfig } from "../../lib/bridge";
import {
  computeHpBarTicks,
  damageTrailDurationMs,
  hpBarClipPath,
} from "../../lib/deadlock-hpbars-ui";

export type HpBarTeam = "enemy" | "ally" | "neutral";

function teamFillColor(config: DeadlockHpBarConfig, team: HpBarTeam): string {
  switch (team) {
    case "enemy":
      return config.enemyColor;
    case "ally":
      return config.allyColor;
    case "neutral":
      return config.neutralColor;
  }
}

/**
 * Pure visual Deadlock overhead HP bar renderer shared by the 3D scene
 * overlays, the non-WebGL fallback stage, and compact preset swatches.
 */
export function HpBarVisual({
  config,
  team,
  hp,
  trailHp,
  maxHp,
  shield = 0,
  healAmt = 0,
  wiggling = false,
  wiggleEpoch = 0,
  recentlyHit = false,
  playerName = "Kestrel",
  heroName = "Wraith",
  compact = false,
}: {
  config: DeadlockHpBarConfig;
  team: HpBarTeam;
  hp: number;
  trailHp: number;
  maxHp: number;
  shield?: number;
  healAmt?: number;
  wiggling?: boolean;
  wiggleEpoch?: number;
  recentlyHit?: boolean;
  playerName?: string;
  heroName?: string;
  compact?: boolean;
}) {
  const baseW = compact ? 74 : 104;
  const baseH = compact ? 11 : 18;
  const widthPx = Math.round((baseW * config.widthPct) / 100);
  const heightPx = Math.max(compact ? 7 : 10, Math.round((baseH * config.heightPct) / 100));

  const fillPct = Math.max(0, Math.min(100, (hp / maxHp) * 100));
  const trailPct = Math.max(fillPct, Math.min(100, (trailHp / maxHp) * 100));
  const healEndPct = Math.min(100, ((hp + healAmt) / maxHp) * 100);
  const shieldPct = Math.max(0, Math.min(100, (shield / maxHp) * 100));
  const isCritical = team === "enemy" && hp > 0 && hp / maxHp <= 0.24;

  const clipPath = hpBarClipPath(config.shape);
  const borderRadius =
    config.shape === "rounded"
      ? `${Math.round(heightPx / 2)}px`
      : config.shape === "flat"
        ? "1px"
        : "0px";
  const effectiveBorderPx = compact ? Math.min(config.borderPx, 1) : config.borderPx;

  const ticks = useMemo(
    () => computeHpBarTicks(maxHp, config.tickAmount, config.tickStyle),
    [maxHp, config.tickAmount, config.tickStyle],
  );

  const showName = !compact && config.heroNameMode !== "hidden";
  const displayName = config.heroNameMode === "hero" ? heroName : playerName;

  const showNumber =
    !compact &&
    config.hpValueMode !== "hidden" &&
    (team === "ally"
      ? config.showAllyHpValue && (config.hpValueMode === "always" || recentlyHit)
      : config.hpValueMode === "always" || recentlyHit);

  const critBorder = isCritical && config.criticalPulse !== "off" ? "#FF4444" : config.borderColor;
  const critClass =
    !compact && isCritical && config.criticalPulse === "stock"
      ? "hpbar-crit-pulse"
      : !compact && isCritical && config.criticalPulse === "steady"
        ? "hpbar-crit-steady"
        : "";
  const wiggleClass =
    !compact && wiggling && config.damageWiggle
      ? wiggleEpoch % 2 === 0
        ? "hpbar-wiggle-a"
        : "hpbar-wiggle-b"
      : "";

  const frameStyle: CSSProperties = {
    width: `${widthPx}px`,
    height: `${heightPx}px`,
    borderRadius,
    ...(clipPath
      ? {
          clipPath,
          backgroundColor: effectiveBorderPx > 0 ? critBorder : "transparent",
          padding: `${effectiveBorderPx}px`,
        }
      : {
          border: effectiveBorderPx > 0 ? `${effectiveBorderPx}px solid ${critBorder}` : "none",
          backgroundColor: config.missingBgColor,
        }),
  };

  const innerStyle: CSSProperties = {
    borderRadius:
      config.shape === "rounded"
        ? `${Math.max(0, Math.round(heightPx / 2) - effectiveBorderPx)}px`
        : "0px",
    ...(clipPath ? { clipPath } : {}),
    backgroundColor: config.missingBgColor,
  };

  const fillColor = teamFillColor(config, team);
  const trailMs = damageTrailDurationMs(config.damageTrailSpeed);

  return (
    <div className={`hpbar-unit ${wiggleClass} ${critClass}`.trim()}>
      {showName ? (
        <div className="hpbar-meta-row">
          <span className="hpbar-name">{displayName}</span>
          {config.showStaminaPips ? (
            <span className="hpbar-stamina" aria-hidden="true">
              <span className="hpbar-pip" />
              <span className="hpbar-pip" />
              <span className="hpbar-pip hpbar-pip-empty" />
            </span>
          ) : null}
        </div>
      ) : !compact && config.showStaminaPips ? (
        <div className="hpbar-meta-row justify-center">
          <span className="hpbar-stamina" aria-hidden="true">
            <span className="hpbar-pip" />
            <span className="hpbar-pip" />
            <span className="hpbar-pip hpbar-pip-empty" />
          </span>
        </div>
      ) : null}

      <div className="hpbar-row-wrap">
        <div className="hpbar-frame" style={frameStyle}>
          <div className="hpbar-inner" style={innerStyle}>
            {/* Damage delta trail */}
            <div
              className="hpbar-layer hpbar-delta"
              style={{
                width: `${trailPct}%`,
                backgroundColor: config.damageDeltaColor,
                transitionDuration: `${trailMs}ms`,
              }}
            />

            {/* Active heal preview sliver */}
            {healAmt > 0 ? (
              <div
                className="hpbar-layer"
                style={{
                  width: `${healEndPct}%`,
                  backgroundColor: config.healingColor,
                }}
              />
            ) : null}

            {/* Primary HP fill */}
            <div
              className={`hpbar-layer ${config.flatFill ? "" : "hpbar-textured"}`.trim()}
              style={{
                width: `${fillPct}%`,
                backgroundColor: fillColor,
              }}
            />

            {/* Shield / barrier overlay */}
            {shieldPct > 0 ? (
              <div
                className="hpbar-layer hpbar-shield"
                style={{
                  left: `${Math.min(fillPct, 100 - shieldPct)}%`,
                  width: `${shieldPct}%`,
                  backgroundColor: config.shieldColor,
                }}
              />
            ) : null}

            {/* Breakpoint tick lines */}
            {ticks.length > 0 ? (
              <div className="hpbar-ticks" aria-hidden="true">
                {ticks.map((tick) => {
                  const fullHeight = config.tickStyle === "full" || tick.major;
                  const tickHeight = fullHeight
                    ? "100%"
                    : config.tickStyle === "subtle"
                      ? "46%"
                      : "58%";
                  const tickWidth =
                    config.tickStyle === "subtle"
                      ? tick.major
                        ? "1.5px"
                        : "1px"
                      : tick.major
                        ? "2px"
                        : "1.5px";
                  const tickOpacity =
                    config.tickStyle === "subtle"
                      ? 0.44
                      : config.tickStyle === "full"
                        ? 0.82
                        : 0.72;
                  return (
                    <span
                      key={tick.pct}
                      className="hpbar-tick"
                      style={{
                        left: `${tick.pct}%`,
                        width: tickWidth,
                        height: tickHeight,
                        backgroundColor: config.borderColor,
                        opacity: tickOpacity,
                      }}
                    />
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>

        {showNumber ? (
          <span
            className="hpbar-value tnum"
            style={{
              color: team === "enemy" ? "#FFD0D0" : team === "neutral" ? "#C2FFE8" : "#F2EFEB",
            }}
          >
            {hp}
          </span>
        ) : null}
      </div>

      {!compact && isCritical && config.criticalPulse !== "off" ? (
        <span className="hpbar-low-tag" aria-hidden="true">
          LOW
        </span>
      ) : null}
    </div>
  );
}
