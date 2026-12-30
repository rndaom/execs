import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { DeadlockPageHost } from "../../deadlock-scene/panel/host";
import type { DeadlockGameplayConfig } from "../../lib/bridge";
import {
  DAMAGE_TEXT_MODE_OPTIONS,
  DEADLOCK_ALT_CAST_MS_MAX,
  DEADLOCK_ALT_CAST_MS_MIN,
  DEADLOCK_SENSITIVITY_MAX,
  DEADLOCK_SENSITIVITY_MIN,
  DEADLOCK_SENSITIVITY_RATIO_MAX,
  DEADLOCK_SENSITIVITY_RATIO_MIN,
  effectiveGameplayValue,
  formatGameplayFloat,
  GAMEPLAY_HINTS,
  GAMEPLAY_NAMES,
  PAGE_KEYS,
  PAGE_MAIN_KEYS,
  parseBoundedFloat,
  TELEMETRY_SHOW_OPTIONS,
} from "../../lib/deadlock-gameplay-ui";
import { Page } from "../../scene/panel/Page";
import { PanelHint, PanelPick, PanelPill, PanelPills } from "../../scene/panel/Panel";
import { useKept } from "../../scene/panel/useKept";
import { ContextMenu, ContextMenuItem, type ContextMenuPosition } from "../ui/ContextMenu";
import "./gameplay.css";

type KeysOf<Value> = {
  [Key in keyof DeadlockGameplayConfig]-?: NonNullable<DeadlockGameplayConfig[Key]> extends Value
    ? Key
    : never;
}[keyof DeadlockGameplayConfig];
type NumberKey = KeysOf<number>;
type SwitchKey = KeysOf<boolean>;

const RATIO = {
  min: DEADLOCK_SENSITIVITY_RATIO_MIN,
  max: DEADLOCK_SENSITIVITY_RATIO_MAX,
  step: 0.05,
};
const MILLISECONDS = {
  min: DEADLOCK_ALT_CAST_MS_MIN,
  max: DEADLOCK_ALT_CAST_MS_MAX,
  step: 10,
  unit: "ms",
};
const NUMBERS: readonly {
  key: NumberKey;
  min: number;
  max: number;
  step: number;
  unit?: string;
}[] = [
  {
    key: "mouseSensitivity",
    min: DEADLOCK_SENSITIVITY_MIN,
    max: DEADLOCK_SENSITIVITY_MAX,
    step: 0.05,
  },
  { key: "mouseZoomSensitivityRatio", ...RATIO },
  { key: "mouseSensitivityYScale", ...RATIO },
  { key: "altCastHoldMs", ...MILLISECONDS },
  { key: "altCastDoubleTapMs", ...MILLISECONDS },
];

const WORDS: readonly {
  key: NumberKey;
  options: readonly { value: number; label: string }[];
}[] = [
  { key: "damageTextMode", options: DAMAGE_TEXT_MODE_OPTIONS },
  { key: "telemetryFpsShow", options: TELEMETRY_SHOW_OPTIONS },
  { key: "telemetryPingShow", options: TELEMETRY_SHOW_OPTIONS },
  { key: "telemetryNetShow", options: TELEMETRY_SHOW_OPTIONS },
];

const PILLS: readonly SwitchKey[] = [
  "quickbuyAutoBuy",
  "autoQueueBuild",
  "autoMantleForward",
  "autoFire",
  "crouchIsToggle",
  "invertY",
  "cancelWithAbilityKey",
  "muteUnfocused",
  "consoleEnabled",
  "autoMantleBackward",
  "autoMantleInAir",
  "quickbuyEnabled",
  "shopFocusSearch",
  "streamingMode",
  "telemetryNetDetailed",
  "showUnitDistance",
  "speedometerEnabled",
  "clampHudUltrawide",
];

/** How Deadlock is played: the mouse, the controls, the shop and what the game tells. */
export function DeadlockGameplayPage({
  host,
}: {
  host: Pick<DeadlockPageHost, "detail" | "gameplay" | "blocked">;
}) {
  const { detail, blocked } = host;
  const { draft, patch, replace } = host.gameplay;
  const status = detail.gameplayStatus;
  const disabled = blocked !== null;
  const own = PAGE_KEYS.filter((key) => draft[key] !== undefined);
  const kept = useKept(detail.id, own);
  const [tried, setTried] = useState<SwitchKey | null>(null);
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);
  const missing =
    !status.userConvarsFound &&
    !status.remoteUserConvarsFound &&
    !status.heroSettingsFound &&
    !status.machineConvarsFound;
  const shown = ({ key }: { key: keyof DeadlockGameplayConfig }) =>
    kept.has(key) || (PAGE_MAIN_KEYS as readonly string[]).includes(key);

  return (
    <Page
      title="Gameplay"
      testId="deadlock-gameplay"
      actions={
        own.length > 0 ? (
          <button
            type="button"
            className="page-icon"
            aria-label="Back to Deadlock's own"
            aria-haspopup="menu"
            title={blocked ?? "Back to Deadlock's own"}
            disabled={disabled}
            onClick={(event) => {
              const { right, bottom } = event.currentTarget.getBoundingClientRect();
              setMenu({ x: right - 256, y: bottom + 4 });
            }}
          >
            <ArrowCounterClockwise size={20} />
          </button>
        ) : null
      }
    >
      {menu ? (
        <ContextMenu label="Back to Deadlock's own" position={menu} onClose={() => setMenu(null)}>
          {own.map((key) => (
            <ContextMenuItem
              key={key}
              onSelect={() => {
                patch({ [key]: undefined });
                setMenu(null);
              }}
            >
              {GAMEPLAY_NAMES[key]}
            </ContextMenuItem>
          ))}
          {own.length > 1 ? (
            <ContextMenuItem
              onSelect={() => {
                const rest = { ...draft };
                for (const key of own) delete rest[key];
                replace(rest, "Gameplay changes");
                setMenu(null);
              }}
            >
              Everything here
            </ContextMenuItem>
          ) : null}
        </ContextMenu>
      ) : null}
      {missing ? (
        <p className="panel-note text-warn" role="status">
          Start Deadlock once, so that it makes its settings files.
        </p>
      ) : null}
      <div className="play-top">
        <div className="play-numbers">
          {NUMBERS.filter(shown).map(({ key, ...range }) => (
            <BigNumber
              key={`${detail.id}:${key}`}
              label={GAMEPLAY_NAMES[key]}
              value={effectiveGameplayValue(draft, status.live, key)}
              {...range}
              disabled={disabled}
              onChange={(value) => patch({ [key]: value })}
            />
          ))}
        </div>
        <div className="play-words">
          {WORDS.filter(shown).map(({ key, options }) => (
            <PanelPick
              key={key}
              title
              label={GAMEPLAY_NAMES[key]}
              options={options.map(({ value, label }) => ({ id: value, label }))}
              value={effectiveGameplayValue(draft, status.live, key)}
              disabled={disabled}
              onPick={(value) => patch({ [key]: value })}
            />
          ))}
        </div>
      </div>
      <PanelPills label="On or off">
        {PILLS.filter((key) => shown({ key })).map((key) => {
          const on = effectiveGameplayValue(draft, status.live, key);
          return (
            <PanelPill
              key={key}
              name={GAMEPLAY_NAMES[key]}
              on={on}
              disabled={disabled}
              onToggle={() => patch({ [key]: !on })}
              onTry={(here) => setTried(here ? key : null)}
            />
          );
        })}
      </PanelPills>
      <PanelHint>{tried ? GAMEPLAY_HINTS[tried] : null}</PanelHint>
    </Page>
  );
}

/** The typed text stays while it is edited; what was kept shows once the field is left. */
function BigNumber({
  label,
  value,
  min,
  max,
  step,
  unit,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  /** What the up and down keys add. */
  step: number;
  unit?: string;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => {
    if (disabled) setTyped(null);
  }, [disabled]);
  const text = typed ?? formatGameplayFloat(value);
  return (
    <label className="play-number" data-setting={label}>
      <span>{label}</span>
      <span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          className="tnum"
          style={{ width: `${Math.max(3, text.length)}ch` }}
          value={text}
          disabled={disabled}
          aria-invalid={
            typed !== null && parseBoundedFloat(typed, min, max) === null ? true : undefined
          }
          onChange={(event) => {
            const next = event.target.value;
            setTyped(next);
            const number = parseBoundedFloat(next, min, max);
            if (number !== null && !next.trim().endsWith(".")) onChange(number);
          }}
          onKeyDown={(event) => {
            const way = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
            if (way === 0) return;
            event.preventDefault();
            const next = parseBoundedFloat(String(value + way * step), min, max);
            setTyped(null);
            if (next !== null && next !== value) onChange(next);
          }}
          onBlur={() => setTyped(null)}
        />
        {unit ? <small>{unit}</small> : null}
      </span>
    </label>
  );
}
