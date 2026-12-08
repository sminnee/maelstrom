import type { LaneColour } from '../../selectors/laneColour';
import styles from './meta.module.css';

/** A project: the tick of its lane colour, dashed past the fifth project, then its name. */
export function ProjectRef({
  name,
  lane,
  className,
}: {
  name: string;
  lane: Pick<LaneColour, 'colour' | 'dashed'>;
  className?: string;
}) {
  return (
    <span className={[styles.project, className].filter(Boolean).join(' ')}>
      <span
        className={styles.tick}
        style={{ background: lane.colour }}
        data-dashed={lane.dashed || undefined}
        aria-hidden="true"
      />
      <span className="truncate">{name}</span>
    </span>
  );
}
