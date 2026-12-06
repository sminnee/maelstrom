import { describe, expect, it } from 'vitest';
import { makeAgent } from '../fake/fixtures';
import type { GraphNode } from '../selectors/graph';
import { nodeOf } from './graphNode.fixture';
import { nodeLook } from './nodeLook';
import { stageTools, type ToolFacts } from './stageTools';

const all: ToolFacts = { hasPr: true, hasWorktree: true, hasAgent: true, liveAgent: true };
const open = { status: 'in-progress' as const };
const built = { status: 'built' as const, prs: [{ number: 9, url: '' }] };
const free = (): GraphNode => ({
  ...nodeOf(open, { state: 'processing' }),
  kind: 'freeAgent',
  task: undefined,
  agent: makeAgent({ taskId: '' }),
});

describe('stageTools', () => {
  it.each([
    ['queued', nodeOf({ status: 'todo', actionable: false }), 'edit', [], ['cancel']],
    ['next', nodeOf({ status: 'todo', actionable: true }), 'start', ['edit'], ['cancel']],
    [
      'works',
      nodeOf(open, { state: 'processing' }),
      'open-session',
      ['stop', 'changes'],
      ['edit-task', 'dev-env'],
    ],
    [
      'works',
      nodeOf(open, { state: 'idle', lastMessage: '' }),
      'open-session',
      ['stop', 'changes'],
      ['edit-task', 'dev-env'],
    ],
    [
      'unanswered',
      nodeOf(open, { state: 'idle', lastMessage: 'Done?' }),
      'reply',
      ['open-session', 'stop'],
      ['changes', 'edit-task'],
    ],
    [
      'attention',
      nodeOf(open, { state: 'awaiting-question' }, { asks: true }),
      'review',
      ['open-session'],
      ['stop-agent'],
    ],
    [
      'stopped',
      nodeOf({ status: 'todo' }, { state: 'exited', exitCode: 0 }),
      'resume',
      ['open-session', 'changes'],
      ['edit-task', 'cancel-task'],
    ],
    ['built', nodeOf(built), 'merge', ['changes', 'pr'], ['dev-env', 'reopen']],
    [
      'built-clean-up',
      nodeOf(built, undefined, { worktree: { prNumber: 9, prState: 'conflict' } }),
      'pr',
      ['changes'],
      ['dev-env', 'reopen'],
    ],
    [
      'built-works',
      nodeOf({ status: 'merged' }, { state: 'processing' }),
      'open-session',
      ['stop', 'pr'],
      ['edit-task', 'dev-env'],
    ],
    ['done', nodeOf({ status: 'merged' }), 'close-worktree', ['pr'], []],
    ['free', free(), 'open-session', ['stop'], []],
  ] as const)(
    'gives the %s stage its tools, and Dismiss last',
    (stage, node, first, beside, menu) => {
      expect(stageTools(node, nodeLook(node), all)).toEqual({
        stage,
        first,
        beside,
        menu: [...menu, 'dismiss'],
      });
    },
  );

  it('puts Fix the status in the menu of a drifting node', () => {
    // The agent stopped, and the task is still in-progress: the fix marks it done.
    const node = nodeOf(open, { state: 'exited', exitCode: 0 });
    expect(stageTools(node, nodeLook(node), all).menu).toEqual([
      'edit-task',
      'cancel-task',
      'fix-status',
      'dismiss',
    ]);
  });

  it.each([
    ['done', nodeOf({ status: 'merged' }), 'hasPr', 'pr'],
    ['done', nodeOf({ status: 'merged' }), 'hasWorktree', 'close-worktree'],
    [
      'attention',
      nodeOf(open, { state: 'awaiting-question' }, { asks: true }),
      'hasAgent',
      'open-session',
    ],
    [
      'attention',
      nodeOf(open, { state: 'awaiting-question' }, { asks: true }),
      'liveAgent',
      'stop-agent',
    ],
  ] as const)('on a %s node with no %s, leaves out %s', (stage, node, fact, tool) => {
    const tools = stageTools(node, nodeLook(node), { ...all, [fact]: false });
    expect(tools.stage).toBe(stage);
    expect([tools.first, ...tools.beside, ...tools.menu]).not.toContain(tool);
  });
});
