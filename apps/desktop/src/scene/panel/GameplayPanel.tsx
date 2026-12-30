import { useEffect, useId, useState } from "react";
import { CopySettings, type CopySettingsSource } from "../../components/CopySettings";
import { ContextMenuItem } from "../../components/ui/ContextMenu";
import { useAppStatus } from "../../hooks/useAppStatus";
import {
  clampInt,
  FOV_MAX,
  FOV_MIN,
  formatCvarNumber,
  GAMEPLAY_NAMES,
  type GameplaySettings,
  parseSensitivityInput,
} from "../../lib/gameplay-ui";
import { copySettingsBlocked } from "../../lib/settings-ui";
import { PanelOnOff, PanelStep } from "./Choices";
import type { PanelHost } from "./host";
import { PageMenu } from "./PageMenu";
import { Panel, PanelGroup } from "./Panel";

type Setting = keyof typeof GAMEPLAY_NAMES;

type NumberSetting = "hud_combattext" | "hud_combattext_batching" | "hud_combattext_healing";

/** What Undo calls a change of these settings. */
export function gameplayChange(before: GameplaySettings, after: GameplaySettings): string {
  const changed = (Object.keys(GAMEPLAY_NAMES) as Setting[]).filter(
    (key) => before[key] !== after[key],
  );
  return changed.length === 1 ? GAMEPLAY_NAMES[changed[0]] : "Gameplay changes";
}

/** How TF2 feels to play: the view, the mouse, the weapons and the numbers over enemies. */
export function GameplayPanel({
  host,
  pane,
}: {
  host: PanelHost;
  pane: {
    /** Copies the saved settings to other profiles. */
    copySettings: CopySettingsSource;
  };
}) {
  const { running, busy } = useAppStatus();
  const { draft, patch, unsaved } = host.gameplay;
  const disabled = !host.ready;
  const fov = clampInt(draft.fov_desired, FOV_MIN, FOV_MAX);

  // Pointing at a switch plays what it adds; once it is switched, what is left.
  const [pointed, setPointed] = useState<{ setting: NumberSetting; switched: boolean } | null>(
    null,
  );
  const combined = draft.hud_combattext_batching === 1 ? "combined" : "hits";
  const on = pointed !== null && (!pointed.switched || draft[pointed.setting] === 1);
  let numbers: "hits" | "combined" | "healing" | null = null;
  if (pointed?.setting === "hud_combattext" && on) numbers = combined;
  else if (pointed?.setting === "hud_combattext_batching") numbers = on ? "combined" : "hits";
  else if (pointed?.setting === "hud_combattext_healing" && on) numbers = "healing";
  const { onNumbers } = host;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another choice plays another one.
  useEffect(() => onNumbers(numbers), [numbers]);

  const toggle = (setting: Setting, title?: string) => (
    <PanelOnOff
      label={GAMEPLAY_NAMES[setting]}
      title={title}
      on={draft[setting] !== 0}
      disabled={disabled}
      onChange={(next) => patch({ [setting]: next ? 1 : 0 })}
    />
  );
  const numberToggle = (setting: NumberSetting, needs?: string) => (
    <PanelOnOff
      label={GAMEPLAY_NAMES[setting]}
      title={needs}
      on={draft[setting] === 1}
      disabled={disabled || needs !== undefined}
      onChange={(next) => {
        setPointed({ setting, switched: true });
        patch({ [setting]: next ? 1 : 0 });
      }}
      onTry={(here) =>
        setPointed((now) => {
          if (here) return now?.setting === setting ? now : { setting, switched: false };
          return now?.setting === setting ? null : now;
        })
      }
    />
  );
  return (
    <Panel
      title="Gameplay"
      back="Close Gameplay"
      onBack={host.onBack}
      action={
        <CopySettings
          scope="gameplay"
          source={pane.copySettings}
          blockedReason={copySettingsBlocked(running, busy, unsaved)}
        >
          {(start, item) => (
            <PageMenu>
              {(close) => (
                <ContextMenuItem
                  {...item}
                  onSelect={() => {
                    close();
                    start();
                  }}
                >
                  Copy to profiles…
                </ContextMenuItem>
              )}
            </PageMenu>
          )}
        </CopySettings>
      }
    >
      <PanelGroup>
        <PanelStep
          label={GAMEPLAY_NAMES.fov_desired}
          value={fov}
          min={FOV_MIN}
          max={FOV_MAX}
          unit="°"
          disabled={disabled}
          onChange={(fov_desired) => patch({ fov_desired })}
        />
        {draft.fov_desired === fov ? null : (
          <p className="panel-note">
            Your cfg sets {draft.fov_desired}°, so TF2 uses {fov}°.
          </p>
        )}
        {(["sensitivity", "zoom_sensitivity_ratio"] as const).map((setting) => (
          <ExactNumber
            key={`${host.detail.id} ${setting}`}
            label={GAMEPLAY_NAMES[setting]}
            value={draft[setting]}
            disabled={disabled}
            onChange={(value) => patch({ [setting]: value })}
          />
        ))}
      </PanelGroup>
      <PanelGroup>
        {toggle("cl_autoreload")}
        {toggle("hud_fastswitch")}
        {draft.hud_fastswitch !== 0 && draft.hud_fastswitch !== 1 ? (
          <p className="panel-note">
            Your cfg uses mode {draft.hud_fastswitch}; kept until you change this.
          </p>
        ) : null}
        {toggle("tf_medigun_autoheal", "Click once to heal instead of holding fire.")}
      </PanelGroup>
      <PanelGroup>
        {numberToggle("hud_combattext")}
        {numberToggle(
          "hud_combattext_batching",
          draft.hud_combattext === 1 ? undefined : "Needs damage numbers.",
        )}
        {numberToggle("hud_combattext_healing")}
      </PanelGroup>
    </Panel>
  );
}

/**
 * Exact decimal entry. The text the player types is kept while it is being
 * edited; only a valid number reaches the draft, so nothing is rounded.
 */
function ExactNumber({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState(() => formatCvarNumber(value));
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a value from outside replaces typed text.
  useEffect(() => {
    setText((current) => {
      const parsed = parseSensitivityInput(current);
      return parsed.value === value ? current : formatCvarNumber(value);
    });
  }, [value]);
  const parsed = parseSensitivityInput(text);
  return (
    <>
      <label className="panel-choice" data-setting={label}>
        <span className="panel-choice-line">{label}</span>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          className="panel-choice-field tnum"
          value={text}
          disabled={disabled}
          aria-invalid={parsed.problem ? true : undefined}
          aria-describedby={parsed.problem ? id : undefined}
          onChange={(event) => {
            setText(event.target.value);
            const next = parseSensitivityInput(event.target.value);
            if (next.value !== null) onChange(next.value);
          }}
          onBlur={() => {
            if (parsed.value !== null) setText(formatCvarNumber(parsed.value));
          }}
        />
      </label>
      {parsed.problem ? (
        <p id={id} role="alert" className="panel-note text-warn">
          {parsed.problem} The saved value stays {formatCvarNumber(value)}.
        </p>
      ) : null}
    </>
  );
}
