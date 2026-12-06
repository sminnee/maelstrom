import { useCallback } from 'react';
import { useAppStore } from '../store/store';
import type { BodyShow } from '../store/uiSlice';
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
export function bodyLayout(body: BodyShow, mode: LayoutMode, hasTabs: boolean): Body {
  const shown = mode !== 'narrow' && hasTabs && body !== 'leftOnly';
  if (mode === 'wide') return { view: !shown || body !== 'rightOnly', panel: shown };
  return { view: !shown, panel: shown };
}

/** The body layout of the current layout and store. */
export function useBody(): Body {
  const mode = useLayoutMode();
  const body = useAppStore((s) => s.ui.body);
  const hasTabs = useAppStore((s) => s.ui.tabs.length > 0);
  return bodyLayout(body, mode, hasTabs);
}

/**
 * A function that brings the main view on screen: "Show the desk". On the medium layout the
 * panel goes off screen. On the wide layout a full-width panel goes back beside the view.
 */
export function useShowView(): () => void {
  const mode = useLayoutMode();
  const setBody = useAppStore((s) => s.setBody);
  return useCallback(() => {
    const { body } = useAppStore.getState().ui;
    if (mode === 'medium' && body !== 'leftOnly') setBody('leftOnly');
    else if (mode === 'wide' && body === 'rightOnly') setBody('split');
  }, [mode, setBody]);
}
