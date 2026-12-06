import type { GraphNode } from '../selectors/graph';
import type { NodeLook } from './nodeLook';

/** Each tool an expanded node can show. `reply` is the reply field of an unanswered agent. */
export type ToolId =
  | 'edit'
  | 'start'
  | 'cancel'
  | 'open-session'
  | 'stop'
  | 'changes'
  | 'edit-task'
  | 'dev-env'
  | 'reply'
  | 'review'
  | 'stop-agent'
  | 'resume'
  | 'cancel-task'
  | 'merge'
  | 'pr'
  | 'reopen'
  | 'close-worktree'
  | 'fix-status'
  | 'dismiss';

/** The stage of a node, as the tools table of `desk.html` names the rows. */
export type Stage =
  | 'queued'
  | 'next'
  | 'works'
  | 'unanswered'
  | 'attention'
  | 'stopped'
  | 'built'
  | 'built-clean-up'
  | 'built-works'
  | 'done'
  | 'free';

/** The tools of a stage: one first tool, the tools beside it, and the menu. */
export interface StageTools {
  stage: Stage;
  first: ToolId | null;
  beside: ToolId[];
  menu: ToolId[];
}

/** The stage tool table. Dismiss is added as the last item of each menu. */
const TABLE: Record<Stage, Omit<StageTools, 'stage'>> = {
  // "Start now" on a task that is not actionable waits for a command: task zcxi.6.
  queued: { first: 'edit', beside: [], menu: ['cancel'] },
  next: { first: 'start', beside: ['edit'], menu: ['cancel'] },
  works: { first: 'open-session', beside: ['stop', 'changes'], menu: ['edit-task', 'dev-env'] },
  unanswered: { first: 'reply', beside: ['open-session', 'stop'], menu: ['changes', 'edit-task'] },
  attention: { first: 'review', beside: ['open-session'], menu: ['stop-agent'] },
  stopped: {
    first: 'resume',
    beside: ['open-session', 'changes'],
    menu: ['edit-task', 'cancel-task'],
  },
  built: { first: 'merge', beside: ['changes', 'pr'], menu: ['dev-env', 'reopen'] },
  'built-clean-up': { first: 'pr', beside: ['changes'], menu: ['dev-env', 'reopen'] },
  'built-works': { first: 'open-session', beside: ['stop', 'pr'], menu: ['edit-task', 'dev-env'] },
  done: { first: 'close-worktree', beside: ['pr'], menu: [] },
  free: { first: 'open-session', beside: ['stop'], menu: [] },
};

/** The stage of a node, from its look and its kind. */
export function stageOf(node: GraphNode, look: NodeLook): Stage {
  if (look.waits === 'attention') return 'attention';
  if (look.waits === 'unanswered') return 'unanswered';
  if (node.kind === 'freeAgent') return 'free';
  if (look.mark === 'done') return 'done';
  if (look.built) {
    if (look.mark === 'working') return 'built-works';
    return look.cleanUp ? 'built-clean-up' : 'built';
  }
  if (look.mark === 'working') return 'works';
  if (look.mark === 'stopped') return 'stopped';
  return look.zone === 'todo' ? 'next' : 'queued';
}

/** What a node holds that a tool needs. A tool with nothing to act on is left out. */
export interface ToolFacts {
  /** The task has a **Registered PR**. */
  hasPr: boolean;
  /** The node's worktree is open. */
  hasWorktree: boolean;
  /** The node has an agent, live or not, whose session can open. */
  hasAgent: boolean;
  /** The node's agent is live, so it can stop. */
  liveAgent: boolean;
}

const needs: Partial<Record<ToolId, keyof ToolFacts>> = {
  pr: 'hasPr',
  changes: 'hasWorktree',
  'dev-env': 'hasWorktree',
  'close-worktree': 'hasWorktree',
  stop: 'liveAgent',
  'stop-agent': 'liveAgent',
  'open-session': 'hasAgent',
};

/**
 * The tools of a node's stage. A drifting node also has "Fix the status" in
 * its menu, and Dismiss is the last item of each menu. A tool whose fact the
 * node lacks is left out; a first tool that is left out leaves no first tool.
 */
export function stageTools(node: GraphNode, look: NodeLook, facts: ToolFacts): StageTools {
  const stage = stageOf(node, look);
  const row = TABLE[stage];
  const has = (tool: ToolId) => {
    const fact = needs[tool];
    return fact === undefined || facts[fact];
  };
  const menu = [...row.menu];
  if (node.progress.fixStatus) menu.push('fix-status');
  menu.push('dismiss');
  return {
    stage,
    first: row.first && has(row.first) ? row.first : null,
    beside: row.beside.filter(has),
    menu: menu.filter(has),
  };
}
