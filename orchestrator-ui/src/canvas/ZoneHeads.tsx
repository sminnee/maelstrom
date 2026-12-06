import { zoneLabel } from '../selectors/deck';
import type { ZoneColumn } from './lanes';
import styles from './ZoneHeads.module.css';

/**
 * The heads of the five zones, each with its count of nodes. The row stays at
 * the top of the desk while the graph pans down, and a head stays in view
 * while a part of its zone is in view.
 */
export function ZoneHeads({ zones }: { zones: ZoneColumn[] }) {
  return (
    <div className={styles.heads}>
      {zones.map((z) => (
        <span key={z.zone} className={styles.col} style={{ width: z.width }} data-zone={z.zone}>
          <span className={styles.head} data-testid="zone-label">
            {zoneLabel(z.zone)}
            <b data-testid="zone-count">{z.count}</b>
          </span>
        </span>
      ))}
    </div>
  );
}
