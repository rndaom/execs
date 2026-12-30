import { SlidersHorizontal } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { BeforeAfterPreview } from "../../components/ui/BeforeAfterPreview";
import { ContextMenuItem, ContextMenuSeparator } from "../../components/ui/ContextMenu";
import { Switch } from "../../components/ui/Switch";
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
import { OFFICIAL_ADDONS, type OfficialAddonId } from "../../lib/first-run-ui";
import { sceneLevel } from "../../lib/scene-ui";
import {
  COMFIG_MODULE_PREVIEWS,
  COMFIG_PRESET_PREVIEWS,
  isPreviewPreset,
  type Tf2BeforeAfterSpec,
} from "../../lib/tf2-previews";
import { CHANGED_SINCE, type Undone } from "../useSceneUndo";
import { PanelChoice, PanelLead, PanelLook, PanelLooks } from "./Choices";
import { useFoundSetting } from "./found";
import type { PanelHost, WriteText } from "./host";
import { PageMenu } from "./PageMenu";
import { Panel, PanelGroup, PanelHint, PanelPill, PanelPills, PanelSetting } from "./Panel";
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

/** What a profile starts mastercomfig with, before it had a preset of its own. */
const FIRST: ComfigPreset = "medium";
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
  const [atAddons, setAtAddons] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const { modules, setLevel } = host.modules;
  const release = useComfigRelease(api, detail, comfig && !foreign ? state : null);
  const addons = comfig && !foreign && atAddons;
  const found = useFoundSetting("Graphics");
  useEffect(() => {
    if (found) setAtAddons(found.part === "addons");
  }, [found]);
  // Switched off and on again, the profile gets the preset it had.
  const last = useRef(FIRST);
  if (quality !== "stock" && offered(quality)) last.current = quality;

  /* ---- the scene and the pictures beside the panel ---- */

  const levelOf = (value: Quality) =>
    sceneLevel(value === "stock" ? "vanilla" : "comfig", value === "stock" ? "none" : value);
  const level = levelOf(pointed ?? quality);
  useEffect(() => stage?.setLevel(level), [stage, level]);
  const own = useRef(level);
  own.current = levelOf(saved);
  useEffect(() => () => stage?.setLevel(own.current), [stage]);

  const module = !addons && comfig && shown ? COMFIG_MODULE_PREVIEWS[shown] : undefined;
  useEffect(() => onAside(module ? <Pictures {...module} /> : null), [onAside, module]);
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

  if (addons)
    return (
      <AddOns
        host={host}
        custom={hasComfigCustom(detail.files.map((file) => file.path))}
        onImportCustom={pane.onImportCustom}
        onBack={() => setAtAddons(false)}
      />
    );
  const old = comfig ? oldComfigPresetMessage(state.preset) : null;
  return (
    <Panel
      key="graphics"
      title="Graphics"
      back="Close"
      onBack={host.onBack}
      action={
        foreign ? undefined : (
          <span className="panel-title-switch" title={blocked ?? undefined}>
            <span aria-hidden="true">mastercomfig</span>
            <Switch
              label="mastercomfig"
              testId="graphics-comfig"
              checked={quality !== "stock"}
              disabled={blocked !== null}
              onChange={(on) => setQuality(on ? last.current : "stock")}
            />
          </span>
        )
      }
    >
      {foreign ? (
        <p className="panel-note">
          This profile's mastercomfig files were changed outside execs, so execs leaves them as they
          are.
        </p>
      ) : (
        <PanelGroup>
          {old ? <p className="panel-note">{old}</p> : null}
          <PanelLooks label="Quality" testId="graphics-quality">
            {COMFIG_PRESETS.filter(({ id }) => id !== "none" || quality === "none").map(
              ({ id, label, description }) => (
                <PanelLook
                  key={id}
                  name={label}
                  title={description}
                  picture={<PresetPicture id={id} />}
                  on={quality === id}
                  blocked={blocked}
                  onPick={() => setQuality(id)}
                  onTry={(here) => setPointed(here ? id : null)}
                />
              ),
            )}
          </PanelLooks>
          {comfig ? (
            <div className="panel-choices">
              <Settings
                owner={detail.id}
                preset={state.preset}
                modules={modules}
                blocked={blocked}
                onLevel={setLevel}
                onPoint={point}
              />
              <PanelLead
                label="Add-ons"
                value={host.addons.on.filter((id) => id !== IN_WEAPON).length || "None"}
                onOpen={() => setAtAddons(true)}
              />
            </div>
          ) : null}
        </PanelGroup>
      )}
      {release?.action || release?.retry ? (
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
      ) : null}
    </Panel>
  );
}

/** A preset mastercomfig still has, and not the one without any. */
const offered = (id: ComfigPreset) =>
  id !== "none" && COMFIG_PRESETS.some((entry) => entry.id === id);

function PresetPicture({ id }: { id: ComfigPreset }) {
  const picture = isPreviewPreset(id) ? COMFIG_PRESET_PREVIEWS[id] : null;
  return picture ? (
    <img src={picture.src} alt="" />
  ) : (
    <SlidersHorizontal size={24} aria-hidden="true" />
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
  return settings(
    COMFIG_MODULES.filter(({ id }) => COMFIG_MAIN_MODULES.includes(id) || others.has(id)),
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
  return (
    <PanelSetting
      changed={level !== "" && level !== given}
      back={given ? `Back to ${comfigPresetLabel(preset)}: ${name(given)}` : "Back to not set"}
      blocked={blocked}
      onBack={() => onLevel("")}
      onPoint={onPoint}
    >
      <PanelChoice
        label={module.label}
        options={levels.map((id) => ({ id, label: name(id) }))}
        value={value}
        disabled={blocked !== null}
        title={blocked ?? undefined}
        onPick={choose}
      />
    </PanelSetting>
  );
}

/** Small extras of mastercomfig that are on or off, and what comfig.app makes. */
function AddOns({
  host,
  custom,
  onImportCustom,
  onBack,
}: {
  host: PanelHost;
  /** The profile already holds a comfig-custom folder. */
  custom: boolean;
  onImportCustom: () => unknown;
  onBack: () => void;
}) {
  const { api, blocked, addons } = host;
  const openLink = useOpenLink(api.openExternal);
  const [pointed, setPointed] = useState<OfficialAddonId | null>(null);
  return (
    <Panel
      key="addons"
      title="Add-ons"
      page="Graphics"
      back="Back to Graphics"
      onBack={onBack}
      action={
        <PageMenu>
          {(close) => {
            const item = (label: string, run: () => unknown, detail?: string) => (
              <ContextMenuItem
                detail={detail}
                onSelect={() => {
                  close();
                  void run();
                }}
              >
                {label}
              </ContextMenuItem>
            );
            return (
              <>
                <ContextMenuItem
                  disabled={blocked !== null}
                  title={blocked ?? undefined}
                  detail={custom ? "Replaces yours" : undefined}
                  onSelect={() => {
                    close();
                    void onImportCustom();
                  }}
                >
                  Import comfig-custom…
                </ContextMenuItem>
                {item("Open comfig.app", () => api.openEmbeddedPage("comfig-extras"))}
                <ContextMenuSeparator />
                {item("mastercomfig guide", () => api.openEmbeddedPage("comfig-docs"))}
                {item("Donate to mastercomfig", () =>
                  openLink("https://docs.comfig.app/latest/support_me/"),
                )}
              </>
            );
          }}
        </PageMenu>
      }
    >
      <PanelGroup>
        <PanelPills label="Add-ons">
          {OFFICIAL_ADDONS.filter(({ id }) => id !== IN_WEAPON).map(({ id, label }) => (
            <PanelPill
              key={id}
              name={label}
              on={addons.on.includes(id)}
              disabled={blocked !== null}
              onToggle={() => addons.set(id, !addons.on.includes(id))}
              onTry={(here) => setPointed(here ? id : null)}
            />
          ))}
        </PanelPills>
        <PanelHint>{pointed ? OFFICIAL_ADDON_DETAILS[pointed] : null}</PanelHint>
        {addons.on.includes(IN_WEAPON) ? (
          <PanelLead
            label="Transparent weapons"
            value="On"
            onOpen={() => host.onNavigate("viewmodels")}
          />
        ) : null}
      </PanelGroup>
    </Panel>
  );
}
