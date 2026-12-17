import type { DeskLane } from './lanes';
import styles from './LaneHead.module.css';

/** The project's name inside a block of its lane colour, in the lane's ink. */
export function LaneHead({ lane }: { lane: Pick<DeskLane, 'label' | 'colour' | 'ink'> }) {
  return (
    <span className={styles.laneBlock} style={{ background: lane.colour, color: lane.ink }}>
      {lane.label}
    </span>
  );
}
