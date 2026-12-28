import { useEffect, useRef, useState } from "react";
import { HP_BAR_CRITICAL, type HpBarTeam, HpBarVisual } from "../components/deadlock/HpBarVisual";
import type { DeadlockHpBarConfig } from "../lib/bridge";
import type { SceneMoment, ScenePlay } from "./moments";

type Health = {
  team: HpBarTeam;
  hp: number;
  /** Where the damage flash still reaches. */
  trail: number;
  shield: number;
  heal: number;
  hit: boolean;
  shaking: boolean;
};

const WHOLE = 1650;
const REST: Health = {
  team: "enemy",
  hp: Math.round(WHOLE * 0.78),
  trail: Math.round(WHOLE * 0.78),
  shield: Math.round(WHOLE * 0.14),
  heal: 0,
  hit: false,
  shaking: false,
};
const DAMAGE: Partial<Record<SceneMoment, number>> = { hit: 0.22, burst: 0.4 };
const HEALED = 0.18;
/** The game shows the number this long after the last hit. */
const NUMBER_MS = 1800;
/** How long the bar stays as it was left before it goes back to rest. */
const REST_MS = 3600;

function hurt(from: Health, share: number): Health {
  const full = from.hp / WHOLE <= share ? { ...REST, team: from.team } : from;
  const damage = Math.round(WHOLE * share);
  const taken = Math.min(full.shield, damage);
  return {
    ...full,
    heal: 0,
    hp: full.hp - (damage - taken),
    trail: Math.max(full.hp, full.trail),
    shield: full.shield - taken,
    hit: true,
    shaking: true,
  };
}

function start(moment: SceneMoment, from: Health): Health {
  const share = DAMAGE[moment];
  if (share !== undefined) return hurt(from, share);
  switch (moment) {
    case "shield":
      return { ...REST, shield: Math.round(WHOLE * 0.34) };
    case "heal": {
      const hp = Math.round(WHOLE * 0.5);
      return { ...REST, hp, trail: hp, shield: 0, heal: Math.round(WHOLE * HEALED) };
    }
    case "critical": {
      const hp = Math.round(WHOLE * HP_BAR_CRITICAL * 0.65);
      return { ...REST, hp, trail: hp, shield: 0, hit: true };
    }
    case "ally":
      return { ...REST, team: "ally", hit: true };
    case "neutral":
      return { ...REST, team: "neutral", shield: 0, hit: true };
    default:
      return from;
  }
}

/** The bar as drafted, at rest until a moment is played on it. */
export function HpBarLive({
  config,
  play,
  heroName,
  scale = 1,
}: {
  config: DeadlockHpBarConfig;
  play: ScenePlay | null;
  heroName: string;
  /** Screen pixels for one of the game's pixels at 1080p. */
  scale?: number;
}) {
  const [health, setHealth] = useState(REST);
  const timers = useRef<number[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `seq` plays the same moment again.
  useEffect(() => {
    if (!play || play.moment === "fire") return;
    for (const timer of timers.current) window.clearTimeout(timer);
    const later = (ms: number, change: (from: Health) => Health) =>
      window.setTimeout(() => setHealth(change), ms);
    setHealth((from) => start(play.moment, from));
    timers.current = [
      later(140, (from) => ({ ...from, trail: from.hp })),
      later(420, (from) => ({ ...from, shaking: false })),
      later(700, (from) => ({
        ...from,
        hp: from.hp + from.heal,
        trail: from.hp + from.heal,
        heal: 0,
      })),
      later(NUMBER_MS, (from) => ({ ...from, hit: false })),
      later(REST_MS, () => REST),
    ];
  }, [play?.seq]);
  useEffect(
    () => () => {
      for (const timer of timers.current) window.clearTimeout(timer);
    },
    [],
  );
  return (
    <HpBarVisual
      config={config}
      team={health.team}
      hp={health.hp}
      trailHp={health.trail}
      maxHp={WHOLE}
      shield={health.shield}
      healAmt={health.heal}
      recentlyHit={health.hit}
      wiggling={health.shaking}
      heroName={heroName}
      scale={scale}
    />
  );
}
