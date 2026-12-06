import {
  ArrowCounterClockwise,
  Crosshair,
  Heart,
  Lightning,
  MagnifyingGlassPlus,
  Shield,
  UsersThree,
} from "@phosphor-icons/react";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DeadlockHpBarConfig } from "../../lib/bridge";
import {
  COMBAT_STAGE_BACKDROPS,
  type CombatStageBackdropId,
  type CombatStageHpPool,
  type CombatStageViewMode,
  computeHpBarTicks,
  damageTrailDurationMs,
  hpBarClipPath,
  hpBarShapeLabel,
} from "../../lib/deadlock-hpbars-ui";

export type CombatDemoKind = "hit" | "burst" | "shield" | "heal" | "critical" | "ally" | "neutral";

export type CombatDemoSignal = {
  seq: number;
  kind: CombatDemoKind;
};

type TargetTeam = "enemy" | "ally" | "neutral";

type TargetState = {
  id: string;
  team: TargetTeam;
  playerName: string;
  heroName: string;
  distanceLabel: string;
  scale: number;
  hp: number;
  trailHp: number;
  shield: number;
  healAmt: number;
  wiggling: boolean;
  recentlyHit: boolean;
};

function initialTargets(maxHp: number): TargetState[] {
  return [
    {
      id: "near-enemy",
      team: "enemy",
      playerName: "Kestrel",
      heroName: "Wraith",
      distanceLabel: "10m · Near",
      scale: 1,
      hp: Math.round(maxHp * 0.78),
      trailHp: Math.round(maxHp * 0.78),
      shield: Math.round(maxHp * 0.14),
      healAmt: 0,
      wiggling: false,
      recentlyHit: false,
    },
    {
      id: "mid-ally",
      team: "ally",
      playerName: "Maren",
      heroName: "Kelvin",
      distanceLabel: "24m · Mid",
      scale: 0.78,
      hp: Math.round(maxHp * 0.84),
      trailHp: Math.round(maxHp * 0.84),
      shield: Math.round(maxHp * 0.16),
      healAmt: 0,
      wiggling: false,
      recentlyHit: false,
    },
    {
      id: "far-critical",
      team: "enemy",
      playerName: "Vex",
      heroName: "Haze",
      distanceLabel: "42m · Far",
      scale: 0.58,
      hp: Math.round(maxHp * 0.19),
      trailHp: Math.round(maxHp * 0.19),
      shield: 0,
      healAmt: 0,
      wiggling: false,
      recentlyHit: false,
    },
  ];
}

function teamFillColor(config: DeadlockHpBarConfig, team: TargetTeam): string {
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
 * Pure visual bar renderer shared by the Live Combat Strip (full interactive
 * targets + 2x close-up) and the compact one-line preset swatches.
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
  recentlyHit = false,
  playerName = "Kestrel",
  heroName = "Wraith",
  compact = false,
}: {
  config: DeadlockHpBarConfig;
  team: TargetTeam;
  hp: number;
  trailHp: number;
  maxHp: number;
  shield?: number;
  healAmt?: number;
  wiggling?: boolean;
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
  const wiggleClass = !compact && wiggling && config.damageWiggle ? "hpbar-wiggle" : "";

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

/**
 * Interactive "Live Combat Strip" stage:
 * - Near / Mid / Far real-perspective lineup + 2x Close-up inspection toggle
 * - Switchable Deadlock lighting plates (Bright lane, Dark alley, Busy fight, Neutral)
 * - Early (900 HP) vs Late (3,200 HP) tick density toggle
 * - Click-to-hit live combat simulation + auto-reactive responses when controls change
 */
export function HpBarCombatStage({
  config,
  demoSignal,
}: {
  config: DeadlockHpBarConfig;
  demoSignal: CombatDemoSignal | null;
}) {
  const [backdropId, setBackdropId] = useState<CombatStageBackdropId>("bright");
  const [viewMode, setViewMode] = useState<CombatStageViewMode>("lineup");
  const [hpPool, setHpPool] = useState<CombatStageHpPool>(900);
  const [closeupTeam, setCloseupTeam] = useState<TargetTeam>("enemy");
  const [targets, setTargets] = useState<TargetState[]>(() => initialTargets(900));

  const timersRef = useRef<number[]>([]);

  const schedule = useCallback((fn: () => void, delayMs: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, delayMs);
    timersRef.current.push(id);
  }, []);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const resetTargets = useCallback(
    (pool: CombatStageHpPool = hpPool) => {
      clearTimers();
      setTargets(initialTargets(pool));
    },
    [clearTimers, hpPool],
  );

  const changeHpPool = useCallback(
    (nextPool: CombatStageHpPool) => {
      setHpPool(nextPool);
      clearTimers();
      setTargets(initialTargets(nextPool));
    },
    [clearTimers],
  );

  const applyDamage = useCallback(
    (targetId: string, pctDamage: number) => {
      const dmg = Math.max(40, Math.round(hpPool * pctDamage));
      const trailMs = damageTrailDurationMs(config.damageTrailSpeed);
      setTargets((prev) =>
        prev.map((t) => {
          if (t.id !== targetId) return t;
          const shieldHit = Math.min(t.shield, dmg);
          const hpHit = dmg - shieldHit;
          let nextHp = t.hp - hpHit;
          let nextTrail = t.hp;
          let nextShield = t.shield - shieldHit;
          // Loop cleanly back to full if a target is finished off.
          if (nextHp <= 0) {
            nextHp = Math.round(hpPool * 0.88);
            nextTrail = hpPool;
            nextShield = Math.round(hpPool * 0.12);
          }
          return {
            ...t,
            hp: nextHp,
            trailHp: nextTrail,
            shield: nextShield,
            healAmt: 0,
            wiggling: true,
            recentlyHit: true,
          };
        }),
      );

      schedule(() => {
        setTargets((prev) => prev.map((t) => (t.id === targetId ? { ...t, wiggling: false } : t)));
      }, 220);

      schedule(
        () => {
          setTargets((prev) => prev.map((t) => (t.id === targetId ? { ...t, trailHp: t.hp } : t)));
        },
        Math.max(80, trailMs),
      );

      schedule(() => {
        setTargets((prev) =>
          prev.map((t) => (t.id === targetId ? { ...t, recentlyHit: false } : t)),
        );
      }, 1700);
    },
    [config.damageTrailSpeed, hpPool, schedule],
  );

  const triggerShield = useCallback(
    (targetId: string) => {
      setTargets((prev) =>
        prev.map((t) =>
          t.id === targetId ? { ...t, shield: Math.round(hpPool * 0.28), healAmt: 0 } : t,
        ),
      );
    },
    [hpPool],
  );

  const triggerHeal = useCallback(
    (targetId: string) => {
      const heal = Math.round(hpPool * 0.18);
      setTargets((prev) =>
        prev.map((t) => {
          if (t.id !== targetId) return t;
          const baseHp = t.hp > hpPool * 0.8 ? Math.round(hpPool * 0.56) : t.hp;
          return { ...t, hp: baseHp, trailHp: baseHp, healAmt: heal };
        }),
      );
      schedule(() => {
        setTargets((prev) =>
          prev.map((t) =>
            t.id === targetId
              ? {
                  ...t,
                  hp: Math.min(hpPool, t.hp + t.healAmt),
                  trailHp: Math.min(hpPool, t.hp + t.healAmt),
                  healAmt: 0,
                }
              : t,
          ),
        );
      }, 650);
    },
    [hpPool, schedule],
  );

  const triggerCritical = useCallback(
    (targetId: string) => {
      const low = Math.round(hpPool * 0.16);
      setTargets((prev) =>
        prev.map((t) =>
          t.id === targetId
            ? { ...t, hp: low, trailHp: low, shield: 0, healAmt: 0, recentlyHit: true }
            : t,
        ),
      );
    },
    [hpPool],
  );

  const activeTargetId =
    viewMode === "closeup" ? (closeupTeam === "ally" ? "mid-ally" : "near-enemy") : "near-enemy";

  // React automatically when the user edits a specific control below the stage.
  useEffect(() => {
    if (!demoSignal) return;
    switch (demoSignal.kind) {
      case "hit":
        applyDamage(activeTargetId, 0.22);
        break;
      case "burst":
        applyDamage(activeTargetId, 0.34);
        break;
      case "shield":
        triggerShield(activeTargetId);
        break;
      case "heal":
        triggerHeal(activeTargetId);
        break;
      case "critical":
        triggerCritical(viewMode === "closeup" ? activeTargetId : "far-critical");
        break;
      case "ally":
        setCloseupTeam("ally");
        break;
      case "neutral":
        setCloseupTeam("neutral");
        break;
    }
  }, [
    demoSignal,
    activeTargetId,
    viewMode,
    applyDamage,
    triggerShield,
    triggerHeal,
    triggerCritical,
  ]);

  const backdrop =
    COMBAT_STAGE_BACKDROPS.find((item) => item.id === backdropId) ?? COMBAT_STAGE_BACKDROPS[0];

  const closeupSource =
    targets.find((t) => t.id === (closeupTeam === "ally" ? "mid-ally" : "near-enemy")) ??
    targets[0];

  const readoutText = useMemo(() => {
    if (!config.enabled) return "Stock Deadlock defaults";
    const ticksText =
      config.tickStyle === "hidden" || config.tickAmount === 0
        ? "No ticks"
        : `${config.tickAmount} HP ticks`;
    const wiggleText = config.damageWiggle ? "Wiggle on" : "Steady";
    return `${hpBarShapeLabel(config.shape)} · ${config.widthPct}%×${config.heightPct}% · ${ticksText} · ${wiggleText}`;
  }, [config]);

  return (
    <div data-testid="deadlock-hpbar-stage-wrap" className="mt-4">
      <div
        data-testid="deadlock-hpbar-stage"
        data-backdrop={backdrop.id}
        data-view={viewMode}
        className={`surface hpbar-stage ${backdrop.id === "neutral" ? "hpbar-stage-neutral" : ""}`}
      >
        {backdrop.imageSrc ? (
          <>
            <img
              src={backdrop.imageSrc}
              alt=""
              aria-hidden="true"
              draggable={false}
              style={{ objectPosition: backdrop.objectPosition ?? "50% 50%" }}
              className="hpbar-stage-bg"
            />
            <div className="hpbar-stage-scrim" aria-hidden="true" />
          </>
        ) : null}

        {/* Top overlay controls: lighting plates on left, view + HP pool on right */}
        <div className="hpbar-stage-top">
          <fieldset className="hpbar-stage-pills" aria-label="Stage lighting">
            {COMBAT_STAGE_BACKDROPS.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`hpbar-backdrop-${item.id}`}
                aria-pressed={backdropId === item.id}
                onClick={() => setBackdropId(item.id)}
                className={`hpbar-stage-pill ${backdropId === item.id ? "hpbar-stage-pill-active" : ""}`}
              >
                {item.label}
              </button>
            ))}
          </fieldset>

          <div className="flex flex-wrap items-center gap-1.5">
            <fieldset className="hpbar-stage-pills" aria-label="Target max HP">
              {([900, 3200] as const).map((pool) => (
                <button
                  key={pool}
                  type="button"
                  data-testid={`hpbar-pool-${pool}`}
                  aria-pressed={hpPool === pool}
                  onClick={() => changeHpPool(pool)}
                  className={`hpbar-stage-pill tnum ${hpPool === pool ? "hpbar-stage-pill-active" : ""}`}
                >
                  {pool === 900 ? "900 HP" : "3,200 HP"}
                </button>
              ))}
            </fieldset>

            <fieldset className="hpbar-stage-pills" aria-label="Stage view">
              <button
                type="button"
                data-testid="hpbar-view-lineup"
                aria-pressed={viewMode === "lineup"}
                onClick={() => setViewMode("lineup")}
                className={`hpbar-stage-pill ${viewMode === "lineup" ? "hpbar-stage-pill-active" : ""}`}
              >
                <UsersThree size={12} aria-hidden="true" />
                Lineup
              </button>
              <button
                type="button"
                data-testid="hpbar-view-closeup"
                aria-pressed={viewMode === "closeup"}
                onClick={() => setViewMode("closeup")}
                className={`hpbar-stage-pill ${viewMode === "closeup" ? "hpbar-stage-pill-active" : ""}`}
              >
                <MagnifyingGlassPlus size={12} aria-hidden="true" />
                2×
              </button>
            </fieldset>
          </div>
        </div>

        {/* Main stage area */}
        {viewMode === "lineup" ? (
          <div className="hpbar-lineup">
            {targets.map((target) => (
              <button
                key={target.id}
                type="button"
                data-testid={`hpbar-target-${target.id}`}
                onClick={() => applyDamage(target.id, 0.22)}
                title={`Click to deal damage to ${target.heroName}`}
                className={`hpbar-target hpbar-target-${target.id}`}
              >
                <div className="hpbar-target-scale" style={{ transform: `scale(${target.scale})` }}>
                  <HpBarVisual
                    config={config}
                    team={target.team}
                    hp={target.hp}
                    trailHp={target.trailHp}
                    maxHp={hpPool}
                    shield={target.shield}
                    healAmt={target.healAmt}
                    wiggling={target.wiggling}
                    recentlyHit={target.recentlyHit}
                    playerName={target.playerName}
                    heroName={target.heroName}
                  />
                </div>
                <span className="hpbar-silhouette" aria-hidden="true" />
                <span className="hpbar-depth-tag tnum">
                  {target.team === "ally" ? "Ally" : "Enemy"} · {target.distanceLabel}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="hpbar-closeup">
            <fieldset className="hpbar-stage-pills mb-5" aria-label="Close-up unit type">
              {(
                [
                  { id: "enemy", label: "Enemy" },
                  { id: "ally", label: "Ally" },
                  { id: "neutral", label: "Neutral" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`hpbar-closeup-role-${item.id}`}
                  aria-pressed={closeupTeam === item.id}
                  onClick={() => setCloseupTeam(item.id)}
                  className={`hpbar-stage-pill ${closeupTeam === item.id ? "hpbar-stage-pill-active" : ""}`}
                >
                  {item.label}
                </button>
              ))}
            </fieldset>

            <button
              type="button"
              data-testid="hpbar-closeup-target"
              onClick={() => applyDamage(closeupSource.id, 0.22)}
              title="Click to deal damage"
              className="hpbar-closeup-hit"
            >
              <div className="hpbar-closeup-zoom">
                <HpBarVisual
                  config={config}
                  team={closeupTeam}
                  hp={closeupSource.hp}
                  trailHp={closeupSource.trailHp}
                  maxHp={hpPool}
                  shield={closeupTeam === "neutral" ? 0 : closeupSource.shield}
                  healAmt={closeupSource.healAmt}
                  wiggling={closeupSource.wiggling}
                  recentlyHit={closeupSource.recentlyHit}
                  playerName={closeupTeam === "neutral" ? "Trooper" : closeupSource.playerName}
                  heroName={closeupTeam === "neutral" ? "Guardian" : closeupSource.heroName}
                />
              </div>
            </button>
          </div>
        )}
      </div>

      {/* Interactive combat footer */}
      <div className="hpbar-stage-bar">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="hpbar-action-hit"
            onClick={() => applyDamage(activeTargetId, 0.22)}
            className="btn btn-quiet"
          >
            <Crosshair size={13} aria-hidden="true" />
            Hit
          </button>
          <button
            type="button"
            data-testid="hpbar-action-burst"
            onClick={() => applyDamage(activeTargetId, 0.4)}
            className="btn btn-quiet"
          >
            <Lightning size={13} aria-hidden="true" />
            Burst
          </button>
          <button
            type="button"
            data-testid="hpbar-action-shield"
            onClick={() => triggerShield(activeTargetId)}
            className="btn btn-quiet"
          >
            <Shield size={13} aria-hidden="true" />
            Shield
          </button>
          <button
            type="button"
            data-testid="hpbar-action-heal"
            onClick={() => triggerHeal(activeTargetId)}
            className="btn btn-quiet"
          >
            <Heart size={13} aria-hidden="true" />
            Heal
          </button>
          <button
            type="button"
            data-testid="hpbar-action-reset"
            onClick={() => resetTargets()}
            className="btn btn-quiet"
          >
            <ArrowCounterClockwise size={13} aria-hidden="true" />
            Reset
          </button>
        </div>

        <span data-testid="hpbar-stage-readout" className="t-meta tnum">
          {readoutText}
        </span>
      </div>
    </div>
  );
}
