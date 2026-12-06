import { useLayoutEffect } from 'react';
import { useLayoutMode } from '../layout/useLayoutMode';
import { useAppStore } from '../store/store';
import { useLoc } from './useNav';

/**
 * Keeps the store's open tabs and the panel in step with the **Location**.
 *
 * - A move to a panel tab opens it in the set and shows the panel. Before paint, so the
 *   panel never draws a location whose tab is not open yet.
 * - On the medium layout, a location with no tab draws the main view: a move off the panel,
 *   as Back does, a page load, and a resize from the wide layout.
 *
 * The narrow layout has no panel: its stack is drawn from the location alone.
 */
export function useLocSync() {
  const { panel } = useLoc();
  const mode = useLayoutMode();
  const openTab = useAppStore((s) => s.openTab);
  const setPanel = useAppStore((s) => s.setPanel);

  // A document tab's version and fragment change under one key, so the whole tab is the dep.
  const panelState = panel ? JSON.stringify(panel) : null;
  useLayoutEffect(() => {
    if (mode === 'narrow') return;
    if (panel) openTab(panel);
    else if (mode === 'medium') setPanel('hidden');
    // On a move to another tab or another place in one, not on every new location.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelState, mode]);
}
