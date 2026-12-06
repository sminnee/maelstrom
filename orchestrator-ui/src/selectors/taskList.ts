import { deskIdForTask } from '../protocol/deskId';
import type { TaskRow } from '../api/types';
import type { Agent, TaskStatus, Worktree } from '../protocol/entities';
import { nodeLook, type NodeLook } from '../canvas/nodeLook';
import { cardPr, worktreePr, type PrReading } from './cardPr';
import type { WorldView } from './world';
import type { Filters } from './filters';
import { branchKey, matchesText } from './filters';
import { agentsByTask, deriveGraph, openWorktreesByBranch, taskWorktree } from './graph';
import { noFilters } from './filters';

/**
 * Open, the statuses the task list opens on: todo, in progress and built. See
 * **Task list** in `docs/specs/tasks/CONTEXT.md`; it is not the **Holder**'s open task.
 */
export const OPEN_STATUSES: readonly TaskStatus[] = ['todo', 'in-progress', 'built'];

/** The filters that apply only to Tasks. */
export interface ListFilters {
  /** Empty means every status. */
  statuses: TaskStatus[];
}

export function noListFilters(): ListFilters {
  return { statuses: [...OPEN_STATUSES] };
}

/** One row of the task list. */
export interface ListRow {
  task: TaskRow;
  onDesk: boolean;
  agent?: Agent;
  /** The node of the task: its desk node's look, or the queued shape off the desk. */
  look: NodeLook;
  /** Where the task's work is: its agent's worktree, else the open one on its branch. */
  worktree?: Worktree;
  /** The task's registered PR, else its worktree's. */
  pr?: PrReading;
}

/** The look of a task off the desk: the queued shape, square once built. */
function offDeskLook(task: TaskRow): NodeLook {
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

/** The rows the task list shows: by project, then oldest first, then id. */
export function listTasks(world: WorldView, filters: Filters, listFilters: ListFilters): ListRow[] {
  // Built once, not per row: the task list exists for the scale that broke
  // the canvas, and a scan per row would be O(tasks x agents) over ~700 tasks.
  const agents = agentsByTask(world);
  const byBranch = openWorktreesByBranch(world);
  // The desk's nodes, unfiltered, so a row draws the node the desk draws.
  const nodes = new Map(deriveGraph(world, { filters: noFilters() }).nodes.map((n) => [n.id, n]));
  return Object.values(world.tasks)
    .filter((t) => !filters.project || t.project === filters.project)
    .filter((t) => !filters.branch || branchKey(t.project, t.branch) === filters.branch)
    .filter((t) => !filters.comm || t.comms.includes(filters.comm))
    .filter((t) => listFilters.statuses.length === 0 || listFilters.statuses.includes(t.status))
    .filter((t) => matchesText([t.id, t.notebookId, t.title], filters))
    .sort(
      (a, b) =>
        a.project.localeCompare(b.project) ||
        a.created.localeCompare(b.created) ||
        a.id.localeCompare(b.id),
    )
    .map((task) => {
      const agent = agents.get(task.id);
      const node = nodes.get(task.id);
      const worktree = node?.worktree ?? taskWorktree(world, task, agent, byBranch);
      return {
        task,
        onDesk: deskIdForTask(task.id) in world.desk,
        agent,
        look: node ? nodeLook(node) : offDeskLook(task),
        worktree,
        pr: cardPr({ task, worktree }) ?? worktreePr(worktree),
      };
    });
}
