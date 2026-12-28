import { useEffect, useMemo } from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { insideDeadlockEmblem } from "../../../apps/desktop/src/lib/deadlock-emblem";
import { insideTf2Emblem } from "../../../apps/desktop/src/lib/tf2-emblem";
import { loadInter } from "./fonts";
import { theme } from "./theme";
import { Wordmark } from "./Wordmark";

/** A game's emblem as a centred halftone of dots in its color. */
export function EmblemHalftone({
  size,
  spacing = 14,
  game = "tf2",
}: {
  size: number;
  spacing?: number;
  game?: "tf2" | "deadlock";
}) {
  const inside = game === "deadlock" ? insideDeadlockEmblem : insideTf2Emblem;
  const dots = useMemo(() => {
    const radius = size / 2;
    const scale = 11 / (radius * 0.86);
    const third = spacing / 3;
    const out: { x: number; y: number; r: number; a: number }[] = [];
    for (let y = spacing / 2; y < size; y += spacing) {
      for (let x = spacing / 2; x < size; x += spacing) {
        const dx = x - radius;
        const dy = y - radius;
        const distance = Math.hypot(dx, dy);
        if (distance > radius) continue;
        let hits = 0;
        for (let sy = -1; sy <= 1; sy += 1) {
          for (let sx = -1; sx <= 1; sx += 1) {
            if (inside((dx + sx * third) * scale, (dy + sy * third) * scale)) hits += 1;
          }
        }
        const fade = 1 - distance / radius;
        if (hits > 0)
          out.push({ x, y, r: 2.9 * (0.45 + 0.55 * (hits / 9)), a: 0.5 + 0.5 * (hits / 9) });
        else if (fade > 0.05) out.push({ x, y, r: 1.1, a: 0.1 * fade });
      }
    }
    return out;
  }, [size, spacing, inside]);
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {dots.map((dot) => (
        <circle
          key={`${dot.x}-${dot.y}`}
          cx={dot.x}
          cy={dot.y}
          r={dot.r}
          fill={dot.r <= 1.2 ? theme.ink : game === "deadlock" ? theme.deadlock : theme.brand}
          opacity={dot.a}
        />
      ))}
    </svg>
  );
}

/** What 0.4.0 adds, biggest first. */
const HIGHLIGHTS = [
  ["A new Home", "Your classes and your own view, live."],
  ["Deadlock", "Heroes, HUD, crosshair, mods, binds and graphics."],
  ["Undo", "Take back your last changes, one by one."],
  ["Mods from GameBanana", "See one on the class or hero before you use it."],
  ["mastercomfig", "Add it to a profile, or take it out again."],
  ["Faster switching", "Most of all with a large HUD or many files."],
] as const;

/** Both Homes, cut to the scene above the bottom row. */
function Home({
  src,
  left,
  scale,
  crop,
}: {
  src: string;
  left: number;
  scale: number;
  crop: { x: number; y: number };
}) {
  return (
    <div
      style={{
        position: "absolute",
        left,
        top: 206,
        width: 692,
        height: 384,
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: `0 0 0 1px ${theme.edgeStrong}`,
      }}
    >
      <Img
        src={staticFile(`captures/${src}.png`)}
        style={{
          position: "absolute",
          left: -crop.x * scale,
          top: -crop.y * scale,
          width: 1440 * scale,
          height: 900 * scale,
        }}
      />
    </div>
  );
}

/** The 0.4.0 announcement graphic (release-0.4.0-x.png). */
export function Announcement() {
  useEffect(() => {
    void loadInter();
  }, []);
  return (
    <AbsoluteFill style={{ background: theme.bg, fontFamily: theme.font, color: theme.ink }}>
      <div style={{ position: "absolute", left: 96, top: 82, display: "flex" }}>
        <Wordmark size={76} />
      </div>
      <div
        style={{
          position: "absolute",
          right: 96,
          top: 68,
          fontSize: 92,
          fontWeight: 700,
          letterSpacing: "-0.045em",
          lineHeight: 1,
        }}
      >
        0.4.0
      </div>
      <Home src="home-team" left={96} scale={0.5} crop={{ x: 28, y: 62 }} />
      <Home src="dl-hero" left={812} scale={0.62} crop={{ x: 162, y: 64 }} />
      <div
        style={{
          position: "absolute",
          left: 96,
          right: 96,
          top: 626,
          display: "grid",
          gridTemplateColumns: "1fr 1fr 1fr",
          columnGap: 40,
          rowGap: 18,
        }}
      >
        {HIGHLIGHTS.map(([title, line]) => (
          <div key={title}>
            <div style={{ fontSize: 25, fontWeight: 600, letterSpacing: "-0.01em" }}>{title}</div>
            <div style={{ marginTop: 5, fontSize: 18, lineHeight: 1.35, color: theme.inkMuted }}>
              {line}
            </div>
          </div>
        ))}
      </div>
      <div
        style={{
          position: "absolute",
          left: 96,
          right: 96,
          bottom: 44,
          display: "flex",
          justifyContent: "space-between",
          fontSize: 20,
          color: theme.inkFaint,
        }}
      >
        <span>Free and open source for Windows and Linux</span>
        <span>github.com/rndaom/execs</span>
      </div>
    </AbsoluteFill>
  );
}
