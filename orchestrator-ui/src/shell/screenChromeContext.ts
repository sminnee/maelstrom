import { createContext, useContext } from 'react';

/**
 * What a pushed screen of the narrow layout puts in the shell's chrome: its secondary content,
 * in the side sheet that the screen head's More opens.
 *
 * `MobileShell` owns the state and the DOM target. A screen reaches it through `<ScreenSheet>`
 * in `ScreenChrome.tsx`, which portals into the target.
 */
export interface ScreenChrome {
  /** Where the side sheet draws a screen's content. Set only while it is open. */
  sheet: HTMLElement | null;
  sheetOpen: boolean;
  openSheet: () => void;
  closeSheet: () => void;
}

export const ScreenChromeContext = createContext<ScreenChrome | null>(null);

/**
 * The chrome of the pushed screen around the caller, or `null` where there is
 * none: the wide layout, a panel, the deck. Only `MobileShell` provides it, and
 * only for a pushed screen; the narrow layout alone mounts `MobileShell`.
 */
export function useScreenChrome(): ScreenChrome | null {
  return useContext(ScreenChromeContext);
}
