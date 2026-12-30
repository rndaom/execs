import { useEffect, useRef, useState } from "react";
import { BeforeAfterPreview } from "../../components/ui/BeforeAfterPreview";
import { useOpenLink } from "../../hooks/useOpenLink";
import type { Api } from "../../lib/api";
import { type ComfigMove, type ComfigPreset, parseInvokeError } from "../../lib/bridge";
import {
  COMFIG_MAIN_MODULES,
  COMFIG_MODULES,
  COMFIG_PRESETS,
  type ComfigModule,
  comfigLevelName,
  comfigPresetLabel,
  comfigPresetLevel,
  oldComfigPresetMessage,
} from "../../lib/comfig-catalog";
import { type ComfigUiState, hasComfigCustom, OFFICIAL_ADDON_DETAILS } from "../../lib/comfig-ui";
import { OFFICIAL_ADDONS } from "../../lib/first-run-ui";
import { sceneLevel } from "../../lib/scene-ui";
import {
  COMFIG_MODULE_PREVIEWS,
  COMFIG_PRESET_PREVIEWS,
  type Tf2BeforeAfterSpec,
} from "../../lib/tf2-previews";
import { presetComparePair } from "../../lib/tf2-previews-math";
import { CHANGED_SINCE, type Undone } from "../useSceneUndo";
import type { PanelHost, WriteText } from "./host";
import {
  Panel,
  PanelGroup,
  PanelLinks,
  PanelPick,
  PanelSetting,
  PanelSlide,
  PanelSwitch,
} from "./Panel";
import { useComfigRelease } from "./useComfigRelease";
import { useKept } from "./useKept";
import { usePicked } from "./usePicked";

export type GraphicsPane = {
  state: ComfigUiState;
  /** Asks for a comfig-custom folder and adds it to the profile. */
  onImportCustom: () => unknown;
};

/** TF2's own settings, or one of mastercomfig's presets. */
type Quality = "stock" | ComfigPreset;
type Tab = "quality" | "addons";

const TABS: { id: Tab; label: string }[] = [
  { id: "quality", label: "Quality" },
  { id: "addons", label: "Add-ons" },
];
/** Weapon has the switch for this one. */
const IN_WEAPON = "transparent-viewmodels";
/** Going past a setting on the way to another should not flash its picture. */
const POINT_DELAY = 150;

/** The profile's cfgs change folder, so what still waits is saved before. */
const MOVE: WriteText = { saveFirst: true };

export function GraphicsPanel({ host, pane }: { host: PanelHost; pane: GraphicsPane }) {
  const { api, detail, stage, blocked, write, undo, onAside } = host;
  const { state } = pane;
  const comfig = detail.layer === "comfig";
  const foreign = comfig && state.supportedLoader === false;
  const saved: Quality = comfig ? state.preset : "stock";
  const [quality, pickQuality] = usePicked<Quality>(saved);
  const [pointed, setPointed] = useState<Quality | null>(null);
  const [tab, setTab] = useState<Tab>("quality");
  const [pictures, setPictures] = useState(false);
  const [compared, setCompared] = useState<Quality>(saved);
  const [shown, setShown] = useState<string | null>(null);
  const { modules, setLevel } = host.modules;
  const release = useComfigRelease(api, detail, comfig && !foreign ? state : null);
  const open = comfig && !foreign ? tab : "quality";

  /* ---- the scene and the pictures beside the panel ---- */

  const levelOf = (value: Quality) =>
    sceneLevel(value === "stock" ? "vanilla" : "comfig", value === "stock" ? "none" : value);
  const level = levelOf(pointed ?? quality);
  useEffect(() => stage?.setLevel(level), [stage, level]);
  const own = useRef(level);
  own.current = levelOf(saved);
  useEffect(() => () => stage?.setLevel(own.current), [stage]);

  const module = open === "quality" && comfig && shown ? COMFIG_MODULE_PREVIEWS[shown] : undefined;
  const pair = open === "quality" && pictures ? presetComparePair(quality, compared) : null;
  const { left, right } = pair ?? {};
  useEffect(() => {
    if (left && right) {
      const before = COMFIG_PRESET_PREVIEWS[left];
      const after = COMFIG_PRESET_PREVIEWS[right];
      onAside(
        <Pictures
          beforeLabel={before.label}
          afterLabel={after.label}
          media={{
            kind: "image",
            beforeSrc: before.src,
            afterSrc: after.src,
            altBefore: before.alt,
            altAfter: after.alt,
          }}
        />,
        () => setPictures(false),
      );
    } else if (module) onAside(<Pictures {...module} />);
    else onAside(null);
  }, [onAside, left, right, module]);
  useEffect(() => () => onAside(null), [onAside]);

  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The picture stays when the pointer leaves, so it can be compared by hand.
  const point = (id: string, here: boolean) => {
    clearTimeout(timer.current);
    if (here) timer.current = window.setTimeout(() => setShown(id), POINT_DELAY);
  };

  /* ---- saving ---- */

  const save = (action: () => Promise<unknown>, text?: WriteText) =>
    write(
      async () => {
        if ((await action()) === null) return null;
      },
      { success: "Graphics saved", failure: "Could not save graphics", ...text },
    );
  const goBack = async (move: ComfigMove): Promise<Undone> => {
    let gone: string | null = null;
    const done = await save(async () => {
      try {
        await api.undoComfigMove(move);
      } catch (error) {
        if (!(await comfigMoveGone(api, move, error))) throw error;
        gone = parseInvokeError(error).message;
        return null;
      }
    }, MOVE);
    return gone === null ? done : { gone };
  };
  const presetBack = async (before: ComfigPreset, now: ComfigPreset): Promise<Undone> => {
    let gone = false;
    const done = await save(async () => {
      const { layer } = (await api.getActiveProfileDetail()) ?? {};
      // Without mastercomfig the state still names a preset.
      gone = layer !== "comfig" || (await api.getComfigState())?.preset !== now;
      if (gone) return null;
      await api.setComfigPreset(before);
    });
    return gone ? { gone: CHANGED_SINCE } : done;
  };
  const setQuality = (next: Quality) => {
    if (next === quality) return;
    const before = quality;
    let back: (() => Promise<Undone>) | null = null;
    const change = () => {
      if (next === "stock")
        return save(
          async () => {
            const move = await api.leaveComfig();
            back = () => goBack(move);
          },
          { ...MOVE, success: "Now TF2's own graphics" },
        );
      if (before === "stock")
        return save(
          async () => {
            const move = await api.moveToComfig(next);
            back = () => goBack(move);
          },
          { ...MOVE, success: "Now mastercomfig", pending: "Getting mastercomfig…" },
        );
      return save(async () => {
        const preset = (await api.getComfigState())?.preset ?? before;
        await api.setComfigPreset(next);
        back = () => presetBack(preset, next);
      });
    };
    undo({
      label: "graphics",
      made: pickQuality(next, change),
      undo: async () => (back ? back() : true),
      // Only the last restore point of each kind is kept.
      ...(next === "stock"
        ? { key: "leave-comfig", only: true }
        : before === "stock"
          ? { key: "to-comfig", only: true }
          : {}),
    });
  };

  return (
    <Panel
      title="Graphics"
      back="Close"
      onBack={host.onBack}
      tabs={comfig && !foreign ? TABS : undefined}
      tab={open}
      onTab={(id) => setTab(id as Tab)}
    >
      {foreign ? (
        <p className="panel-note">
          This profile's mastercomfig files were changed outside execs, so execs leaves them as they
          are.
        </p>
      ) : null}
      {open === "quality" ? (
        <>
          {foreign ? null : (
            <>
              {comfig && oldComfigPresetMessage(state.preset) ? (
                <p className="panel-note">{oldComfigPresetMessage(state.preset)}</p>
              ) : null}
              <PanelGroup>
                <div data-testid="graphics-quality">
                  <PanelPick
                    wrap="words"
                    label="Quality"
                    options={[
                      { id: "stock" as const, label: "TF2's own" },
                      ...COMFIG_PRESETS.filter(({ id }) => id !== "none" || quality === "none").map(
                        ({ id, label, description }) => ({ id, label, title: description }),
                      ),
                    ]}
                    value={quality}
                    disabled={blocked !== null}
                    onPick={setQuality}
                    onTry={(id) => {
                      setPointed(id);
                      if (id) setCompared(id);
                    }}
                  />
                </div>
                <button
                  type="button"
                  className="panel-link mt-2"
                  aria-pressed={pictures}
                  onClick={() => setPictures((on) => !on)}
                >
                  {pictures ? "Hide pictures" : "Compare presets in game"}
                </button>
              </PanelGroup>
              {comfig ? (
                <Settings
                  owner={detail.id}
                  preset={state.preset}
                  modules={modules}
                  blocked={blocked}
                  onLevel={setLevel}
                  onPoint={point}
                />
              ) : (
                <p className="panel-note">The presets are mastercomfig's.</p>
              )}
            </>
          )}
          {release?.action || release?.retry ? (
            <PanelGroup>
              <p className="panel-note" aria-live="polite" data-testid="graphics-release">
                {release.name}. {release.status}{" "}
                {release.action ? (
                  <button
                    type="button"
                    className="panel-link"
                    disabled={blocked !== null}
                    title={blocked ?? undefined}
                    onClick={() =>
                      void save(() => api.updateComfigVpks(), {
                        success: "mastercomfig updated",
                        pending: "Updating mastercomfig…",
                      })
                    }
                  >
                    {release.action.label}
                  </button>
                ) : null}{" "}
                {release.retry ? (
                  <button type="button" className="panel-link" onClick={release.retry}>
                    Try again
                  </button>
                ) : null}
              </p>
            </PanelGroup>
          ) : null}
        </>
      ) : (
        <AddOns
          host={host}
          custom={hasComfigCustom(detail.files.map((file) => file.path))}
          onImportCustom={pane.onImportCustom}
        />
      )}
    </Panel>
  );
}

/** Whether a move that could not be taken back now can't be taken back later either. */
async function comfigMoveGone(
  api: Pick<Api, "listRestorePoints">,
  move: ComfigMove,
  error: unknown,
): Promise<boolean> {
  if (parseInvokeError(error).code === "ProfileChanged") return true;
  try {
    const { points } = await api.listRestorePoints();
    return !points.some(({ id }) => id === move.restorePoint.id);
  } catch {
    return false;
  }
}

/** The game itself with a setting one way and the other, over the scene. */
function Pictures(props: Pick<Tf2BeforeAfterSpec, "beforeLabel" | "afterLabel" | "media">) {
  return (
    <figure className="scene-shots" data-testid="graphics-pictures">
      <BeforeAfterPreview
        beforeLabel={props.beforeLabel}
        afterLabel={props.afterLabel}
        media={props.media}
      />
    </figure>
  );
}

function Settings({
  owner,
  preset,
  modules,
  blocked,
  onLevel,
  onPoint,
}: {
  owner: string;
  preset: ComfigPreset;
  modules: Record<string, string>;
  blocked: string | null;
  onLevel: (id: string, level: string) => void;
  onPoint: (id: string, here: boolean) => void;
}) {
  const others = useKept(
    `${owner} ${preset}`,
    COMFIG_MODULES.filter(
      ({ id }) =>
        !COMFIG_MAIN_MODULES.includes(id) &&
        modules[id] &&
        modules[id] !== comfigPresetLevel(preset, id),
    ).map(({ id }) => id),
  );
  const settings = (list: readonly ComfigModule[]) =>
    list.map((module) => (
      <ModuleSetting
        key={module.id}
        module={module}
        preset={preset}
        level={modules[module.id] ?? ""}
        blocked={blocked}
        onLevel={(level) => onLevel(module.id, level)}
        onPoint={(here) => onPoint(module.id, here)}
      />
    ));
  return (
    <>
      <PanelGroup>
        {settings(COMFIG_MODULES.filter(({ id }) => COMFIG_MAIN_MODULES.includes(id)))}
      </PanelGroup>
      {others.size > 0 ? (
        <PanelGroup title="Also changed">
          {settings(COMFIG_MODULES.filter(({ id }) => others.has(id)))}
        </PanelGroup>
      ) : null}
    </>
  );
}

function ModuleSetting({
  module,
  preset,
  level,
  blocked,
  onLevel,
  onPoint,
}: {
  module: ComfigModule;
  preset: ComfigPreset;
  /** The profile's own level, or empty for the preset's. */
  level: string;
  blocked: string | null;
  onLevel: (level: string) => void;
  onPoint: (here: boolean) => void;
}) {
  const given = comfigPresetLevel(preset, module.id) ?? "";
  const value = level || given;
  const levels = [
    ...(given ? [] : [""]),
    ...module.levels,
    ...(value && !module.levels.includes(value) ? [value] : []),
  ];
  const name = (id: string) => (id ? comfigLevelName(id) : "Not set");
  // Choosing what the preset has is going back to the preset.
  const choose = (next: string) => onLevel(next === given ? "" : next);
  const disabled = blocked !== null;
  const onOff = module.levels.join() === "off,on";
  return (
    <PanelSetting
      changed={level !== "" && level !== given}
      back={given ? `Back to ${comfigPresetLabel(preset)}: ${name(given)}` : "Back to not set"}
      blocked={blocked}
      onBack={() => onLevel("")}
      onPoint={onPoint}
    >
      {onOff && given ? (
        <PanelSwitch
          label={module.label}
          on={value === "on"}
          disabled={disabled}
          onChange={(on) => choose(on ? "on" : "off")}
        />
      ) : onOff || module.kinds ? (
        <PanelPick
          title
          wrap="words"
          label={module.label}
          options={levels.map((id) => ({ id, label: name(id) }))}
          value={value}
          disabled={disabled}
          onPick={choose}
        />
      ) : (
        <PanelSlide
          wide
          label={module.label}
          min={0}
          max={levels.length - 1}
          value={levels.indexOf(value)}
          shown={name(value)}
          disabled={disabled}
          onChange={(at) => choose(levels[at] ?? "")}
        />
      )}
    </PanelSetting>
  );
}

function AddOns({
  host,
  custom,
  onImportCustom,
}: {
  host: PanelHost;
  /** The profile already holds a comfig-custom folder. */
  custom: boolean;
  onImportCustom: () => unknown;
}) {
  const { api, blocked, addons } = host;
  const openLink = useOpenLink(api.openExternal);
  return (
    <>
      <PanelGroup>
        {OFFICIAL_ADDONS.filter(({ id }) => id !== IN_WEAPON).map(({ id, label }) => (
          <PanelSwitch
            key={id}
            label={label}
            note={OFFICIAL_ADDON_DETAILS[id]}
            on={addons.on.includes(id)}
            disabled={blocked !== null}
            onChange={(on) => addons.set(id, on)}
          />
        ))}
        {addons.on.includes(IN_WEAPON) ? (
          <p className="panel-note">
            Transparent weapons are on too.{" "}
            <button
              type="button"
              className="panel-link"
              onClick={() => host.onNavigate("viewmodels")}
            >
              Weapon
            </button>
          </p>
        ) : null}
      </PanelGroup>
      <PanelGroup
        title="comfig-custom folder"
        action={
          <button
            type="button"
            className="panel-link"
            disabled={blocked !== null}
            title={blocked ?? undefined}
            onClick={() => void onImportCustom()}
          >
            Import…
          </button>
        }
      >
        <p className="panel-note">
          {custom
            ? "In this profile. Importing another replaces it."
            : "Settings made on comfig.app come as this folder."}{" "}
          <button
            type="button"
            className="panel-link"
            onClick={() => void api.openEmbeddedPage("comfig-extras")}
          >
            Open comfig.app
          </button>
        </p>
      </PanelGroup>
      <PanelGroup>
        <PanelLinks label="mastercomfig is not affiliated with execs.">
          <button
            type="button"
            className="panel-link"
            onClick={() => void api.openEmbeddedPage("comfig-docs")}
          >
            Guide
          </button>
          <button
            type="button"
            className="panel-link"
            onClick={() => void openLink("https://docs.comfig.app/latest/support_me/")}
          >
            Donate
          </button>
        </PanelLinks>
      </PanelGroup>
    </>
  );
}
