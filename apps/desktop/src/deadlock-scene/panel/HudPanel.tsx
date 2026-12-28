import { Package } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { HpBarVisual } from "../../components/deadlock/HpBarVisual";
import type { DeadlockHpBarConfig, DeadlockModView, GameBananaCategory } from "../../lib/bridge";
import { GAMEPLAY_NAMES } from "../../lib/deadlock-gameplay-ui";
import {
  classifyHpBarsOverlap,
  DEADLOCK_HPBAR_MAX_BORDER_PX,
  DEADLOCK_HPBAR_MAX_HEIGHT_PCT,
  DEADLOCK_HPBAR_MAX_WIDTH_PCT,
  DEADLOCK_HPBAR_MIN_HEIGHT_PCT,
  DEADLOCK_HPBAR_MIN_WIDTH_PCT,
  DEADLOCK_HPBAR_PRESETS,
  EXECS_DEADLOCK_HPBARS_MOD_ID,
  HPBAR_COLOR_PALETTES,
  HPBAR_CRITICAL_PULSE_OPTIONS,
  HPBAR_NAME_MODE_OPTIONS,
  HPBAR_NAME_NUMBERS,
  HPBAR_SHAPE_OPTIONS,
  HPBAR_TICK_AMOUNT_OPTIONS,
  HPBAR_TICK_STYLE_OPTIONS,
  HPBAR_TRAIL_SPEED_OPTIONS,
  HPBAR_VALUE_MODE_OPTIONS,
  hpBarsAsPack,
  matchingHpBarPresetId,
  moveModAbove,
  shownHpBars,
} from "../../lib/deadlock-hpbars-ui";
import { modNames } from "../../lib/deadlock-mods-ui";
import { HEALTH_BAR_TICKS_OFF, withPerfValue } from "../../lib/deadlock-perf-ui";
import { DEADLOCK_HUD_CATEGORY_ID, deadlockModAsBrowseRecord } from "../../lib/deadlock-ui";
import { useKeptPackPictures, usePackPictures } from "../../lib/pack-pictures";
import { OnlineMods } from "../../scene/ModChoices";
import {
  Panel,
  PanelCard,
  PanelCards,
  PanelGroup,
  PanelPick,
  PanelRow,
  PanelRows,
  PanelSlide,
  PanelSwitch,
  PanelTile,
  PanelTiles,
} from "../../scene/panel/Panel";
import type { SceneMoment } from "../moments";
import { useModOffer } from "../useModOffer";
import { ColorLine } from "./ColorLine";
import type { DeadlockPanelHost } from "./host";
import "./bars.css";

const TABS = [
  { id: "bars", label: "HP bars" },
  { id: "mods", label: "HUD mods" },
];

const PLAYS: readonly { moment: SceneMoment; label: string }[] = [
  { moment: "hit", label: "Hit" },
  { moment: "burst", label: "Big hit" },
  { moment: "shield", label: "Shield" },
  { moment: "heal", label: "Heal" },
  { moment: "critical", label: "Low" },
  { moment: "ally", label: "Ally" },
  { moment: "neutral", label: "Trooper" },
];

type BarColor = Extract<keyof DeadlockHpBarConfig, `${string}Color`>;

const COLORS: readonly {
  key: BarColor;
  label: string;
  /** What shows the colour at work. */
  play?: SceneMoment;
  swatches: readonly string[];
}[] = [
  {
    key: "enemyColor",
    label: "Enemy color",
    swatches: ["#FD4949", "#FF3B4E", "#E85D04", "#FF3B6B", "#FF59D6"],
  },
  {
    key: "allyColor",
    label: "Ally color",
    play: "ally",
    swatches: ["#FFEFD7", "#6CD99A", "#38B6FF", "#3CE0D0", "#95E06C"],
  },
  {
    key: "neutralColor",
    label: "Trooper color",
    play: "neutral",
    swatches: ["#5BEFB5", "#63F5C8", "#C77DFF", "#F2E9E4", "#E7B659"],
  },
  {
    key: "shieldColor",
    label: "Shield color",
    play: "shield",
    swatches: ["#FCB43D", "#FFD15C", "#74C0FC", "#E29AFD", "#FFFFFF"],
  },
  {
    key: "damageDeltaColor",
    label: "Damage color",
    play: "hit",
    swatches: ["#FFE55B", "#FFFFFF", "#FF9F1C", "#FF6B6B"],
  },
  {
    key: "healingColor",
    label: "Healing color",
    play: "heal",
    swatches: ["#5FFF80", "#9BF6FF", "#7BF1A8", "#B7F556"],
  },
  {
    key: "missingBgColor",
    label: "Empty part color",
    swatches: ["#181518", "#0B0A0D", "#2B181A", "#242228"],
  },
];
const OUTLINES = ["#100F12", "#070709", "#262328", "#F2EFEB"];

/** The panel's part of the profile: which bars show now, and how a change reaches them. */
function useBars(host: DeadlockPanelHost) {
  const { hpBars, gameplay, performance, detail, onPlay } = host;
  const shown = shownHpBars({
    hpBars: hpBars.draft,
    gameplay: gameplay.draft,
    live: detail.gameplayStatus.live,
    performance: performance.draft,
  });
  const packed = hpBars.draft.enabled;
  /** Without the pack this turns it on, with everything else as it shows now. */
  const change = (update: Partial<DeadlockHpBarConfig>, name: string, play?: SceneMoment) => {
    if (packed) hpBars.patch(update, name);
    else hpBars.replace({ ...hpBarsAsPack(shown), ...update }, name);
    if (play) onPlay(play);
  };
  return {
    shown,
    change,
    setNames: (heroNameMode: DeadlockHpBarConfig["heroNameMode"]) => {
      const name = GAMEPLAY_NAMES.heroNameMode;
      if (packed) change({ heroNameMode }, name);
      else gameplay.patch({ heroNameMode: HPBAR_NAME_NUMBERS.indexOf(heroNameMode) }, name);
    },
    setNumbers: (hpValueMode: DeadlockHpBarConfig["hpValueMode"]) => {
      const name = GAMEPLAY_NAMES.showHealthValue;
      // Only the pack can keep the number in sight.
      if (packed || hpValueMode === "always") change({ hpValueMode }, name);
      else gameplay.patch({ showHealthValue: hpValueMode !== "hidden" }, name);
      if (hpValueMode === "on_damage") onPlay("hit");
    },
    setAllyNumbers: (showAllyHpValue: boolean) => {
      const name = GAMEPLAY_NAMES.showAllyHealthValue;
      if (packed) change({ showAllyHpValue }, name);
      else gameplay.patch({ showAllyHealthValue: showAllyHpValue }, name);
      onPlay("ally");
    },
    setTicks: (tickAmount: number) => {
      const name = "Health bar ticks";
      if (packed) {
        const { tickStyle } = shown;
        change(
          {
            tickAmount,
            tickStyle: tickAmount === 0 ? "hidden" : tickStyle === "hidden" ? "stock" : tickStyle,
          },
          name,
        );
      } else {
        const next = withPerfValue(
          performance.draft,
          "healthBarTickAmount",
          tickAmount === 0 ? HEALTH_BAR_TICKS_OFF : tickAmount,
        );
        performance.replace(next, name);
      }
    },
  };
}

export function HudPanel({ host }: { host: DeadlockPanelHost }) {
  const [tab, setTab] = useState("bars");
  return (
    <Panel
      title="HUD"
      back="Close"
      onBack={host.onBack}
      tabs={TABS}
      tab={tab}
      onTab={setTab}
      foot={
        tab === "bars" ? (
          <fieldset className="panel-play" aria-label="Play on the bar">
            {PLAYS.map(({ moment, label }) => (
              <button
                key={moment}
                type="button"
                className="panel-link"
                onClick={() => host.onPlay(moment)}
              >
                {label}
              </button>
            ))}
          </fieldset>
        ) : undefined
      }
    >
      {tab === "bars" ? <Bars host={host} /> : <HudMods host={host} />}
    </Panel>
  );
}

function Bars({ host }: { host: DeadlockPanelHost }) {
  const { shown, change, setNames, setNumbers, setAllyNumbers, setTicks } = useBars(host);
  const disabled = host.blocked !== null;
  const preset = matchingHpBarPresetId(host.hpBars.draft);
  const ticks = shown.tickStyle === "hidden" ? 0 : shown.tickAmount;
  const amounts = HPBAR_TICK_AMOUNT_OPTIONS.map(({ value, label }) => ({ id: value, label }));
  if (!amounts.some(({ id }) => id === ticks)) amounts.push({ id: ticks, label: String(ticks) });
  amounts.sort((a, b) => a.id - b.id);
  const pack = host.mods.list.find(({ id }) => id === EXECS_DEADLOCK_HPBARS_MOD_ID);
  // While the bars are on, the game's own names, numbers and ticks wait for them to go off.
  const owner =
    shown.enabled && pack?.enabled !== false ? (
      <span className="panel-note">Set by these bars</span>
    ) : undefined;
  const outlines = Array.from({ length: DEADLOCK_HPBAR_MAX_BORDER_PX + 1 }, (_, id) => ({
    id,
    label: id === 0 ? "None" : `${id} px`,
  }));

  return (
    <>
      <Notices host={host} />
      <PanelGroup>
        <PanelCards testId="hp-bar-presets">
          {DEADLOCK_HPBAR_PRESETS.map(({ id, label, config }) => (
            <PanelCard
              key={id}
              name={label}
              image={null}
              cover={
                <BarPicture>
                  <HpBarVisual
                    bare
                    config={config}
                    team="enemy"
                    hp={1000}
                    maxHp={1500}
                    shield={150}
                    scale={1.45}
                  />
                </BarPicture>
              }
              on={preset === id}
              open={false}
              onOpen={() => {
                if (!disabled && preset !== id) host.hpBars.replace(config, label);
              }}
            />
          ))}
        </PanelCards>
      </PanelGroup>

      <PanelGroup title="Names and numbers" action={owner}>
        <PanelPick
          title
          label={GAMEPLAY_NAMES.heroNameMode}
          options={HPBAR_NAME_MODE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
          value={shown.heroNameMode}
          disabled={disabled}
          onPick={setNames}
        />
        <PanelPick
          title
          label={GAMEPLAY_NAMES.showHealthValue}
          options={HPBAR_VALUE_MODE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
          value={shown.hpValueMode}
          disabled={disabled}
          onPick={setNumbers}
        />
        {shown.enabled && shown.hpValueMode === "hidden" ? null : (
          <PanelSwitch
            label={GAMEPLAY_NAMES.showAllyHealthValue}
            on={shown.showAllyHpValue}
            disabled={disabled}
            onChange={setAllyNumbers}
          />
        )}
        <PanelSwitch
          label="Stamina"
          on={shown.showStaminaPips}
          disabled={disabled}
          onChange={(showStaminaPips) => change({ showStaminaPips }, "Stamina")}
        />
      </PanelGroup>

      <PanelGroup title="Colors">
        <PanelTiles testId="hp-bar-palettes">
          {HPBAR_COLOR_PALETTES.map(({ id, label, colors }) => (
            <PanelTile
              key={id}
              name={label}
              picture={
                <span className="bar-palette">
                  {[
                    colors.enemyColor,
                    colors.allyColor,
                    colors.neutralColor,
                    colors.shieldColor,
                  ].map((background) => (
                    <i key={background} style={{ background }} />
                  ))}
                </span>
              }
              on={Object.entries(colors).every(
                ([key, color]) => shown[key as BarColor].toUpperCase() === color,
              )}
              blocked={host.blocked}
              onPick={() => change(colors, label)}
            />
          ))}
        </PanelTiles>
        {COLORS.map(({ key, label, play, swatches }) => (
          <ColorLine
            key={key}
            label={label}
            color={shown[key]}
            swatches={swatches}
            disabled={disabled}
            onChange={(color) => change({ [key]: color }, label, play)}
          />
        ))}
      </PanelGroup>

      <PanelGroup title="Shape">
        <PanelPick
          label="Bar shape"
          wrap="words"
          options={HPBAR_SHAPE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
          value={shown.shape}
          disabled={disabled}
          onPick={(shape) => change({ shape }, "Bar shape")}
        />
        <PanelSlide
          wide
          label="Bar width"
          value={shown.widthPct}
          min={DEADLOCK_HPBAR_MIN_WIDTH_PCT}
          max={DEADLOCK_HPBAR_MAX_WIDTH_PCT}
          shown={`${shown.widthPct}%`}
          disabled={disabled}
          onChange={(widthPct) => change({ widthPct }, "Bar width")}
        />
        <PanelSlide
          wide
          label="Bar height"
          value={shown.heightPct}
          min={DEADLOCK_HPBAR_MIN_HEIGHT_PCT}
          max={DEADLOCK_HPBAR_MAX_HEIGHT_PCT}
          shown={`${shown.heightPct}%`}
          disabled={disabled}
          onChange={(heightPct) => change({ heightPct }, "Bar height")}
        />
        <PanelSwitch
          label="Plain fill"
          on={shown.flatFill}
          disabled={disabled}
          onChange={(flatFill) => change({ flatFill }, "Plain fill")}
        />
        {/* The game's own shape brings an outline of one width. */}
        <PanelPick
          title
          label="Bar outline"
          options={
            shown.shape === "stock"
              ? [
                  { id: 0, label: "Off" },
                  { id: 1, label: "On" },
                ]
              : outlines
          }
          value={shown.shape === "stock" ? Math.min(1, shown.borderPx) : shown.borderPx}
          disabled={disabled}
          onPick={(borderPx) => change({ borderPx }, "Bar outline")}
        />
        <ColorLine
          label="Outline color"
          color={shown.borderColor}
          swatches={OUTLINES}
          disabled={disabled}
          onChange={(borderColor) => change({ borderColor }, "Outline color")}
        />
      </PanelGroup>

      <PanelGroup title="Ticks" action={owner}>
        <PanelPick
          title
          label="Health bar ticks"
          options={amounts}
          value={ticks}
          disabled={disabled}
          onPick={setTicks}
        />
        {ticks > 0 ? (
          <PanelPick
            title
            wrap="words"
            label="Tick style"
            options={HPBAR_TICK_STYLE_OPTIONS.filter(({ value }) => value !== "hidden").map(
              ({ value, label }) => ({ id: value, label }),
            )}
            value={shown.tickStyle}
            disabled={disabled}
            onPick={(tickStyle) => change({ tickStyle }, "Tick style")}
          />
        ) : null}
      </PanelGroup>

      <PanelGroup title="Under fire">
        <PanelSwitch
          label="Shake when hit"
          on={shown.damageWiggle}
          disabled={disabled}
          onChange={(damageWiggle) => change({ damageWiggle }, "Shake when hit", "hit")}
        />
        <PanelPick
          title
          wrap="words"
          label="Damage flash fades"
          options={HPBAR_TRAIL_SPEED_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
          value={shown.damageTrailSpeed}
          disabled={disabled}
          onPick={(damageTrailSpeed) => change({ damageTrailSpeed }, "Damage flash fades", "hit")}
        />
        <PanelPick
          title
          label="Low health"
          options={HPBAR_CRITICAL_PULSE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
          value={shown.criticalPulse}
          disabled={disabled}
          onPick={(criticalPulse) => change({ criticalPulse }, "Low health", "critical")}
        />
      </PanelGroup>
    </>
  );
}

function BarPicture({ children }: { children: ReactNode }) {
  return <span className="bar-picture">{children}</span>;
}

/** What keeps the bars from showing in the game as they do here, one line each. */
function Notices({ host }: { host: DeadlockPanelHost }) {
  const { detail, hpBars, mods, blocked } = host;
  const pack = mods.list.find(({ id }) => id === EXECS_DEADLOCK_HPBARS_MOD_ID);
  if (!hpBars.draft.enabled || !pack) return null;
  const overlap = classifyHpBarsOverlap(detail.conflicts);
  const act = (label: string, run: () => void) => (
    <button
      type="button"
      className="panel-link"
      disabled={blocked !== null}
      title={blocked ?? undefined}
      onClick={run}
    >
      {label}
    </button>
  );
  const lines: { id: string; text: string; action?: ReactNode }[] = [];
  if (!pack.enabled)
    lines.push({
      id: "off",
      text: "These bars are off in Mods.",
      action: act("Turn on", () => {
        void mods.change({ switches: [{ id: pack.id, enabled: true }] }, "HP bars");
      }),
    });
  else if (overlap?.kind === "hidden")
    lines.push({
      id: "hidden",
      text: `${overlap.winnerName} covers these bars.`,
      action: act(`Move above ${overlap.winnerName}`, () => {
        const order = moveModAbove(
          mods.list.map(({ id }) => id),
          pack.id,
          overlap.winnerId,
        );
        void mods.change({ order }, "HP bars order");
      }),
    });
  else if (overlap?.kind === "overriding")
    lines.push({
      id: "covers",
      text: `These bars replace the ones from ${overlap.loserNames.join(", ")}.`,
    });
  if (pack.packOutdated || pack.clientMismatch)
    lines.push({
      id: "old",
      text: "These bars were made for an older version of Deadlock.",
      action: act("Repair", () => void hpBars.again()),
    });
  return lines.map(({ id, text, action }) => (
    <p key={id} className="panel-note" data-testid={`hp-bars-note-${id}`}>
      {text} {action}
    </p>
  ));
}

function HudMods({ host }: { host: DeadlockPanelHost }) {
  const { api, detail, scene, mods, blocked } = host;
  const offer = useModOffer(host);
  const records = useMemo(() => mods.list.map(deadlockModAsBrowseRecord), [mods.list]);
  useKeptPackPictures(api, records);
  const pictureOf = usePackPictures();
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const [kinds, setKinds] = useState<readonly GameBananaCategory[]>([]);
  const [kind, setKind] = useState(DEADLOCK_HUD_CATEGORY_ID);
  useEffect(() => {
    let gone = false;
    api
      .gameBananaModCategories(false, "mod", "deadlock", DEADLOCK_HUD_CATEGORY_ID)
      .then((found) => !gone && setKinds(found))
      // Without them the list still has every HUD mod.
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [api]);
  // A skin brings its own hero's icons and portraits; those are chosen with the hero.
  const hud = new Set(
    scene?.mods
      .filter(({ touches }) =>
        touches.some(({ kind, hero }) => !hero && (kind === "hud" || kind === "portrait")),
      )
      .map(({ id }) => id),
  );
  const installed = mods.list.filter(
    ({ id }) => hud.has(id) && id !== EXECS_DEADLOCK_HPBARS_MOD_ID,
  );
  const nameOf = modNames(installed);
  const coveredBy = (mod: DeadlockModView) =>
    detail.conflicts.find(({ loserId }) => loserId === mod.id)?.winnerName;
  const note = (mod: DeadlockModView) => {
    const over = mod.enabled ? coveredBy(mod) : undefined;
    if (over) return `Partly covered by ${over}`;
    if (mod.clientMismatch) return "Made for an older version of Deadlock";
    return nameOf(mod.id).part ?? mod.author;
  };
  return (
    <>
      {installed.length > 0 ? (
        <PanelRows testId="hud-mods">
          {installed.map((mod) => {
            const picture = pictureOf(deadlockModAsBrowseRecord(mod));
            return (
              <PanelRow
                key={mod.id}
                name={nameOf(mod.id).name}
                note={note(mod)}
                picture={
                  picture && !broken.has(picture) ? (
                    <img
                      src={picture}
                      alt=""
                      onError={() => setBroken((current) => new Set(current).add(picture))}
                    />
                  ) : (
                    <Package size={24} aria-hidden="true" />
                  )
                }
                on={mod.enabled}
                blocked={blocked}
                onPick={() => {
                  void mods.change({ switches: [{ id: mod.id, enabled: !mod.enabled }] }, mod.name);
                }}
                onRemove={() => void mods.remove(mod)}
              />
            );
          })}
        </PanelRows>
      ) : null}
      {installed.some((mod) => mod.enabled && coveredBy(mod)) ? (
        <p className="panel-note">
          <button type="button" className="panel-link" onClick={() => host.onNavigate("mods")}>
            Order in Mods
          </button>
        </p>
      ) : null}
      {kinds.length > 0 ? (
        <PanelPick
          title
          label="Kind"
          wrap="words"
          options={[{ id: DEADLOCK_HUD_CATEGORY_ID, label: "All" }].concat(
            kinds.map(({ id, name }) => ({ id, label: name })),
          )}
          value={kind}
          onPick={(next) => {
            offer.show(null);
            setKind(next);
          }}
        />
      ) : null}
      <OnlineMods
        key={kind}
        api={api}
        game="deadlock"
        category={kind}
        records={records}
        shown={offer.shown}
        install={offer.install}
        onShow={offer.show}
      />
    </>
  );
}
