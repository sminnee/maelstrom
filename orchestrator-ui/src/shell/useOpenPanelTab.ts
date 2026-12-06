import { useLayoutMode } from '../layout/useLayoutMode';
import { useGo } from '../nav/useNav';
import { useAppStore } from '../store/store';
import type { PanelTab } from '../store/uiSlice';

/**
 * Open a tab as a panel link does, from code: a menu item or an answer. It closes the
 * Project dialog too, and narrow shows the tab's screen.
 */
export function useOpenPanelTab(): (tab: PanelTab) => void {
  const openTab = useAppStore((s) => s.openTab);
  const narrow = useLayoutMode() === 'narrow';
  const go = useGo();
  return (tab) => {
    go({ panel: tab, projectDetail: null });
    if (!narrow) openTab(tab);
  };
}
