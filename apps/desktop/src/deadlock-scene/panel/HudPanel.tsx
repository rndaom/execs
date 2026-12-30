import { Package, Play, Stop } from "@phosphor-icons/react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { HpBarVisual } from "../../components/deadlock/HpBarVisual";
import type { DeadlockHpBarConfig, DeadlockModView, GameBananaCategory } from "../../lib/bridge";
import { GAMEPLAY_NAMES } from "../../lib/deadlock-gameplay-ui";
import {
  classifyHpBarsOverlap,
  DEADLOCK_HPBAR_PRESETS,
  EXECS_DEADLOCK_HPBARS_MOD_ID,
  HPBAR_NAME_MODE_OPTIONS,
  HPBAR_NAME_NUMBERS,
  HPBAR_VALUE_MODE_OPTIONS,
  hpBarsAsPack,
  matchingHpBarPresetId,
  moveModAbove,
  shownHpBars,
} from "../../lib/deadlock-hpbars-ui";
import { modNames } from "../../lib/deadlock-mods-ui";
import { DEADLOCK_HUD_CATEGORY_ID, deadlockModAsBrowseRecord } from "../../lib/deadlock-ui";
import { useKeptPackPictures, usePackPictures } from "../../lib/pack-pictures";
import { OnlineMods } from "../../scene/ModChoices";
import { PanelChoice, PanelLead, PanelLook, PanelLooks } from "../../scene/panel/Choices";
import { useFoundSetting } from "../../scene/panel/found";
import { Panel, PanelGroup, PanelRow, PanelRows, PanelTabs } from "../../scene/panel/Panel";
import type { SceneMoment } from "../moments";
import { useModOffer } from "../useModOffer";
import { ColorLine } from "./ColorLine";
import type { DeadlockPanelHost } from "./host";
import "./bars.css";

/** Everything a bar does, one after another. */
const MOMENTS: readonly SceneMoment[] = [
  "hit",
  "burst",
  "shield",
  "heal",
  "critical",
  "ally",
  "neutral",
];
const MOMENT_MS = 1300;

type BarColor = Extract<keyof DeadlockHpBarConfig, `${string}Color`>;

const COLORS: readonly {
  key: BarColor;
  label: string;
  /** Its name in the search and in Undo. */
  setting: string;
  /** What shows the colour at work. */
  play?: SceneMoment;
  swatches: readonly string[];
}[] = [
  {
    key: "enemyColor",
    label: "Enemies",
    setting: "Enemy color",
    swatches: ["#FD4949", "#FF3B4E", "#E85D04", "#FF3B6B", "#FF59D6"],
  },
  {
    key: "allyColor",
    label: "Allies",
    setting: "Ally color",
    play: "ally",
    swatches: ["#FFEFD7", "#6CD99A", "#38B6FF", "#3CE0D0", "#95E06C"],
  },
];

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
  };
}

export function HudPanel({ host }: { host: DeadlockPanelHost }) {
  const [atMods, setAtMods] = useState(false);
  const found = useFoundSetting("HUD");
  useEffect(() => {
    if (found) setAtMods(false);
  }, [found]);
  const installed = hudMods(host);
  if (atMods) return <HudMods host={host} installed={installed} onBack={() => setAtMods(false)} />;
  return (
    <Panel
      key="bars"
      title="HUD"
      back="Close"
      onBack={host.onBack}
      action={<PlayBars onPlay={host.onPlay} />}
    >
      <Bars host={host} />
      <PanelLead
        label="HUD mods"
        value={installed.filter(({ enabled }) => enabled).length || "None"}
        onOpen={() => setAtMods(true)}
      />
    </Panel>
  );
}

/** Shows on the bar what it looks like when hit, healed, shielded and so on. */
function PlayBars({ onPlay }: { onPlay: (moment: SceneMoment) => void }) {
  const [playing, setPlaying] = useState(false);
  const latest = useRef(onPlay);
  latest.current = onPlay;
  useEffect(() => {
    if (!playing) return;
    let timer = 0;
    const play = (place: number) => {
      if (place === MOMENTS.length) {
        setPlaying(false);
        return;
      }
      latest.current(MOMENTS[place]);
      timer = window.setTimeout(() => play(place + 1), MOMENT_MS);
    };
    play(0);
    return () => window.clearTimeout(timer);
  }, [playing]);
  const label = playing ? "Stop" : "Play the bars";
  return (
    <button
      type="button"
      className="page-icon"
      aria-label={label}
      title={label}
      onClick={() => setPlaying((on) => !on)}
    >
      {playing ? (
        <Stop size={18} weight="fill" aria-hidden="true" />
      ) : (
        <Play size={18} weight="fill" aria-hidden="true" />
      )}
    </button>
  );
}

function Bars({ host }: { host: DeadlockPanelHost }) {
  const { shown, change, setNames, setNumbers } = useBars(host);
  const { blocked } = host;
  const disabled = blocked !== null;
  const preset = matchingHpBarPresetId(host.hpBars.draft);

  return (
    <PanelGroup>
      <Notices host={host} />
      <PanelLooks label="Health bars" small testId="hp-bar-presets">
        {DEADLOCK_HPBAR_PRESETS.map(({ id, label, config }) => (
          <PanelLook
            key={id}
            name={label}
            picture={
              <span className="bar-picture">
                <HpBarVisual
                  bare
                  config={config}
                  team="enemy"
                  hp={1000}
                  maxHp={1500}
                  shield={150}
                  scale={0.95}
                />
              </span>
            }
            on={preset === id}
            blocked={blocked}
            onPick={() => {
              host.hpBars.replace(config, label);
              host.onPlay("hit");
            }}
          />
        ))}
      </PanelLooks>
      <div className="panel-choices">
        <PanelChoice
          label="Name"
          setting={GAMEPLAY_NAMES.heroNameMode}
          options={HPBAR_NAME_MODE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
          value={shown.heroNameMode}
          disabled={disabled}
          title={blocked ?? undefined}
          onPick={setNames}
        />
        <PanelChoice
          label={GAMEPLAY_NAMES.showHealthValue}
          options={HPBAR_VALUE_MODE_OPTIONS.map(({ value, label }) => ({ id: value, label }))}
          value={shown.hpValueMode}
          disabled={disabled}
          title={blocked ?? undefined}
          onPick={setNumbers}
        />
        {COLORS.map(({ key, label, setting, play, swatches }) => (
          <ColorLine
            key={key}
            label={label}
            setting={setting}
            color={shown[key]}
            swatches={swatches}
            disabled={disabled}
            onChange={(color) => change({ [key]: color }, setting, play)}
          />
        ))}
      </div>
    </PanelGroup>
  );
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

/** The mods that change the HUD for every hero, without the bars execs makes. */
function hudMods({ scene, mods }: DeadlockPanelHost): DeadlockModView[] {
  // A skin brings its own hero's icons and portraits; those are chosen with the hero.
  const hud = new Set(
    scene?.mods
      .filter(({ touches }) =>
        touches.some(({ kind, hero }) => !hero && (kind === "hud" || kind === "portrait")),
      )
      .map(({ id }) => id),
  );
  return mods.list.filter(({ id }) => hud.has(id) && id !== EXECS_DEADLOCK_HPBARS_MOD_ID);
}

function HudMods({
  host,
  installed,
  onBack,
}: {
  host: DeadlockPanelHost;
  installed: readonly DeadlockModView[];
  onBack: () => void;
}) {
  const { api, detail, mods, blocked } = host;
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
    <Panel key="mods" title="HUD mods" page="HUD" back="Back to HUD" onBack={onBack}>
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
        <PanelTabs
          label="Kind"
          tabs={[{ id: DEADLOCK_HUD_CATEGORY_ID, name: "All" }, ...kinds].map(({ id, name }) => ({
            id: String(id),
            label: name,
          }))}
          selected={String(kind)}
          onSelect={(next) => {
            offer.show(null);
            setKind(Number(next));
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
    </Panel>
  );
}
