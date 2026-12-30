import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { useState } from "react";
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
  GAMEPLAY_HINTS,
  GAMEPLAY_NAMES,
  PAGE_KEYS,
  PAGE_MAIN_KEYS,
  TELEMETRY_SHOW_OPTIONS,
} from "../../lib/deadlock-gameplay-ui";
import { PanelStep } from "../../scene/panel/Choices";
import { Page } from "../../scene/panel/Page";
import { PageMenu } from "../../scene/panel/PageMenu";
import { PanelHint, PanelPick, PanelPill, PanelPills } from "../../scene/panel/Panel";
import { useKept } from "../../scene/panel/useKept";
import { ContextMenuItem } from "../ui/ContextMenu";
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
  unit: " ms",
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
          <PageMenu
            label="Back to Deadlock's own"
            icon={<ArrowCounterClockwise size={20} aria-hidden="true" />}
            title={blocked ?? "Back to Deadlock's own"}
            disabled={disabled}
          >
            {(close) => (
              <>
                {own.map((key) => (
                  <ContextMenuItem
                    key={key}
                    onSelect={() => {
                      close();
                      patch({ [key]: undefined });
                    }}
                  >
                    {GAMEPLAY_NAMES[key]}
                  </ContextMenuItem>
                ))}
                {own.length > 1 ? (
                  <ContextMenuItem
                    onSelect={() => {
                      close();
                      const rest = { ...draft };
                      for (const key of own) delete rest[key];
                      replace(rest, "Gameplay changes");
                    }}
                  >
                    Everything here
                  </ContextMenuItem>
                ) : null}
              </>
            )}
          </PageMenu>
        ) : null
      }
    >
      {missing ? (
        <p className="panel-note text-warn" role="status">
          Start Deadlock once, so that it makes its settings files.
        </p>
      ) : null}
      <div className="play-lines">
        {NUMBERS.filter(shown).map(({ key, ...range }) => (
          <PanelStep
            key={`${detail.id}:${key}`}
            label={GAMEPLAY_NAMES[key]}
            value={effectiveGameplayValue(draft, status.live, key)}
            {...range}
            disabled={disabled}
            onChange={(value) => patch({ [key]: value })}
          />
        ))}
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
