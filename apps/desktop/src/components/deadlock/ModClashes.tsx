import { useId, useState } from "react";
import type { DeadlockModConflict } from "../../lib/bridge";
import type { ModClash, ModName } from "../../lib/deadlock-mods-ui";

/** Longer lists start with their first few. */
const FEW = 3;

const files = (count: number) => `${count} ${count === 1 ? "file" : "files"}`;

const said = ({ name, part }: ModName) => (part ? `${name}, ${part}` : name);

/** Which of two mods with the same files wins, and a way to turn that around. */
export function ModClashes({
  clashes,
  nameOf,
  blocked,
  onSwap,
}: {
  clashes: readonly ModClash[];
  nameOf: (id: string) => ModName;
  blocked: string | null;
  onSwap: (conflict: DeadlockModConflict, clash: ModClash) => void;
}) {
  return (
    <div className="mod-clashes" data-testid="deadlock-mod-clashes">
      {clashes.map((clash) => (
        <Clash
          key={`${clash.id}:${clash.wins}`}
          clash={clash}
          nameOf={nameOf}
          blocked={blocked}
          onSwap={onSwap}
        />
      ))}
    </div>
  );
}

function Clash({
  clash,
  nameOf,
  blocked,
  onSwap,
}: {
  clash: ModClash;
  nameOf: (id: string) => ModName;
  blocked: string | null;
  onSwap: (conflict: DeadlockModConflict, clash: ModClash) => void;
}) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const moreId = useId();
  const { wins, with: others } = clash;
  const own = nameOf(clash.id);
  const listed = all || others.length <= FEW + 1 ? others : others.slice(0, FEW);
  return (
    <section className="mod-clash" data-mod={clash.id}>
      <p>
        {own.name}
        <small>{[own.part, wins ? "Wins over" : "Loses to"].filter(Boolean).join(" · ")}</small>
      </p>
      <ul>
        {listed.map((conflict) => {
          const id = wins ? conflict.loserId : conflict.winnerId;
          const other = nameOf(id);
          const swap = `Let ${said(nameOf(conflict.loserId))} win over ${said(nameOf(conflict.winnerId))}`;
          return (
            <li key={id} data-mod={id}>
              <div>
                <button
                  type="button"
                  className="panel-row"
                  aria-expanded={open === id}
                  aria-controls={open === id ? moreId : undefined}
                  onClick={() => setOpen(open === id ? null : id)}
                >
                  <span className="panel-row-text">
                    <b>{other.name}</b>
                    <small>
                      {[other.part, files(conflict.sharedCount)].filter(Boolean).join(" · ")}
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  className="panel-link"
                  aria-label={swap}
                  title={blocked ?? swap}
                  disabled={blocked !== null}
                  onClick={() => onSwap(conflict, clash)}
                >
                  Swap
                </button>
              </div>
              {open === id ? (
                <div id={moreId} className="pack-more">
                  {conflict.samplePaths.map((path) => (
                    <small key={path} title={path}>
                      {path}
                    </small>
                  ))}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {listed.length < others.length ? (
        <button type="button" className="panel-link" onClick={() => setAll(true)}>
          Show all {others.length}
        </button>
      ) : null}
    </section>
  );
}
