import { useCallback, useEffect } from 'react';
import { useLoc } from '../nav/useNav';
import { useAppStore } from '../store/store';
import type { PanelShow, PanelTab } from '../store/uiSlice';
import { useLayoutMode, type LayoutMode } from './useLayoutMode';

/** What the body draws: the location's main view, the panel, or both. */
export interface Body {
  view: boolean;
  panel: boolean;
}

/**
 * The body layout. The wide layout draws the main view on the left and the panel on the
 * right, or the panel alone at full width. The medium layout has room for one, so the panel
 * draws over the view. The narrow layout has no panel. A panel with no tab is never drawn.
 *
 * `reading` is true while the active tab is one to read at full width: the wide layout then
 * gives the panel the full width though `panel` is `beside`.
 */
export function bodyLayout(
  panel: PanelShow,
  mode: LayoutMode,
  hasTabs: boolean,
  reading = false,
): Body {
  const shown = mode !== 'narrow' && hasTabs && panel !== 'hidden';
  const full = panel === 'full' || (panel === 'beside' && reading);
  if (mode === 'wide') return { view: !shown || !full, panel: shown };
  return { view: !shown, panel: shown };
}

/** A document or the Changes tab: the tabs that take the full width by themselves. */
const readsFull = (tab: PanelTab | null) => tab?.kind === 'document' || tab?.kind === 'changes';

/** The body layout of the current layout, location and store. */
export function useBody(): Body {
  const mode = useLayoutMode();
  const panel = useAppStore((s) => s.ui.panel);
  const hasTabs = useAppStore((s) => s.ui.tabs.length > 0);
  const held = useAppStore((s) => s.ui.splitHeldFor);
  const active = useLoc().panel;
  return bodyLayout(panel, mode, hasTabs, readsFull(active) && held !== active?.key);
}

/**
 * A function that brings the main view on screen: "Show the desk". On the medium layout the
 * panel goes off screen. On the wide layout a full-width panel goes back beside the view, and
 * a reading tab stays beside it until another tab is active.
 */
export function useShowView(): () => void {
  const mode = useLayoutMode();
  const setPanel = useAppStore((s) => s.setPanel);
  const holdSplit = useAppStore((s) => s.holdSplit);
  const active = useLoc().panel;
  return useCallback(() => {
    const { panel } = useAppStore.getState().ui;
    if (mode === 'medium' && panel !== 'hidden') setPanel('hidden');
    else if (mode === 'wide') {
      if (panel === 'full') setPanel('beside');
      if (readsFull(active)) holdSplit(active!.key);
    }
  }, [mode, setPanel, holdSplit, active]);
}

/** End the hold of "Show the desk" once another tab is active. Called once, by the shell. */
export function useEndSplitHold(): void {
  const held = useAppStore((s) => s.ui.splitHeldFor);
  const holdSplit = useAppStore((s) => s.holdSplit);
  const activeKey = useLoc().panel?.key ?? null;
  useEffect(() => {
    if (held !== null && held !== activeKey) holdSplit(null);
  }, [held, activeKey, holdSplit]);
}
