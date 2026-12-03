import { useLayoutEffect } from 'react';
import type { GlobalProvider } from '@ladle/react';
import '../src/styles/fonts';
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import '../src/styles/text.css';

/** Ladle's theme control as a `color-scheme`: `auto` leaves the choice to the OS. */
const SCHEME: Record<string, string> = { light: 'light', dark: 'dark' };

/**
 * Stories run against the app's real tokens and base styles, so what a story
 * shows is what the app draws. Each colour is a `light-dark()` pair, so the
 * theme control sets the page's `color-scheme`, and every pair follows it.
 */
export const Provider: GlobalProvider = ({ children, globalState }) => {
  useLayoutEffect(() => {
    document.documentElement.style.colorScheme = SCHEME[globalState.theme] ?? 'light dark';
  }, [globalState.theme]);
  return (
    <div style={{ background: 'var(--ground)', color: 'var(--ink)', minHeight: '100vh' }}>
      {children}
    </div>
  );
};
