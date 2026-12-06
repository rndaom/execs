import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";

export type TabItem<Id extends string> = {
  id: Id;
  label: ReactNode;
  /** Small count/badge shown after the label. */
  meta?: ReactNode;
};

type IndicatorRect = {
  x: number;
  y: number;
  width: number;
  rootWidth: number;
  animate: boolean;
};

function primitivePart(node: ReactNode): string {
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

function tabSignature<Id extends string>(tabs: readonly TabItem<Id>[]): string {
  return tabs
    .map((tab) => `${tab.id}:${primitivePart(tab.label)}:${primitivePart(tab.meta)}`)
    .join("|");
}

/**
 * Underlined tab strip with a roving tabindex (only the selected tab is in the
 * tab order; Arrow/Home/End move between them), per the WAI-ARIA tabs pattern.
 *
 * Shared by the Comfig module groups and the per-class crosshair and viewmodel
 * strips — they are the same widget.
 */
export function ClassTabs<Id extends string>({
  tabs,
  selected,
  label,
  idPrefix,
  panelId,
  onSelect,
}: {
  tabs: TabItem<Id>[];
  selected: Id;
  label: string;
  idPrefix: string;
  panelId?: string;
  onSelect: (id: Id) => void;
}) {
  const strip = useRef<HTMLDivElement | null>(null);
  const [indicator, setIndicator] = useState<IndicatorRect | null>(null);
  const selectedIndex = tabs.findIndex((tab) => tab.id === selected);
  const selectedIndexRef = useRef(selectedIndex);
  selectedIndexRef.current = selectedIndex;
  const previousSelectedRef = useRef<Id>(selected);

  const tabIdsKey = tabs.map((tab) => tab.id).join("|");
  const measureKey = tabSignature(tabs);

  const measure = useCallback((animateOnChange: boolean) => {
    const root = strip.current;
    if (!root) return;
    const index = selectedIndexRef.current;
    const target = index >= 0 ? root.querySelectorAll<HTMLElement>(".class-tab")[index] : undefined;
    const rootWidth = root.clientWidth;
    if (!target || target.offsetWidth === 0 || rootWidth === 0) {
      setIndicator((current) => (current === null ? current : null));
      return;
    }
    const x = target.offsetLeft;
    const width = target.offsetWidth;
    // Anchor from the top so wrapped rows and zoom use one measurement basis.
    const y = target.offsetTop + target.offsetHeight - 1;
    setIndicator((current) => {
      if (
        current &&
        current.x === x &&
        current.y === y &&
        current.width === width &&
        current.rootWidth === rootWidth
      ) {
        return current;
      }
      return {
        x,
        y,
        width,
        rootWidth,
        animate: animateOnChange && current !== null,
      };
    });
  }, []);

  // Observe the strip and individual tab buttons so wrapped or badge-driven
  // size changes update without tearing down the observer on tab switches.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-observe buttons when the tab list changes.
  useLayoutEffect(() => {
    const root = strip.current;
    if (!root) return;
    let cancelled = false;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => measure(false));
      observer.observe(root);
      for (const button of root.querySelectorAll<HTMLElement>(".class-tab")) {
        observer.observe(button);
      }
    }
    document.fonts?.ready?.then(() => {
      if (!cancelled) measure(false);
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [tabIdsKey, measure]);

  // One underline glides when the selected tab changes; initial placement,
  // re-appearance from hidden, and label/meta updates snap.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure synchronously when tab labels or meta counts change.
  useLayoutEffect(() => {
    const selectedChanged = previousSelectedRef.current !== selected;
    previousSelectedRef.current = selected;
    measure(selectedChanged);
  }, [selected, selectedIndex, measureKey, measure]);

  function move(from: number, key: string) {
    let next: number | null = null;
    if (key === "ArrowRight" || key === "ArrowDown") {
      next = (from + 1) % tabs.length;
    } else if (key === "ArrowLeft" || key === "ArrowUp") {
      next = (from - 1 + tabs.length) % tabs.length;
    } else if (key === "Home") {
      next = 0;
    } else if (key === "End") {
      next = tabs.length - 1;
    }
    if (next === null) {
      return false;
    }
    const target = tabs[next];
    onSelect(target.id);
    requestAnimationFrame(() => {
      document.getElementById(`${idPrefix}-${target.id}`)?.focus();
    });
    return true;
  }

  return (
    <div
      ref={strip}
      className="class-tabs"
      role="tablist"
      aria-label={label}
      data-indicator={indicator ? "true" : undefined}
    >
      {indicator ? (
        <span
          aria-hidden="true"
          className="class-tabs-indicator"
          data-ready={indicator.animate ? "true" : "false"}
          style={{
            transform: `translate3d(${indicator.x}px, ${indicator.y}px, 0) scaleX(${
              indicator.width / indicator.rootWidth
            })`,
          }}
        />
      ) : null}
      {tabs.map((tab, index) => {
        const active = tab.id === selected;
        return (
          <button
            key={tab.id}
            id={`${idPrefix}-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={panelId}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(event) => {
              if (move(index, event.key)) {
                event.preventDefault();
              }
            }}
            className="class-tab"
          >
            {tab.label}
            {tab.meta !== undefined ? (
              <span className="tnum ml-1.5 text-[11px] text-ink-faint"> {tab.meta}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
