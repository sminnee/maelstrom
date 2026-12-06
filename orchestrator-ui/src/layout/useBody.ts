import { useCallback } from 'react';
import { useAppStore } from '../store/store';
import type { PanelShow } from '../store/uiSlice';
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
 */
export function bodyLayout(panel: PanelShow, mode: LayoutMode, hasTabs: boolean): Body {
  const shown = mode !== 'narrow' && hasTabs && panel !== 'hidden';
  if (mode === 'wide') return { view: !shown || panel !== 'full', panel: shown };
  return { view: !shown, panel: shown };
}

/** The body layout of the current layout and store. */
export function useBody(): Body {
  const mode = useLayoutMode();
  const panel = useAppStore((s) => s.ui.panel);
  const hasTabs = useAppStore((s) => s.ui.tabs.length > 0);
  return bodyLayout(panel, mode, hasTabs);
}

/**
 * A function that brings the main view on screen: "Show the desk". On the medium layout the
 * panel goes off screen. On the wide layout a full-width panel goes back beside the view.
 */
export function useShowView(): () => void {
  const mode = useLayoutMode();
  const setPanel = useAppStore((s) => s.setPanel);
  return useCallback(() => {
    const { panel } = useAppStore.getState().ui;
    if (mode === 'medium' && panel !== 'hidden') setPanel('hidden');
    else if (mode === 'wide' && panel === 'full') setPanel('beside');
  }, [mode, setPanel]);
}
