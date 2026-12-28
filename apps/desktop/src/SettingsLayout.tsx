import { ArrowLeft, GearSix, List } from "@phosphor-icons/react";
import {
  Component,
  type ComponentProps,
  createContext,
  createRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { dialogOpen } from "./components/ui/Modal";
import { SETTINGS_TAB_ICONS, type TabIcon } from "./components/ui/tabIcons";
import { useLeaveOnEscape } from "./hooks/useLeaveOnEscape";
import { contentBlocks, revealBlocks } from "./lib/entrance";
import { type SettingMatch, searchSettings } from "./lib/settings-search";
import {
  homePanel,
  ROW_PANELS,
  SETTINGS_TAB_GROUPS,
  SETTINGS_TAB_LABELS,
  type SettingsTab,
} from "./lib/settings-ui";
import { type FoundSetting, FoundSettingContext } from "./scene/panel/found";
import { PanelFind } from "./scene/panel/Panel";
import type { View } from "./scene/stage";
import "./scene/panel/panel.css";
import "./frame.css";

/** Keeps an Enter that is held down from also pressing what gets the keyboard next. */
function ignoreHeldKey() {
  const onDown = (event: KeyboardEvent) => {
    if (event.repeat) event.preventDefault();
    else stop();
  };
  const stop = () => {
    window.removeEventListener("keydown", onDown, true);
    window.removeEventListener("keyup", stop, true);
  };
  window.addEventListener("keydown", onDown, true);
  window.addEventListener("keyup", stop, true);
}

const TEAM: View = { at: "team" };
const HomeRowContext = createContext<HTMLElement | null>(null);

/** The spot in the row below where Home offers its places, or null while a class or a page is open. */
export function useHomeRow(): HTMLElement | null {
  return useContext(HomeRowContext);
}

type ScrollRegionProps = {
  tab: string;
  tabLabel: string;
  scrollIdentity: string | null;
  retainAcrossIdentity: readonly string[];
  /** One row is about to be shown, so an earlier position doesn't matter. */
  toRow?: boolean;
  /** Stands at the start of the pane and scrolls with it. */
  lead?: ReactNode;
  children?: ReactNode;
};

/**
 * A snapshot captures scroll before React hides the previous retained pane.
 * An effect cleanup is too late: the shorter next pane can already have
 * clamped scrollTop. The children stay mounted, including their draft stores.
 */
class PaneScrollRegion extends Component<ScrollRegionProps> {
  private viewport = createRef<HTMLElement>();
  private content = createRef<HTMLDivElement>();
  private pane = createRef<HTMLDivElement>();
  private positions = new Map<string, number>();
  private pendingRestore: number | null = null;
  private resizeObserver: ResizeObserver | null = null;

  componentDidMount() {
    if (typeof ResizeObserver === "undefined" || !this.content.current) return;
    this.resizeObserver = new ResizeObserver(() => this.restorePending());
    this.resizeObserver.observe(this.content.current);
  }

  getSnapshotBeforeUpdate(previous: ScrollRegionProps) {
    if (previous.tab === this.props.tab && previous.scrollIdentity === this.props.scrollIdentity) {
      return null;
    }
    return this.pendingRestore ?? this.viewport.current?.scrollTop ?? 0;
  }

  componentDidUpdate(previous: ScrollRegionProps, _state: unknown, snapshot: number | null) {
    if (snapshot === null) return;
    if (previous.scrollIdentity !== this.props.scrollIdentity) {
      // Account-owned Inventory and global App settings stay separate from
      // profile/install-owned customization pane positions.
      for (const tab of this.positions.keys()) {
        if (!this.props.retainAcrossIdentity.includes(tab)) this.positions.delete(tab);
      }
      if (this.props.retainAcrossIdentity.includes(previous.tab)) {
        this.positions.set(previous.tab, snapshot);
      }
    } else {
      this.positions.set(previous.tab, snapshot);
    }
    this.pendingRestore = this.props.toRow ? 0 : (this.positions.get(this.props.tab) ?? 0);
    this.restorePending();
    if (previous.tab !== this.props.tab) {
      // The retained pane arrives section by section; a rapid second switch
      // restarts the entrance without remounting the pane or losing drafts.
      revealBlocks(contentBlocks(this.pane.current), { step: 35, distance: 6, duration: 260 });
    }
  }

  componentWillUnmount() {
    this.resizeObserver?.disconnect();
  }

  private restorePending = () => {
    const viewport = this.viewport.current;
    if (!viewport || this.pendingRestore === null) return;
    viewport.scrollTop = this.pendingRestore;
    if (Math.abs(viewport.scrollTop - this.pendingRestore) < 1) {
      this.pendingRestore = null;
    }
  };

  private takeScrollControl = () => {
    // A deliberate input wins over a delayed image/read finishing its layout.
    this.pendingRestore = null;
  };

  render() {
    const { tab, tabLabel, lead, children } = this.props;
    return (
      <section
        ref={this.viewport}
        data-testid="settings-scroll"
        className="settings-scroll"
        aria-label={`${tabLabel} workspace`}
        onScroll={(event) => {
          if (this.pendingRestore === null) {
            this.positions.set(tab, event.currentTarget.scrollTop);
          }
        }}
        onWheel={this.takeScrollControl}
        onTouchStart={this.takeScrollControl}
        onPointerDown={this.takeScrollControl}
        onKeyDownCapture={this.takeScrollControl}
      >
        <div ref={this.content} className="settings-content" data-pane={tab}>
          {lead}
          <div ref={this.pane} data-testid={`settings-pane-${tab}`} className="settings-pane">
            {children ?? <p className="t-meta">{tabLabel}</p>}
          </div>
        </div>
      </section>
    );
  }
}

/** What the frame has to know about a game. */
export type FrameGame<Tab extends string> = {
  /** Home's tab, and where Home starts, by its word in the row. */
  home: Tab;
  start: {
    at: string;
    label: string;
    /** Its places stand in the row instead of the panels. */
    placesOnly?: boolean;
  };
  /** The panels with a word in the row. */
  row: readonly { id: string; label: string; tab: Tab }[];
  /** The panel that opens for a tab, or null for Home itself and pages. */
  panel: (tab: Tab) => string | null;
  labels: Record<Tab, string>;
  groups: readonly (readonly Tab[])[];
  icons: Record<Tab, TabIcon>;
  search: (term: string) => SettingMatch<Tab>[];
  /** Surfaces whose scroll position survives profile or install changes. */
  keepScroll: readonly (Tab | "app")[];
  /** Starts the test id of each entry in the list. */
  testId: string;
};

const TF2: FrameGame<SettingsTab> = {
  home: "home",
  start: { at: TEAM.at, label: "Team", placesOnly: true },
  row: ROW_PANELS,
  panel: homePanel,
  labels: SETTINGS_TAB_LABELS,
  groups: SETTINGS_TAB_GROUPS,
  icons: SETTINGS_TAB_ICONS,
  search: searchSettings,
  keepScroll: ["inventory", "app"],
  testId: "settings-tab",
};

export function SettingsLayout({
  view = TEAM,
  onView,
  ...frame
}: Omit<ComponentProps<typeof GameFrame<SettingsTab>>, "game" | "view" | "onView"> & {
  view?: View;
  onView: (view: View) => void;
}) {
  return (
    <GameFrame
      game={TF2}
      view={view}
      onView={(at) => onView({ at: at === "eye" ? "eye" : "team" })}
      {...frame}
    />
  );
}

/** Home, and each page that has no place there, over the same row. */
export function GameFrame<Tab extends string>({
  game,
  tab,
  children,
  onTab,
  view,
  onView,
  onBack,
  onAppSettings,
  scrollIdentity = null,
  utility,
  page = null,
  changed,
}: {
  game: FrameGame<Tab>;
  tab: Tab;
  children?: ReactNode;
  onTab: (tab: Tab) => void;
  /** Where the player is on Home, also while a page is open. */
  view: { at: string };
  /** The start of Home, or your own view. */
  onView: (at: string) => void;
  /** Leaves App settings for what was open before it. */
  onBack: () => void;
  onAppSettings: () => void;
  /** Confirmed install + profile identity. A change resets profile-pane scroll. */
  scrollIdentity?: string | null;
  /** Global actions, such as App settings, at the end of the list. */
  utility?: ReactNode;
  /** A global page can share the frame without becoming a profile pane. */
  page?: "app" | null;
  /** Panes with changes that have not reached the profile yet. */
  changed?: ReadonlySet<Tab>;
}) {
  const profileSurface = game.panel(tab) ? game.home : tab;
  const surface = page ?? profileSurface;
  const home = surface === game.home;
  const inEye = home && view.at === "eye";
  const panel = inEye ? game.panel(tab) : null;
  const listed = panel !== null && !game.row.some(({ id }) => id === panel);
  const [places, setPlaces] = useState<HTMLElement | null>(null);
  const row = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLElement | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const arrow = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const matches = game.search(term);
  const searching = useRef(false);
  searching.current = term !== "";
  const [wanted, setWanted] = useState<FoundSetting | null>(null);
  const [found, setFound] = useState<FoundSetting | null>(null);
  const showing = useMemo(() => ({ found, onShown: () => setWanted(null) }), [found]);
  // One step after the page or panel, which first takes the keyboard itself.
  useEffect(() => setFound(wanted), [wanted]);
  useEffect(() => {
    if (!wanted) return;
    const goOn = () => setWanted(null);
    const input = ["pointerdown", "keydown", "wheel"] as const;
    for (const type of input) window.addEventListener(type, goOn, true);
    return () => {
      for (const type of input) window.removeEventListener(type, goOn, true);
    };
  }, [wanted]);

  // The keyboard goes on at the page or panel that was chosen in the list, or
  // at the button of that list once a page is left.
  const moved = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: any other page or panel ends the list.
  useEffect(() => {
    if (moved.current && !dialogOpen()) {
      const word = row.current?.querySelector<HTMLElement>('[data-panel][aria-pressed="true"]');
      (arrow.current ?? word ?? opener.current)?.focus({ preventScroll: true });
    }
    moved.current = false;
    setOpen(false);
  }, [tab, page, view]);
  const leave = () => {
    moved.current = true;
    if (page) onBack();
    else onTab(game.home);
  };
  useLeaveOnEscape(!home, leave);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector("input")?.focus();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!list.current?.contains(target) && !opener.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (searching.current) {
        setTerm("");
        return;
      }
      setOpen(false);
      opener.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const choose = (place: Tab | "app", match?: SettingMatch<Tab>) => {
    moved.current = place !== (page ?? tab);
    setOpen(false);
    if (!moved.current) opener.current?.focus();
    if (match?.place) {
      ignoreHeldKey();
      setWanted({
        page: place === "app" ? "App settings" : game.labels[place],
        part: match.part,
        name: match.name,
      });
    }
    if (place === "app") onAppSettings();
    else onTab(place);
  };
  const onListKey = (event: ReactKeyboardEvent<HTMLElement>) => {
    const typing = event.target instanceof HTMLInputElement;
    if (event.key === "Enter" && typing && matches.length > 0) {
      event.preventDefault();
      choose(matches[0].tab, matches[0]);
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const stops = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        term.trim() ? "input, .frame-found button" : "input, button",
      ),
    ];
    stops[stops.indexOf(event.target as HTMLElement) + step]?.focus();
  };

  const back = game.labels[page ? tab : game.home];
  return (
    <div data-testid="settings-panes" className="frame">
      <PaneScrollRegion
        tab={surface}
        tabLabel={page ? "App settings" : game.labels[profileSurface]}
        scrollIdentity={scrollIdentity}
        retainAcrossIdentity={game.keepScroll}
        toRow={wanted !== null}
        lead={
          home ? null : (
            <button
              ref={arrow}
              type="button"
              data-testid="page-back"
              className="panel-back"
              aria-label={`Back to ${back}`}
              onClick={leave}
            >
              <ArrowLeft size={18} />
            </button>
          )
        }
      >
        <FoundSettingContext.Provider value={showing}>
          <HomeRowContext.Provider value={places}>{children}</HomeRowContext.Provider>
        </FoundSettingContext.Provider>
      </PaneScrollRegion>
      <nav ref={row} className="frame-row" aria-label="Home">
        <button
          type="button"
          aria-pressed={home && !inEye}
          onClick={() => {
            if (!home || view.at !== game.start.at) onView(game.start.at);
          }}
        >
          {game.start.label}
        </button>
        <button
          type="button"
          aria-pressed={inEye}
          onClick={() => {
            if (!inEye) onView("eye");
          }}
        >
          Your view
        </button>
        {home && game.start.placesOnly && view.at === game.start.at ? (
          <div ref={setPlaces} className="frame-choices" />
        ) : (
          <div className="frame-choices">
            {inEye || (home && !game.start.placesOnly) ? (
              <div ref={setPlaces} className="frame-places" />
            ) : null}
            {game.row.map(({ id, label, tab: at }) => (
              <button
                key={id}
                type="button"
                data-panel={id}
                aria-pressed={panel === id}
                onClick={() => onTab(panel === id ? game.home : at)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <button
          ref={opener}
          type="button"
          data-testid="all-settings"
          className="frame-menu"
          aria-label="All settings"
          aria-pressed={!home || listed}
          // Stands in for the word of a panel that has none.
          data-panel={listed ? panel : undefined}
          aria-expanded={open}
          onClick={() => {
            setTerm("");
            setOpen(!open);
          }}
        >
          <List size={18} aria-hidden="true" />
          <span>All settings</span>
        </button>
      </nav>
      <aside
        ref={list}
        className="frame-list"
        data-finding={term.trim() ? "true" : undefined}
        hidden={!open}
        onKeyDown={onListKey}
      >
        <PanelFind term={term} placeholder="Find a setting" onTerm={setTerm} />
        {term.trim() ? (
          <nav className="frame-found" aria-label="Found settings">
            {matches.map((match) => {
              const { name, tab: at, place } = match;
              const Icon = at === "app" ? GearSix : game.icons[at];
              return (
                <button
                  key={`${at}:${place}:${name}`}
                  type="button"
                  data-testid="settings-match"
                  className="settings-nav-item"
                  onClick={() => choose(at, match)}
                >
                  <Icon size={16} weight="regular" />
                  <span className="settings-nav-label">
                    {name}
                    {place ? <small>{place}</small> : null}
                  </span>
                </button>
              );
            })}
            {matches.length === 0 ? (
              <p className="panel-note" role="status">
                Nothing found for "{term.trim()}".
              </p>
            ) : null}
          </nav>
        ) : null}
        <nav aria-label="All settings">
          {game.groups.map((group) => (
            <div key={group[0]} className="settings-nav-group">
              {group.map((item) => {
                const active = page === null && item === tab;
                const Icon: TabIcon = game.icons[item];
                return (
                  <button
                    key={item}
                    type="button"
                    data-testid={`${game.testId}-${item}`}
                    data-active={active ? "true" : "false"}
                    aria-current={active ? "page" : undefined}
                    className="settings-nav-item"
                    onClick={() => choose(item)}
                  >
                    <Icon size={16} weight="regular" />
                    <span className="settings-nav-label">{game.labels[item]}</span>
                    {changed?.has(item) ? (
                      <span
                        data-testid={`${game.testId}-${item}-changed`}
                        className="settings-nav-change"
                      >
                        <span className="sr-only">, has unsaved changes</span>
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        {utility ? <div className="settings-utility">{utility}</div> : null}
      </aside>
    </div>
  );
}
