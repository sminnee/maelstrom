import type { ReactNode } from 'react';
import styles from './Dock.module.css';

/**
 * The bar at the foot of a panel: a note on the left, the actions on the
 * right, a hairline above. The note comes first in the DOM, so the tab order
 * is the reading order.
 */
export function Dock({
  note,
  label,
  className,
  children,
}: {
  note?: ReactNode;
  /** Makes the dock a named region. */
  label?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={className ? `${styles.dock} ${className}` : styles.dock}
      role={label ? 'region' : undefined}
      aria-label={label}
    >
      {note !== undefined && <div className={styles.note}>{note}</div>}
      {children !== undefined && <div className={styles.actions}>{children}</div>}
    </div>
  );
}
