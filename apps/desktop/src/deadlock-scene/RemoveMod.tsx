import { RemoveModDialog } from "../components/RemoveModDialog";
import { deadlockModRemovalNote } from "../lib/deadlock-mods-ui";
import type { useDeadlockMods } from "./useDeadlockMods";

/** Asks before a mod is removed, wherever that was chosen. */
export function RemoveMod({
  mods: { removing },
  blocked,
}: {
  mods: ReturnType<typeof useDeadlockMods>;
  blocked: string | null;
}) {
  return (
    <RemoveModDialog
      name={removing?.mod.name ?? null}
      note={removing ? deadlockModRemovalNote(removing.mod.source) : undefined}
      blocked={blocked}
      onRemove={() => void removing?.confirm()}
      onClose={() => removing?.cancel()}
    />
  );
}
