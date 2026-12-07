import { useWorld } from '../api/useWorld';
import { laneColour } from './lanes';
import { projectOrder } from './projectOrder';
import styles from './LaneHead.module.css';

/** A short bar of a project's lane colour: where a node is, beside its title. */
export function LaneTick({ project }: { project: string }) {
  const { world } = useWorld();
  const index = projectOrder(world).indexOf(project);
  return (
    <span
      className={styles.tick}
      style={{ background: laneColour(Math.max(index, 0)).colour }}
      aria-hidden="true"
    />
  );
}
