import { useWorld } from '../api/useWorld';
import { projectLaneColour, projectOrder } from '../selectors/laneColour';
import styles from './LaneHead.module.css';

/** A short bar of a project's lane colour: where a node is, beside its title. */
export function LaneTick({ project }: { project: string }) {
  const { world } = useWorld();
  return (
    <span
      className={styles.tick}
      style={{ background: projectLaneColour(projectOrder(world), project).colour }}
      aria-hidden="true"
    />
  );
}
