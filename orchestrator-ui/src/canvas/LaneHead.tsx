import type { DeskLane } from './lanes';
import styles from './LaneHead.module.css';

/** A block of the lane colour, then the project's name. The name is inside the block on Lamp and Spray only. */
export function LaneHead({ lane }: { lane: Pick<DeskLane, 'label' | 'colour' | 'labelOnColour'> }) {
  return lane.labelOnColour ? (
    <span className={`${styles.laneBlock} ${styles.named}`} style={{ background: lane.colour }}>
      {lane.label}
    </span>
  ) : (
    <>
      <span className={styles.laneBlock} style={{ background: lane.colour }} aria-hidden="true" />
      <span className={styles.laneName}>{lane.label}</span>
    </>
  );
}
