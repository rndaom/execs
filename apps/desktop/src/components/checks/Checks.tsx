import {
  ClockCounterClockwise,
  FileText,
  FileX,
  FolderSimple,
  Package,
  Plugs,
  Trash,
} from "@phosphor-icons/react";
import { type ComponentType, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStatus } from "../../hooks/useAppStatus";
import {
  type Check,
  type CheckChoice,
  type CheckGroup,
  type CheckIcon,
  type Said,
  useChecks,
} from "../../lib/checks";
import { motionHold } from "../../lib/entrance";
import { Panel } from "../../scene/panel/Panel";
import { useActiveGame } from "../GameContext";
import { dialogOpen, Modal } from "../ui/Modal";
import "./checks.css";

const ICONS: Record<CheckIcon, ComponentType<{ size: number }>> = {
  pack: Package,
  damaged: FileX,
  folder: FolderSimple,
  off: Plugs,
  file: FileText,
  old: ClockCounterClockwise,
};

/** How long the picked choice stays lit, and how long its question takes to fold away. */
const LIT_MS = 380;
const FOLD_MS = 300;
const wait = (ms: number) => new Promise((done) => setTimeout(done, motionHold(ms)));

function useGameName() {
  return useActiveGame() === "deadlock" ? "Deadlock" : "TF2";
}

/** Launch options, which break only between two of them and not after a dash. */
const unbroken = (options: string) =>
  options.split(/(\s+)/).map((part, at) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: the same option can be there twice.
    part.trim() ? <span key={at}>{part}</span> : " ",
  );

function ChoiceButton({
  choice,
  picked,
  disabled,
  onPick,
}: {
  choice: CheckChoice;
  picked: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const [sure, setSure] = useState(false);
  const { id, label, note, picture, code, on, forGood, blocked } = choice;
  const asks = sure && !picked;
  const below = blocked ?? note;
  return (
    <button
      type="button"
      data-choice={id}
      data-picked={picked || undefined}
      data-for-good={forGood || undefined}
      data-sure={asks || undefined}
      disabled={disabled || blocked !== undefined}
      onBlur={() => setSure(false)}
      onClick={() => {
        if (forGood && !sure) setSure(true);
        else onPick();
      }}
    >
      {picture ? <img src={picture} alt="" /> : null}
      {code === undefined ? null : <code>{code ? unbroken(code) : "None"}</code>}
      <b>
        {forGood ? <Trash size={15} aria-hidden="true" /> : null}
        {asks ? "Click again to delete it for good" : label}
        {on ? <i aria-hidden="true" /> : null}
      </b>
      {below ? <small>{below}</small> : null}
    </button>
  );
}

/** One question: what is going on, and a button for each way to settle it. */
function CheckCard({
  check,
  picked,
  folding = false,
  onPick,
}: {
  check: Check;
  picked: string | null;
  folding?: boolean;
  onPick: (choice: CheckChoice) => void;
}) {
  const { busy, running } = useAppStatus();
  const [open, setOpen] = useState(false);
  const { icon, title, why, files = [], pair, foot, problem, choices } = check;
  const Icon = icon && ICONS[icon];
  return (
    <div className="check-fold" data-folding={folding || undefined}>
      <section
        className="check"
        aria-label={title}
        data-check={check.id}
        data-answered={picked !== null || undefined}
      >
        <header>
          {Icon ? (
            <span className="check-icon" aria-hidden="true">
              <Icon size={22} />
            </span>
          ) : null}
          <div>
            <h2>{title}</h2>
            <p>
              {why}{" "}
              {files.length > 0 ? (
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
                  {open ? "Hide details" : "Details"}
                </button>
              ) : null}
            </p>
          </div>
        </header>
        {open ? (
          <ul className="check-files">
            {files.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        ) : null}
        <div className={pair ? "check-pair" : "check-rows"}>
          {choices.map((choice) => (
            <ChoiceButton
              key={choice.id}
              choice={choice}
              picked={picked === choice.id}
              disabled={picked === null && !choice.free && (busy || running)}
              onPick={() => {
                if (picked === null) onPick(choice);
              }}
            />
          ))}
        </div>
        {foot ? <p className="check-foot">{foot}</p> : null}
        {problem ? (
          <p className="check-problem" role="alert">
            {problem}
          </p>
        ) : null}
      </section>
    </div>
  );
}

/** How much waits for the player, beside Launch. Opens the list. */
export function ChecksChip() {
  const { store, checks, open } = useChecks();
  if (checks.length === 0 && !open) return null;
  return (
    <button
      type="button"
      data-testid="to-check"
      className="check-chip"
      aria-expanded={open}
      onClick={store.toggle}
    >
      {checks.length > 0 ? (
        <>
          <i aria-hidden="true" />
          {checks.length} to check
        </>
      ) : (
        "To check"
      )}
    </button>
  );
}

/** An answered question, which stays in its place until it has folded away. */
type Going = { check: Check; at: number; picked: string; folding: boolean };

/** The questions in the order they are in, with those that are just being answered. */
function withGoing(checks: readonly Check[], going: readonly Going[]): Check[] {
  const all = checks.map(
    (check) => going.find((entry) => entry.check.id === check.id)?.check ?? check,
  );
  for (const { check, at } of [...going].sort((a, b) => a.at - b.at))
    if (!all.some(({ id }) => id === check.id)) all.splice(Math.min(at, all.length), 0, check);
  return all;
}

/** Everything that waits for the player, in one list beside what is open. */
export function ChecksPanel() {
  const { open } = useChecks();
  return open ? <ChecksList /> : null;
}

function ChecksList() {
  const { store, checks, groups } = useChecks();
  const { running } = useAppStatus();
  const game = useGameName();
  const [going, setGoing] = useState<readonly Going[]>([]);
  const [last, setLast] = useState<(Said & { key: number }) | null>(null);
  const [undoing, setUndoing] = useState(false);
  const count = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const hadFocus = useRef(false);
  const shown = withGoing(checks, going);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || dialogOpen()) return;
      event.preventDefault();
      store.close();
    };
    // Before the page beneath, which leaves with the same key.
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store]);

  // The question with the keyboard is gone, so the next one gets it.
  useLayoutEffect(() => {
    if (!hadFocus.current || going.length > 0) return;
    hadFocus.current = false;
    const next = box.current?.querySelector<HTMLElement>(
      ":is(.check-rows, .check-pair) button:not(:disabled)",
    );
    (next ?? box.current?.querySelector<HTMLElement>(".panel-back"))?.focus({
      preventScroll: true,
    });
  });

  const answer = async (from: Check | CheckGroup, choice: CheckChoice) => {
    if (going.length > 0) return;
    const about = "of" in from ? shown.filter(({ id }) => from.of.includes(id)) : [from];
    hadFocus.current = box.current?.contains(document.activeElement) ?? false;
    const mark = (folding: boolean) =>
      setGoing(
        about.map((check) => ({ check, at: shown.indexOf(check), picked: choice.id, folding })),
      );
    mark(false);
    const run = (store.choice(from.id, choice.id) ?? choice).run;
    const [said] = await Promise.all([run().catch(() => null), wait(LIT_MS)]);
    if (said) {
      mark(true);
      count.current += 1;
      setLast({ ...said, key: count.current });
      await wait(FOLD_MS);
    }
    setGoing([]);
  };

  return (
    <div ref={box} className="check-place" data-testid="checks">
      <Panel
        title="To check"
        back="Close"
        onBack={store.close}
        foot={
          last ? (
            <div key={last.key} className="check-said" role="status" data-testid="check-said">
              <i aria-hidden="true" />
              <b>{last.said}</b>
              {last.undo ? (
                <button
                  type="button"
                  className="panel-link"
                  disabled={undoing || running}
                  onClick={() => {
                    setUndoing(true);
                    void last
                      .undo?.()
                      .catch(() => false)
                      .then((done) => {
                        if (done) setLast((now) => (now === last ? null : now));
                        setUndoing(false);
                      });
                  }}
                >
                  Undo
                </button>
              ) : null}
            </div>
          ) : null
        }
      >
        {running && shown.length > 0 ? (
          <p className="panel-note">Close {game} to change these.</p>
        ) : null}
        {shown.length === 0 ? (
          <p className="panel-note check-none">Nothing left to check.</p>
        ) : null}
        {shown.map((check) => {
          const own = going.find((entry) => entry.check.id === check.id);
          const group = groups.find(({ of }) => of[0] === check.id);
          return (
            <div key={check.id} className="check-entry">
              {group ? (
                <GroupLine
                  group={group}
                  disabled={going.length > 0}
                  onPick={() => void answer(group, group.choice)}
                />
              ) : null}
              <CheckCard
                check={check}
                picked={own?.picked ?? null}
                folding={own?.folding}
                onPick={(choice) => void answer(check, choice)}
              />
            </div>
          );
        })}
      </Panel>
    </div>
  );
}

/** One answer for all questions of a kind, above the first of them. */
function GroupLine({
  group: { title, choice },
  disabled,
  onPick,
}: {
  group: CheckGroup;
  disabled: boolean;
  onPick: () => void;
}) {
  const { busy, running } = useAppStatus();
  return (
    <div className="check-group">
      <span>{title}</span>
      <button
        type="button"
        className="panel-link"
        data-choice={choice.id}
        disabled={disabled || (!choice.free && (busy || running))}
        onClick={onPick}
      >
        {choice.label}
      </button>
    </div>
  );
}

/** One question in the way of what the player just asked for. */
export function CheckAsk({
  check,
  testId,
  later = "Cancel",
  onDone,
  onClose,
}: {
  check: Check | null;
  testId?: string;
  later?: string;
  onDone?: (said: Said) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const close = () => {
    if (picked === null) onClose();
  };
  return (
    <Modal
      open={check !== null}
      title={check?.title ?? ""}
      hideTitle
      testId={testId}
      className="check-ask"
      onClose={close}
    >
      {check ? (
        <CheckCard
          check={check}
          picked={picked}
          onPick={async (choice) => {
            setPicked(choice.id);
            const [said] = await Promise.all([choice.run().catch(() => null), wait(LIT_MS)]);
            setPicked(null);
            if (said) onDone?.(said);
          }}
        />
      ) : null}
      <button type="button" className="panel-link" disabled={picked !== null} onClick={close}>
        {later}
      </button>
    </Modal>
  );
}
