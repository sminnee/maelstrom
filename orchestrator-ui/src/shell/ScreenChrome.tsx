import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useScreenChrome } from './screenChromeContext';

/** The screen's secondary content, drawn in the side sheet while it is open. */
export function ScreenSheet({ children }: { children: ReactNode }) {
  const chrome = useScreenChrome();
  return chrome?.sheet ? createPortal(children, chrome.sheet) : null;
}
