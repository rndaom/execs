import { useState } from "react";
import { Modal } from "../components/ui/Modal";
import { crosshairLabelMatches } from "../lib/crosshair-labels";
import { CROSSHAIR_PRESETS } from "../lib/crosshair-presets";
import {
  CROSSHAIR_SHAPES,
  CUSTOM_CROSSHAIR_SHAPE,
  EXTERNAL_CROSSHAIR_CHOICE,
  TF2_CROSSHAIR_CHOICES,
} from "../lib/crosshair-ui";
import type { PanelHost } from "../scene/panel/host";
import { PanelFind, PanelGroup, PanelTile, PanelTiles } from "../scene/panel/Panel";
import { CrosshairThumb } from "./CrosshairThumb";
import type { CrosshairUse } from "./useCrosshair";
import { useCrosshairImport } from "./useCrosshairImport";

/** Fewer than this are found faster by eye. */
const FIND_FROM = 32;
/** A tile's sprite, a device pixel or more for each of its own. */
const TILE = 72;

/** Every crosshair the profile can use, by where it comes from. */
function groupsOf(use: CrosshairUse, external: boolean) {
  const used = new Set([use.draft.shape, ...Object.values(use.draft.assignments)]);
  const own = use.pixelsFor(CUSTOM_CROSSHAIR_SHAPE) || used.has(CUSTOM_CROSSHAIR_SHAPE);
  return [
    {
      title: "TF2's own",
      names: [...TF2_CROSSHAIR_CHOICES, ...(external ? [EXTERNAL_CROSSHAIR_CHOICE] : [])],
    },
    {
      title: "Shapes",
      // Earlier shapes stay listed only while the profile uses one.
      names: [
        ...CROSSHAIR_PRESETS.map(({ name }) => name),
        ...CROSSHAIR_SHAPES.filter((name) => used.has(name)),
      ],
    },
    { title: "Yours", names: [...(own ? [CUSTOM_CROSSHAIR_SHAPE] : []), ...use.own] },
  ];
}

/** Only the pack has an imported VTF's file, so taking it out can't be undone. */
const forGood = (use: CrosshairUse, name: string) => use.draft.library[name]?.format === "vtf";

function Tile({
  use,
  name,
  on,
  blocked,
  onPick,
  onTry,
  onEdit,
  onRemove,
}: {
  use: CrosshairUse;
  name: string;
  on: boolean;
  blocked: string | null;
  onPick: (name: string) => void;
  onTry: (name: string | null) => void;
  onEdit?: (name: string) => void;
  onRemove?: (name: string) => void;
}) {
  const own = use.own.includes(name);
  return (
    <PanelTile
      name={use.labelFor(name)}
      picture={<CrosshairThumb pixels={use.pixelsFor(name)} color={use.color} size={TILE} />}
      on={on}
      blocked={blocked}
      onPick={() => onPick(name)}
      onTry={(here) => onTry(here ? name : null)}
      onEdit={own && onEdit && use.designFor(name) ? () => onEdit(name) : undefined}
      onRemove={own && onRemove ? () => onRemove(name) : undefined}
      removeWord={forGood(use, name) ? "Delete" : "Remove"}
    />
  );
}

/** The crosshairs one weapon, or a kind of weapon, can have. */
export function CrosshairChoices({
  use,
  value,
  blocked,
  onPick,
  onTry,
}: {
  use: CrosshairUse;
  /** Null where the weapons differ. */
  value: string | null;
  blocked: string | null;
  onPick: (name: string) => void;
  onTry: (name: string | null) => void;
}) {
  return groupsOf(use, false).map(({ title, names }) =>
    names.length > 0 ? (
      <PanelGroup key={title} title={title}>
        <PanelTiles>
          {names.map((name) => (
            <Tile
              key={name}
              use={use}
              name={name}
              on={name === value}
              blocked={blocked}
              onPick={onPick}
              onTry={onTry}
            />
          ))}
        </PanelTiles>
      </PanelGroup>
    ) : null,
  );
}

export function CrosshairPick({
  host,
  use,
  onTry,
  onEdit,
}: {
  host: PanelHost;
  use: CrosshairUse;
  onTry: (name: string | null) => void;
  onEdit: (name: string) => void;
}) {
  const [term, setTerm] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const imports = useCrosshairImport({
    onImage: use.addImage,
    onVtf: use.addVtf,
    previewVtf: host.api.previewCrosshairVtf,
  });
  const groups = groupsOf(use, use.external);
  const wanted = term.trim() !== "";
  const shown = groups.map((group) => ({
    ...group,
    names: group.names.filter((name) => crosshairLabelMatches(use.labelFor(name), term)),
  }));
  const { blocked } = use;
  const remove = (name: string) => {
    onTry(null);
    if (forGood(use, name)) setRemoving(name);
    else use.remove(name);
  };
  return (
    <>
      {groups.flatMap(({ names }) => names).length >= FIND_FROM ? (
        <PanelFind term={term} onTerm={setTerm} />
      ) : null}
      {shown.map(({ title, names }) =>
        names.length > 0 || (title === "Yours" && !wanted) ? (
          <PanelGroup
            key={title}
            title={title}
            action={
              title === "Yours" ? (
                <label className="panel-link crosshair-import" title={blocked ?? "PNG or VTF"}>
                  Import…
                  <input
                    type="file"
                    className="sr-only"
                    accept="image/png,.png,.vtf"
                    aria-label="Import a PNG or VTF"
                    disabled={blocked !== null}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) void imports.pick(file);
                    }}
                  />
                </label>
              ) : null
            }
          >
            {title === "Yours" && (imports.reading || imports.error) ? (
              <p className="panel-note" role={imports.error ? "alert" : "status"}>
                {imports.error ?? "Reading the file…"}
              </p>
            ) : null}
            <PanelTiles>
              {names.map((name) => (
                <Tile
                  key={name}
                  use={use}
                  name={name}
                  on={name === use.draft.shape}
                  blocked={use.blockedFor(name)}
                  onPick={use.pickMain}
                  onTry={onTry}
                  onEdit={onEdit}
                  onRemove={remove}
                />
              ))}
            </PanelTiles>
            {title === "Yours" && names.some((name) => name.startsWith("venom_")) ? (
              <p className="panel-note">Venom Crosshairs by HbiVnm and their creators.</p>
            ) : null}
          </PanelGroup>
        ) : null,
      )}
      {wanted && shown.every(({ names }) => names.length === 0) ? (
        <p className="panel-note">Nothing found for "{term.trim()}".</p>
      ) : null}
      {use.record && !wanted ? (
        <p className="panel-note">
          <button
            type="button"
            className="panel-link"
            disabled={blocked !== null}
            title={blocked ?? undefined}
            onClick={() => setRemoving("")}
          >
            Delete custom crosshairs…
          </button>
        </p>
      ) : null}
      <Modal
        open={removing !== null}
        role="alertdialog"
        testId="crosshair-remove"
        title={removing ? `Delete ${use.labelFor(removing)}?` : "Delete custom crosshairs?"}
        description={
          removing
            ? "Its file is deleted from this profile. This can't be undone."
            : "Every crosshair you drew or imported is deleted from this profile, and each weapon has TF2's own again. This can't be undone."
        }
        onClose={() => setRemoving(null)}
      >
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setRemoving(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={blocked !== null}
            onClick={() => {
              if (removing) use.remove(removing);
              else use.removeAll();
              setRemoving(null);
            }}
          >
            Delete
          </button>
        </div>
      </Modal>
    </>
  );
}
