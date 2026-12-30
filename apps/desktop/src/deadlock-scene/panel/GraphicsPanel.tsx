import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BeforeAfterPreview } from "../../components/ui/BeforeAfterPreview";
import type {
  DeadlockConfigImportReview,
  DeadlockPerfOverrides,
  DeadlockPerfPreset,
} from "../../lib/bridge";
import {
  DEADLOCK_PERF_PRESETS,
  DEADLOCK_PREVIEW_SPECS,
  type DeadlockPreviewSpec,
  FRAME_RATE,
  IMPORT_NAME,
  PARTICLE_OPTIONS,
  PARTICLES_NAME,
  PERF_GROUPS,
  PERF_MODS,
  type PerfSettingSpec,
  perfChanged,
  perfGiven,
  perfValue,
  resolveDeadlockPerfMods,
  withPerfPreset,
  withPerfValue,
} from "../../lib/deadlock-perf-ui";
import { PanelChoice, PanelLead, PanelOnOff, PanelStep } from "../../scene/panel/Choices";
import { useFoundSetting } from "../../scene/panel/found";
import {
  Panel,
  PanelGroup,
  PanelHint,
  PanelPill,
  PanelPills,
  PanelRow,
  PanelRows,
  PanelSetting,
} from "../../scene/panel/Panel";
import { ConfigImport } from "./ConfigImport";
import type { DeadlockPanelHost } from "./host";

type Part = "quality" | "details" | "addons";
/** Going past a setting on the way to another should not flash its picture. */
const POINT_DELAY = 150;

export function GraphicsPanel({ host }: { host: DeadlockPanelHost }) {
  const { api, detail, blocked, onAside, write } = host;
  const { draft, replace } = host.performance;
  const [part, setPart] = useState<Part>("quality");
  const [pointed, setPointed] = useState<DeadlockPerfPreset | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [opened, setOpened] = useState<{
    review: DeadlockConfigImportReview;
    /** The profile whose settings it was compared with. */
    profileId: string;
  } | null>(null);
  const found = useFoundSetting("Graphics");
  useEffect(() => {
    if (!found) return;
    setOpened(null);
    setPart((found.part as Part | null) ?? "quality");
  }, [found]);
  const profileId = detail.id;
  const own = opened?.profileId === profileId;
  useEffect(() => {
    if (opened && !own) setOpened(null);
  }, [opened, own]);

  /* ---- pictures beside the panel ---- */

  const picture = part !== "addons" && !own && shown ? DEADLOCK_PREVIEW_SPECS[shown] : undefined;
  useEffect(() => onAside(picture ? <Pictures {...picture} /> : null), [onAside, picture]);
  useEffect(() => () => onAside(null), [onAside]);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The picture stays when the pointer leaves, so it can be compared by hand.
  const point = (key: string, here: boolean) => {
    clearTimeout(timer.current);
    if (here) timer.current = window.setTimeout(() => setShown(key), POINT_DELAY);
  };

  /* ---- someone else's settings ---- */

  // An unpacked archive waits on the disk until it is installed or let go.
  const staged = opened?.review.packStagingId ?? null;
  useEffect(() => {
    if (staged) return () => void api.cancelDeadlockStagedMod(staged).catch(() => {});
  }, [api, staged]);
  const choose = () =>
    write(
      async () => {
        const next = await api.importDeadlockConfigDialog(profileId);
        if (!next) return null;
        setOpened({ review: next, profileId });
      },
      { quiet: true, failure: "Could not read that file" },
    );
  const close = useCallback(() => setOpened(null), []);
  if (opened && own) return <ConfigImport host={host} {...opened} onClose={close} />;

  const { live, note } = detail.performanceStatus;
  const changed = perfChanged(draft);
  const preset = DEADLOCK_PERF_PRESETS.find(({ id }) => id === draft.preset);
  const setting = (spec: PerfSettingSpec) => (
    <PerfSetting
      key={spec.key}
      host={host}
      spec={spec}
      live={live}
      preset={preset?.label ?? ""}
      onPoint={(here) => point(spec.key, here)}
    />
  );
  const back = { back: "Back to Graphics", onBack: () => setPart("quality"), page: "Graphics" };
  if (part === "addons")
    return (
      <Panel key="addons" title="Add-ons" {...back}>
        <AddOns host={host} onImport={() => void choose()} />
      </Panel>
    );
  const upscaling = perfValue(draft, live, "upscaling");
  const groups = PERF_GROUPS.map(({ title, settings }) => ({
    title,
    settings: settings.filter(
      (spec) => spec.upscaling === undefined || spec.upscaling === upscaling,
    ),
  }));
  // Also those the upscaling hides now, or nothing could take them back.
  const inDetails = PERF_GROUPS.flatMap(({ settings }) => settings).filter(({ key }) =>
    changed.includes(key),
  ).length;
  const reset = `Back to ${preset?.label}`;
  if (part === "details")
    return (
      <Panel
        key="details"
        title="Details"
        {...back}
        action={
          inDetails > 0 ? (
            <button
              type="button"
              className="page-icon"
              aria-label={reset}
              title={blocked ?? reset}
              disabled={blocked !== null}
              onClick={() => {
                // The frame rate settings are on the first page, each with its own way back.
                const all = PERF_GROUPS.flatMap(({ settings }) => settings);
                replace(
                  all.reduce((config, { key }) => withPerfValue(config, key, null), draft),
                  "graphics changes",
                );
              }}
            >
              <ArrowCounterClockwise size={20} aria-hidden="true" />
            </button>
          ) : null
        }
      >
        {groups.map(({ title, settings }) => (
          <PanelGroup key={title}>{settings.map(setting)}</PanelGroup>
        ))}
      </Panel>
    );
  const mods = resolveDeadlockPerfMods(draft);
  const addons =
    PERF_MODS.filter(({ key }) => mods[key]).length + (mods.particlePruning === "off" ? 0 : 1);
  return (
    <Panel key="quality" title="Graphics" back="Close" onBack={host.onBack}>
      {note ? (
        <p className="panel-note text-warn" role="status">
          Start Deadlock once, so that it makes its settings files.
        </p>
      ) : null}
      <PanelGroup>
        <PanelPills label="Presets">
          {DEADLOCK_PERF_PRESETS.map(({ id, label }) => (
            <PanelPill
              key={id}
              name={label}
              on={id === draft.preset}
              disabled={blocked !== null}
              onToggle={() => {
                if (id !== draft.preset) replace(withPerfPreset(draft, id), "graphics preset");
              }}
              onTry={(here) => setPointed(here ? id : null)}
            />
          ))}
        </PanelPills>
        <PanelHint>
          {DEADLOCK_PERF_PRESETS.find(({ id }) => id === (pointed ?? draft.preset))?.description}
        </PanelHint>
      </PanelGroup>
      <PanelGroup>
        {FRAME_RATE.settings.map(setting)}
        <PanelLead
          label="Details"
          value={inDetails > 0 ? `${inDetails} changed` : null}
          onOpen={() => setPart("details")}
        />
        <PanelLead label="Add-ons" value={addons || "None"} onOpen={() => setPart("addons")} />
      </PanelGroup>
    </Panel>
  );
}

/** The game itself with a setting one way and the other, over the scene. */
function Pictures({ beforeLabel, afterLabel, media }: DeadlockPreviewSpec) {
  return (
    <figure className="scene-shots" data-testid="graphics-pictures">
      <BeforeAfterPreview beforeLabel={beforeLabel} afterLabel={afterLabel} media={media} />
    </figure>
  );
}

/** A choice that came from someone's file may be none of the usual ones. */
function withOwn(
  options: readonly { id: number; label: string }[],
  value: number,
): readonly { id: number; label: string }[] {
  return options.some(({ id }) => id === value)
    ? options
    : [...options, { id: value, label: String(value) }];
}

function PerfSetting({
  host,
  spec,
  live,
  preset,
  onPoint,
}: {
  host: DeadlockPanelHost;
  spec: PerfSettingSpec;
  live: DeadlockPerfOverrides | undefined;
  preset: string;
  onPoint: (here: boolean) => void;
}) {
  const { draft, patch } = host.performance;
  const { key, label, note, control } = spec;
  const disabled = host.blocked !== null;
  const value = perfValue(draft, live, key);
  const set = (next: number | boolean | null) =>
    patch({ overrides: withPerfValue(draft, key, next).overrides });
  const decided = perfGiven(draft.preset, key) !== null;
  const line = { label, title: host.blocked ?? note, disabled };
  const number = Number(value);
  return (
    <PanelSetting
      changed={perfChanged(draft).includes(key)}
      back={`Back to ${decided ? preset : "Deadlock's own"}`}
      blocked={host.blocked}
      onBack={() => set(null)}
      onPoint={onPoint}
    >
      {control.kind === "switch" ? (
        <PanelOnOff {...line} on={value === true} onChange={set} />
      ) : control.kind === "pick" || control.kind === "levels" ? (
        <PanelChoice
          {...line}
          options={withOwn(control.options, number)}
          value={number}
          onPick={set}
        />
      ) : control.kind === "range" ? (
        <PanelStep {...line} {...control} value={number} onChange={set} />
      ) : (
        <PanelStep
          {...line}
          value={number}
          min={60}
          max={1000}
          stops={control.picks.map(({ id }) => id)}
          shown={control.picks.find(({ id }) => id === number)?.label}
          onChange={set}
        />
      )}
    </PanelSetting>
  );
}

function AddOns({ host, onImport }: { host: DeadlockPanelHost; onImport: () => void }) {
  const { api, detail, blocked, write } = host;
  const { draft, patch, replace } = host.performance;
  const profileId = detail.id;
  const disabled = blocked !== null;
  const mods = resolveDeadlockPerfMods(draft);
  const set = (update: Partial<typeof mods>) => patch({ mods: { ...mods, ...update } });
  const stale = detail.mods.filter(
    ({ source, clientMismatch, packOutdated }) =>
      source.kind === "perfMod" && (clientMismatch || packOutdated),
  );
  const older = stale.some(({ clientMismatch }) => clientMismatch);
  const convars = Object.entries(draft.extraConvars ?? {});
  const [pointed, setPointed] = useState<string | null>(null);
  const dead = detail.performanceStatus.deadVideoKeys;
  return (
    <>
      <PanelGroup>
        <PanelPills label="Performance mods">
          {PERF_MODS.map(({ key, label }) => (
            <PanelPill
              key={key}
              name={label}
              on={mods[key]}
              disabled={disabled}
              onToggle={() => set({ [key]: !mods[key] })}
              onTry={(here) => setPointed(here ? key : null)}
            />
          ))}
        </PanelPills>
        <PanelHint>{PERF_MODS.find(({ key }) => key === pointed)?.note}</PanelHint>
        <PanelChoice
          label={PARTICLES_NAME}
          title={
            blocked ?? "No glow, smoke, sparks or haze. The shapes and warnings of abilities stay."
          }
          options={PARTICLE_OPTIONS}
          value={mods.particlePruning}
          disabled={disabled}
          onPick={(particlePruning) => set({ particlePruning })}
        />
        <PanelLead
          label={IMPORT_NAME}
          value="Import…"
          title={blocked ?? "A gameinfo.gi, video.txt, .cfg or .zip pack."}
          disabled={disabled}
          onOpen={onImport}
        />
        {stale.length > 0 ? (
          <p className="panel-note text-warn" role="status" data-testid="graphics-stale">
            {older
              ? "Deadlock has changed since these were made."
              : "There is a newer version of these."}{" "}
            <button
              type="button"
              className="panel-link"
              disabled={disabled}
              title={blocked ?? undefined}
              onClick={() =>
                void write(
                  async () => {
                    await api.rebuildDeadlockPerfMods(profileId);
                  },
                  {
                    success: older ? "Performance mods repaired" : "Performance mods updated",
                    failure: "Could not make the performance mods again",
                    pending: older ? "Repairing…" : "Updating…",
                  },
                )
              }
            >
              {older ? "Repair" : "Update"}
            </button>
          </p>
        ) : null}
      </PanelGroup>
      {convars.length > 0 ? (
        <PanelGroup
          title="Extra ConVars"
          action={
            <button
              type="button"
              className="panel-link"
              disabled={disabled}
              title={blocked ?? undefined}
              onClick={() => replace({ ...draft, extraConvars: {} }, "extra ConVars")}
            >
              Remove all
            </button>
          }
        >
          <PanelRows testId="graphics-convars">
            {convars.map(([name, value]) => (
              <PanelRow
                key={name}
                name={name}
                note={value}
                on={false}
                blocked={blocked}
                onRemove={() => {
                  const { [name]: _, ...extraConvars } = draft.extraConvars ?? {};
                  patch({ extraConvars });
                }}
              />
            ))}
          </PanelRows>
        </PanelGroup>
      ) : null}
      {dead.length > 0 ? (
        <PanelGroup
          title="Useless lines in video.txt"
          action={
            <button
              type="button"
              className="panel-link"
              disabled={disabled}
              title={blocked ?? undefined}
              onClick={() =>
                void write(
                  async () => {
                    await api.cleanDeadlockVideoDeadKeys(profileId);
                  },
                  { success: "video.txt cleaned up", failure: "Could not clean up video.txt" },
                )
              }
            >
              Clean up
            </button>
          }
        >
          <p className="panel-note break-words" data-testid="graphics-dead">
            Deadlock ignores {dead.length === 1 ? "this one" : `these ${dead.length}`}:{" "}
            {dead.map((key) => key.replace(/^setting\./, "")).join(", ")}.
          </p>
        </PanelGroup>
      ) : null}
    </>
  );
}
