import { createContext, type RefObject, useContext, useEffect } from "react";
import { dialogOpen } from "../../components/ui/Modal";
import type { PanelTab } from "./Panel";

/** A setting chosen in the search of All settings. */
export type FoundSetting = {
  /** The title of its panel or page. */
  page: string;
  /** The tab it is on there, or null. */
  part: string | null;
  name: string;
};

/** What is still to be shown, until it is there or the player goes on. */
export const FoundSettingContext = createContext<{
  found: FoundSetting | null;
  onShown: () => void;
}>({ found: null, onShown: () => {} });

/** The setting asked for in the panel or page with this title. */
export function useFoundSetting(title: string): FoundSetting | null {
  const { found } = useContext(FoundSettingContext);
  return found?.page === title ? found : null;
}

const CONTROL = ":is(button, input, select, textarea):not(:disabled, [tabindex='-1'])";

/**
 * Goes to the tab of a found setting, then brings its row into view and gives
 * it the keyboard. The row can come later, while a list still loads, or not at
 * all when the profile has no such setting; the keyboard then stays at the tab.
 */
export function useShowFound(
  root: RefObject<HTMLElement | null>,
  title: string,
  { tabs, tab, onTab }: { tabs?: readonly PanelTab[]; tab?: string; onTab?: (id: string) => void },
) {
  const { onShown } = useContext(FoundSettingContext);
  const found = useFoundSetting(title);
  const part = tabs?.find(({ id }) => id === found?.part)?.id ?? null;
  const there = part === null || part === (tab ?? tabs?.[0]?.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only another setting, or its tab, shows again.
  useEffect(() => {
    const element = root.current;
    if (!found || !element) return;
    if (!there) {
      if (part) onTab?.(part);
      return;
    }
    const show = () => {
      if (dialogOpen()) return;
      const row = [...element.querySelectorAll<HTMLElement>("[data-setting]")].find(
        (entry) => entry.dataset.setting === found.name && !entry.closest("[hidden]"),
      );
      const target = row ?? element.querySelector<HTMLElement>(`[data-tab="${part}"]`);
      if (!target) return;
      // A line about something that is there; its buttons only take it away.
      const item = target.matches(".panel-item");
      const control =
        item || target.matches(CONTROL)
          ? target
          : (target.querySelector<HTMLElement>(`[aria-pressed="true"]${CONTROL}`) ??
            target.querySelector<HTMLElement>(CONTROL));
      const goal = control ?? target;
      if (document.activeElement !== goal) {
        if (item || !control) {
          // Without a control that can be used right now, the row itself takes the keyboard.
          target.tabIndex = -1;
          target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true });
        }
        target.scrollIntoView?.({ block: target.matches(".panel-group") ? "start" : "center" });
        goal.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      }
      if (row && control) onShown();
    };
    show();
    const observer = new MutationObserver(show);
    observer.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["disabled", "hidden"],
    });
    return () => observer.disconnect();
  }, [found, part, there]);
}
