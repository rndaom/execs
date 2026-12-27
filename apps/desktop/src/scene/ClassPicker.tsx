import { ClassIcon } from "../components/ui/ClassIcon";
import { SCENE_CLASSES, type SceneClassId } from "../lib/scene-ui";

/** The nine classes by their emblems, in one line. */
export function ClassPicker({
  selected,
  onPick,
}: {
  selected: SceneClassId;
  onPick: (cls: SceneClassId) => void;
}) {
  return (
    <ul className="scene-classes">
      {SCENE_CLASSES.map(({ id, name }) => (
        <li key={id}>
          <button
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={id === selected}
            onClick={() => onPick(id)}
          >
            <ClassIcon classId={id} size={20} />
            <span className="scene-class-initial">{name.slice(0, 2)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
