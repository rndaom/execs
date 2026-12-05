import { Component, createRef, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { SETTINGS_TAB_ICONS, type TabIcon } from "./components/ui/tabIcons";
import { contentBlocks, revealBlocks } from "./lib/entrance";
import { SETTINGS_TAB_GROUPS, SETTINGS_TAB_LABELS, type SettingsTab } from "./lib/settings-ui";

type ScrollRegionProps = {
  tab: string;
  tabLabel: string;
  scrollIdentity: string | null;
  retainAcrossIdentity: readonly string[];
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
    this.pendingRestore = this.positions.get(this.props.tab) ?? 0;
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
    const { tab, tabLabel, children } = this.props;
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
          <div ref={this.pane} data-testid={`settings-pane-${tab}`} className="settings-pane">
            {children ?? <p className="t-meta">{tabLabel}</p>}
          </div>
        </div>
      </section>
    );
  }
}

/** Shared sidebar + scrolling workspace shell with animated indicator and scroll retention. */
export function WorkspaceShell<Tab extends string>({
  tab,
  groups,
  labels,
  icons,
  children,
  onTab,
  navLabel = "Settings",
  tabTestIdPrefix = "settings-tab",
  scrollIdentity = null,
  utility,
  page = null,
  changed,
  retainAcrossIdentity = ["app"],
}: {
  tab: Tab;
  groups: readonly (readonly Tab[])[];
  labels: Record<Tab, string>;
  icons: Record<Tab, TabIcon>;
  children?: ReactNode;
  onTab: (tab: Tab) => void;
  navLabel?: string;
  tabTestIdPrefix?: string;
  /** Confirmed install + profile identity. A change resets profile-pane scroll. */
  scrollIdentity?: string | null;
  /** Global actions, such as Guide and App settings, remain reachable below the nav. */
  utility?: ReactNode;
  /** A global page can share the shell without becoming a profile pane. */
  page?: "app" | null;
  /** Panes with changes that have not reached the profile yet. */
  changed?: ReadonlySet<Tab>;
  /** Surfaces whose scroll position survives profile or install changes. */
  retainAcrossIdentity?: readonly (Tab | "app")[];
}) {
  const nav = useRef<HTMLElement | null>(null);
  const activeTab = page === null ? tab : null;
  const activeSurface = page ?? tab;
  const activeLabel = page === "app" ? "App settings" : labels[tab];
  const [indicator, setIndicator] = useState<{
    top: number;
    height: number;
    ready: boolean;
  } | null>(null);

  // One highlight travels to the active item; the first placement snaps.
  useLayoutEffect(() => {
    const root = nav.current;
    if (!root) return;
    const place = () => {
      const item = activeTab
        ? root.querySelector<HTMLElement>(`[data-testid="${tabTestIdPrefix}-${activeTab}"]`)
        : null;
      if (!item) {
        setIndicator(null);
        return;
      }
      setIndicator((current) => ({
        top: item.offsetTop,
        height: item.offsetHeight,
        ready: current !== null,
      }));
    };
    place();
    // Item heights only change with the window's breakpoints.
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [activeTab, tabTestIdPrefix]);

  return (
    <div data-testid="settings-panes" className="settings-shell">
      <aside className="settings-sidebar">
        <nav
          ref={nav}
          className="settings-nav"
          aria-label={navLabel}
          data-indicator={indicator ? "true" : undefined}
        >
          {indicator ? (
            <span
              aria-hidden="true"
              className="settings-nav-indicator"
              data-ready={indicator.ready ? "true" : "false"}
              style={{ transform: `translateY(${indicator.top}px)`, height: indicator.height }}
            />
          ) : null}
          {groups.map((group) => (
            <div key={group[0]} className="settings-nav-group">
              {group.map((item) => {
                const active = page === null && item === tab;
                const Icon: TabIcon = icons[item];
                return (
                  <button
                    key={item}
                    type="button"
                    data-testid={`${tabTestIdPrefix}-${item}`}
                    data-active={active ? "true" : "false"}
                    aria-current={active ? "page" : undefined}
                    title={labels[item]}
                    onClick={() => onTab(item)}
                    className="settings-nav-item"
                  >
                    <span aria-hidden="true" className="shrink-0">
                      <Icon size={16} weight="regular" />
                    </span>
                    <span className="settings-nav-label">{labels[item]}</span>
                    {changed?.has(item) ? (
                      <span
                        data-testid={`${tabTestIdPrefix}-${item}-changed`}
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
      <div className="settings-workspace">
        <PaneScrollRegion
          tab={activeSurface}
          tabLabel={activeLabel}
          scrollIdentity={scrollIdentity}
          retainAcrossIdentity={retainAcrossIdentity}
        >
          {children}
        </PaneScrollRegion>
      </div>
    </div>
  );
}

/** Grouped navigation and a task-sized workspace. The top banner owns locks. */
export function SettingsLayout({
  tab,
  children,
  onTab,
  scrollIdentity = null,
  utility,
  page = null,
  changed,
}: {
  tab: SettingsTab;
  children?: ReactNode;
  onTab: (tab: SettingsTab) => void;
  /** Confirmed install + profile identity. A change resets profile-pane scroll. */
  scrollIdentity?: string | null;
  /** Global actions, such as App settings, remain reachable below the nav. */
  utility?: ReactNode;
  /** A global page can share the shell without becoming a profile pane. */
  page?: "app" | null;
  /** Panes with changes that have not reached the profile yet. */
  changed?: ReadonlySet<SettingsTab>;
}) {
  return (
    <WorkspaceShell
      tab={tab}
      groups={SETTINGS_TAB_GROUPS}
      labels={SETTINGS_TAB_LABELS}
      icons={SETTINGS_TAB_ICONS}
      onTab={onTab}
      scrollIdentity={scrollIdentity}
      utility={utility}
      page={page}
      changed={changed}
      retainAcrossIdentity={["inventory", "app"]}
    >
      {children}
    </WorkspaceShell>
  );
}
