import type { ReactNode } from 'react';
import styles from './Dock.module.css';

/**
 * The bar at the foot of a panel: a note on the left, the actions on the
 * right, a hairline above. The note comes first in the DOM, so the tab order
 * is the reading order.
 */
export function Dock({ note, children }: { note?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.dock}>
      {note !== undefined && <div className={styles.note}>{note}</div>}
      <div className={styles.actions}>{children}</div>
    </div>
  );
}
