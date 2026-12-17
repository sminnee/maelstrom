import { useGo, useLoc } from '../nav/useNav';
import type { DeskLane } from './lanes';
import styles from './LaneHead.module.css';

type LaneHeadLane = Pick<DeskLane, 'id' | 'label' | 'colour' | 'ink'>;

/**
 * The project's name inside a block of its lane colour, in the lane's ink. A project's lane head
 * toggles the Project filter. A free agent's lane, id '', has no project and is not a button.
 */
export function LaneHead({ lane }: { lane: LaneHeadLane }) {
  const look = { background: lane.colour, color: lane.ink };
  if (!lane.id) {
    return (
      <span className={styles.laneBlock} style={look}>
        {lane.label}
      </span>
    );
  }
  return <LaneHeadButton lane={lane} look={look} />;
}

function LaneHeadButton({ lane, look }: { lane: LaneHeadLane; look: React.CSSProperties }) {
  const { filters } = useLoc();
  const go = useGo();
  const pressed = filters.project === lane.id;
  return (
    <button
      type="button"
      className={`${styles.laneBlock} ${styles.toggle}`}
      style={look}
      aria-pressed={pressed}
      title={pressed ? 'Show every project' : `Show ${lane.label} only`}
      // The canvas plane leaves a click on a button alone, so the selection stays.
      onClick={() => {
        // A branch names one project's work, so it cannot hold under another project.
        go({ filters: { project: pressed ? null : lane.id, branch: null } });
      }}
    >
      {lane.label}
    </button>
  );
}
