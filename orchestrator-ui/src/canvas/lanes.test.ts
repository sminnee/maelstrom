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

const queued = (id: string, project = 'p1', branch = `b-${id}`, follows: string[] = []) =>
  makeTask({ id, notebookId: id, project, branch, status: 'todo', actionable: false, follows });
/** A queued task that follows the given tasks. */
const after = (id: string, ...follows: string[]) => queued(id, 'p1', `b-${id}`, follows);
/** A task in Next: it can start. */
const next = (id: string, ...follows: string[]) =>
  makeTask({ id, project: 'p1', branch: `b-${id}`, status: 'todo', actionable: true, follows });
/** A task in Running, with its agent. */
const running = (id: string) => ({
  task: makeTask({ id, project: 'p1', branch: `b-${id}`, status: 'in-progress' }),
  agent: makeAgent({ id: `agent-${id}`, taskId: id, state: 'processing' }),
});
const stopOf = (p: ReturnType<typeof packLanes>, id: string) =>
  p.stops.find((s) => s.node.id === id)!;
const zoneOf = (p: ReturnType<typeof packLanes>, zone: string) =>
  p.zones.find((z) => z.zone === zone)!;

describe('packLanes', () => {
  it('draws one lane line per project, across every zone, with no node on it', () => {
    const p = packed({ tasks: [queued('a', 'p1'), after('b', 'a'), queued('c', 'p2')] });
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
    // A linked task and a task with no link are both below the line of their lane.
    for (const id of ['a', 'b']) expect(stopOf(p, id).y).toBeGreaterThan(p.lanes[0]!.y);
    expect(stopOf(p, 'c').y).toBeGreaterThan(p.lanes[1]!.y);
  });

  it('puts a follower on the row of the task it follows, left of it, in one zone and across zones', () => {
    const head = running('a');
    const p = packed({
      tasks: [head.task, after('b', 'a'), after('c', 'b')],
      agents: [head.agent],
    });
    const [a, b, c] = ['a', 'b', 'c'].map((id) => stopOf(p, id));
    expect([a!.look.zone, b!.look.zone, c!.look.zone]).toEqual(['running', 'queued', 'queued']);
    expect([b!.y, c!.y]).toEqual([a!.y, a!.y]);
    expect(c!.x).toBeLessThan(b!.x);
    expect(b!.x).toBeLessThan(a!.x);
    // One line joins the three: it comes down from a turn right of `a`, at the
    // end of Running, and runs back to `c`.
    const row = new RegExp(`L(\\d+) ${a!.y}H${c!.x}(?!\\d)`).exec(p.lanes[0]!.path);
    expect(Number(row?.[1])).toBeGreaterThan(a!.x);
    expect(Number(row?.[1])).toBeLessThan(zoneOf(p, 'built').x);
    expect(p.links).toEqual([]);
  });

  it('puts a second follower on a row below, and joins it to the task by a branch', () => {
    const p = packed({ tasks: [queued('a'), after('b', 'a'), after('c', 'a')] });
    const [a, b, c] = ['a', 'b', 'c'].map((id) => stopOf(p, id));
    expect(b!.y).toBe(a!.y);
    expect(c!.y).toBeGreaterThan(a!.y);
    expect(c!.x).toBeLessThan(a!.x);
    // The branch starts at `c` and ends at `a`.
    expect(p.lanes[0]!.path).toMatch(new RegExp(`M${c!.x} ${c!.y}H[^M]*L${a!.x} ${a!.y}(?!\\d)`));
  });

  it('packs rows first-fit, and puts a row below each row that turns back in a zone it passes', () => {
    const r1 = running('r1');
    const r2 = running('r2');
    const tasks = [
      // Row 0: turns back in Queued.
      queued('q1'),
      after('q2', 'q1'),
      // It shares Queued with the row above, so it is row 1. It turns back in Next.
      next('t1'),
      after('q3', 't1'),
      // It starts in Next, where row 0 is free, and it turns back in Running.
      r1.task,
      next('t2', 'r1'),
      r2.task,
      next('t3', 'r2'),
    ];
    const p = packed({ tasks, agents: [r1.agent, r2.agent] });
    const y = (id: string) => stopOf(p, id).y;
    expect(['t1', 't2', 't3'].map((id) => stopOf(p, id).look.zone)).toEqual([
      'todo',
      'todo',
      'todo',
    ]);
    expect(y('q3')).toBeGreaterThan(y('q1'));
    // Both rows go below the row that turns back in Next, so its riser crosses no row.
    expect(y('t2')).toBeGreaterThan(y('t1'));
    expect(y('t3')).toBeGreaterThan(y('t2'));
    expect(p.lanes[0]!.gaps).toBe('');
    // With no row that turns back in Next, the same row is the first row.
    const alone = packed({
      tasks: [queued('q1'), after('q2', 'q1'), r1.task, next('t2', 'r1')],
      agents: [r1.agent],
    });
    expect(stopOf(alone, 't2').y).toBe(stopOf(alone, 'q1').y);
  });

  it('gives a row a gap where it passes over the riser of a Loose row', () => {
    const r = running('r');
    const p = packed({ tasks: [r.task, after('a', 'r'), queued('loose')], agents: [r.agent] });
    const [a, head, loose] = ['a', 'r', 'loose'].map((id) => stopOf(p, id));
    expect(loose!.y).toBeGreaterThan(a!.y);
    // One gap, on the row, between its two nodes: at the riser of Queued.
    const [, from, y, to] = /^M(\d+) (\d+)H(\d+)$/.exec(p.lanes[0]!.gaps)!.map(Number);
    expect(y).toBe(a!.y);
    expect(from).toBeGreaterThan(a!.x);
    expect(to).toBeLessThan(head!.x);
  });

  it('draws a thin link, and no row, to a task in an earlier zone or in another project', () => {
    // The zone wins: a running task that follows a queued task stays right of it.
    const r = running('r');
    const back = packed({
      tasks: [queued('q'), { ...r.task, follows: ['q'] }],
      agents: [r.agent],
    });
    const [q, follower] = ['q', 'r'].map((id) => stopOf(back, id));
    expect(follower!.x).toBeGreaterThan(q!.x);
    expect(back.links.map((l) => l.path)).toEqual([
      expect.stringMatching(new RegExp(`^M${follower!.x} ${follower!.y}.*L${q!.x} ${q!.y}$`)),
    ]);
    // Neither is on a row: each hangs below a Loose row.
    expect(back.lanes[0]!.path).not.toMatch(new RegExp(` ${q!.y}H`));

    const across = packed({ tasks: [queued('a', 'p1'), queued('b', 'p2', 'b-b', ['a'])] });
    expect(across.links.map((l) => l.colour)).toEqual([across.lanes[1]!.colour]);
  });

  it('ignores a link to a task that is not drawn', () => {
    const merged = makeWorktree({
      id: 'p1-alpha',
      project: 'p1',
      nato: 'alpha',
      branch: 'old',
      prNumber: 12,
      prState: 'merged',
    });
    const done = makeTask({ id: 'd', project: 'p1', branch: 'old', status: 'merged' });
    const p = packed({ tasks: [done, after('q', 'd')], worktrees: [merged] });
    expect(p.stops.map((s) => s.node.id)).toEqual(['q']);
    expect(p.links).toEqual([]);
  });

  it('draws a thin link to a second followed task, and nothing for a link that a path implies', () => {
    // c follows a and b: the row shows one link, a thin link shows the other.
    const two = packed({ tasks: [queued('a'), queued('b'), after('c', 'a', 'b')] });
    expect(two.links).toHaveLength(1);
    expect(two.links[0]!.colour).toBe(two.lanes[0]!.colour);
    const ends = ['a', 'b'].map((id) => stopOf(two, id)).filter((s) => s.y !== stopOf(two, 'c').y);
    expect(ends).toHaveLength(1);
    expect(two.links[0]!.path.startsWith(`M${stopOf(two, 'c').x} ${stopOf(two, 'c').y}`)).toBe(
      true,
    );
    expect(two.links[0]!.path.endsWith(`L${ends[0]!.x} ${ends[0]!.y}`)).toBe(true);
    // c follows b and a, and b follows a: the link from c to a draws nothing.
    const implied = packed({ tasks: [queued('a'), after('b', 'a'), after('c', 'b', 'a')] });
    expect(implied.links).toEqual([]);
    expect(stopOf(implied, 'c').y).toBe(stopOf(implied, 'a').y);
  });

  it('hangs a task with no follows link on a stub below a Loose row, below the Follows rows', () => {
    const tasks = [queued('a'), after('b', 'a'), ...['c', 'd', 'e', 'f'].map((id) => queued(id))];
    const p = packed({ tasks });
    const [a, c, d, e, f] = ['a', 'c', 'd', 'e', 'f'].map((id) => stopOf(p, id));
    // Queued has three columns: the fourth loose task starts the next row.
    expect([d!.y, e!.y]).toEqual([c!.y, c!.y]);
    expect(c!.y).toBeGreaterThan(a!.y);
    expect(f!.y).toBe(c!.y + GEOMETRY.quietRow);
    expect(Math.abs(d!.x - c!.x)).toBe(GEOMETRY.col);
    // The line of the row runs above the nodes, and each node hangs on a stub.
    const line = c!.y - GEOMETRY.looseDrop;
    const path = p.lanes[0]!.path;
    for (const stop of [c!, d!, e!]) expect(path).toContain(`M${stop.x} ${line}V${stop.y}`);
    expect(path).toMatch(new RegExp(` ${line}H${Math.min(c!.x, d!.x, e!.x)}(?!\\d)`));
    expect(path).not.toMatch(new RegExp(` ${c!.y}H`));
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
    // The ids are in the reverse of the rank order, so the order of the ids cannot pass the test.
    const tasks = ['a', 'b', 'c'].map((id) =>
      makeTask({ id, project: 'p1', branch: `b-${id}`, status: 'in-progress' }),
    );
    const agents = [
      makeAgent({ id: 'aw', taskId: 'a', state: 'processing' }),
      makeAgent({ id: 'au', taskId: 'b', state: 'idle', lastMessage: 'Done?' }),
      makeAgent({ id: 'an', taskId: 'c', state: 'awaiting-question' }),
    ];
    const attention = [makeAttention({ id: 'x', agentId: 'an', taskId: 'c' })];
    const p = packed({ tasks, agents, attention });
    // A Loose row fills from its turn, at the right end of the zone.
    const order = p.stops
      .filter((s) => s.look.zone === 'running')
      .sort((a, b) => a.y - b.y || b.x - a.x)
      .map((s) => s.node.id);
    expect(order).toEqual(['c', 'b', 'a']);
  });

  it('makes a zone as wide as its longest run of linked tasks, and wider for many loose tasks', () => {
    const width = (tasks: Task[]) => zoneOf(packed({ tasks }), 'queued').width;
    const least = width([queued('a')]);
    const chain = ['a', 'b', 'c', 'd', 'e'].map((id, i, ids) => after(id, ...ids.slice(i - 1, i)));
    expect(width(chain) - least).toBe(2 * GEOMETRY.col);
    // Next has two columns at least: 13 loose tasks give it a third, and 31 a fourth.
    const nextWidth = (count: number) =>
      zoneOf(packed({ tasks: Array.from({ length: count }, (_, i) => next(`t${i}`)) }), 'todo')
        .width;
    const two = nextWidth(1);
    expect(nextWidth(12)).toBe(two);
    expect(nextWidth(13) - two).toBe(GEOMETRY.col);
    expect(nextWidth(30) - two).toBe(GEOMETRY.col);
    expect(nextWidth(31) - two).toBe(2 * GEOMETRY.col);
  });

  it('draws one worktree box round each run of a worktree in a row', () => {
    const tree = makeWorktree({ id: 'p1-golf', project: 'p1', nato: 'golf', branch: 'shared' });
    const boxOf = (tasks: Task[]) => {
      const p = packed({ tasks, worktrees: [tree] });
      expect(p.boxes).toHaveLength(1);
      expect(p.boxes[0]!.worktree.id).toBe('p1-golf');
      return { p, left: p.boxes[0]!.x, right: p.boxes[0]!.x + p.boxes[0]!.width };
    };
    const encloses = (box: { left: number; right: number }, x: number) =>
      box.left < x && box.right >= x + GEOMETRY.quietWidth;
    // Loose tasks: the box encloses a and b, and not c.
    const loose = boxOf([queued('a', 'p1', 'shared'), queued('b', 'p1', 'shared'), queued('c')]);
    expect(encloses(loose, stopOf(loose.p, 'a').x)).toBe(true);
    expect(encloses(loose, stopOf(loose.p, 'b').x)).toBe(true);
    expect(encloses(loose, stopOf(loose.p, 'c').x)).toBe(false);
    // A linked pair: the row runs through the box of a and b, to c outside it.
    const linked = boxOf([
      queued('c'),
      queued('b', 'p1', 'shared', ['c']),
      queued('a', 'p1', 'shared', ['b']),
    ]);
    expect(encloses(linked, stopOf(linked.p, 'a').x)).toBe(true);
    expect(encloses(linked, stopOf(linked.p, 'b').x)).toBe(true);
    expect(encloses(linked, stopOf(linked.p, 'c').x)).toBe(false);
    expect(stopOf(linked.p, 'a').y).toBe(stopOf(linked.p, 'c').y);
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
