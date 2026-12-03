import type { ReactNode } from 'react';
import styles from './Tag.module.css';

/**
 * A label in a pill: mono, with a hairline border. `attention` is a Seal
 * outline with Seal text, for a status that waits on the user. `on` is an Ink
 * fill, for a chosen filter.
 */
export function Tag({
  children,
  tone,
  on = false,
}: {
  children: ReactNode;
  tone?: 'attention';
  on?: boolean;
}) {
  return (
    <span className={styles.tag} data-tone={tone} data-on={on || undefined}>
      {children}
    </span>
  );
}
