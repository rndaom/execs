import {
  assignmentFor,
  assignSlotForAllClasses,
  type CrosshairDraft,
  catalogSlots,
  slotAssignment,
  type Tf2Class,
  WEAPON_CATALOG,
  type WeaponSlot,
  weaponsForClass,
} from "../lib/crosshair-ui";
import { sceneClass } from "../lib/scene-ui";
import { ClassPicker } from "../scene/ClassPicker";
import type { PanelHost } from "../scene/panel/host";
import { PanelGroup, PanelRow, PanelRows, PanelTile, PanelTiles } from "../scene/panel/Panel";
import { CrosshairChoices } from "./CrosshairPick";
import { CrosshairThumb } from "./CrosshairThumb";
import type { CrosshairUse } from "./useCrosshair";

/** One weapon of the class in view, or a slot for every class. */
export type CrosshairTarget = { script: string } | { slot: WeaponSlot };

function slotName(slot: string): string {
  return slot === "pda" ? "PDA" : slot[0].toUpperCase() + slot.slice(1);
}

export function targetName(target: CrosshairTarget): string {
  if ("slot" in target)
    return `Every ${slotName(target.slot).replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase())}`;
  return WEAPON_CATALOG.find(({ script }) => script === target.script)?.label ?? target.script;
}

export function targetValue(draft: CrosshairDraft, target: CrosshairTarget): string | null {
  return "slot" in target
    ? slotAssignment(draft, target.slot)
    : assignmentFor(draft, target.script);
}

function withTarget(draft: CrosshairDraft, target: CrosshairTarget, name: string): CrosshairDraft {
  if ("slot" in target) return assignSlotForAllClasses(draft, target.slot, name);
  const assignments = { ...draft.assignments };
  if (name === draft.shape) delete assignments[target.script];
  else assignments[target.script] = name;
  return { ...draft, assignments };
}

/** Puts the weapon in the hands in view, where the scene has it. */
function hold(host: PanelHost, target: CrosshairTarget) {
  const weapons = sceneClass(host.scene, host.memory.cls)?.weapons ?? [];
  const scripts =
    "script" in target
      ? [target.script]
      : weaponsForClass(host.memory.cls)
          .filter(({ slot }) => slot === target.slot)
          .map(({ script }) => script);
  if (host.weapon?.script && scripts.includes(host.weapon.script)) return;
  const fitting = weapons.filter(({ script }) => script && scripts.includes(script));
  const weapon = fitting.find(({ stock }) => stock) ?? fitting[0];
  if (weapon) host.onWeapon(weapon);
}

/** Which weapons have a crosshair of their own. */
export function CrosshairWeapons({
  host,
  use,
  onOpen,
}: {
  host: PanelHost;
  use: CrosshairUse;
  onOpen: (target: CrosshairTarget) => void;
}) {
  const { draft } = use;
  const cls: Tf2Class = host.memory.cls;
  const earlier = Object.keys(use.earlier).length;
  const row = (target: CrosshairTarget) => {
    const value = targetValue(draft, target);
    return (
      <PanelRow
        key={targetName(target)}
        name={targetName(target)}
        note={
          value === null
            ? "Different crosshairs"
            : value === draft.shape
              ? null
              : use.labelFor(value)
        }
        picture={
          <CrosshairThumb
            pixels={value === null ? null : use.pixelsFor(value)}
            color={use.color}
            size={60}
          />
        }
        on={value !== draft.shape}
        blocked={null}
        onPick={() => {
          hold(host, target);
          onOpen(target);
        }}
      />
    );
  };
  if (use.external)
    return (
      <p className="panel-note">
        A crosshair from another pack is the same for every weapon. Pick another one first.
      </p>
    );
  return (
    <>
      <ClassPicker selected={cls} onPick={host.onClass} />
      {use.exceptions > 0 ? (
        <p className="panel-note">
          {use.exceptions === 1
            ? "1 weapon has its own. "
            : `${use.exceptions} weapons have their own. `}
          <button
            type="button"
            className="panel-link"
            disabled={use.blocked !== null}
            title={use.blocked ?? undefined}
            onClick={() => use.change({ ...draft, assignments: {} })}
          >
            Same for all
          </button>
        </p>
      ) : earlier > 0 ? (
        <p className="panel-note">
          {earlier === 1
            ? "1 weapon had its own before. "
            : `${earlier} weapons had their own before. `}
          <button
            type="button"
            className="panel-link"
            disabled={use.blocked !== null}
            title={use.blocked ?? undefined}
            onClick={() => use.change({ ...draft, assignments: { ...use.earlier } })}
          >
            Bring them back
          </button>
        </p>
      ) : null}
      <PanelRows testId="crosshair-weapons">
        {weaponsForClass(cls).map(({ script }) => row({ script }))}
      </PanelRows>
      <PanelGroup title="Every class">
        <PanelRows testId="crosshair-slots">
          {catalogSlots().map((slot) => row({ slot }))}
        </PanelRows>
      </PanelGroup>
    </>
  );
}

/** The crosshairs for one of them; the first tile goes back to the main one. */
export function CrosshairFor({
  use,
  target,
  onTry,
}: {
  use: CrosshairUse;
  target: CrosshairTarget;
  onTry: (name: string | null) => void;
}) {
  const { draft } = use;
  const value = targetValue(draft, target);
  const pick = (name: string) => use.change(withTarget(draft, target, name));
  return (
    <>
      <PanelGroup>
        <PanelTiles>
          <PanelTile
            name="Main"
            picture={
              <CrosshairThumb pixels={use.pixelsFor(draft.shape)} color={use.color} size={72} />
            }
            on={value === draft.shape}
            blocked={use.blocked}
            onPick={() => pick(draft.shape)}
            onTry={(here) => onTry(here ? draft.shape : null)}
          />
        </PanelTiles>
      </PanelGroup>
      <CrosshairChoices
        use={use}
        value={value === draft.shape ? null : value}
        blocked={use.blocked}
        onPick={pick}
        onTry={onTry}
      />
    </>
  );
}
