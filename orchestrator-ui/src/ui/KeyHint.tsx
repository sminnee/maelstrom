import type { ReactNode } from 'react';
import styles from './KeyHint.module.css';

/** A key the user can press: the guide's Keyboard hint. */
export function KeyHint({ children }: { children: ReactNode }) {
  return <kbd className={styles.key}>{children}</kbd>;
}
