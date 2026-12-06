import { describe, expect, it } from 'vitest';
import { deriveGraph } from '../selectors/graph';
import { noFilters, type Filters } from '../selectors/filters';
import {
  makeAgent,
  makeAttention,
  makeTask,
  makeWorktree,
  onDesk,
  worldWith,
} from '../fake/fixtures';
import type { Attention } from '../protocol/attention';
import type { Agent, Task, Worktree } from '../protocol/entities';
import { GEOMETRY, packLanes } from './lanes';

function packed(
  parts: { tasks?: Task[]; agents?: Agent[]; worktrees?: Worktree[]; attention?: Attention[] },
  { order = ['p1', 'p2'], filters = noFilters() }: { order?: string[]; filters?: Filters } = {},
) {
  const tasks = parts.tasks ?? [];
  const world = worldWith({ ...parts, tasks, desk: onDesk(tasks) });
  return packLanes(deriveGraph(world, { filters }), order);
}

/** A queued task: no agent, not actionable. Each has its own branch, so no worktree. */
const queued = (id: string, project = 'p1', branch = `b-${id}`) =>
  makeTask({ id, notebookId: id, project, branch, status: 'todo', actionable: false });
const stopOf = (p: ReturnType<typeof packLanes>, id: string) =>
  p.stops.find((s) => s.node.id === id)!;

describe('packLanes', () => {
  it('draws one lane line per project, across every zone', () => {
    const p = packed({ tasks: [queued('a', 'p1'), queued('b', 'p2')] });
    expect(p.lanes.map((l) => l.id)).toEqual(['p1', 'p2']);
    const first = p.zones[0]!;
    const last = p.zones.at(-1)!;
    for (const lane of p.lanes) {
      // The trunk: the first move is a level line at the lane's y.
      const [, from, y, to] = /^M(\d+) (\d+)H(\d+)/.exec(lane.path)!.map(Number);
      expect(y).toBe(lane.y);
      expect(from).toBeLessThan(first.x + first.width);
      expect(to).toBeGreaterThan(last.x);
      expect(to).toBeLessThanOrEqual(p.width);
    }
    expect(p.lanes[1]!.y).toBeGreaterThan(p.lanes[0]!.y);
  });

  it('puts the first row on the line and wraps at the columns of the zone', () => {
    const tasks = ['a', 'b', 'c', 'd'].map((id) => queued(id));
    const p = packed({ tasks });
    const [a, b, c, d] = tasks.map((t) => stopOf(p, t.id));
    const lane = p.lanes[0]!;
    // Queued has three columns: the fourth task starts a branch row.
    expect([a!.y, b!.y, c!.y]).toEqual([lane.y, lane.y, lane.y]);
    expect(b!.x - a!.x).toBe(GEOMETRY.col);
    expect(d!.y).toBe(lane.y + GEOMETRY.quietRow);
  });

  it('fills a branch row from the right, from a turn at the end of the zone', () => {
    const tasks = ['a', 'b', 'c', 'd', 'e'].map((id) => queued(id));
    const p = packed({ tasks });
    const [a, , c, d, e] = tasks.map((t) => stopOf(p, t.id));
    expect(d!.x).toBe(c!.x);
    expect(e!.x).toBe(c!.x - GEOMETRY.col);
    expect(a!.x).toBeLessThan(e!.x);
    // The branch row's line comes down from a turn right of the row, and runs back to its last node.
    const branch = new RegExp(`L(\\d+) ${d!.y}H${e!.x}`).exec(p.lanes[0]!.path);
    expect(Number(branch?.[1])).toBeGreaterThan(d!.x);
  });

  it('keeps the tasks of one worktree in one row when they fit', () => {
    const tree = makeWorktree({ id: 'p1-golf', project: 'p1', nato: 'golf', branch: 'shared' });
    const tasks = [
      queued('a'),
      queued('b'),
      queued('c', 'p1', 'shared'),
      queued('d', 'p1', 'shared'),
    ];
    const p = packed({ tasks, worktrees: [tree] });
    // a and b fill two of three columns; c and d would split, so they start the next row.
    expect(stopOf(p, 'c').y).toBe(stopOf(p, 'd').y);
    expect(stopOf(p, 'c').y).toBeGreaterThan(stopOf(p, 'a').y);
  });

  it('sorts Running by attention, then unanswered, then working', () => {
    const tasks = ['w', 'u', 'n'].map((id) =>
      makeTask({ id, project: 'p1', branch: `b-${id}`, status: 'in-progress' }),
    );
    const agents = [
      makeAgent({ id: 'aw', taskId: 'w', state: 'processing' }),
      makeAgent({ id: 'au', taskId: 'u', state: 'idle', lastMessage: 'Done?' }),
      makeAgent({ id: 'an', taskId: 'n', state: 'awaiting-question' }),
    ];
    const attention = [makeAttention({ id: 'x', agentId: 'an', taskId: 'n' })];
    const p = packed({ tasks, agents, attention });
    const order = p.stops
      .filter((s) => s.look.zone === 'running')
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map((s) => s.node.id);
    expect(order).toEqual(['n', 'u', 'w']);
  });

  it('draws one worktree box round each run of a worktree in a row', () => {
    const tree = makeWorktree({ id: 'p1-golf', project: 'p1', nato: 'golf', branch: 'shared' });
    const tasks = [queued('a', 'p1', 'shared'), queued('b', 'p1', 'shared'), queued('c')];
    const p = packed({ tasks, worktrees: [tree] });
    expect(p.boxes).toHaveLength(1);
    const box = p.boxes[0]!;
    expect(box.worktree.id).toBe('p1-golf');
    // The box encloses a and b, and not c.
    const right = box.x + box.width;
    expect(box.x).toBeLessThan(stopOf(p, 'a').x);
    expect(right).toBeGreaterThanOrEqual(stopOf(p, 'b').x + GEOMETRY.quietWidth);
    expect(right).toBeLessThan(stopOf(p, 'c').x);
  });

  it('lists each worktree with no node, or only done nodes, in the Can close row', () => {
    const merged = makeWorktree({
      id: 'p1-alpha',
      project: 'p1',
      nato: 'alpha',
      branch: 'old',
      prNumber: 12,
      prState: 'merged',
    });
    const detached = makeWorktree({ id: 'p1-bravo', project: 'p1', nato: 'bravo', branch: '' });
    const idle = makeWorktree({ id: 'p1-charlie', project: 'p1', nato: 'charlie', branch: 'x' });
    const done = makeTask({ id: 'd', project: 'p1', branch: 'old', status: 'merged' });
    const p = packed({ tasks: [done, queued('q')], worktrees: [merged, detached, idle] });
    const lane = p.lanes[0]!;
    expect(lane.closable.map((c) => [c.worktree.nato, c.reason])).toEqual([
      ['alpha', '#12 merged'],
      ['bravo', 'detached'],
      ['charlie', 'no task'],
    ]);
    // The done task of a worktree that can close is not drawn.
    expect(p.stops.map((s) => s.node.id)).toEqual(['q']);
    expect(lane.closeRowY).not.toBeNull();
  });

  it('gives a project the lane colour of its place, which a filter does not change', () => {
    const tasks = [queued('a', 'p1'), queued('b', 'p2')];
    const all = packed({ tasks });
    const filtered = packed({ tasks }, { filters: { ...noFilters(), project: 'p2' } });
    expect(all.lanes[1]!.colour).toBe('var(--lane-2)');
    expect(filtered.lanes.map((l) => [l.id, l.colour])).toEqual([['p2', 'var(--lane-2)']]);
    const order = ['p0', 'pa', 'pb', 'pc', 'pd', 'p1'];
    const sixth = packed({ tasks: [queued('a', 'p1')] }, { order });
    expect(sixth.lanes[0]).toMatchObject({ colour: 'var(--lane-1)', dashed: true });
  });
});
