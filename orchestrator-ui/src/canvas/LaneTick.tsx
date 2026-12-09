import { useWorld } from '../api/useWorld';
import { projectLaneColour, projectOrder } from '../selectors/laneColour';
import styles from './LaneHead.module.css';

/** A short bar of a lane colour: where a node is, beside its title, or a lane's head on the list. */
export function LaneTick({ colour }: { colour: string }) {
  return <span className={styles.tick} style={{ background: colour }} aria-hidden="true" />;
}

/** The {@link LaneTick} of a project, in its lane colour. */
export function ProjectLaneTick({ project }: { project: string }) {
  const { world } = useWorld();
  return <LaneTick colour={projectLaneColour(projectOrder(world), project).colour} />;
}
