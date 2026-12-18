import type { CSSProperties } from 'react';
import type { GraphNode } from '../selectors/graph';
import { useNewWork } from '../nav/useOverlays';
import type { LinkSide } from './connect';
import { HANDLE_GAP, useHandleDown } from './useLinkDrag';
import styles from './LinkHandles.module.css';

/**
 * The two **Link handle**s of a task node, beside its shape: the left one for a task that
 * follows this one, the right one for a task this one follows. A click opens New work with the
 * link set; a drag is a **Link drag**. A free agent and an opening node have none.
 */
export function LinkHandles({ node, size }: { node: GraphNode; size: number }) {
  const onDown = useHandleDown();
  const newWork = useNewWork();
  const task = node.task;
  if (!onDown || node.kind !== 'task' || !task) return null;
  const title = task.title;
  const handle = (side: LinkSide, label: string) => (
    <button
      type="button"
      className={`bareButton ${styles.handle}`}
      data-link-side={side}
      data-no-pan
      aria-label={`${label} ${title}`}
      onPointerDown={(e) => onDown(e, node.id, side)}
      onClick={(e) => {
        e.stopPropagation();
        newWork.open({
          kind: 'link',
          project: task.project,
          follows: side === 'follower' ? [task.id] : [],
          followedBy: side === 'followed' ? [task.id] : [],
        });
      }}
    >
      +
    </button>
  );
  return (
    <span
      className={styles.handles}
      style={{ '--reach': `${size / 2 + HANDLE_GAP}px` } as CSSProperties}
    >
      {handle('follower', 'New task after')}
      {handle('followed', 'New task before')}
    </span>
  );
}
