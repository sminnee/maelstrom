import { replaceEqualDeep } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { timed } from '../perf/marks';
import type { Worktree } from '../protocol/entities';
import { deriveGraph } from '../selectors/graph';
import { projectOrder } from '../selectors/laneColour';
import type { Filters } from '../selectors/filters';
import type { WorldView } from '../selectors/world';
import { packLanes, type Packed, type Stop } from './lanes';
import { waitingTool } from './useWaitingTool';

export interface DeskLayout {
  packed: Packed;
  /** Each drawn node's stop, by node id. */
  byId: ReadonlyMap<string, Stop>;
  /** Where each worktree's card opens, in plane px. */
  worktreeAt: ReadonlyMap<string, { worktree: Worktree; at: { x: number; y: number } }>;
}

/**
 * The desk graph of a world and its filters, as `packLanes` places it.
 *
 * A world change keeps the object of each stop, box and lane whose content did
 * not change, and the whole layout when nothing changed. A memoised node then
 * skips the render of a change that is not its own.
 */
export function useDeskLayout(world: WorldView, filters: Filters): DeskLayout {
  const [laid, setLaid] = useState(() => ({ world, filters, packed: layout(world, filters) }));
  let packed = laid.packed;
  // A new world lays the desk out again, and keeps each part of the last layout that is equal.
  if (laid.world !== world || laid.filters !== filters) {
    packed = replaceEqualDeep(laid.packed, layout(world, filters));
    setLaid({ world, filters, packed });
  }
  return useMemo(() => {
    const byId = new Map(packed.stops.map((stop) => [stop.node.id, stop]));
    // Where each worktree's card opens: below its first box, or below its "Can close" row.
    const worktreeAt = new Map<string, { worktree: Worktree; at: { x: number; y: number } }>();
    for (const box of packed.boxes) {
      if (worktreeAt.has(box.worktree.id)) continue;
      worktreeAt.set(box.worktree.id, {
        worktree: box.worktree,
        at: { x: box.x, y: box.y + box.height + 8 },
      });
    }
    for (const lane of packed.lanes) {
      if (lane.closeRowY === null) continue;
      for (const { worktree } of lane.closable) {
        worktreeAt.set(worktree.id, { worktree, at: { x: 56, y: lane.closeRowY + 28 } });
      }
    }
    // A free agent draws outside the boxes, so a worktree that holds only a
    // free agent has its card below that node.
    for (const { node, x, y } of packed.stops) {
      const worktree = node.worktree;
      if (!worktree || worktreeAt.has(worktree.id)) continue;
      worktreeAt.set(worktree.id, { worktree, at: { x: x - 16, y: y + 40 } });
    }
    return { packed, byId, worktreeAt };
  }, [packed]);
}

const layout = (world: WorldView, filters: Filters): Packed =>
  timed('desk.layout', () =>
    packLanes(
      deriveGraph(world, { filters }),
      projectOrder(world),
      (node, look) => waitingTool(world, node, look) !== null,
    ),
  );
