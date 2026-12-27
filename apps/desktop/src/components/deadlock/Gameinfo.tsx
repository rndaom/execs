import { useState } from "react";
import type { DeadlockGameinfo, DeadlockGameinfoChange } from "../../lib/bridge";
import { PanelItem, PanelRows } from "../../scene/panel/Panel";
import { Alert } from "../ui/Alert";
import { Modal } from "../ui/Modal";

const lines = (count: number) => (count === 1 ? "1 line" : `${count} lines`);

/** What is missing in the file that Deadlock reads, and why; null when nothing is. */
function reason({ state, changes, modsOff, replaced }: DeadlockGameinfo): string | null {
  const count = changes.length;
  const edits = count > 0 && state !== "yours" ? "your changes in gameinfo.gi aren't in use" : null;
  if (modsOff) {
    const missing = edits ? `your mods don't load and ${edits}` : "your mods don't load";
    return replaced ? `Deadlock was updated, so ${missing}.` : `Y${missing.slice(1)}.`;
  }
  if (edits)
    return `${state === "updated" ? "Deadlock was updated" : "gameinfo.gi was replaced"}, so ${edits}.`;
  if (count > 0)
    return changes.some(({ fits }) => fits)
      ? `${lines(count)} from your earlier gameinfo.gi ${count === 1 ? "isn't" : "aren't"} in this one.`
      : `${lines(count)} of yours ${count === 1 ? "doesn't" : "don't"} fit Deadlock's new gameinfo.gi.`;
  return replaced ? "Deadlock was updated, so some of your settings aren't in use." : null;
}

/** What needs the player's attention in the profile's gameinfo.gi. */
export function GameinfoNotice({
  gameinfo,
  blocked: locked,
  onRepair,
  onOpen,
}: {
  gameinfo: DeadlockGameinfo;
  blocked: string | null;
  onRepair: () => Promise<void>;
  /** Left out where the file is open already. */
  onOpen?: () => void;
}) {
  const { changes, sure, checked, modsOff, replaced, updating } = gameinfo;
  const text = reason(gameinfo);
  const blocked = locked ?? (updating ? "Steam is updating Deadlock" : null);
  const [open, setOpen] = useState(false);
  const fitting = changes.some(({ fits }) => fits);
  const repairs = fitting || modsOff || replaced;
  // Lines that may not be the player's own, or that Repair leaves out, are seen without asking.
  const always = !sure || !fitting;
  const openFile = onOpen ? (
    <button type="button" className="panel-link" onClick={onOpen}>
      Open in Files
    </button>
  ) : null;
  return (
    <>
      {text ? (
        <Alert tone="warn" testId="deadlock-gameinfo-notice" className="mt-4">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {text}
              {fitting && !sure ? " Some of these lines may be Deadlock's older ones." : null}
            </span>
            <span className="flex flex-wrap items-center gap-4">
              {always || changes.length === 0 ? null : (
                <button
                  type="button"
                  className="panel-link"
                  aria-expanded={open}
                  onClick={() => setOpen(!open)}
                >
                  {open ? "Hide" : "Show"} {lines(changes.length)}
                </button>
              )}
              {repairs ? (
                <button
                  type="button"
                  data-testid="deadlock-repair-gameinfo"
                  className="btn btn-primary"
                  disabled={blocked !== null}
                  title={blocked ?? undefined}
                  onClick={() => void onRepair()}
                >
                  Repair
                </button>
              ) : (
                openFile
              )}
            </span>
          </span>
        </Alert>
      ) : null}
      {changes.length > 0 && (always || open) ? (
        <Changes changes={changes} marked={repairs} />
      ) : null}
      {checked.length > 0 ? (
        <Alert tone="warn" testId="deadlock-gameinfo-checked" className="mt-4">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span>
              Matchmaking may refuse your gameinfo.gi: {checked.join(", ")}{" "}
              {checked.length === 1 ? "differs" : "differ"} from Deadlock's own.
            </span>
            {openFile}
          </span>
        </Alert>
      ) : null}
    </>
  );
}

function Changes({ changes, marked }: { changes: DeadlockGameinfoChange[]; marked: boolean }) {
  return (
    <div className="max-h-[30vh] flex-none overflow-y-auto" data-testid="deadlock-gameinfo-changes">
      <PanelRows>
        {changes.map(({ section, key, yours, game, fits }) => (
          <PanelItem
            key={`${section}/${key}/${yours}`}
            name={key}
            note={section}
            end={
              <span className="panel-note mt-0! text-right">
                {yours ?? "Removed"}
                {game === null ? null : `, Deadlock's own ${game}`}
                {marked && !fits ? <span className="text-warn"> · Doesn't fit</span> : null}
              </span>
            }
          />
        ))}
      </PanelRows>
    </div>
  );
}

/** The way back from an edited gameinfo.gi; it asks, because nothing brings the edits back. */
export function UseDeadlocksGameinfo({
  className,
  blocked,
  onReset,
}: {
  className: string;
  blocked: string | null;
  onReset: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="deadlock-reset-gameinfo"
        className={className}
        disabled={blocked !== null}
        title={blocked ?? undefined}
        onClick={() => setAsking(true)}
      >
        Use Deadlock's own
      </button>
      <Modal
        open={asking}
        role="alertdialog"
        testId="deadlock-gameinfo-confirm"
        title="Use Deadlock's own gameinfo.gi?"
        description="Your own changes in it are lost. Mods keep working."
        onClose={() => setAsking(false)}
      >
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setAsking(false)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={blocked !== null}
            onClick={() => {
              setAsking(false);
              void onReset();
            }}
          >
            Use Deadlock's own
          </button>
        </div>
      </Modal>
    </>
  );
}
