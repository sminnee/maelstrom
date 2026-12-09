import type { Zone } from '../protocol/progress';
import type { GraphNode } from '../selectors/graph';
import { nodeZone } from '../selectors/graph';
import { cardPr, type PrReading } from '../selectors/cardPr';
import type { TaskRow } from '../api/types';
import type { NodeState as IconState, NodeWaits } from '../ui/NodeIcon';

/**
 * How much a node says on the desk. A node that works or waits on the user is a
 * `card` with its note. A built node is a small Ink title. Each other node is a small Slate title.
 */
export type Prominence = 'card' | 'ink' | 'slate';

/** The look of a node: the `NodeIcon` it draws, its zone and its prominence. */
export interface NodeLook {
  zone: Zone;
  /** The inner mark: none when queued, a dot when an agent works, a bar when it stopped. */
  mark: IconState;
  /** A square outline in the built zone, a circle before it. */
  built: boolean;
  /** The ring: the node waits on the user. */
  waits: NodeWaits | undefined;
  prominence: Prominence;
  /** The clean-up a task needs, such as "Conflict", or undefined with none. */
  cleanUp: string | undefined;
}

/** The size of the node shape, by prominence: the card is the larger one. */
export const nodeSize = (look: NodeLook): number => (look.prominence === 'card' ? 20 : 14);

/** The clean-up words of each PR state that needs one. */
const PR_CLEAN_UP: Partial<Record<string, string>> = {
  conflict: 'Conflict',
  'ci-failed': 'CI failed',
};

/**
 * The look of a node, from its `NodeState` and its zone. The node table of
 * `docs/design/brand-guide.md` gives each shape.
 */
export function nodeLook(node: GraphNode): NodeLook {
  const zone = nodeZone(node);
  const built = zone === 'built';
  const state = node.operation ? 'working' : node.progress.state;
  const pr = built ? cardPr(node) : undefined;
  let mark: IconState;
  let waits: NodeWaits | undefined;
  switch (state) {
    case 'working':
    case 'idle':
    case 'finalising':
      mark = 'working';
      break;
    case 'needs-attention':
      mark = 'working';
      waits = 'attention';
      break;
    case 'unanswered':
      mark = 'working';
      waits = 'unanswered';
      break;
    case 'stopped':
    case 'exited':
      mark = 'stopped';
      break;
    case 'done':
    case 'cancelled':
      mark = 'done';
      break;
    case 'ready':
    case 'queued':
      mark = 'queued';
      break;
    case 'awaiting-merge':
      mark = 'queued';
      if (pr?.state === 'ready' && !pr.draft) waits = 'merge';
      break;
  }
  const prominence: Prominence =
    mark === 'working' || waits ? 'card' : built && mark !== 'done' ? 'ink' : 'slate';
  return { zone, mark, built, waits, prominence, cleanUp: cleanUpOf(node, pr) };
}

/** An exited agent needs a look. A built task's PR needs clean-up when it conflicts or fails CI. */
function cleanUpOf(node: GraphNode, pr: PrReading | undefined): string | undefined {
  if (node.progress.state === 'exited') return 'Exited';
  return pr ? PR_CLEAN_UP[pr.state] : undefined;
}

/** The look of a task off the desk: the queued shape, square once built. */
export function offDeskLook(task: Pick<TaskRow, 'status'>): NodeLook {
  const built = task.status === 'built';
  return {
    zone: built ? 'built' : 'queued',
    mark: 'queued',
    built,
    waits: undefined,
    prominence: built ? 'ink' : 'slate',
    cleanUp: undefined,
  };
}

/** The note of a node: the agent's own note, else what it last said. */
export function nodeNote(node: GraphNode): string {
  return node.agent?.lastNote || node.agent?.lastMessage || '';
}
