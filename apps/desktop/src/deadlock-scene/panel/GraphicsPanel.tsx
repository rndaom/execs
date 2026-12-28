import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { BeforeAfterPreview } from "../../components/ui/BeforeAfterPreview";
import type { DeadlockConfigImportReview, DeadlockPerfOverrides } from "../../lib/bridge";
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
import { useFoundSetting } from "../../scene/panel/found";
import {
  Panel,
  PanelFind,
  PanelGroup,
  PanelNumber,
  PanelPick,
  PanelRow,
  PanelRows,
  PanelSetting,
  PanelSlide,
  PanelSwitch,
} from "../../scene/panel/Panel";
import { ConfigImport } from "./ConfigImport";
import type { DeadlockPanelHost } from "./host";
import "./graphics.css";

type Tab = "quality" | "details" | "addons";

const TABS: { id: Tab; label: string }[] = [
  { id: "quality", label: "Quality" },
  { id: "details", label: "Details" },
  { id: "addons", label: "Add-ons" },
];
/** Going past a setting on the way to another should not flash its picture. */
const POINT_DELAY = 150;

export function GraphicsPanel({ host }: { host: DeadlockPanelHost }) {
  const { api, detail, blocked, onAside, write } = host;
  const { draft, replace } = host.performance;
  const [tab, setTab] = useState<Tab>("quality");
  const [shown, setShown] = useState<string | null>(null);
  const [opened, setOpened] = useState<{
    review: DeadlockConfigImportReview;
    /** The profile whose settings it was compared with. */
    profileId: string;
  } | null>(null);
  const found = useFoundSetting("Graphics");
  useEffect(() => {
    if (found) setOpened(null);
  }, [found]);
  const profileId = detail.id;
  const own = opened?.profileId === profileId;
  useEffect(() => {
    if (opened && !own) setOpened(null);
  }, [opened, own]);

  /* ---- pictures beside the panel ---- */

  const picture = tab === "details" && !own && shown ? DEADLOCK_PREVIEW_SPECS[shown] : undefined;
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
  const changed = perfChanged(draft).length;
  const preset = DEADLOCK_PERF_PRESETS.find(({ id }) => id === draft.preset)?.label;
  const reset = (
    <button
      type="button"
      className="panel-link"
      disabled={blocked !== null}
      title={blocked ?? undefined}
      onClick={() => replace(withPerfPreset(draft, draft.preset), "graphics changes")}
    >
      Back to {preset}
    </button>
  );
  const setting = (spec: PerfSettingSpec) => (
    <PerfSetting
      key={spec.key}
      host={host}
      spec={spec}
      live={live}
      preset={preset ?? ""}
      onPoint={(here) => point(spec.key, here)}
    />
  );
  return (
    <Panel
      title="Graphics"
      back="Close"
      onBack={host.onBack}
      tabs={TABS}
      tab={tab}
      onTab={(id) => setTab(id as Tab)}
    >
      {note ? (
        <p className="panel-note text-warn" role="status">
          Start Deadlock once, so that it makes its settings files.
        </p>
      ) : null}
      {tab === "quality" ? (
        <>
          <PanelRows testId="graphics-presets">
            {DEADLOCK_PERF_PRESETS.map(({ id, label, description }) => (
              <PanelRow
                key={id}
                name={label}
                note={description}
                on={id === draft.preset}
                blocked={blocked}
                onPick={() => {
                  if (id !== draft.preset) replace(withPerfPreset(draft, id), "graphics preset");
                }}
              />
            ))}
          </PanelRows>
          {changed > 0 ? (
            <p className="panel-note" data-testid="graphics-changed">
              {changed} changed. {reset}
            </p>
          ) : null}
          <PanelGroup title={FRAME_RATE.title}>{FRAME_RATE.settings.map(setting)}</PanelGroup>
        </>
      ) : tab === "details" ? (
        <Details host={host} setting={setting} reset={reset} />
      ) : (
        <AddOns host={host} onImport={() => void choose()} />
      )}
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

function Details({
  host,
  setting,
  reset,
}: {
  host: DeadlockPanelHost;
  setting: (spec: PerfSettingSpec) => ReactNode;
  reset: ReactNode;
}) {
  const { draft } = host.performance;
  const { live } = host.detail.performanceStatus;
  const [term, setTerm] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const found = useFoundSetting("Graphics");
  useEffect(() => {
    if (!found) return;
    setTerm("");
    setOnlyChanged(false);
  }, [found]);
  const changed = perfChanged(draft);
  const upscaling = perfValue(draft, live, "upscaling");
  const wanted = term.trim().toLowerCase();
  const here = PERF_GROUPS.flatMap(({ settings }) => settings.map(({ key }) => key));
  const count = here.filter((key) => changed.includes(key)).length;
  const filtered = onlyChanged && count > 0;
  const groups = PERF_GROUPS.map((group) => ({
    ...group,
    settings: group.settings.filter(
      (spec) =>
        (spec.upscaling === undefined || spec.upscaling === upscaling) &&
        (!wanted || spec.label.toLowerCase().includes(wanted)) &&
        (!filtered || changed.includes(spec.key)),
    ),
  })).filter(({ settings }) => settings.length > 0);
  return (
    <div className="graphics-details">
      <PanelFind term={term} onTerm={setTerm} />
      {count > 0 ? (
        <p className="panel-note" data-testid="graphics-changed">
          {count} changed.{" "}
          <button type="button" className="panel-link" onClick={() => setOnlyChanged(!filtered)}>
            {filtered ? "Show all" : "Show only these"}
          </button>{" "}
          {reset}
        </p>
      ) : null}
      {groups.map(({ title, settings }) => (
        <PanelGroup key={title} title={title}>
          {settings.map(setting)}
        </PanelGroup>
      ))}
      {groups.length === 0 ? (
        <p className="panel-note">Nothing found for "{term.trim()}".</p>
      ) : null}
    </div>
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
  const back = decided ? preset : "Deadlock's own";
  let field: ReactNode;
  if (control.kind === "switch")
    field = (
      <PanelSwitch
        label={label}
        note={note}
        on={value === true}
        disabled={disabled}
        onChange={set}
      />
    );
  else {
    const number = Number(value);
    if (control.kind === "pick")
      field = (
        <PanelPick
          title
          wrap="words"
          label={label}
          options={withOwn(control.options, number)}
          value={number}
          disabled={disabled}
          onPick={set}
        />
      );
    else if (control.kind === "levels") {
      const at = control.options.findIndex(({ id }) => id === number);
      field = (
        <PanelSlide
          wide
          label={label}
          min={0}
          max={control.options.length - 1}
          value={Math.max(at, 0)}
          shown={control.options[at]?.label ?? String(number)}
          disabled={disabled}
          onChange={(next) => set(control.options[next].id)}
        />
      );
    } else if (control.kind === "range") {
      const { min, max, step, unit } = control;
      field = (
        <PanelSlide
          wide
          label={label}
          min={min}
          max={max}
          step={step}
          value={number}
          shown={`${step < 1 ? number.toFixed(2) : Math.round(number)}${unit}`}
          disabled={disabled}
          onChange={set}
        />
      );
    } else
      field = (
        <>
          <PanelNumber
            label={label}
            value={number === 0 ? "" : String(number)}
            min={60}
            max={1000}
            disabled={disabled}
            onChange={(next) => set(Math.round(Number(next)))}
          />
          <PanelPick
            label="Usual caps"
            wrap="words"
            options={control.picks}
            value={number}
            disabled={disabled}
            onPick={set}
          />
        </>
      );
  }
  return (
    <PanelSetting
      changed={perfChanged(draft).includes(key)}
      back={`Back to ${back}`}
      blocked={host.blocked}
      onBack={() => set(null)}
      onPoint={onPoint}
    >
      {field}
      {note && control.kind !== "switch" ? (
        <p className="panel-note graphics-note">{note}</p>
      ) : null}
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
  const dead = detail.performanceStatus.deadVideoKeys;
  return (
    <>
      <PanelGroup
        title="Performance mods"
        action={
          <button type="button" className="panel-link" onClick={() => host.onNavigate("mods")}>
            Installed mods
          </button>
        }
      >
        <PanelPick
          title
          wrap="words"
          label={PARTICLES_NAME}
          options={PARTICLE_OPTIONS}
          value={mods.particlePruning}
          disabled={disabled}
          onPick={(particlePruning) => set({ particlePruning })}
        />
        <p className="panel-note graphics-note">
          No glow, smoke, sparks or haze. The shapes and warnings of abilities stay.
        </p>
        {PERF_MODS.map(({ key, label, note }) => (
          <PanelSwitch
            key={key}
            label={label}
            note={note}
            on={mods[key]}
            disabled={disabled}
            onChange={(on) => set({ [key]: on })}
          />
        ))}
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
      <PanelGroup
        title={IMPORT_NAME}
        action={
          <button
            type="button"
            className="panel-link"
            disabled={disabled}
            title={blocked ?? undefined}
            onClick={onImport}
          >
            Import…
          </button>
        }
      >
        <p className="panel-note">A gameinfo.gi, video.txt, .cfg or .zip pack.</p>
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
