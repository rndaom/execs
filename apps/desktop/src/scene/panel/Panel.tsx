import {
  ArrowCounterClockwise,
  ArrowLeft,
  MagnifyingGlass,
  PencilSimple,
  Trash,
} from "@phosphor-icons/react";
import {
  createContext,
  type MouseEventHandler,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { dialogOpen } from "../../components/ui/Modal";
import { Spinner } from "../../components/ui/Spinner";
import { Switch } from "../../components/ui/Switch";
import { useShowFound } from "./found";
import { useTry } from "./useTry";
import "./panel.css";

export type PanelTab = { id: string; label: string };

/** Why a change here may not reach the game; every panel shows it below its title. */
export const PanelNotice = createContext<ReactNode>(null);

/** The list beside the scene. Every choice Home offers is made in one of these. */
export function Panel({
  title,
  page = title,
  action,
  back,
  onBack,
  tabs,
  tab,
  onTab,
  foot,
  scrollKey,
  scrollRef,
  children,
}: {
  title: string;
  /** The panel this belongs to, where the search finds its settings. */
  page?: string;
  /** At the end of the title's line. */
  action?: ReactNode;
  /** Where the arrow leads, read out to those who can't see it. */
  back: string;
  onBack: () => void;
  tabs?: readonly PanelTab[];
  tab?: string;
  onTab?: (id: string) => void;
  /** Stays in sight below the list, for the one action a choice still needs. */
  foot?: ReactNode;
  /** Another value starts the list at its top. */
  scrollKey?: string | number;
  scrollRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const notice = useContext(PanelNotice);
  const arrow = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLElement | null>(null);
  // What opened the panel may be gone, so the keyboard carries on here, unless a dialog has it.
  useEffect(() => {
    if (!dialogOpen()) arrow.current?.focus({ preventScroll: true });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list starts at its top.
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [tab, scrollKey]);
  useShowFound(panel, page, { tabs, tab, onTab });
  return (
    <section ref={panel} className="panel" aria-label={title} data-testid="panel">
      <div
        ref={(element) => {
          list.current = element;
          if (typeof scrollRef === "function") scrollRef(element);
          else if (scrollRef) scrollRef.current = element;
        }}
        className="panel-list"
      >
        <button ref={arrow} type="button" className="panel-back" aria-label={back} onClick={onBack}>
          <ArrowLeft size={18} />
        </button>
        {action ? (
          <div className="panel-top">
            <h1>{title}</h1>
            {action}
          </div>
        ) : (
          <h1>{title}</h1>
        )}
        {tabs && tabs.length > 1 ? (
          <PanelTabs tabs={tabs} selected={tab ?? tabs[0].id} onSelect={(id) => onTab?.(id)} />
        ) : null}
        {notice}
        {children}
      </div>
      {foot ? <div className="panel-foot">{foot}</div> : null}
    </section>
  );
}

export function PanelTabs({
  tabs,
  selected,
  label = "What to change",
  onSelect,
}: {
  tabs: readonly PanelTab[];
  selected: string;
  label?: string;
  onSelect: (id: string) => void;
}) {
  return (
    <nav className="panel-tabs" aria-label={label}>
      {tabs.map(({ id, label: name }) => (
        <button
          key={id}
          type="button"
          data-tab={id}
          aria-pressed={id === selected}
          onClick={() => onSelect(id)}
        >
          {name}
        </button>
      ))}
    </nav>
  );
}

/** Choices that belong together, under a short name. */
export function PanelGroup({
  title,
  picture,
  action,
  onOpen,
  children,
}: {
  title?: string;
  /** Small, before the title. */
  picture?: ReactNode;
  action?: ReactNode;
  /** The title leads somewhere. */
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="panel-group" data-setting={title}>
      {title || action ? (
        <header>
          {title ? (
            <h2>
              {onOpen ? (
                <button type="button" onClick={onOpen}>
                  {picture}
                  {title}
                </button>
              ) : (
                <>
                  {picture}
                  {title}
                </>
              )}
            </h2>
          ) : (
            <span />
          )}
          {action}
        </header>
      ) : null}
      {children}
    </div>
  );
}

export function PanelRows({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <ul className="panel-rows" data-testid={testId}>
      {children}
    </ul>
  );
}

/** One thing that can be chosen. The orange dot marks the one in use. */
export function PanelRow({
  name,
  note,
  picture,
  on,
  shown = false,
  blocked,
  removeBlocked = blocked,
  removeWord = "Remove",
  onPick,
  onTry,
  onRemove,
}: {
  name: string;
  note?: string | null;
  /** Leave it out for a row of words only. */
  picture?: ReactNode;
  on: boolean;
  /** The scene shows it, whether or not it is in use. */
  shown?: boolean;
  blocked: string | null;
  /** Where removing is blocked for other reasons than choosing. */
  removeBlocked?: string | null;
  /** `Delete` where it is gone for good. */
  removeWord?: "Remove" | "Delete";
  /** Without it the row only tells about the thing. */
  onPick?: () => void;
  /** Shows the scene this way while the pointer or the keyboard is here. */
  onTry?: (here: boolean) => void;
  onRemove?: () => void;
}) {
  const content = (
    <>
      {picture === undefined ? null : <span className="panel-row-picture">{picture}</span>}
      <span className="panel-row-text">
        <b>{name}</b>
        {note ? <small>{note}</small> : null}
      </span>
    </>
  );
  return (
    <li data-setting={name} className={onRemove ? "is-removable" : undefined} {...useTry(onTry)}>
      {onPick ? (
        <button
          type="button"
          className="panel-row"
          aria-pressed={on}
          aria-current={shown ? "true" : undefined}
          disabled={blocked !== null}
          title={blocked ?? undefined}
          onClick={onPick}
        >
          {content}
        </button>
      ) : (
        <div className="panel-row" data-on={on ? "true" : undefined}>
          {content}
          {on ? <span className="sr-only">On</span> : null}
        </div>
      )}
      {onRemove ? (
        <button
          type="button"
          className="panel-remove"
          aria-label={`${removeWord} ${name}`}
          title={removeBlocked ?? removeWord}
          disabled={removeBlocked !== null}
          onClick={onRemove}
        >
          <Trash size={16} />
        </button>
      ) : null}
    </li>
  );
}

/** Small square pictures side by side, for many choices that show what they are. */
export function PanelTiles({
  small = false,
  children,
  testId,
}: {
  /** More in a row, without their names. */
  small?: boolean;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <ul className="panel-tiles" data-small={small ? "true" : undefined} data-testid={testId}>
      {children}
    </ul>
  );
}

export function PanelTile({
  name,
  picture,
  on,
  blocked,
  onPick,
  onTry,
  onEdit,
  onRemove,
  removeWord = "Remove",
}: {
  name: string;
  picture: ReactNode;
  on: boolean;
  blocked: string | null;
  onPick: () => void;
  /** Shows the scene this way while the pointer or the keyboard is here. */
  onTry?: (here: boolean) => void;
  onEdit?: () => void;
  onRemove?: () => void;
  /** `Delete` where it is gone for good. */
  removeWord?: "Remove" | "Delete";
}) {
  return (
    <li {...useTry(onTry)}>
      <button
        type="button"
        className="panel-tile"
        aria-label={name}
        aria-pressed={on}
        disabled={blocked !== null}
        title={blocked ?? name}
        onClick={onPick}
      >
        <span className="panel-tile-picture">{picture}</span>
        <span className="panel-tile-name">{name}</span>
      </button>
      {onEdit || onRemove ? (
        <span className="panel-tile-actions">
          {onEdit ? (
            <button type="button" aria-label={`Edit ${name}`} title="Edit" onClick={onEdit}>
              <PencilSimple size={14} />
            </button>
          ) : null}
          {onRemove ? (
            <button
              type="button"
              aria-label={`${removeWord} ${name}`}
              title={blocked ?? removeWord}
              disabled={blocked !== null}
              onClick={onRemove}
            >
              <Trash size={14} />
            </button>
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

/** Pictures in columns. */
export function PanelCards({
  small = false,
  waiting = false,
  children,
  testId,
}: {
  /** Three columns instead of two, for a few simple pictures. */
  small?: boolean;
  /** Shows empty places while the first page is on its way. */
  waiting?: boolean;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <div className="panel-cards" data-small={small ? "true" : undefined} data-testid={testId}>
      {children}
      {waiting
        ? [0, 1, 2, 3, 4, 5].map((place) => (
            <span key={place} aria-hidden="true" className="panel-card-wait" />
          ))
        : null}
    </div>
  );
}

export function PanelCard({
  name,
  note,
  image,
  cover,
  on = false,
  open,
  onOpen,
}: {
  name: string;
  note?: string | null;
  image: string | null;
  /** Drawn over the picture, such as a download's progress. */
  cover?: ReactNode;
  /** In use: the orange dot, as in a row. */
  on?: boolean;
  open: boolean;
  onOpen: () => void;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <button
      type="button"
      aria-pressed={open}
      data-on={on ? "true" : undefined}
      title={name}
      onClick={onOpen}
    >
      <span className="panel-card-picture">
        {image && image !== broken ? (
          <img src={image} alt="" loading="lazy" onError={() => setBroken(image)} />
        ) : null}
        {cover}
      </span>
      <b>
        {name}
        {on ? <span className="sr-only"> (in use)</span> : null}
      </b>
      {note ? <small>{note}</small> : null}
    </button>
  );
}

/** Work in progress, over the picture it belongs to. */
export function PanelCover({ label, percent }: { label: string; percent?: number | null }) {
  return (
    <span className="scene-cover" role="status">
      <Spinner size={22} />
      <span className="tnum">{label}</span>
      {percent === undefined || percent === null ? null : <i style={{ width: `${percent}%` }} />}
    </span>
  );
}

/** Asks for more of a long list shortly before its end comes into view. */
export function PanelMore({ onMore }: { onMore: () => void }) {
  const end = useRef<HTMLDivElement | null>(null);
  const latest = useRef(onMore);
  latest.current = onMore;
  useEffect(() => {
    if (!end.current || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { root: end.current.closest(".panel-list"), rootMargin: "400px" },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={end} />;
}

/** What the scene shows and the one thing left to do with it, below the list. */
export function PanelFoot({
  name,
  note,
  problem,
  links,
  children,
}: {
  name: string;
  note?: string | null;
  /** Why it isn't there, in place of the note. */
  problem?: string | null;
  /** `panel-link` buttons. */
  links?: ReactNode;
  /** The button. */
  children?: ReactNode;
}) {
  return (
    <div className="panel-offer">
      <span>
        <b>{name}</b>
        {problem ? <small role="alert">{problem}</small> : note ? <small>{note}</small> : null}
      </span>
      {children}
      {links ? <div>{links}</div> : null}
    </div>
  );
}

/** Search and order for a list; either can be left out. */
export function PanelFind<Sort extends string>({
  term,
  placeholder,
  onTerm,
  sorts,
  sort,
  onSort,
}: {
  term?: string;
  placeholder?: string;
  onTerm?: (term: string) => void;
  sorts?: readonly { id: Sort; label: string }[];
  sort?: Sort;
  onSort?: (sort: Sort) => void;
}) {
  return (
    <div className="panel-find">
      {onTerm ? (
        <label>
          <MagnifyingGlass size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label={placeholder ?? "Search"}
            placeholder={placeholder ?? "Search"}
            value={term ?? ""}
            onChange={(event) => onTerm(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !term) return;
              event.preventDefault();
              onTerm("");
            }}
          />
        </label>
      ) : null}
      {sorts && onSort ? (
        <nav aria-label="Sort by">
          {sorts.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={id === sort} onClick={() => onSort(id)}>
              {label}
            </button>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

export function PanelSlide({
  label,
  value,
  min,
  max,
  step = 1,
  shown,
  wide = false,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** The value in words, where the number alone says too little. */
  shown?: string;
  /** More room for the label and for a value in words. */
  wide?: boolean;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="panel-slide" data-setting={label} data-wide={wide || undefined}>
      <span>{label}</span>
      <input
        type="range"
        className="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <output className="tnum">{shown ?? Math.round(value)}</output>
    </label>
  );
}

export function PanelSwitch({
  label,
  note,
  on,
  disabled = false,
  onChange,
  onTry,
}: {
  label: string;
  note?: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  /** Shows the scene this way while the pointer or the keyboard is here. */
  onTry?: (here: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="panel-switch" data-setting={label} {...useTry(onTry)}>
      <span>
        {label}
        {note ? <small id={id}>{note}</small> : null}
      </span>
      <Switch
        checked={on}
        disabled={disabled}
        onChange={onChange}
        label={label}
        describedBy={note ? id : undefined}
      />
    </div>
  );
}

/** A control that can differ from what it starts from, with the way back beside it. */
export function PanelSetting({
  changed,
  back,
  blocked,
  onBack,
  onPoint,
  children,
}: {
  changed: boolean;
  /** What going back does, such as "Back to Medium". */
  back: string;
  blocked: string | null;
  onBack: () => void;
  /** The pointer or the keyboard is here, or has left. */
  onPoint?: (here: boolean) => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only tells where the pointer is; the controls are inside.
    <div
      className="panel-setting"
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") onPoint?.(true);
      }}
      onPointerLeave={() => onPoint?.(false)}
      onFocus={() => onPoint?.(true)}
      onBlur={() => onPoint?.(false)}
    >
      {changed ? (
        <button
          type="button"
          className="panel-setting-back"
          aria-label={back}
          title={blocked ?? back}
          disabled={blocked !== null}
          onClick={onBack}
        >
          <ArrowCounterClockwise size={15} />
        </button>
      ) : null}
      {children}
    </div>
  );
}

/** A name with a small control of its own at the end of the line. */
export function PanelLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child.
    <label className="panel-switch" data-setting={label}>
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A number typed in; only whole entries within the bounds are passed on. */
export function PanelNumber({
  label,
  value,
  min,
  max,
  disabled = false,
  onChange,
}: {
  label: string;
  value: string;
  min?: number;
  max?: number;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <PanelLine label={label}>
      <input
        type="number"
        className="panel-number tnum"
        value={typed ?? value}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(event) => {
          const text = event.target.value;
          setTyped(text);
          const number = Number(text);
          if (text.trim() === "" || !Number.isFinite(number)) return;
          const kept = Math.min(max ?? number, Math.max(min ?? number, number));
          onChange(kept === number ? text : String(kept));
        }}
        // What was kept shows again once the field is left.
        onBlur={() => setTyped(null)}
      />
    </PanelLine>
  );
}

/** A color from the system's picker, and how solid it is. */
export function PanelColor({
  label,
  color,
  opacity,
  disabled = false,
  onColor,
  onOpacity,
}: {
  label: string;
  /** `#rrggbb` */
  color: string;
  /** 0 to 1; leave it out for a color that is always solid. */
  opacity?: number;
  disabled?: boolean;
  onColor: (color: string) => void;
  onOpacity?: (opacity: number) => void;
}) {
  return (
    <fieldset className="panel-color" aria-label={label}>
      <PanelLine label={label}>
        <input
          type="color"
          value={color}
          disabled={disabled}
          onChange={(event) => onColor(event.target.value)}
        />
      </PanelLine>
      {opacity !== undefined && onOpacity ? (
        <PanelSlide
          label="Opacity"
          value={Math.round(opacity * 255)}
          min={0}
          max={255}
          shown={`${Math.round(opacity * 100)}%`}
          disabled={disabled}
          onChange={(next) => onOpacity(next / 255)}
        />
      ) : null}
    </fieldset>
  );
}

/** `panel-link` buttons that belong together, after a word or two. */
export function PanelLinks({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="panel-links" aria-label={label}>
      <span>{label}</span>
      {children}
    </fieldset>
  );
}

/** One of a few short choices, side by side. */
export function PanelPick<Id extends string | number>({
  label,
  title = false,
  wrap,
  options,
  value,
  disabled = false,
  onPick,
  onTry,
}: {
  label: string;
  /** Writes the label above the choices. */
  title?: boolean;
  /** For more choices than one line holds. */
  wrap?: "words";
  /** `danger`: choosing it deletes something for good. */
  options: readonly { id: Id; label: string; title?: string; danger?: boolean }[];
  /** Null while nothing is chosen yet. */
  value: Id | null;
  disabled?: boolean;
  onPick: (id: Id) => void;
  /** The pointer or the keyboard is on this choice, or on none. */
  onTry?: (id: Id | null) => void;
}) {
  const choices = (
    <fieldset
      className="panel-pick"
      aria-label={label}
      data-setting={title ? undefined : label}
      data-wrap={wrap}
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          title={option.title}
          aria-pressed={option.id === value}
          data-danger={option.danger ? "true" : undefined}
          disabled={disabled}
          onPointerEnter={(event) => {
            if (event.pointerType !== "touch") onTry?.(option.id);
          }}
          onPointerLeave={() => onTry?.(null)}
          onFocus={() => onTry?.(option.id)}
          onBlur={() => onTry?.(null)}
          onClick={() => {
            if (option.id !== value) onPick(option.id);
          }}
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
  return title ? (
    <div className="panel-titled" data-setting={label}>
      <span>{label}</span>
      {choices}
    </div>
  ) : (
    choices
  );
}

/** Things that are on or off, as words that light up. */
export function PanelPills({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="panel-pills" aria-label={label}>
      {children}
    </ul>
  );
}

export function PanelPill({
  name,
  value,
  on,
  open,
  disabled = false,
  testId,
  onToggle,
  onTry,
}: {
  name: string;
  /** What it is set to, such as "144 Hz". */
  value?: string | null;
  on: boolean;
  /** Its fields are open; undefined for one without any. */
  open?: boolean;
  disabled?: boolean;
  testId?: string;
  onToggle: () => void;
  /** The pointer or the keyboard is on it, or left it. */
  onTry?: (here: boolean) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="panel-pill"
        data-setting={name}
        data-testid={testId}
        aria-pressed={on}
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") onTry?.(true);
        }}
        onPointerLeave={() => onTry?.(false)}
        onFocus={() => onTry?.(true)}
        onBlur={() => onTry?.(false)}
      >
        {name}
        {value ? <small>{value}</small> : null}
      </button>
    </li>
  );
}

/** One line about the pill in use. It keeps its place, so nothing moves when it comes. */
export function PanelHint({ testId, children }: { testId?: string; children?: ReactNode }) {
  return (
    <p className="panel-hint" data-testid={testId} aria-live="polite">
      {children}
    </p>
  );
}

/** A line in `PanelRows` about one thing, with its value or its own controls at the end. */
export function PanelItem({
  ref,
  name,
  note,
  end,
  marked = false,
  testId,
  onContextMenu,
  children,
}: {
  ref?: Ref<HTMLLIElement>;
  name: ReactNode;
  note?: ReactNode;
  end?: ReactNode;
  /** Asked for from another page. */
  marked?: boolean;
  testId?: string;
  onContextMenu?: MouseEventHandler<HTMLLIElement>;
  /** Below the line, such as `panel-actions`. */
  children?: ReactNode;
}) {
  return (
    <li
      ref={ref}
      className="panel-item"
      data-setting={typeof name === "string" ? name : undefined}
      data-focused={marked || undefined}
      data-testid={testId}
      onContextMenu={onContextMenu}
    >
      <div>
        <span>
          <b>{name}</b>
          {note ? <small>{note}</small> : null}
        </span>
        {end}
      </div>
      {children}
    </li>
  );
}
