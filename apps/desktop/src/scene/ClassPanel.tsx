import { useMemo } from "react";
import type { Api } from "../lib/api";
import type { SceneState, SceneWeapon } from "../lib/bridge";
import { type SceneClassId, sceneClass, sceneClassName, sceneSlots } from "../lib/scene-ui";
import { type ModActions, ModChoices } from "./ModChoices";
import { Panel, PanelGroup } from "./panel/Panel";
import type { Stage } from "./stage";
import { useWeaponIcons } from "./useWeaponIcons";
import { WeaponPicker } from "./WeaponPicker";

const LOOKS = { id: "looks", label: "Looks" };

/** One class: how it looks, what it carries, and the mods for either. */
export function ClassPanel({
  api,
  stage,
  cls,
  state,
  held,
  slot,
  onSlot,
  onHold,
  onBack,
  ...mods
}: ModActions & {
  api: Pick<Api, "searchGameBananaMods" | "getInventoryIcons">;
  /** Draws the pictures of installed mods, once it is ready. */
  stage: Stage | null;
  cls: SceneClassId;
  state: SceneState;
  /** The weapon in the class's hands; null is what it holds by itself. */
  held: number | null;
  /** The open list: `looks`, or a weapon slot. */
  slot: string;
  onSlot: (slot: string) => void;
  onHold: (weapon: SceneWeapon) => void;
  onBack: () => void;
}) {
  const entry = sceneClass(state, cls);
  const slots = useMemo(() => sceneSlots(entry), [entry]);
  const group = slots.find((candidate) => candidate.slot === slot);
  const weapon = group
    ? (group.weapons.find((candidate) => candidate.item === held) ?? group.weapons[0])
    : null;
  const icons = useWeaponIcons(
    api,
    useMemo(() => group?.weapons.flatMap((item) => item.icon ?? []) ?? [], [group]),
  );
  const own = { ...mods, api, stage, cls, state };
  return (
    <Panel
      title={sceneClassName(cls)}
      back="Back to the team"
      onBack={onBack}
      tabs={[LOOKS, ...slots.map(({ slot: id, label }) => ({ id, label }))]}
      tab={group ? slot : LOOKS.id}
      onTab={onSlot}
      scrollKey={weapon?.item}
    >
      {group && weapon ? (
        <>
          <WeaponPicker weapons={group.weapons} held={weapon.item} icons={icons} onPick={onHold} />
          <PanelGroup title={weapon.name}>
            <ModChoices
              {...own}
              weapon={weapon}
              weaponPicture={weapon.icon ? icons[weapon.icon] : undefined}
            />
          </PanelGroup>
        </>
      ) : (
        <ModChoices {...own} weapon={null} />
      )}
    </Panel>
  );
}
