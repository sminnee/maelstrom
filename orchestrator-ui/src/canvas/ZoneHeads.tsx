import type { CSSProperties } from 'react';
import { zoneLabel } from '../selectors/deck';
import { GEOMETRY, type ZoneColumn } from './lanes';
import styles from './ZoneHeads.module.css';

/**
 * The heads of the five zones, each with its count of nodes. The row stays at
 * the top of the desk while the graph pans down, and a head stays in view
 * while a part of its zone is in view. The row does not scale with the zoom:
 * its text stays at 100 %, and each column is its zone's width × the zoom.
 */
export function ZoneHeads({ zones }: { zones: ZoneColumn[] }) {
  return (
    <div className={styles.heads} style={{ height: GEOMETRY.headHeight }}>
      {zones.map((z) => (
        <span
          key={z.zone}
          className={styles.col}
          style={{ '--zone-width': `${z.width}px` } as CSSProperties}
          data-zone={z.zone}
        >
          <span className={styles.head} data-testid="zone-label">
            {zoneLabel(z.zone)}
            <b data-testid="zone-count">{z.count}</b>
          </span>
        </span>
      ))}
    </div>
  );
}
