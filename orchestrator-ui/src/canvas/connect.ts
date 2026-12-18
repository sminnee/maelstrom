import type { TaskRow } from '../api/types';
import type { TaskId } from '../protocol/ids';
import type { GraphNode } from '../selectors/graph';
import { followsAfterConnect, followsClosesCycle } from '../selectors/follows';

/** The **Link handle** a **Link drag** starts from: `follower` is the left one. */
export type LinkSide = 'follower' | 'followed';

/** The one task a link writes, and its whole new `follows` list. */
export interface LinkWrite {
  taskId: TaskId;
  follows: TaskId[];
}

/**
 * What a **Link drag** from `from`, by its `side` handle, onto `to` writes. Null when it writes
 * nothing: the same node, a node with no task (a free agent or an opening node), a link that
 * exists, or a link that closes a cycle. Two tasks of two projects may link.
 *
 * Each list is the full `follows` of a task row, never the drawn links.
 */
export function linkWrite(
  side: LinkSide,
  from: GraphNode,
  to: GraphNode,
  tasks: Record<TaskId, TaskRow>,
): LinkWrite | null {
  if (from.id === to.id || from.kind !== 'task' || to.kind !== 'task') return null;
  if (!from.task || !to.task) return null;
  const [follower, followed] = side === 'follower' ? [to.task, from.task] : [from.task, to.task];
  if (follower.follows.includes(followed.id)) return null;
  if (followsClosesCycle(tasks, follower.id, followed.id)) return null;
  return { taskId: follower.id, follows: followsAfterConnect(follower.follows, followed.id) };
}
