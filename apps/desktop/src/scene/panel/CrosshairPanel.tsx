import { type ReactNode, useEffect, useState } from "react";
import { ColorPicker } from "../../crosshair/ColorPicker";
import { CrosshairDraw } from "../../crosshair/CrosshairDraw";
import { CrosshairPick } from "../../crosshair/CrosshairPick";
import {
  CrosshairFor,
  type CrosshairTarget,
  CrosshairWeapons,
  targetName,
  targetValue,
} from "../../crosshair/CrosshairWeapons";
import { type CrosshairUse, useCrosshair, useCrosshairLook } from "../../crosshair/useCrosshair";
import type { ContentIndex, CrosshairSourceStatus, StockCrosshairSprite } from "../../lib/bridge";
import { assignmentFor, tf2CrosshairFile } from "../../lib/crosshair-ui";
import { CROSSHAIR_SCALE_MAX, CROSSHAIR_SCALE_MIN } from "../../lib/gameplay-ui";
import { PanelStep } from "./Choices";
import { useFoundSetting } from "./found";
import type { PanelHost } from "./host";
import { Panel, PanelSetting } from "./Panel";

export type CrosshairPaneProps = {
  /** Valve's crosshairs, decoded from the player's game files. */
  stockSprites: Record<string, StockCrosshairSprite> | null;
  sourceStatus: CrosshairSourceStatus | null;
  stockArtSources: ContentIndex | null;
  hudOverlayState: "enabled" | "disabled" | "possible" | "none";
  hudName?: string;
  /** Shows the named `tf/custom` pack in Mods. */
  onOpenMods: (pack: string) => void;
};

/** TF2's own size for a sprite. */
const OWN_SCALE = 32;
const TABS = [
  { id: "pick", label: "Pick" },
  { id: "draw", label: "Draw" },
  { id: "weapons", label: "Per weapon" },
];

export function CrosshairPanel({ host, pane }: { host: PanelHost; pane: CrosshairPaneProps }) {
  const use = useCrosshair(host, pane.stockSprites);
  const [tab, setTab] = useState("pick");
  const [target, setTarget] = useState<CrosshairTarget | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const { scale, look } = host.crosshair;
  const found = useFoundSetting("Crosshair");
  useEffect(() => {
    if (found?.part) setTarget(null);
  }, [found]);

  // From one weapon's crosshairs the way back is the list of weapons.
  useEffect(() => {
    if (!target) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setTarget(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [target]);

  const draw = (name: string) => {
    setEditing(name);
    setTab("draw");
  };
  return (
    <Panel
      key={target ? "weapon" : "crosshair"}
      title={target ? targetName(target) : "Crosshair"}
      back={target ? "Per weapon" : "Close"}
      onBack={target ? () => setTarget(null) : host.onBack}
      tabs={target ? undefined : TABS}
      tab={tab}
      onTab={(next) => {
        setEditing(use.draft.shape);
        setTab(next);
      }}
      foot={
        <div className="crosshair-look">
          <PanelSetting
            changed={scale !== OWN_SCALE}
            back={`Back to ${OWN_SCALE}`}
            blocked={null}
            onBack={() => look({ scale: OWN_SCALE })}
          >
            <PanelStep
              label="Size"
              value={scale}
              min={CROSSHAIR_SCALE_MIN}
              max={CROSSHAIR_SCALE_MAX}
              disabled={!host.ready}
              onChange={(next) => look({ scale: next })}
            />
          </PanelSetting>
          <ColorPicker
            color={use.color}
            disabled={!host.ready}
            onChange={(color) => look({ color })}
          />
        </div>
      }
    >
      {target ? null : <Notices host={host} pane={pane} use={use} />}
      {tab === "draw" && !target ? (
        <CrosshairDraw use={use} editing={editing} onEditing={setEditing} />
      ) : (
        <Lists host={host} use={use} tab={tab} target={target} onTarget={setTarget} onEdit={draw} />
      )}
    </Panel>
  );
}

function Lists({
  host,
  use,
  tab,
  target,
  onTarget,
  onEdit,
}: {
  host: PanelHost;
  use: CrosshairUse;
  tab: string;
  target: CrosshairTarget | null;
  onTarget: (target: CrosshairTarget) => void;
  onEdit: (name: string) => void;
}) {
  const { draft } = use;
  const held = host.weapon?.script;
  const name =
    tab === "pick"
      ? draft.shape
      : ((target && targetValue(draft, target)) ??
        (held ? assignmentFor(draft, held) : draft.shape));
  const onTry = useCrosshairLook(use, { name, pixels: use.pixelsFor(name) });
  if (target) return <CrosshairFor use={use} target={target} onTry={onTry} />;
  return tab === "weapons" ? (
    <CrosshairWeapons host={host} use={use} onOpen={onTarget} />
  ) : (
    <CrosshairPick host={host} use={use} onTry={onTry} onEdit={onEdit} />
  );
}

/** What keeps TF2 from showing the crosshair as it is drawn here, one line each. */
function Notices({
  host,
  pane,
  use,
}: {
  host: PanelHost;
  pane: CrosshairPaneProps;
  use: CrosshairUse;
}) {
  const { sourceStatus: status, stockArtSources: art, hudName = "Your HUD" } = pane;
  const lines: { id: string; text: string; action?: ReactNode }[] = [];
  const act = (label: string, run: () => void, writes = false) => (
    <button
      type="button"
      className="panel-link"
      disabled={writes && host.blocked !== null}
      title={writes ? (host.blocked ?? undefined) : undefined}
      onClick={run}
    >
      {label}
    </button>
  );
  if (use.failed)
    lines.push({
      id: "failed",
      text: "This crosshair is not saved yet.",
      action: (
        <>
          {act("Try again", use.retry, true)} {act("Go back", use.discard)}
        </>
      ),
    });
  if (use.record?.sourceChanged)
    lines.push({
      id: "changed",
      text: "Your custom crosshairs were changed outside execs.",
      action: act("Repair", use.rebuild, true),
    });
  else if (use.live && status?.state === "changed")
    lines.push({
      id: "scripts",
      text: "TF2 updated its weapon files.",
      action: act("Repair", use.rebuild, true),
    });
  else if (use.live && status?.state === "unverified")
    lines.push({
      id: "scripts",
      text: "Your crosshairs may not match this version of TF2.",
      action: act("Repair", use.rebuild, true),
    });
  else if (use.live && status?.state === "unavailable")
    lines.push({
      id: "scripts",
      text: `TF2's weapon files could not be checked: ${status.reason ?? "they can't be read"}.`,
    });
  if (pane.hudOverlayState === "enabled" || pane.hudOverlayState === "possible")
    lines.push({
      id: "hud",
      text:
        pane.hudOverlayState === "enabled"
          ? `${hudName} draws its own crosshair over this one.`
          : `${hudName} can draw a crosshair of its own.`,
      action: act("HUD options", () => host.onNavigate("hud")),
    });
  const file = tf2CrosshairFile(use.draft.shape);
  const other = file
    ? [`${file}.vtf`, `${file}.vmt`].flatMap(
        (name) => art?.hits[`materials/vgui/crosshairs/${name}`] ?? [],
      )[0]
    : undefined;
  if (other)
    lines.push({
      id: "art",
      text: `${other.pack} replaces this crosshair's picture in TF2.`,
      action: act("Show in Mods", () => pane.onOpenMods(other.pack)),
    });
  if (art?.incomplete.length)
    lines.push({
      id: "scan",
      text: `Some mods could not be checked for crosshairs: ${art.incomplete[0]}`,
    });
  return lines.map(({ id, text, action }) => (
    <p key={id} className="panel-note" data-testid={`crosshair-note-${id}`}>
      {text} {action}
    </p>
  ));
}
