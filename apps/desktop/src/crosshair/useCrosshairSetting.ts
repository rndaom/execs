import { useCallback, useMemo, useRef, useState } from "react";
import { useAppStatus } from "../hooks/useAppStatus";
import { draftRecordKey } from "../hooks/useSeededDraft";
import { useSetting } from "../hooks/useSetting";
import type { Api } from "../lib/api";
import type { CrosshairRecord, StockCrosshairSprite } from "../lib/bridge";
import { allCfgLines, type CfgLines, unsetCvars } from "../lib/cfg-lines";
import {
  type CrosshairDesign,
  renderCrosshairDesign,
  serializeDesign,
} from "../lib/crosshair-designer";
import { DESIGN_PREFIX, IMAGE_PREFIX, libraryName, VTF_PREFIX } from "../lib/crosshair-labels";
import {
  CROSSHAIR_CANVAS_SIZE,
  type CrosshairColor,
  type CrosshairDraft,
  type CrosshairShape,
  CUSTOM_CROSSHAIR_SHAPE,
  crosshairNeedsPack,
  DESIGNED_CROSSHAIR_NAME,
  seedCrosshairDraft,
  TF2_DEFAULT_CHOICE,
  tf2ChoiceForFile,
  tf2CrosshairFile,
} from "../lib/crosshair-ui";
import { clampGameplay, type GameplaySettings, serializeGameplay } from "../lib/gameplay-ui";
import { crosshairPackLive } from "../lib/scene-ui";
import type { PanelHost } from "../scene/panel/host";
import type { PreviewPixels } from "./crosshairPixels";
import {
  type CrosshairSetup,
  crosshairPackChanges,
  crosshairParts,
  crosshairRules,
  crosshairSetup,
  designLibrary,
  writeCrosshair,
} from "./crosshairSave";

const SAVE = { success: "Crosshair saved", failure: "Could not save the crosshair" };

/** The picture of a crosshair whose bytes are at hand. An imported VTF brings its own. */
const pictures = new WeakMap<number[], PreviewPixels>();
function pictureOf(bytes: number[]): PreviewPixels {
  let picture = pictures.get(bytes);
  if (!picture) {
    picture = { width: CROSSHAIR_CANVAS_SIZE, height: CROSSHAIR_CANVAS_SIZE, rgba: bytes };
    pictures.set(bytes, picture);
  }
  return picture;
}

/**
 * The profile's crosshair: the shape, each weapon's own, the player's own
 * crosshairs, size and colour. It is one setting, so that whatever is changed
 * last is what is saved last. TF2's own crosshairs are lines of the managed cfg;
 * anything else rewrites the pack, which takes seconds in a large profile.
 *
 * With no pack running (none saved, or one switched off) it starts from TF2's
 * own `cl_crosshair_file`; a switched-off pack still lends its library, so saved
 * designs stay available.
 */
export function useCrosshairSetting({
  profileId,
  record,
  settings,
  lines,
  packPreviews,
  ready,
  api,
  write,
  writeCfg,
}: {
  profileId: string;
  record: CrosshairRecord | null;
  /** The profile's cfg settings as they were read. */
  settings: GameplaySettings;
  /** The crosshair's lines in the managed cfg. */
  lines: CfgLines;
  packPreviews: Record<string, StockCrosshairSprite> | null;
  ready: boolean;
  api: Api;
  write: PanelHost["write"];
  /** Writes the text of the managed cfg, without lines for `unset`, inside a write. */
  writeCfg: (text: string, scope: "crosshair", unset: string[]) => Promise<void>;
}) {
  const { running } = useAppStatus();
  const live = crosshairPackLive(record);
  const file: string = live ? (record?.stock?.file ?? "") : settings.cl_crosshair_file;
  const recordKey = JSON.stringify(record);
  // biome-ignore lint/correctness/useExhaustiveDependencies: recordKey covers record by value.
  const seed = useMemo((): CrosshairSetup => {
    const kept = seedCrosshairDraft(record);
    return {
      // The colour is TF2's own setting and never decides whether files change.
      draft: {
        ...kept,
        color: null,
        ...(live ? {} : { shape: tf2ChoiceForFile(file) as CrosshairShape, assignments: {} }),
      },
      live,
      file,
      scale: settings.cl_crosshair_scale,
      color: [settings.cl_crosshair_red, settings.cl_crosshair_green, settings.cl_crosshair_blue],
      lines,
    };
  }, [recordKey, live, file, settings, lines]);

  const stored = (name: string): PreviewPixels | null => {
    const old = name.startsWith("venom_") ? name.slice("venom_".length) : null;
    return (
      packPreviews?.[name] ??
      // Saved before these had a prefix of their own.
      (old && record?.library?.[old] === "vtf" && !(name in record.library)
        ? packPreviews?.[old]
        : null) ??
      null
    );
  };
  const now = useRef({ stored, packPreviews, settings });
  now.current = { stored, packPreviews, settings };
  const [rules] = useState(() => crosshairRules((name) => now.current.stored(name)));
  // Pictures of what was just written, until the pack's own are read again.
  const [written, setWritten] = useState<{
    since: typeof packPreviews;
    pictures: Record<string, PreviewPixels>;
  }>({ since: null, pictures: {} });

  const writeOwn = (setup: CrosshairSetup) =>
    writeCfg(
      serializeGameplay(
        clampGameplay({
          ...now.current.settings,
          cl_crosshair_file: setup.live
            ? live
              ? now.current.settings.cl_crosshair_file
              : ""
            : (setup.file as GameplaySettings["cl_crosshair_file"]),
          cl_crosshair_scale: setup.scale,
          cl_crosshair_red: setup.color[0],
          cl_crosshair_green: setup.color[1],
          cl_crosshair_blue: setup.color[2],
        }),
      ),
      "crosshair",
      unsetCvars(setup.lines, "crosshair"),
    );
  const keep = () => !!now.current.packPreviews?.[CUSTOM_CROSSHAIR_SHAPE];

  const setting = useSetting<CrosshairSetup>({
    record: draftRecordKey(profileId, "crosshair"),
    seed,
    split: crosshairParts,
    join: crosshairSetup,
    rules,
    ready,
    locked: running,
    save: async (take) => {
      let sent: CrosshairSetup | null = null;
      const saved = await write(
        async () => {
          const going = take();
          if (!going) return;
          sent = going.next;
          await writeCrosshair(api, writeOwn, going.next, going.saved, { keep: keep() });
        },
        crosshairPackChanges(setting.value, setting.saved) ? SAVE : { quiet: true },
      );
      const { draft } = (sent as CrosshairSetup | null) ?? {};
      if (saved && draft)
        setWritten({
          since: now.current.packPreviews,
          pictures: Object.fromEntries(
            Object.entries(draft.library).flatMap(([name, { bytes }]) =>
              bytes ? [[name, pictureOf(bytes)]] : [],
            ),
          ),
        });
      return saved;
    },
    name: () => "crosshair",
    tab: "crosshair",
  });
  const { value, change: edit } = setting;
  const { draft } = value;

  const change = useCallback(
    (update: (draft: CrosshairDraft) => CrosshairDraft) =>
      edit((setup) => {
        const next = update(setup.draft);
        return {
          ...setup,
          draft: next,
          live: crosshairNeedsPack(next),
          file: tf2CrosshairFile(next.shape) ?? setup.file,
          lines: allCfgLines("crosshair"),
        };
      }),
    [edit],
  );
  const look = useCallback(
    (update: { scale?: number; color?: CrosshairColor }) =>
      edit((setup) => ({ ...setup, ...update, lines: allCfgLines("crosshair") })),
    [edit],
  );

  const previewFor = (name: string): PreviewPixels | null => {
    const bytes = draft.library[name]?.bytes;
    if (bytes) return pictureOf(bytes);
    return (written.since === packPreviews ? written.pictures[name] : undefined) ?? stored(name);
  };
  const add = (name: string, format: "rgba" | "vtf", bytes: number[]) => {
    change((current) => ({
      ...current,
      shape: name,
      library: { ...current.library, [name]: { format, bytes } },
    }));
    return name;
  };
  const taken = (name: string) => name in draft.library;

  return {
    ...value,
    /** What the profile holds. */
    saved: setting.saved,
    unsaved: setting.unsaved,
    failed: setting.failed,
    flush: setting.flush,
    discard: setting.discard,
    forget: setting.forget,
    change,
    /** Size and colour. */
    look,
    /** The picture of one of the player's own crosshairs. */
    previewFor,
    /** Choices for single weapons kept with a pack that is off. */
    earlier: useMemo(
      () => (record?.inactive ? seedCrosshairDraft(record).assignments : {}),
      [record],
    ),
    /** Writes the pack again as it is saved. */
    rebuild: () =>
      write(
        () =>
          writeCrosshair(api, writeOwn, setting.saved, setting.saved, {
            rebuild: true,
            keep: keep(),
          }),
        SAVE,
      ),
    remove: (name: string) =>
      change((current) => {
        const { [name]: _gone, ...library } = current.library;
        const { [name]: _design, ...designs } = designLibrary(current.design);
        return {
          ...current,
          library,
          assignments: Object.fromEntries(
            Object.entries(current.assignments).filter(([, value]) => value !== name),
          ),
          shape: current.shape === name ? TF2_DEFAULT_CHOICE : current.shape,
          design: Object.keys(designs).length ? JSON.stringify(designs) : null,
        };
      }),
    /** Saves a design; `replace` overwrites that crosshair instead of adding one. */
    saveDesign: (design: CrosshairDesign, label?: string, replace?: string): string => {
      const name =
        replace && (taken(replace) || replace === DESIGNED_CROSSHAIR_NAME)
          ? replace
          : label
            ? libraryName(DESIGN_PREFIX, label, taken)
            : DESIGNED_CROSSHAIR_NAME;
      // Stored untinted; the tint is cl_crosshair_red, green and blue.
      const bytes = Array.from(renderCrosshairDesign(design, null));
      change((current) => ({
        ...current,
        // A new design becomes the main crosshair; an edited one stays wherever
        // it is already used.
        shape: replace === name ? current.shape : name,
        design: JSON.stringify({
          ...designLibrary(current.design),
          [name]: serializeDesign(design, label),
        }),
        library: { ...current.library, [name]: { format: "rgba", bytes } },
      }));
      return name;
    },
    /** A named 64×64 image in the library; returns its name. */
    addImage: (pixels: number[], label: string): string =>
      add(libraryName(IMAGE_PREFIX, label, taken), "rgba", pixels),
    /** A named VTF in the library, shown as `sprite`; returns its name. */
    addVtf: (bytes: number[], sprite: StockCrosshairSprite, label: string): string => {
      pictures.set(bytes, { width: sprite.width, height: sprite.height, rgba: sprite.rgba });
      return add(libraryName(VTF_PREFIX, label, taken), "vtf", bytes);
    },
  };
}

export type CrosshairSetting = ReturnType<typeof useCrosshairSetting>;
