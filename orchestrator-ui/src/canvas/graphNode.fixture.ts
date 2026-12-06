import { deriveGraph, type GraphNode } from '../selectors/graph';
import { noFilters } from '../selectors/filters';
import {
  makeAgent,
  makeAttention,
  makeTask,
  makeWorktree,
  onDesk,
  worldWith,
} from '../fake/fixtures';
import type { Agent, Task, Worktree } from '../protocol/entities';

/** The one node of a world with one task, its agent and its worktree. */
export function nodeOf(
  task: Partial<Task>,
  agent?: Partial<Agent>,
  { asks = false, worktree }: { asks?: boolean; worktree?: Partial<Worktree> } = {},
): GraphNode {
  const t = makeTask({ id: 'T', branch: 'feat/x', ...task });
  const a = agent ? [makeAgent({ id: 'A', taskId: 'T', ...agent })] : [];
  const w = [makeWorktree({ branch: 'feat/x', ...worktree })];
  const attention = asks ? [makeAttention({ agentId: 'A', taskId: 'T' })] : [];
  const world = worldWith({ tasks: [t], agents: a, worktrees: w, attention, desk: onDesk([t]) });
  return deriveGraph(world, { filters: noFilters() }).nodes[0]!;
}
