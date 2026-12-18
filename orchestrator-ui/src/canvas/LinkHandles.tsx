import type { CSSProperties } from 'react';
import type { GraphNode } from '../selectors/graph';
import { useNewWork } from '../nav/useOverlays';
import type { LinkSide } from './connect';
import { HANDLE_GAP, HANDLE_HALF, useHandleDown } from './useLinkDrag';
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
  const reach = size / 2 + HANDLE_GAP;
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
      <svg className={styles.shape} aria-hidden>
        <path
          d={capPath(side, size, reach)}
          transform={`translate(${side === 'follower' ? reach : -reach} 0)`}
        />
      </svg>
      <span
        className={styles.plus}
        style={{ left: side === 'follower' ? PLUS_SHIFT : -PLUS_SHIFT }}
      >
        +
      </span>
    </button>
  );
  return (
    <span className={styles.handles} style={{ '--reach': `${reach}px` } as CSSProperties}>
      {handle('follower', 'New task after')}
      {handle('followed', 'New task before')}
    </span>
  );
}

/** Space between the shape and the concave end of a handle. */
const HUG_GAP = 3;

/**
 * How far the `+` sits from the handle point, toward the shape, on the middle line between
 * the concave end (`HUG_GAP` from the shape) and the round end (`HANDLE_GAP + HANDLE_HALF`).
 */
const PLUS_SHIFT = (HANDLE_GAP - HUG_GAP - HANDLE_HALF) / 2;

/**
 * The outline of one handle, with the centre of the shape at the origin: a round outer end,
 * flat sides, and a concave inner end that follows the shape `HUG_GAP` from it.
 */
function capPath(side: LinkSide, size: number, reach: number): string {
  const hug = size / 2 + HUG_GAP;
  const inner = Math.sqrt(Math.max(hug * hug - HANDLE_HALF * HANDLE_HALF, 0));
  const d = side === 'follower' ? -1 : 1;
  const outerSweep = side === 'follower' ? 0 : 1;
  const innerSweep = 1 - outerSweep;
  return [
    `M ${d * inner} ${-HANDLE_HALF}`,
    `L ${d * reach} ${-HANDLE_HALF}`,
    `A ${HANDLE_HALF} ${HANDLE_HALF} 0 0 ${outerSweep} ${d * reach} ${HANDLE_HALF}`,
    `L ${d * inner} ${HANDLE_HALF}`,
    `A ${hug} ${hug} 0 0 ${innerSweep} ${d * inner} ${-HANDLE_HALF}`,
    'Z',
  ].join(' ');
}
