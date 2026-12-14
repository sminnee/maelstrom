import { describe, expect, it } from 'vitest';
import {
  makeAgent,
  makeAttention,
  makeMergeRequest,
  makeTask,
  makeWorktree,
  onDesk,
  worldWith,
} from '../fake/fixtures';
import type { AttentionKind } from '../protocol/attention';
import type { Worktree } from '../protocol/entities';
import { noFilters } from '../selectors/filters';
import { deriveGraph, type GraphNode } from '../selectors/graph';
import { nodeOf } from './graphNode.fixture';
import { nodeLook } from './nodeLook';
import { nodeToolFacts, stageTools, type ToolFacts, type ToolId } from './stageTools';

/** A node that holds each thing a tool needs, with a PR whose checks run. */
const all: ToolFacts = {
  hasPr: true,
  hasWorktree: true,
  hasAgent: true,
  liveAgent: true,
  prReady: false,
  canMerge: false,
  autoMergeAllowed: true,
  hasDocuments: true,
  canCmux: true,
};
const open = { status: 'in-progress' as const };
const built = { status: 'built' as const, prs: [{ number: 9, url: '' }] };
const asks = nodeOf(open, { state: 'awaiting-question' }, { asks: true });
const free = (exitCode: number | null = null): GraphNode => {
  const agent = { state: exitCode === null ? 'processing' : 'exited', exitCode } as const;
  return {
    ...nodeOf(open, agent),
    kind: 'freeAgent',
    task: undefined,
    agent: makeAgent({ taskId: '', ...agent }),
  };
};
/** A node that has one attention item of each of `kinds`. */
const waitsFor = (...kinds: AttentionKind[]): GraphNode => ({
  ...asks,
  attention: kinds.map((kind) => makeAttention({ agentId: 'A', taskId: 'T', kind })),
});
const tools = (node: GraphNode, facts: Partial<ToolFacts> = {}, omit: ToolId[] = []) =>
  stageTools(node, nodeLook(node), { ...all, ...facts }, omit);
const group = (node: GraphNode, heading: string, facts: Partial<ToolFacts> = {}) =>
  tools(node, facts).menu.find((g) => g.heading === heading)?.tools;

describe('stageTools', () => {
  it.each([
    ['queued', nodeOf({ status: 'todo', actionable: false }), {}, 'edit', ['dismiss'], false],
    ['next', nodeOf({ status: 'todo', actionable: true }), {}, 'start', ['edit', 'dismiss'], true],
    [
      'works',
      nodeOf(open, { state: 'processing' }),
      {},
      'open-session',
      ['changes', 'dev-env'],
      false,
    ],
    [
      'works',
      nodeOf(open, { state: 'idle', lastMessage: '' }),
      {},
      'open-session',
      ['changes', 'dev-env'],
      false,
    ],
    [
      'unanswered',
      nodeOf(open, { state: 'idle', lastMessage: 'Done?' }),
      {},
      'reply',
      ['open-session', 'documents'],
      true,
    ],
    [
      'stopped',
      nodeOf({ status: 'todo' }, { state: 'exited', exitCode: 0 }),
      { liveAgent: false },
      'resume',
      ['open-session', 'documents'],
      false,
    ],
    // An agent that exited with an error did not stop on the user's word.
    [
      'stopped',
      nodeOf({ status: 'todo' }, { state: 'exited', exitCode: 1 }),
      { liveAgent: false },
      'resume',
      ['open-session', 'documents'],
      true,
    ],
    [
      'built-clean-up',
      nodeOf(built, undefined, { worktree: { prNumber: 9, prState: 'conflict' } }),
      { liveAgent: false },
      'open-session',
      ['changes', 'pr'],
      true,
    ],
    [
      'built-works',
      nodeOf({ status: 'merged' }, { state: 'processing' }),
      {},
      'open-session',
      ['changes', 'pr'],
      false,
    ],
    ['done', nodeOf({ status: 'merged' }), {}, 'dismiss', ['open-session', 'documents'], true],
    ['free', free(), {}, 'open-session', [], false],
    ['free', free(0), { liveAgent: false }, 'resume', [], false],
    ['free', free(1), { liveAgent: false }, 'resume', [], true],
  ] as const)(
    'gives the %s stage its first tool, the tools beside it, and whether it waits on the user',
    (stage, node, facts, first, beside, waitsOnUser) => {
      expect(tools(node, facts)).toMatchObject({ stage, first, beside, waitsOnUser });
    },
  );

  it.each([
    [['plan_review'], 'attention-plan', 'review-plan', ['open-session', 'dev-env']],
    [['document_review'], 'attention-document', 'review', ['open-session', 'changes']],
    [['question'], 'attention-question', 'answer', ['changes', 'documents']],
    [['permission'], 'attention-question', 'answer', ['changes', 'documents']],
    // An exit, a CI failure and a login ask for no answer: the next item names the stage.
    [['ci_failed', 'plan_review'], 'attention-plan', 'review-plan', ['open-session', 'dev-env']],
    // With no other item, the node keeps the stage of its own state, and still waits.
    [['ci_failed'], 'works', 'open-session', ['changes', 'dev-env']],
    [['agent_exited'], 'works', 'open-session', ['changes', 'dev-env']],
    [['login'], 'works', 'open-session', ['changes', 'dev-env']],
  ] as const)('gives a node that waits on %s the %s stage', (kinds, stage, first, beside) => {
    expect(tools(waitsFor(...kinds))).toMatchObject({ stage, first, beside, waitsOnUser: true });
  });

  it('gives a built node Changes first while its checks run, and Merge when the PR is ready', () => {
    const node = nodeOf(built);
    expect(tools(node)).toMatchObject({
      stage: 'built-checks',
      first: 'changes',
      beside: ['open-session', 'auto-merge'],
      waitsOnUser: false,
    });
    const ready = { prReady: true, canMerge: true, autoMergeAllowed: false };
    expect(tools(node, ready)).toMatchObject({
      stage: 'built',
      first: 'merge',
      beside: ['open-session', 'changes'],
      waitsOnUser: true,
    });
  });

  it('has the next action of a Merge request that did not pass in the Branch group', () => {
    const got = tools(nodeOf(built), { canMerge: true });
    expect(got.stage).toBe('built-checks');
    expect(got.menu.find((g) => g.heading === 'Branch')?.tools).toEqual(['sync', 'merge']);
  });

  it('names the next tool in rank beside the first tool when one does not apply', () => {
    const node = nodeOf(built);
    // No agent: auto-merge moves up, and the row has one tool less.
    expect(tools(node, { hasAgent: false }).beside).toEqual(['auto-merge']);
    // An unanswered agent with no document names the session alone.
    const unanswered = nodeOf(open, { state: 'idle', lastMessage: 'Done?' });
    expect(tools(unanswered, { hasDocuments: false }).beside).toEqual(['open-session']);
  });

  it('puts each tool that applies and that the row does not name in a headed group', () => {
    const node = nodeOf(open, { state: 'processing' });
    expect(tools(node).menu).toEqual([
      { heading: 'Open', tools: ['documents', 'pr', 'cmux'] },
      { heading: 'Env', tools: ['env'] },
      { heading: 'Branch', tools: ['sync', 'auto-merge'] },
      { heading: 'Task', tools: ['edit'] },
      { heading: 'End the work', tools: ['terminate', 'dismiss', 'cancel'] },
    ]);
  });

  it('gives a queued task with no worktree, no agent and no PR Dismiss beside, and Cancel', () => {
    const node = nodeOf({ status: 'todo', actionable: false });
    const none = Object.fromEntries(Object.keys(all).map((k) => [k, false]));
    const got = tools(node, none);
    expect(got.beside).toEqual(['dismiss']);
    expect(got.menu).toEqual([{ heading: 'End the work', tools: ['cancel'] }]);
  });

  it.each([
    // Dismiss is the first tool, and a merged task cannot cancel.
    ['a done node', nodeOf({ status: 'merged' }), { liveAgent: false }, undefined],
    ['a free agent', free(), {}, ['terminate', 'dismiss']],
    [
      'a stopped agent',
      nodeOf(open, { state: 'exited', exitCode: 0 }),
      { liveAgent: false },
      ['dismiss', 'cancel'],
    ],
  ] as const)('gives %s the end of work that applies', (_name, node, facts, end) => {
    expect(group(node, 'End the work', facts)).toEqual(end);
  });

  it('reopens a built or merged task from the Task group, and no other', () => {
    expect(group(nodeOf(built), 'Task')).toEqual(['edit', 'reopen']);
    expect(group(nodeOf({ status: 'merged' }), 'Task')).toEqual(['edit', 'reopen']);
    expect(group(nodeOf(open, { state: 'processing' }), 'Task')).toEqual(['edit']);
  });

  it('puts Fix the status in the Task group of a drifting node', () => {
    // The agent stopped, and the task is still in-progress: the fix marks it done.
    const node = nodeOf(open, { state: 'exited', exitCode: 0 });
    expect(group(node, 'Task', { liveAgent: false })).toEqual(['edit', 'fix-status']);
  });

  it.each([
    ['done', nodeOf({ status: 'merged' }), 'hasAgent', 'open-session'],
    [
      'built-clean-up',
      nodeOf(built, undefined, { worktree: { prNumber: 9, prState: 'conflict' } }),
      'hasPr',
      'pr',
    ],
    ['attention-question', waitsFor('question'), 'hasWorktree', 'changes'],
    ['attention-question', waitsFor('question'), 'liveAgent', 'terminate'],
    ['works', nodeOf(open, { state: 'processing' }), 'canCmux', 'cmux'],
  ] as const)('on a %s node with no %s, leaves out %s', (stage, node, fact, tool) => {
    const got = tools(node, { [fact]: false });
    expect(got.stage).toBe(stage);
    const every: (ToolId | null)[] = [
      got.first,
      ...got.beside,
      ...got.menu.flatMap((g) => g.tools),
    ];
    expect(every).not.toContain(tool);
  });

  it('leaves an omitted first tool out, and keeps two tools beside', () => {
    const got = tools(nodeOf(open, { state: 'processing' }), {}, ['open-session']);
    expect(got).toMatchObject({ first: null, beside: ['changes', 'dev-env'] });
    expect(got.menu.flatMap((g) => g.tools)).not.toContain('open-session');
  });

  it('leaves an omitted tool beside out of the row and the menu', () => {
    const omitted = tools(nodeOf(built), {}, ['auto-merge']);
    expect(omitted.beside).toEqual(['open-session']);
    expect(omitted.menu.flatMap((g) => g.tools)).not.toContain('auto-merge');
  });
});

describe('nodeToolFacts', () => {
  /** The facts of a built task whose worktree holds `worktree`. */
  const factsOf = (worktree: Partial<Worktree>) => {
    const task = makeTask({
      id: 'T',
      branch: 'feat/x',
      status: 'built',
      prs: [{ number: 9, url: '' }],
    });
    const world = worldWith({
      tasks: [task],
      worktrees: [makeWorktree({ branch: 'feat/x', ...worktree })],
      desk: onDesk([task]),
    });
    return nodeToolFacts(world, undefined, deriveGraph(world, { filters: noFilters() }).nodes[0]!);
  };

  it.each([
    ['a ready PR', { prNumber: 9, prState: 'ready' }, true, true],
    ['a ready draft', { prNumber: 9, prState: 'ready', prDraft: true }, false, false],
    ['a PR whose checks run', { prNumber: 9, prState: 'ci-running' }, false, false],
    [
      'a passed Merge request',
      { mergeRequest: makeMergeRequest({ status: 'passed' }) },
      true,
      true,
    ],
    [
      'a failed Merge request',
      { mergeRequest: makeMergeRequest({ status: 'failed' }) },
      false,
      true,
    ],
  ] as const)(
    'gives a worktree with %s its readiness and its merge',
    (_n, wt, prReady, canMerge) => {
      expect(factsOf(wt)).toMatchObject({ prReady, canMerge, hasWorktree: true, hasPr: true });
    },
  );
});
