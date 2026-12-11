import {
  ArrowCounterClockwise,
  CameraRotate,
  Crosshair,
  Heart,
  Lightning,
  MagnifyingGlassPlus,
  Shield,
  UsersThree,
} from "@phosphor-icons/react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DeadlockHpBarConfig } from "../../lib/bridge";
import {
  COMBAT_STAGE_BACKDROPS,
  type CombatStageBackdropId,
  type CombatStageHpPool,
  type CombatStageViewMode,
  damageTrailDurationMs,
  hpBarShapeLabel,
} from "../../lib/deadlock-hpbars-ui";
import type { SceneUnitState } from "./HpBarScene3D";
import { type HpBarTeam, HpBarVisual } from "./HpBarVisual";

export { HpBarVisual };

const HpBarScene3D = lazy(() => import("./HpBarScene3D"));

export type CombatDemoKind = "hit" | "burst" | "shield" | "heal" | "critical" | "ally" | "neutral";

export type CombatDemoSignal = {
  seq: number;
  kind: CombatDemoKind;
};

type TargetState = SceneUnitState & {
  scale: number;
  inLineup: boolean;
};

function initialTargets(maxHp: number): TargetState[] {
  return [
    {
      id: "near-enemy",
      team: "enemy",
      playerName: "Kestrel",
      heroName: "Wraith",
      distanceLabel: "10m",
      position: [-2.35, 0, 1.4],
      barHeight: 2.58,
      facingY: 0.32,
      silhouette: "wraith",
      scale: 1,
      inLineup: true,
      hp: Math.round(maxHp * 0.78),
      trailHp: Math.round(maxHp * 0.78),
      shield: Math.round(maxHp * 0.14),
      healAmt: 0,
      wiggling: false,
      wiggleEpoch: 0,
      recentlyHit: false,
    },
    {
      id: "mid-ally",
      team: "ally",
      playerName: "Maren",
      heroName: "Kelvin",
      distanceLabel: "24m",
      position: [0.35, 0, -4.8],
      barHeight: 2.58,
      facingY: -0.14,
      silhouette: "kelvin",
      scale: 0.78,
      inLineup: true,
      hp: Math.round(maxHp * 0.84),
      trailHp: Math.round(maxHp * 0.84),
      shield: Math.round(maxHp * 0.16),
      healAmt: 0,
      wiggling: false,
      wiggleEpoch: 0,
      recentlyHit: false,
    },
    {
      id: "far-critical",
      team: "enemy",
      playerName: "Vex",
      heroName: "Haze",
      distanceLabel: "42m",
      position: [-2.75, 0, -10.8],
      barHeight: 2.6,
      facingY: 0.2,
      silhouette: "haze",
      scale: 0.58,
      inLineup: true,
      hp: Math.round(maxHp * 0.19),
      trailHp: Math.round(maxHp * 0.19),
      shield: 0,
      healAmt: 0,
      wiggling: false,
      wiggleEpoch: 0,
      recentlyHit: false,
    },
    {
      id: "closeup-neutral",
      team: "neutral",
      playerName: "Trooper",
      heroName: "Guardian",
      distanceLabel: "14m",
      position: [2.65, 0, 0.2],
      barHeight: 2.02,
      facingY: -0.35,
      silhouette: "trooper",
      scale: 0.88,
      inLineup: true,
      hp: Math.round(maxHp * 0.82),
      trailHp: Math.round(maxHp * 0.82),
      shield: 0,
      healAmt: 0,
      wiggling: false,
      wiggleEpoch: 0,
      recentlyHit: false,
    },
  ];
}

function detectWebGLSupport(): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  if (
    typeof window.WebGLRenderingContext === "undefined" &&
    typeof window.WebGL2RenderingContext === "undefined"
  ) {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function unitIdForTeam(team: HpBarTeam): string {
  switch (team) {
    case "ally":
      return "mid-ally";
    case "neutral":
      return "closeup-neutral";
    case "enemy":
      return "near-enemy";
  }
}

/**
 * Interactive 3D Deadlock lane stage with real-time world-projected overhead
 * HP bars (`HpBarVisual`), orbit/zoom camera controls, lighting moods, early
 * vs late HP pools, and click-to-hit combat simulation. Falls back cleanly to
 * a flat lineup stage when WebGL is unavailable.
 */
export function HpBarCombatStage({
  config,
  demoSignal,
  active = true,
}: {
  config: DeadlockHpBarConfig;
  demoSignal: CombatDemoSignal | null;
  active?: boolean;
}) {
  const [backdropId, setBackdropId] = useState<CombatStageBackdropId>("bright");
  const [viewMode, setViewMode] = useState<CombatStageViewMode>("lineup");
  const [hpPool, setHpPool] = useState<CombatStageHpPool>(900);
  const [selectedUnitId, setSelectedUnitId] = useState<string>("near-enemy");
  const [targets, setTargets] = useState<TargetState[]>(() => initialTargets(900));
  const [webglReady, setWebglReady] = useState<boolean>(() => detectWebGLSupport());
  const [orbitDirty, setOrbitDirty] = useState(false);
  const [cameraResetSeq, setCameraResetSeq] = useState(0);

  const timersRef = useRef<Map<string, number>>(new Map());
  const lastHandledSeqRef = useRef(0);

  const scheduleKeyed = useCallback((key: string, fn: () => void, delayMs: number) => {
    const existing = timersRef.current.get(key);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    const id = window.setTimeout(() => {
      if (timersRef.current.get(key) === id) {
        timersRef.current.delete(key);
      }
      fn();
    }, delayMs);
    timersRef.current.set(key, id);
  }, []);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current.values()) {
      window.clearTimeout(id);
    }
    timersRef.current.clear();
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
          if (nextHp <= 0) {
            nextHp = Math.round(hpPool * 0.88);
            nextTrail = hpPool;
            nextShield = t.team === "neutral" ? 0 : Math.round(hpPool * 0.12);
          }
          return {
            ...t,
            hp: nextHp,
            trailHp: nextTrail,
            shield: nextShield,
            healAmt: 0,
            wiggling: true,
            wiggleEpoch: t.wiggleEpoch + 1,
            recentlyHit: true,
          };
        }),
      );

      scheduleKeyed(
        `${targetId}:wiggle`,
        () => {
          setTargets((prev) =>
            prev.map((t) => (t.id === targetId ? { ...t, wiggling: false } : t)),
          );
        },
        220,
      );

      scheduleKeyed(
        `${targetId}:trail`,
        () => {
          setTargets((prev) => prev.map((t) => (t.id === targetId ? { ...t, trailHp: t.hp } : t)));
        },
        Math.max(80, trailMs),
      );

      scheduleKeyed(
        `${targetId}:hit`,
        () => {
          setTargets((prev) =>
            prev.map((t) => (t.id === targetId ? { ...t, recentlyHit: false } : t)),
          );
        },
        1700,
      );
    },
    [config.damageTrailSpeed, hpPool, scheduleKeyed],
  );

  const triggerShield = useCallback(
    (targetId: string) => {
      setTargets((prev) =>
        prev.map((t) =>
          t.id === targetId && t.team !== "neutral"
            ? { ...t, shield: Math.round(hpPool * 0.28), healAmt: 0 }
            : t,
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
      scheduleKeyed(
        `${targetId}:heal`,
        () => {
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
        },
        650,
      );
    },
    [hpPool, scheduleKeyed],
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

  const handleSelectAndHit = useCallback(
    (unitId: string) => {
      setSelectedUnitId(unitId);
      applyDamage(unitId, 0.22);
    },
    [applyDamage],
  );

  const handleSelectCloseupTeam = useCallback((team: HpBarTeam) => {
    setSelectedUnitId(unitIdForTeam(team));
  }, []);

  const selectedTarget = useMemo(
    () => targets.find((t) => t.id === selectedUnitId) ?? targets[0],
    [targets, selectedUnitId],
  );
  const closeupTeam: HpBarTeam = selectedTarget.team;
  const activeTargetId = selectedTarget.id;

  // React automatically when the user edits a specific control in the inspector.
  useEffect(() => {
    if (!demoSignal || demoSignal.seq === lastHandledSeqRef.current) return;
    lastHandledSeqRef.current = demoSignal.seq;
    switch (demoSignal.kind) {
      case "hit":
        applyDamage(activeTargetId, 0.22);
        break;
      case "burst":
        applyDamage(activeTargetId, 0.34);
        break;
      case "shield":
        if (selectedTarget.team !== "neutral") {
          triggerShield(activeTargetId);
        }
        break;
      case "heal":
        triggerHeal(activeTargetId);
        break;
      case "critical":
        if (viewMode === "closeup") {
          setSelectedUnitId("near-enemy");
          triggerCritical("near-enemy");
        } else {
          triggerCritical("far-critical");
        }
        break;
      case "ally":
        setSelectedUnitId("mid-ally");
        break;
      case "neutral":
        setViewMode("closeup");
        setSelectedUnitId("closeup-neutral");
        break;
    }
  }, [
    demoSignal,
    activeTargetId,
    selectedTarget.team,
    viewMode,
    applyDamage,
    triggerShield,
    triggerHeal,
    triggerCritical,
  ]);

  const backdrop =
    COMBAT_STAGE_BACKDROPS.find((item) => item.id === backdropId) ?? COMBAT_STAGE_BACKDROPS[0];

  const shieldUnavailable = selectedTarget.team === "neutral";

  const readoutText = useMemo(() => {
    if (!config.enabled) return "Stock Deadlock defaults";
    const ticksText =
      config.tickStyle === "hidden" || config.tickAmount === 0
        ? "No ticks"
        : `${config.tickAmount} HP ticks`;
    const wiggleText = config.damageWiggle ? "Wiggle on" : "Steady";
    return `${hpBarShapeLabel(config.shape)} · ${config.widthPct}%×${config.heightPct}% · ${ticksText} · ${wiggleText}`;
  }, [config]);

  const handleWebglUnavailable = useCallback(() => {
    setWebglReady(false);
  }, []);

  return (
    <div data-testid="deadlock-hpbar-stage-wrap" className="hpbar-stage-column">
      <div
        data-testid="deadlock-hpbar-stage"
        data-backdrop={backdrop.id}
        data-view={viewMode}
        data-renderer={webglReady ? "3d" : "fallback"}
        className={`surface hpbar-stage hpbar-stage-3d ${backdrop.id === "neutral" ? "hpbar-stage-neutral" : ""}`}
      >
        {/* Top overlay controls: lighting moods on left, pool + camera view on right */}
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
                Lane
              </button>
              <button
                type="button"
                data-testid="hpbar-view-closeup"
                aria-pressed={viewMode === "closeup"}
                onClick={() => setViewMode("closeup")}
                className={`hpbar-stage-pill ${viewMode === "closeup" ? "hpbar-stage-pill-active" : ""}`}
              >
                <MagnifyingGlassPlus size={12} aria-hidden="true" />
                Close-up
              </button>
            </fieldset>

            {webglReady && orbitDirty ? (
              <button
                type="button"
                data-testid="hpbar-camera-reset"
                onClick={() => setCameraResetSeq((n) => n + 1)}
                title="Reset 3D camera angle"
                className="hpbar-stage-pill hpbar-stage-pill-standalone"
              >
                <CameraRotate size={13} aria-hidden="true" />
                Reset view
              </button>
            ) : null}
          </div>
        </div>

        {/* Unit selector strip in Close-up mode */}
        {viewMode === "closeup" ? (
          <div className="hpbar-stage-subbar">
            <fieldset className="hpbar-stage-pills" aria-label="Close-up unit type">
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
                  onClick={() => handleSelectCloseupTeam(item.id)}
                  className={`hpbar-stage-pill ${closeupTeam === item.id ? "hpbar-stage-pill-active" : ""}`}
                >
                  {item.label}
                </button>
              ))}
            </fieldset>
          </div>
        ) : null}

        {/* Interactive 3D Three.js lane scene (with clean fallback when WebGL is unavailable) */}
        {webglReady ? (
          <Suspense fallback={<div className="hpbar-3d-loading" aria-hidden="true" />}>
            <HpBarScene3D
              config={config}
              units={targets}
              hpPool={hpPool}
              backdropId={backdropId}
              viewMode={viewMode}
              selectedUnitId={selectedUnitId}
              active={active}
              cameraResetSeq={cameraResetSeq}
              onSelectAndHit={handleSelectAndHit}
              onOrbitDirtyChange={setOrbitDirty}
              onWebglUnavailable={handleWebglUnavailable}
            />
          </Suspense>
        ) : viewMode === "lineup" ? (
          <div className="hpbar-lineup">
            {targets.map((target) => (
              <button
                key={target.id}
                type="button"
                data-testid={`hpbar-target-${target.id}`}
                onClick={() => handleSelectAndHit(target.id)}
                title={`Click to deal damage to ${target.heroName}`}
                aria-label={`Deal damage to ${target.team} ${target.heroName} (${target.hp} of ${hpPool} HP)`}
                className={`hpbar-target hpbar-target-${target.id} ${target.id === selectedUnitId ? "hpbar-target-selected" : ""}`}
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
                    wiggleEpoch={target.wiggleEpoch}
                    recentlyHit={target.recentlyHit}
                    playerName={target.playerName}
                    heroName={target.heroName}
                  />
                </div>
                <span className="hpbar-silhouette" aria-hidden="true" />
                <span className="hpbar-depth-tag tnum">
                  {target.team === "ally"
                    ? "Ally"
                    : target.team === "neutral"
                      ? "Neutral"
                      : "Enemy"}{" "}
                  · {target.distanceLabel}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="hpbar-closeup">
            <button
              type="button"
              data-testid="hpbar-closeup-target"
              onClick={() => handleSelectAndHit(selectedTarget.id)}
              title="Click to deal damage"
              aria-label={`Deal damage to ${selectedTarget.team} ${selectedTarget.heroName} (${selectedTarget.hp} of ${hpPool} HP)`}
              className="hpbar-closeup-hit"
            >
              <div className="hpbar-closeup-zoom">
                <HpBarVisual
                  config={config}
                  team={selectedTarget.team}
                  hp={selectedTarget.hp}
                  trailHp={selectedTarget.trailHp}
                  maxHp={hpPool}
                  shield={selectedTarget.shield}
                  healAmt={selectedTarget.healAmt}
                  wiggling={selectedTarget.wiggling}
                  wiggleEpoch={selectedTarget.wiggleEpoch}
                  recentlyHit={selectedTarget.recentlyHit}
                  playerName={selectedTarget.playerName}
                  heroName={selectedTarget.heroName}
                />
              </div>
            </button>
          </div>
        )}

        {/* Bottom hint inside 3D viewport */}
        {webglReady ? (
          <div className="hpbar-stage-hint" aria-hidden="true">
            <span>Drag to orbit · Scroll to zoom · Click unit to hit</span>
            <span className="tnum">
              {selectedTarget.heroName} · {selectedTarget.hp}/{hpPool} HP
            </span>
          </div>
        ) : null}
      </div>

      {/* Interactive combat toolbar */}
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
            disabled={shieldUnavailable}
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
