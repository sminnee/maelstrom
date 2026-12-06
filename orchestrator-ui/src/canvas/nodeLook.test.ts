import { describe, expect, it } from 'vitest';
import { worldWith } from '../fake/fixtures';
import { noFilters } from '../selectors/filters';
import { deriveGraph, type GraphNode } from '../selectors/graph';
import { nodeOf } from './graphNode.fixture';
import { nodeLook } from './nodeLook';

/** The opening node of a free agent's start: it has an operation and no agent yet. */
function opening(): GraphNode {
  const world = worldWith({
    operations: [
      {
        id: 'op1',
        kind: 'start',
        project: 'p1',
        worktreeId: null,
        taskId: null,
        agentId: null,
        words: 'Starting',
        state: 'running',
        startedAt: '2026-10-12T10:00:00Z',
        endedAt: null,
        seen: false,
        steps: [],
      },
    ],
  });
  return deriveGraph(world, { filters: noFilters() }).nodes[0]!;
}

const open = { status: 'in-progress' as const };
const pr = (prState: 'conflict' | 'ci-failed' | 'ci-running' | 'ready', prDraft = false) => ({
  worktree: { prNumber: 9, prState, prDraft },
});
const built = { status: 'built' as const, prs: [{ number: 9, url: '' }] };

describe('nodeLook', () => {
  it.each([
    // name, node, zone, mark, waits, prominence, built (a square outline)
    [
      'working',
      nodeOf(open, { state: 'processing' }),
      'running',
      'working',
      undefined,
      'card',
      false,
    ],
    [
      'idle',
      nodeOf(open, { state: 'idle', lastMessage: '' }),
      'running',
      'working',
      undefined,
      'card',
      false,
    ],
    [
      'unanswered',
      nodeOf(open, { state: 'idle', lastMessage: 'Done?' }),
      'running',
      'working',
      'unanswered',
      'card',
      false,
    ],
    [
      'attention',
      nodeOf(open, { state: 'awaiting-question' }, { asks: true }),
      'running',
      'working',
      'attention',
      'card',
      false,
    ],
    [
      'stopped',
      nodeOf(open, { state: 'exited', exitCode: 0 }),
      'running',
      'stopped',
      undefined,
      'slate',
      false,
    ],
    [
      'exited',
      nodeOf(open, { state: 'exited', exitCode: 1 }),
      'running',
      'stopped',
      undefined,
      'slate',
      false,
    ],
    ['opening', opening(), 'running', 'working', undefined, 'card', false],
    [
      'finalising',
      nodeOf({ status: 'merged' }, { state: 'processing' }),
      'built',
      'working',
      undefined,
      'card',
      true,
    ],
    ['awaiting merge', nodeOf(built), 'built', 'queued', undefined, 'ink', true],
    [
      'ready-to-merge',
      nodeOf(built, undefined, pr('ready')),
      'built',
      'queued',
      'merge',
      'card',
      true,
    ],
    [
      'CI-running',
      nodeOf(built, undefined, pr('ci-running')),
      'built',
      'queued',
      undefined,
      'ink',
      true,
    ],
    [
      'draft ready-to-merge',
      nodeOf(built, undefined, pr('ready', true)),
      'built',
      'queued',
      undefined,
      'ink',
      true,
    ],
    [
      'ready',
      nodeOf({ status: 'todo', actionable: true }),
      'todo',
      'queued',
      undefined,
      'slate',
      false,
    ],
    [
      'queued',
      nodeOf({ status: 'todo', actionable: false }),
      'queued',
      'queued',
      undefined,
      'slate',
      false,
    ],
    ['done', nodeOf({ status: 'merged' }), 'done', 'done', undefined, 'slate', false],
    ['cancelled', nodeOf({ status: 'cancelled' }), 'done', 'done', undefined, 'slate', false],
  ] as const)('draws a %s node', (_, node, zone, mark, waits, prominence, built) => {
    expect(nodeLook(node)).toMatchObject({ zone, mark, waits, prominence, built });
  });

  it.each([
    ['Exited', nodeOf(open, { state: 'exited', exitCode: 1 })],
    ['Conflict', nodeOf(built, undefined, pr('conflict'))],
    ['CI failed', nodeOf(built, undefined, pr('ci-failed'))],
    [undefined, nodeOf(built, undefined, pr('ready'))],
  ] as const)('gives the clean-up flag %s', (flag, node) => {
    expect(nodeLook(node).cleanUp).toBe(flag);
  });
});
