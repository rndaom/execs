import type { SceneWeapon } from "../lib/bridge";

/** Weapons by their backpack pictures; the name stands in until one arrives. */
export function WeaponPicker({
  weapons,
  held,
  icons,
  onPick,
}: {
  weapons: readonly SceneWeapon[];
  held: number | null;
  icons: Readonly<Record<string, string>>;
  onPick: (weapon: SceneWeapon) => void;
}) {
  return (
    <ul className="scene-weapons">
      {weapons.map((weapon) => {
        const picture = weapon.icon ? icons[weapon.icon] : undefined;
        return (
          <li key={weapon.item}>
            <button
              type="button"
              title={weapon.name}
              aria-label={weapon.name}
              aria-pressed={weapon.item === held}
              onClick={() => onPick(weapon)}
            >
              {picture ? <img src={picture} alt="" /> : <span>{weapon.name}</span>}
              {weapon.mods.length > 0 ? <i aria-hidden="true" /> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
