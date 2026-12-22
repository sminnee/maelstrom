import { useGo, useLoc } from '../nav/useNav';
import { ProjectMenu } from '../projects/ProjectMenu';
import { onlyProject } from '../selectors/filters';
import type { DeskLane } from './lanes';
import styles from './LaneHead.module.css';

type LaneHeadLane = Pick<DeskLane, 'id' | 'label' | 'colour' | 'ink'>;

/**
 * The project's name inside a block of its lane colour, in the lane's ink. A project's lane head
 * toggles the Project filter, and the **Project menu** is beside it. A free agent's lane, id '',
 * has no project: it is not a button and has no menu.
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
  return (
    <>
      <LaneHeadButton lane={lane} look={look} />
      <ProjectMenu project={lane.id} />
    </>
  );
}

function LaneHeadButton({ lane, look }: { lane: LaneHeadLane; look: React.CSSProperties }) {
  const { filters } = useLoc();
  const go = useGo();
  const pressed = onlyProject(filters) === lane.id;
  return (
    <button
      type="button"
      className={`${styles.laneBlock} ${styles.toggle}`}
      style={look}
      aria-pressed={pressed}
      title={pressed ? 'Show every project' : `Show ${lane.label} only`}
      // The canvas plane leaves a click on a button alone, so the selection stays.
      onClick={() => {
        // A click resets the view to one project, or to every project: it clears the Branch filter.
        go({ filters: { projects: pressed ? [] : [lane.id], branch: null } });
      }}
    >
      {lane.label}
    </button>
  );
}
