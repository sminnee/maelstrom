import type { ClientBody } from '../api/client';
import type { AttentionKind } from '../protocol/attention';
import type { Worktree } from '../protocol/entities';
import { cardPr } from '../selectors/cardPr';
import { nodeDocuments } from '../selectors/documents';
import { isLive, nodeWorktree, type GraphNode } from '../selectors/graph';
import type { WorldView } from '../selectors/world';
import { autoMergeApplies, canCmux, mergeApplies } from '../worktrees/useWorktreeMenuParts';
import type { NodeLook } from './nodeLook';

/**
 * Each **Stage tool**. `reply` is the reply field of an unanswered agent. `env` is the env
 * actions of the worktree, and `sync` is Sync with its two options: a view draws each as more
 * than one menu item.
 */
export type ToolId =
  | 'edit'
  | 'start'
  | 'open-session'
  | 'changes'
  | 'dev-env'
  | 'review-plan'
  | 'review'
  | 'answer'
  | 'reply'
  | 'resume'
  | 'documents'
  | 'auto-merge'
  | 'merge'
  | 'pr'
  | 'cmux'
  | 'env'
  | 'sync'
  | 'reopen'
  | 'fix-status'
  | 'terminate'
  | 'dismiss'
  | 'cancel';

/** The stage of a node, as the tools table of `desk.html` names the rows. */
export type Stage =
  | 'queued'
  | 'next'
  | 'works'
  | 'attention-plan'
  | 'attention-document'
  | 'attention-question'
  | 'unanswered'
  | 'stopped'
  | 'built-checks'
  | 'built'
  | 'built-clean-up'
  | 'built-works'
  | 'done'
  | 'free';

export type MenuHeading = 'Open' | 'Env' | 'Branch' | 'Task' | 'End the work';

/** One headed group of the menu. */
export interface ToolGroup {
  heading: MenuHeading;
  tools: ToolId[];
}

/** The tools of a stage: one first tool, at most two tools beside it, and the menu. */
export interface StageTools {
  stage: Stage;
  first: ToolId | null;
  beside: ToolId[];
  menu: ToolGroup[];
  /** The next move is the user's, so the collapsed node shows the first tool. */
  waitsOnUser: boolean;
}

/** How many tools a row names beside the first tool. */
const BESIDE = 2;

/**
 * The stage tool table. `beside` is a ranked list: a row names the first two that apply to the
 * node, and each other one is in the menu.
 */
const TABLE: Record<Stage, { first: ToolId; beside: ToolId[] }> = {
  // "Start now" on a task that is not actionable waits for a command: task zcxi.6.
  queued: { first: 'edit', beside: ['dismiss'] },
  next: { first: 'start', beside: ['edit', 'dismiss'] },
  works: { first: 'open-session', beside: ['changes', 'dev-env'] },
  'attention-plan': { first: 'review-plan', beside: ['open-session', 'dev-env'] },
  'attention-document': { first: 'review', beside: ['open-session', 'changes'] },
  'attention-question': { first: 'answer', beside: ['changes', 'documents'] },
  unanswered: { first: 'reply', beside: ['open-session', 'documents'] },
  stopped: { first: 'resume', beside: ['open-session', 'documents'] },
  'built-checks': { first: 'changes', beside: ['open-session', 'auto-merge'] },
  built: { first: 'merge', beside: ['open-session', 'changes'] },
  'built-clean-up': { first: 'open-session', beside: ['changes', 'pr'] },
  'built-works': { first: 'open-session', beside: ['changes', 'pr'] },
  done: { first: 'dismiss', beside: ['open-session', 'documents'] },
  free: { first: 'open-session', beside: [] },
};

/** The menu: each tool of a node, in headed groups. A tool that the row names is left out. */
const MENU: ToolGroup[] = [
  { heading: 'Open', tools: ['open-session', 'changes', 'documents', 'dev-env', 'pr', 'cmux'] },
  { heading: 'Env', tools: ['env'] },
  { heading: 'Branch', tools: ['sync', 'auto-merge', 'merge'] },
  { heading: 'Task', tools: ['edit', 'reopen', 'fix-status'] },
  { heading: 'End the work', tools: ['terminate', 'dismiss', 'cancel'] },
];

/** What a node holds that a tool needs. A tool with nothing to act on is left out. */
export interface ToolFacts {
  /** The task has a **Registered PR**. */
  hasPr: boolean;
  /** The node's worktree is open. */
  hasWorktree: boolean;
  /** The node has an agent, live or not, whose session can open. */
  hasAgent: boolean;
  /** The node's agent is live, so it can terminate. */
  liveAgent: boolean;
  /** The PR is ready to merge, or the local **Merge request** passed. */
  prReady: boolean;
  /** The worktree has a merge action: the merge, or the next action of a **Merge request**. */
  canMerge: boolean;
  /** Auto-merge can change now: the PR allows it, and GitHub has not yet said ready. */
  autoMergeAllowed: boolean;
  /** The node has a document to open. */
  hasDocuments: boolean;
  /** This client can open the worktree in cmux. */
  canCmux: boolean;
}

/**
 * The facts of a node, from the world and the client alone. A collapsed node reads them with no
 * hook, so it and its Expanded node agree on the stage and on `waitsOnUser`.
 */
export function nodeToolFacts(
  world: WorldView,
  client: ClientBody | undefined,
  node: GraphNode,
): ToolFacts {
  const where = nodeWorktree(world, node);
  const open: Worktree | undefined = where && !where.isClosed ? where : undefined;
  const pr = cardPr(node, where);
  return {
    hasPr: !!pr,
    hasWorktree: !!open,
    hasAgent: !!node.agent,
    liveAgent: isLive(node.agent),
    prReady: open?.mergeRequest
      ? open.mergeRequest.status === 'passed'
      : pr?.state === 'ready' && !pr.draft,
    canMerge: mergeApplies(open),
    autoMergeAllowed: autoMergeApplies(open),
    hasDocuments: nodeDocuments(world, node.task?.id ?? null, node.agent?.id ?? null).length > 0,
    canCmux: !!open && canCmux(client),
  };
}

/** The attention kinds that ask the user for no answer: they name no stage. */
const NO_ANSWER: ReadonlySet<AttentionKind> = new Set([
  'agent_exited',
  'ci_failed',
  'login',
  'secret_unlock',
]);

/** The stage of a node, from its look, its kind and its PR. */
export function stageOf(node: GraphNode, look: NodeLook, facts: Pick<ToolFacts, 'prReady'>): Stage {
  if (look.waits === 'attention') {
    // The first item that asks for an answer names the stage. An exit, a CI failure and a
    // login ask for none: a node with those items alone keeps the stage of its own state.
    const kinds = node.attention.map((a) => a.kind);
    const kind = kinds.find((k) => !NO_ANSWER.has(k));
    if (kind === 'plan_review') return 'attention-plan';
    if (kind === 'document_review') return 'attention-document';
    if (kind || kinds.length === 0) return 'attention-question';
  }
  if (look.waits === 'unanswered') return 'unanswered';
  if (node.kind === 'freeAgent') return 'free';
  if (look.mark === 'done') return 'done';
  if (look.built) {
    if (look.mark === 'working') return 'built-works';
    if (look.cleanUp) return 'built-clean-up';
    return facts.prReady ? 'built' : 'built-checks';
  }
  if (look.mark === 'working') return 'works';
  if (look.mark === 'stopped') return 'stopped';
  return look.zone === 'todo' ? 'next' : 'queued';
}

const needs: Partial<Record<ToolId, keyof ToolFacts>> = {
  pr: 'hasPr',
  changes: 'hasWorktree',
  'dev-env': 'hasWorktree',
  env: 'hasWorktree',
  sync: 'hasWorktree',
  cmux: 'canCmux',
  'open-session': 'hasAgent',
  documents: 'hasDocuments',
  'auto-merge': 'autoMergeAllowed',
  merge: 'canMerge',
  terminate: 'liveAgent',
};

/** Whether the next move on a node is the user's. */
function waitsOnUser(stage: Stage, node: GraphNode, look: NodeLook, facts: ToolFacts): boolean {
  if (look.waits) return true;
  switch (stage) {
    case 'queued':
    case 'works':
    case 'built-checks':
    case 'built-works':
      return false;
    // A terminated agent is the user's own act. An agent that exited by itself needs a look.
    case 'stopped':
    case 'free':
      return node.progress.state === 'exited';
    // A live agent resolves the clean-up.
    case 'built-clean-up':
      return !facts.liveAgent;
    default:
      return true;
  }
}

/**
 * The tools of a node's stage. A first tool that does not apply leaves no first tool. A tool in
 * `omit` is in no part of the result: the tools beside do not move up into the first place.
 */
export function stageTools(
  node: GraphNode,
  look: NodeLook,
  facts: ToolFacts,
  omit: readonly ToolId[] = [],
): StageTools {
  const stage = stageOf(node, look, facts);
  const row = TABLE[stage];
  const status = node.task?.status;
  const applies = (tool: ToolId): boolean => {
    if (omit.includes(tool)) return false;
    const fact = needs[tool];
    if (fact !== undefined && !facts[fact]) return false;
    if (tool === 'edit') return !!node.task;
    if (tool === 'cancel')
      return status === 'todo' || status === 'in-progress' || status === 'built';
    if (tool === 'reopen') return status === 'built' || status === 'merged';
    if (tool === 'fix-status') return !!node.progress.fixStatus;
    return true;
  };
  // A free agent that is not live has nothing to open but its resume.
  const firstId = stage === 'free' && !facts.liveAgent ? 'resume' : row.first;
  const first = applies(firstId) ? firstId : null;
  const beside = row.beside.filter(applies).slice(0, BESIDE);
  const named = new Set<ToolId>(first ? [first, ...beside] : beside);
  return {
    stage,
    first,
    beside,
    menu: MENU.map(({ heading, tools }) => ({
      heading,
      tools: tools.filter((tool) => applies(tool) && !named.has(tool)),
    })).filter((group) => group.tools.length > 0),
    waitsOnUser: waitsOnUser(stage, node, look, facts),
  };
}
