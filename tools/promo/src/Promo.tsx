import { useEffect, useRef } from "react";
import {
  AbsoluteFill,
  Audio,
  getStaticFiles,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
} from "remotion";
import rawTargets from "../public/captures/targets.json";
import { DotField, type FieldMotion } from "./DotField";
import { loadInter } from "./fonts";
import {
  CAPTURE,
  type CameraKey,
  centre,
  fit,
  grow,
  type Rect,
  type Reveal,
  type Shot,
  Stage,
} from "./Stage";
import { useSettledLayout } from "./settled";
import { theme } from "./theme";
import { at, type EventName, easeInOut, easeOut, on, popScale, ramp, TILE_FRAMES } from "./timing";
import { Wordmark } from "./Wordmark";

const targets = rawTargets as unknown as Record<string, Record<string, Rect>>;
const T = (shot: string, mark: string): Rect => {
  const rect = targets[shot]?.[mark];
  if (!rect) throw new Error(`Missing capture target ${shot}.${mark}; run pnpm capture.`);
  return rect;
};
/** Where the click that led to a capture landed. */
const clickOf = (shot: string) => centre(T(shot, "click"));

const STATIC = new Set(getStaticFiles().map((file) => file.name));
const hasFile = (name: string) => STATIC.has(name);

/**
 * The nine classes in the team capture, left to right, and the upright strips
 * that cut the line-up between them.
 */
const CLASSES = [
  "Scout",
  "Soldier",
  "Pyro",
  "Demoman",
  "Heavy",
  "Engineer",
  "Medic",
  "Sniper",
  "Spy",
] as const;
const STRIP_EDGES = [50, 214, 361, 504, 638, 802, 926, 1074, 1238, 1390];
const STRIP_TOP = 316;
const STRIP_HEIGHT = 330;

const WORDS = ["Skins", "HUDs", "Crosshairs", "Viewmodels", "Binds", "Hit sounds", "Mods"];

// ------------------------------------------------------------------ type

/** A title whose full stop is the execs dot. */
function DotTitle({
  text,
  size,
  dotAt,
  frame,
  weight = 600,
  accent = theme.brand,
}: {
  text: string;
  size: number;
  dotAt: number;
  frame: number;
  weight?: number;
  accent?: string;
}) {
  const dot = Math.max(10, size * 0.2);
  // The dot stays with the last word, so it never wraps onto a line alone.
  const split = text.lastIndexOf(" ");
  return (
    <span
      style={{
        fontFamily: theme.font,
        fontWeight: weight,
        fontSize: size,
        letterSpacing: "-0.03em",
        lineHeight: 1.08,
        color: theme.ink,
      }}
    >
      {text.slice(0, split + 1)}
      <span style={{ whiteSpace: "nowrap" }}>
        {text.slice(split + 1)}
        <span
          style={{
            display: "inline-block",
            width: dot,
            height: dot,
            borderRadius: dot,
            marginLeft: size * 0.07,
            background: accent,
            transform: `scale(${popScale(frame, dotAt, 9, 1.45)})`,
          }}
        />
      </span>
    </span>
  );
}

function Caption({
  frame,
  title,
  from,
  to,
  accent,
}: {
  frame: number;
  title: string;
  from: number;
  to: number;
  accent?: string;
}) {
  if (frame < from || frame >= to) return null;
  const enter = ramp(frame, from, 12);
  const leave = ramp(frame, to - 5, 5, easeInOut);
  return (
    <div
      style={{
        position: "absolute",
        left: 100,
        width: 460,
        top: 0,
        bottom: 60,
        display: "flex",
        alignItems: "center",
        opacity: enter * (1 - leave),
      }}
    >
      <div style={{ transform: `translateY(${(1 - enter) * 26 - leave * 12}px)` }}>
        <DotTitle text={title} size={56} dotAt={from + 8} frame={frame} accent={accent} />
      </div>
    </div>
  );
}

/** The steps an act visits, with the current one marked by a gliding dot. */
function Rail({
  frame,
  items: steps,
  until,
  accent = theme.brand,
}: {
  frame: number;
  items: readonly (readonly [number, string])[];
  until: number;
  accent?: string;
}) {
  const start = steps[0][0];
  if (frame < start - 2 || frame >= until + 6) return null;
  const show = ramp(frame, start, 10) * (1 - ramp(frame, until, 6));
  let active = 0;
  for (let i = 0; i < steps.length; i += 1) if (steps[i][0] <= frame) active = i;
  const glide = ramp(frame, steps[active][0], 10, easeInOut);
  const position = active === 0 ? 0 : active - 1 + glide;
  return (
    <div
      style={{
        position: "absolute",
        left: 100,
        bottom: 108,
        display: "flex",
        flexDirection: "column",
        gap: 12,
        opacity: show,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 9 + position * 34,
          width: 8,
          height: 8,
          borderRadius: 8,
          background: accent,
        }}
      />
      {steps.map(([, label], index) => (
        <div
          key={label}
          style={{
            marginLeft: 22,
            height: 22,
            fontFamily: theme.font,
            fontSize: 18,
            fontWeight: 500,
            color: index === active ? theme.ink : theme.inkFaint,
            opacity: index === active ? 1 : 0.55,
          }}
        >
          {label}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ intro

function Intro({ frame }: { frame: number }) {
  if (frame >= on("words") + 8) return null;
  const breathe =
    1 + 0.07 * Math.sin((frame / 30) * Math.PI * 2) * (1 - ramp(frame, on("wordmark"), 10));
  // The dot is already there on frame 0 (a GIF's first frame) and pops once.
  const pop = frame < 12 ? 1 + 0.35 * Math.sin((Math.PI * frame) / 12) : 1;
  const dotScale = pop * breathe;
  const reveal = ramp(frame, on("wordmark"), 16);
  const lift = ramp(frame, on("team"), 16, easeInOut);
  const tagline = ramp(frame, on("tagline"), 12) * (1 - ramp(frame, on("team"), 8));
  const exit = ramp(frame, on("words"), 6, easeInOut);
  const size = 132 * (1 - lift * 0.4);
  return (
    <AbsoluteFill style={{ opacity: 1 - exit }}>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: interpolate(lift, [0, 1], [540, 250]) - size * 0.55,
        }}
      >
        <Wordmark size={size} reveal={reveal} dotScale={dotScale} />
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 640,
          textAlign: "center",
          fontFamily: theme.font,
          fontSize: 36,
          color: theme.inkMuted,
          opacity: tagline,
          transform: `translateY(${(1 - tagline) * 12}px)`,
        }}
      >
        for Team Fortress 2 and Deadlock
      </div>
      <Team frame={frame} />
    </AbsoluteFill>
  );
}

/** The line-up from Home, one class at a time. */
function Team({ frame }: { frame: number }) {
  if (frame < on("team")) return null;
  const caption = ramp(frame, at(1, 2), 14);
  const scale = 1.27;
  const gap = 8;
  const width = (STRIP_EDGES[9] - STRIP_EDGES[0]) * scale + gap * 8;
  return (
    <>
      {CLASSES.map((name, index) => {
        const start = on("team") + Math.round(index * 5);
        const enter = ramp(frame, start, 10);
        const left = STRIP_EDGES[index];
        return (
          <div
            key={name}
            style={{
              position: "absolute",
              left: (1920 - width) / 2 + (left - STRIP_EDGES[0]) * scale + gap * index,
              top: 372,
              width: (STRIP_EDGES[index + 1] - left) * scale,
              height: STRIP_HEIGHT * scale,
              borderRadius: 8,
              overflow: "hidden",
              opacity: enter,
              transform: `translateY(${(1 - enter) * 40}px)`,
            }}
          >
            <Img
              src={staticFile("captures/home-team.png")}
              style={{
                position: "absolute",
                left: -left * scale,
                top: -STRIP_TOP * scale,
                width: CAPTURE.width * scale,
                height: CAPTURE.height * scale,
              }}
            />
          </div>
        );
      })}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 862,
          textAlign: "center",
          opacity: caption,
          transform: `translateY(${(1 - caption) * 16}px)`,
        }}
      >
        <DotTitle text="Your whole setup" size={64} dotAt={at(1, 2) + 8} frame={frame} />
      </div>
    </>
  );
}

function Words({ frame }: { frame: number }) {
  if (frame < on("words") || frame >= on("oneProfile")) return null;
  const starts = WORDS.map((_, index) => on("words") + Math.round(index * 7.5));
  let index = 0;
  for (let i = 0; i < starts.length; i += 1) if (starts[i] <= frame) index = i;
  const start = starts[index];
  const enter = ramp(frame, start, 4);
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ opacity: enter, transform: `translateY(${(1 - enter) * 28}px)` }}>
        <DotTitle text={WORDS[index]} size={150} dotAt={start + 2} frame={frame} />
      </div>
    </AbsoluteFill>
  );
}

/**
 * A line whose full stop is a separate dot that stays after the words leave,
 * so the dot field or the hero portraits' dots can be thrown out of it.
 */
function DotLine({
  frame,
  text,
  size,
  start,
  dotAt,
  textOutAt,
  dotOutAt,
  dotId,
  until,
  dotFade = 8,
}: {
  frame: number;
  text: string;
  size: number;
  start: number;
  dotAt: number;
  textOutAt: number;
  dotOutAt: number;
  dotId: string;
  until: number;
  /** Frames the dot takes to go; 1 hands it straight to another layer. */
  dotFade?: number;
}) {
  const enter = ramp(frame, start, 6);
  const textOut = ramp(frame, textOutAt, 8, easeInOut);
  const dotOut = ramp(frame, dotOutAt, dotFade, easeInOut);
  const visible = frame >= start && frame < until;
  return (
    <AbsoluteFill
      style={{ alignItems: "center", justifyContent: "center", opacity: visible ? 1 : 0 }}
    >
      <div style={{ transform: `translateY(${(1 - enter) * 28}px)`, position: "relative" }}>
        <span style={{ opacity: enter * (1 - textOut) }}>
          <DotTitle text={text} size={size} dotAt={Number.POSITIVE_INFINITY} frame={frame} />
        </span>
        <span style={{ position: "absolute", right: 0, bottom: size * 0.24, opacity: 1 - dotOut }}>
          <span
            id={dotId}
            style={{
              display: "inline-block",
              width: size * 0.2,
              height: size * 0.2,
              borderRadius: size,
              background: theme.brand,
              transform: `scale(${popScale(frame, dotAt, 9, 1.6) * (1 - dotOut * 0.6)})`,
            }}
          />
        </span>
      </div>
    </AbsoluteFill>
  );
}

// ------------------------------------------------------------------ the app

const FULL = { x: 160, y: 40, width: 1600, height: 1000 };
const RIGHT = { x: 620, y: 150, width: 1240, height: 775 };
const WHOLE: Rect = { x: 0, y: 0, ...CAPTURE };

function panelGeometry(enterAt: number, settleAt: number, leaveAt: number, grows: boolean) {
  return (frame: number) => {
    const settle = ramp(frame, settleAt, 20, easeInOut);
    const enter = ramp(frame, enterAt, grows ? 12 : 8);
    const leave = ramp(frame, leaveAt, 12, easeInOut);
    const lerp = (a: number, b: number) => a + (b - a) * settle;
    return {
      x: lerp(FULL.x, RIGHT.x) + leave * 520,
      y: lerp(FULL.y, RIGHT.y),
      width: lerp(FULL.width, RIGHT.width),
      height: lerp(FULL.height, RIGHT.height),
      scale: grows ? 0.9 + 0.1 * enter : 1,
      opacity: enter * (1 - leave),
    };
  };
}

const TAUNT = T("binds", "taunt");
const RELOAD = T("binds", "reload");
/** The change pop sits on the new key cap's corner, clear of its letter. */
const keyOf = (row: Rect) => ({ x: row.x + row.width - 10, y: row.y + 10 });
const PROGRESS = T("switch-done", "progress");

type Step = readonly [event: EventName, label: string, title: string];

/** A capture shown from an event on, with the click that led to it. */
type Click = readonly [event: EventName, shot: string];

const shotsOf = (clicks: readonly Click[], fade = 4): Shot[] =>
  clicks.map(([event, src]) => ({ src, at: on(event) + 1, fade }));

/** The cursor arrives a few frames early, so each click is seen before it lands. */
const cursorOf = (clicks: readonly Click[]) =>
  clicks.flatMap(([event, shot]) => [
    { at: on(event) - 4, ...clickOf(shot) },
    { at: on(event), ...clickOf(shot), click: true },
  ]);

const popsOf = (clicks: readonly Click[], names: readonly EventName[]) =>
  clicks
    .filter(([event]) => names.includes(event))
    .map(([event, shot]) => {
      const spot = clickOf(shot);
      return { at: on(event), x: spot.x + 24, y: spot.y - 18 };
    });

const TF2_CLICKS: readonly Click[] = [
  ["clickHeavy", "home-heavy"],
  ["clickPrimary", "home-minigun"],
  ["place1", "home-harvest"],
  ["place2", "home-lakeside"],
  ["place3", "home-suijin"],
  ["view", "view"],
  ["clickCrosshair", "crosshair"],
  ["cross1", "crosshair-plus"],
  ["cross2", "crosshair-circle"],
  ["cross3", "crosshair-outlined"],
  ["cross4", "crosshair-green"],
  ["weapon", "weapon"],
  ["clickHands", "weapon-hands"],
  ["clickHidden", "weapon-hidden"],
];

const TF2_STEPS: readonly Step[] = [
  ["settle", "Team", "Click a class to change its look and weapons"],
  ["place1", "Maps", "Pick the map they stand on"],
  ["view", "Your view", "Your screen, before you launch"],
  ["cross1", "Crosshair", "TF2's crosshairs or your own"],
  ["weapon", "Weapon", "Show it, hide it or keep the hands"],
  ["binds", "Binds", "Click an action. Press a key"],
  ["profiles", "Profiles", "Compare two setups, then switch"],
];

const CAMERA: CameraKey[] = [
  { at: on("drop"), rect: WHOLE },
  { at: on("cross1") - 8, rect: { x: 50, y: 236, width: 976, height: 610 }, length: 14 },
  // Close on the crosshair itself for the last two picks.
  { at: on("cross2") + 5, rect: { x: 667, y: 288, width: 516, height: 323 }, length: 10 },
  { at: on("weapon") - 6, rect: WHOLE, length: 12 },
  { at: on("binds"), rect: { x: 0, y: 500, width: 560, height: 350 }, cut: true },
  { at: on("profiles"), rect: WHOLE, cut: true },
  { at: on("profiles") + 8, rect: { x: 150, y: 20, width: 720, height: 450 }, length: 16 },
  { at: on("compareIn"), rect: grow(T("compare", "dialog"), 24), length: 12 },
  { at: on("switchIn"), rect: WHOLE, length: 12 },
  { at: on("applied") - 6, rect: grow(PROGRESS, 120), length: 14 },
];

function Steps({
  frame,
  steps,
  until,
  accent,
}: {
  frame: number;
  steps: readonly Step[];
  until: number;
  accent?: string;
}) {
  return (
    <>
      {steps.map(([event, , title], index) => (
        <Caption
          key={event}
          frame={frame}
          title={title}
          from={on(event) + (index === 0 ? 14 : 0)}
          to={index < steps.length - 1 ? on(steps[index + 1][0]) : until}
          accent={accent}
        />
      ))}
      <Rail
        frame={frame}
        items={steps.map(([event, label]) => [on(event), label] as const)}
        until={until}
        accent={accent}
      />
    </>
  );
}

function AppAct({ frame }: { frame: number }) {
  const reveals: Reveal[] = [
    {
      src: "binds-recording",
      rect: grow(TAUNT, 1),
      at: on("clickTaunt") + 1,
      until: on("keyG") + 1,
    },
    { src: "binds-recorded", rect: grow(TAUNT, 1), at: on("keyG"), until: on("profiles") },
    {
      src: "binds-recording-reload",
      rect: grow(RELOAD, 1),
      at: on("clickReload") + 1,
      until: on("keyR") + 1,
    },
    { src: "binds-recorded", rect: grow(RELOAD, 1), at: on("keyR"), until: on("profiles") },
  ];
  return (
    <>
      <Stage
        visible={[on("drop"), on("more") + 14]}
        geometry={panelGeometry(on("drop"), on("settle"), on("more"), true)}
        camera={CAMERA}
        shots={[
          { src: "home-team", at: on("drop") },
          ...shotsOf(TF2_CLICKS),
          { src: "binds", at: on("binds") },
          { src: "profiles-menu", at: on("profiles") },
          { src: "compare", at: on("compareIn"), fade: 5 },
          { src: "switch-done", at: on("switchIn"), fade: 5 },
        ]}
        reveals={reveals}
        cursor={[
          { at: on("drop") + 12, x: 980, y: 700 },
          ...cursorOf(TF2_CLICKS),
          { at: on("binds"), x: 420, y: 800 },
          { at: on("clickTaunt") - 2, ...centre(TAUNT) },
          { at: on("clickTaunt"), ...centre(TAUNT), click: true },
          { at: on("clickReload") - 4, ...centre(RELOAD) },
          { at: on("clickReload"), ...centre(RELOAD), click: true },
          { at: on("profiles"), x: 520, y: 420 },
          { at: on("clickActions") - 4, ...centre(T("profiles-menu", "actions")) },
          { at: on("clickActions"), ...centre(T("profiles-menu", "actions")), click: true },
          { at: on("clickSwitch") - 5, ...centre(T("compare", "switch")) },
          { at: on("clickSwitch"), ...centre(T("compare", "switch")), click: true },
        ]}
        cursorHidden={[
          [on("clickHidden") + 14, on("binds")],
          [on("keyR") + 8, on("profiles")],
          [on("switchIn") + 6, on("end")],
        ]}
        pops={[
          ...popsOf(TF2_CLICKS, [
            "cross1",
            "cross2",
            "cross3",
            "cross4",
            "clickHands",
            "clickHidden",
          ]),
          { at: on("keyG"), ...keyOf(TAUNT) },
          { at: on("keyR"), ...keyOf(RELOAD) },
          { at: on("applied"), x: PROGRESS.x + PROGRESS.width - 22, y: PROGRESS.y + 22 },
        ]}
        keys={[
          { at: on("keyG"), label: "G" },
          { at: on("keyR"), label: "R" },
        ]}
      />
      <Steps frame={frame} steps={TF2_STEPS} until={on("more")} />
    </>
  );
}

// ------------------------------------------------------------------ the other pages

const MORE_TILE = { width: 520, height: 292 };
const MORE = [
  {
    src: "tile-search",
    crop: { x: 800, y: 74, width: 640, height: 360 },
    label: "Find any setting",
  },
  {
    src: "tile-graphics",
    crop: { x: 0, y: 60, width: 1130, height: 635 },
    label: "Graphics presets and mastercomfig",
  },
  {
    src: "tile-crosshair-weapons",
    crop: { x: 0, y: 60, width: 1130, height: 635 },
    label: "A crosshair per weapon",
  },
  {
    src: "tile-sounds-used",
    crop: { x: 40, y: 60, width: 1130, height: 635 },
    label: "Hit and kill sounds",
  },
  {
    src: "tile-files",
    crop: { x: 40, y: 60, width: 1130, height: 635 },
    label: "A cfg editor that knows Source",
  },
  {
    src: "tile-import",
    crop: { x: 40, y: 60, width: 1130, height: 635 },
    label: "Mods from other Deadlock managers",
  },
];

function More({ frame }: { frame: number }) {
  const start = on("more");
  if (frame < start || frame >= on("deadlock") + 14) return null;
  const leave = ramp(frame, on("deadlock"), 8, easeInOut);
  const title = ramp(frame, start, 12);
  return (
    <AbsoluteFill style={{ opacity: 1 - leave, transform: `scale(${1 - leave * 0.06})` }}>
      <div
        style={{
          position: "absolute",
          left: 140,
          top: 88,
          opacity: title,
          transform: `translateY(${(1 - title) * 20}px)`,
        }}
      >
        <DotTitle text="Also in execs" size={72} dotAt={start + 8} frame={frame} />
      </div>
      {MORE.map((tile, index) => {
        const appear = TILE_FRAMES[index];
        const enter = ramp(frame, appear, 12);
        // Tiles hold still once they land; a slow push-in would redraw every
        // pixel on every frame, which the README tour pays for in size.
        const scale = Math.max(
          MORE_TILE.width / tile.crop.width,
          MORE_TILE.height / tile.crop.height,
        );
        const left = MORE_TILE.width / 2 - (tile.crop.x + tile.crop.width / 2) * scale;
        const top = MORE_TILE.height / 2 - (tile.crop.y + tile.crop.height / 2) * scale;
        return (
          <div
            key={tile.src}
            style={{
              position: "absolute",
              left: 140 + (index % 3) * (MORE_TILE.width + 40),
              top: 214 + Math.floor(index / 3) * (MORE_TILE.height + 84),
              width: MORE_TILE.width,
              opacity: frame >= appear ? enter : 0,
              transform: `translateY(${(1 - enter) * 30}px)`,
            }}
          >
            <div
              style={{
                position: "relative",
                width: MORE_TILE.width,
                height: MORE_TILE.height,
                overflow: "hidden",
                borderRadius: 10,
                border: `1px solid ${theme.edgeStrong}`,
                background: theme.bg,
              }}
            >
              <Img
                src={staticFile(`captures/${tile.src}.png`)}
                style={{
                  position: "absolute",
                  left,
                  top,
                  width: CAPTURE.width * scale,
                  height: CAPTURE.height * scale,
                }}
              />
            </div>
            <div style={{ marginTop: 18 }}>
              <DotTitle text={tile.label} size={28} weight={500} dotAt={appear + 6} frame={frame} />
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

// ------------------------------------------------------------------ Deadlock

const dlGeometry = panelGeometry(on("heroes") - 4, on("hero1"), on("outro"), false);

/** Every hero's portrait on screen as Deadlock arrives, for the dots that become them. */
const PORTRAITS = (() => {
  const panel = dlGeometry(on("heroes"));
  const view = fit(WHOLE, panel.width, panel.height, 1);
  const boxes = Object.values(targets.portraits ?? {});
  if (boxes.length === 0) throw new Error("Missing capture target portraits; run pnpm capture.");
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  return boxes.map((box) => ({
    box,
    // The panel's 1px border offsets its content.
    x: panel.x + 1 + view.x + centre(box).x * view.scale,
    y: panel.y + 1 + view.y + centre(box).y * view.scale,
    at: on("heroes") + Math.round((box.x - left) * 0.022 + (box.y - top) * 0.05),
  }));
})();
const BLOOM_END = Math.max(...PORTRAITS.map((portrait) => portrait.at)) + 6;

/** Pictures of the hero being dragged around; see capture.mjs. */
const TURN = 24;

const DL_CLICKS: readonly Click[] = [
  ["hero1", "dl-hero-haze"],
  ["hero2", "dl-hero-seven"],
  ["hero3", "dl-hero-warden"],
  ["hero4", "dl-hero-vindicta"],
  ["hero5", "dl-hero-infernus"],
  ["duel", "dl-view"],
  ["clickHud", "dl-hud"],
  ["bar1", "dl-hud-flat"],
  ["bar2", "dl-hud-safe"],
  ["bar3", "dl-hud-contrast"],
  ["dlCrosshair", "dl-crosshair"],
  ["clickHybrid", "dl-crosshair-hybrid"],
  ["camera", "dl-camera"],
  ["clickWide", "dl-camera-wide"],
  ["graphics", "dl-graphics"],
];

const DL_STEPS: readonly Step[] = [
  ["hero1", "Heroes", "Every hero, with your mods on"],
  ["duel", "Your view", "Your screen, before you launch"],
  ["bar1", "Health bars", "Pick a style, then every color"],
  ["dlCrosshair", "Crosshair", "Draw it, or import a code"],
  ["camera", "Camera", "Field of view, shake and zoom"],
  ["graphics", "Graphics", "Presets, frame cap and low latency"],
];

const DRAG = { from: CAPTURE.width * 0.6, by: CAPTURE.width * 0.3, y: 420 };

function DeadlockAct({ frame }: { frame: number }) {
  const step = (on("turned") - 8 - on("turn")) / TURN;
  const turn: Shot[] = Array.from({ length: TURN }, (_, index) => ({
    src: `dl-turn-${index}`,
    at: Math.round(on("turn") + index * step),
  }));
  const before = DL_CLICKS.filter(([event]) => on(event) < on("turn"));
  const after = DL_CLICKS.filter(([event]) => on(event) > on("turn"));
  return (
    <>
      <Stage
        accent={theme.deadlock}
        visible={[on("heroes") - 4, on("outro") + 14]}
        geometry={dlGeometry}
        camera={[
          { at: on("heroes"), rect: WHOLE },
          { at: on("bar1") - 8, rect: { x: 50, y: 90, width: 1000, height: 625 }, length: 14 },
          { at: on("camera") - 6, rect: WHOLE, length: 12 },
        ]}
        shots={[
          { src: "dl-hero-empty", at: on("heroes") - 4 },
          { src: "dl-hero", at: BLOOM_END },
          ...shotsOf(before),
          ...turn,
          ...shotsOf(after),
        ]}
        reveals={PORTRAITS.map(({ box, at: bloom }) => ({
          src: "dl-hero",
          rect: box,
          at: bloom,
          until: BLOOM_END + 1,
        }))}
        cursor={[
          { at: on("hero1") - 16, x: 900, y: 640 },
          ...cursorOf(before),
          { at: on("turn"), x: DRAG.from, y: DRAG.y },
          { at: on("turned") - 8, x: DRAG.from + DRAG.by, y: DRAG.y },
          ...cursorOf(after),
        ]}
        cursorHidden={[[on("graphics") + 20, on("end")]]}
        pops={popsOf(DL_CLICKS, ["bar1", "bar2", "bar3", "clickHybrid", "clickWide"])}
      />
      <Steps frame={frame} steps={DL_STEPS} until={on("outro")} accent={theme.deadlock} />
    </>
  );
}

/**
 * Deadlock's dot: it leaves "And now, Deadlock", splits into one dot per hero,
 * turns to Deadlock's color on the way, and each dot becomes its portrait.
 */
function PortraitDots({ frame }: { frame: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useSettledLayout(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    context.clearRect(0, 0, 1920, 1080);
    const glide = on("deadlockDot") + 15;
    if (frame < glide || frame >= BLOOM_END) return;
    const middle = { x: 960, y: 540 };
    const draw = (x: number, y: number, radius: number, alpha: number, teal: number) => {
      if (alpha <= 0 || radius <= 0) return;
      const mix = [
        [217, 78],
        [132, 168],
        [73, 153],
      ].map(([from, to]) => Math.round(from + (to - from) * teal));
      context.fillStyle = `rgba(${mix.join(", ")}, ${Math.min(1, alpha)})`;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
    };
    if (frame < on("split")) {
      // The title's dot glides to the middle of the screen.
      const source = document.getElementById("deadlock-dot");
      let from = middle;
      if (source) {
        const frameBox = element.getBoundingClientRect();
        const box = source.getBoundingClientRect();
        const ratio = frameBox.width / 1920;
        from = {
          x: (box.x + box.width / 2 - frameBox.x) / ratio,
          y: (box.y + box.height / 2 - frameBox.y) / ratio,
        };
      }
      const t = easeInOut(ramp(frame, glide, on("split") - glide, (value) => value));
      draw(from.x + (middle.x - from.x) * t, from.y + (middle.y - from.y) * t, 12 + 4 * t, 1, t);
      return;
    }
    const farthest = Math.max(
      ...PORTRAITS.map((spot) => Math.hypot(spot.x - middle.x, spot.y - middle.y)),
    );
    const travel = on("formed") - on("split");
    for (const spot of PORTRAITS) {
      const reach = Math.hypot(spot.x - middle.x, spot.y - middle.y) / farthest;
      const t = easeOut(
        Math.min(1, Math.max(0, (frame - on("split") - reach * travel * 0.35) / (travel * 0.65))),
      );
      const pulse = frame >= on("formed") ? 1 + 0.12 * Math.sin((frame - on("formed")) * 0.9) : 1;
      let radius = (16 - 7 * t) * pulse;
      let alpha = 1;
      if (frame >= spot.at) {
        // Blooming: the dot swells and fades as its portrait appears.
        const b = Math.min(1, (frame - spot.at) / 6);
        radius = 9 + 18 * b;
        alpha = 1 - b;
      }
      draw(
        middle.x + (spot.x - middle.x) * t,
        middle.y + (spot.y - middle.y) * t,
        radius,
        alpha,
        1,
      );
    }
  }, frame);
  return (
    <canvas
      ref={canvas}
      width={1920}
      height={1080}
      style={{ position: "absolute", inset: 0, width: 1920, height: 1080 }}
    />
  );
}

// ------------------------------------------------------------------ outro

const LOGO_Y = 470;

function Outro({ frame }: { frame: number }) {
  if (frame < on("logo") - 1) return null;
  const fade = 1 - ramp(frame, at(26, 3), 15, easeInOut);
  const reveal = ramp(frame, on("logo") + 3, 16);
  const version = ramp(frame, on("version"), 14);
  const url = ramp(frame, on("url"), 14);
  return (
    <AbsoluteFill style={{ opacity: fade }}>
      <div style={{ position: "absolute", left: 0, right: 0, top: LOGO_Y - 150 * 0.55 }}>
        <Wordmark size={150} reveal={reveal} dotScale={popScale(frame, on("logo"), 10, 1.4)} />
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 600,
          textAlign: "center",
          fontFamily: theme.font,
          fontSize: 34,
          color: theme.inkMuted,
          opacity: version,
          transform: `translateY(${(1 - version) * 14}px)`,
        }}
      >
        Windows and Linux <span style={{ color: theme.brand }}>·</span> Free and open source
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 668,
          textAlign: "center",
          fontFamily: theme.font,
          fontSize: 34,
          fontWeight: 500,
          color: theme.ink,
          opacity: url,
          transform: `translateY(${(1 - url) * 14}px)`,
        }}
      >
        github.com/rndaom/execs
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 48,
          textAlign: "center",
          fontFamily: theme.font,
          fontSize: 18,
          color: theme.inkFaint,
          opacity: url * 0.8,
        }}
      >
        A fan project. Not affiliated with Valve. Team Fortress and Deadlock are trademarks of Valve
        Corporation.
      </div>
    </AbsoluteFill>
  );
}

// ------------------------------------------------------------------ composition

const FIELD: FieldMotion = {
  burst: {
    x: 960,
    y: 540,
    start: on("profileDot") + 3,
    end: on("fieldFormed"),
    fromId: "profile-dot",
  },
  waves: [
    { x: 1260, y: 540, start: on("drop") },
    { x: 960, y: 540, start: on("heroes") },
  ],
  gather: { x: 960, y: LOGO_Y, start: on("outro"), end: on("logo") },
  level: (frame) => {
    const dim = ramp(frame, on("drop"), 10);
    const rise = ramp(frame, on("outro"), 6);
    // Brightest while the emblem first forms, then quiet behind the app.
    return interpolate(dim, [0, 1], [1.5, 0.6]) + rise * 0.6;
  },
};

export function Promo() {
  const frame = useCurrentFrame();
  useEffect(() => {
    void loadInter();
  }, []);
  return (
    <AbsoluteFill style={{ background: theme.bg, fontFamily: theme.font }}>
      {hasFile("local/soundtrack.wav") ? <Audio src={staticFile("local/soundtrack.wav")} /> : null}
      <DotField motion={FIELD} />
      <Intro frame={frame} />
      <Words frame={frame} />
      <DotLine
        frame={frame}
        text="In one profile"
        size={132}
        start={on("oneProfile")}
        dotAt={on("profileDot")}
        textOutAt={on("profileDot") + 3}
        dotOutAt={on("profileDot") + 4}
        dotId="profile-dot"
        until={on("drop")}
      />
      <AppAct frame={frame} />
      <More frame={frame} />
      <DotLine
        frame={frame}
        text="And now, Deadlock"
        size={112}
        start={on("deadlock") + 7}
        dotAt={on("deadlockDot")}
        textOutAt={on("deadlockDot") + 15}
        dotOutAt={on("deadlockDot") + 15}
        dotId="deadlock-dot"
        until={on("split")}
        dotFade={1}
      />
      <DeadlockAct frame={frame} />
      <PortraitDots frame={frame} />
      <Outro frame={frame} />
    </AbsoluteFill>
  );
}
