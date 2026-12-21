import { describe, expect, it } from 'vitest';
import { deriveGraph } from '../selectors/graph';
import { noFilters, type Filters } from '../selectors/filters';
import {
  makeAgent,
  makeAttention,
  makeProject,
  makeTask,
  makeWorktree,
  onDesk,
  worldWith,
} from '../fake/fixtures';
import type { Attention } from '../protocol/attention';
import type { Agent, Project, Task, Worktree } from '../protocol/entities';
import { GEOMETRY, packLanes } from './lanes';
import { waitingTool } from './useWaitingTool';

function packed(
  parts: {
    tasks?: Task[];
    agents?: Agent[];
    worktrees?: Worktree[];
    attention?: Attention[];
    projects?: Project[];
  },
  { order = ['p1', 'p2'], filters = noFilters() }: { order?: string[]; filters?: Filters } = {},
) {
  const tasks = parts.tasks ?? [];
  const world = worldWith({ ...parts, tasks, desk: onDesk(tasks) });
  // The rule the desk uses: a node card has an action row while the user can act on it.
  return packLanes(
    deriveGraph(world, { filters }),
    order,
    (node, look) => waitingTool(world, node, look) !== null,
  );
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
/** All the segments of the `index`th train line of the first lane. */
const lineOf = (p: ReturnType<typeof packLanes>, index: number) =>
  p.lanes[0]!.lines[index]!.segments.map((s) => s.d).join('');
const zoneOf = (p: ReturnType<typeof packLanes>, zone: string) =>
  p.zones.find((z) => z.zone === zone)!;

describe('packLanes', () => {
  it('puts linked tasks on a train line below the head, and gives a lane a trunk only for loose tasks', () => {
    const p = packed({ tasks: [queued('a', 'p1'), after('b', 'a'), queued('c', 'p2')] });
    const [one, two] = p.lanes;
    expect([one!.id, two!.id]).toEqual(['p1', 'p2']);
    expect(one!.lines).toHaveLength(1);
    expect(one!.trunk).toBeNull();
    expect(two!.lines).toEqual([]);
    // The trunk spans every zone, and its Loose node hangs below it.
    const [, from, y, to] = /^M(\d+) (\d+)H(\d+)/.exec(two!.trunk!.path)!.map(Number);
    expect(y).toBe(two!.trunk!.y);
    expect(from).toBeLessThan(p.zones[0]!.x + p.zones[0]!.width);
    expect(to).toBeGreaterThan(p.zones.at(-1)!.x);
    expect(stopOf(p, 'c').y).toBeGreaterThan(two!.trunk!.y);
    for (const id of ['a', 'b']) {
      expect(stopOf(p, id).y).toBeGreaterThan(one!.y);
      expect(stopOf(p, id).y).toBeLessThan(two!.y);
    }
    // A loose task of the same project: the trunk comes after the line.
    const both = packed({ tasks: [queued('a'), after('b', 'a'), queued('c')] });
    expect(both.lanes[0]!.trunk!.y).toBeGreaterThan(stopOf(both, 'a').y);
  });

  it('puts a follower left of the task it follows, on one level line from the leftmost stop to the rightmost', () => {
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
    // The line stops at its head.
    expect(lineOf(p, 0).replace(/M/g, '|M')).toBe(
      `|M${c!.x} ${a!.y}H${b!.x}|M${b!.x} ${a!.y}H${a!.x}`,
    );
    expect(p.links).toEqual([]);
  });

  it('puts a second follower on a row below, and joins it to the task by a branch', () => {
    const p = packed({ tasks: [queued('a'), after('b', 'a'), after('c', 'a')] });
    const [a, b, c] = ['a', 'b', 'c'].map((id) => stopOf(p, id));
    expect(b!.y).toBe(a!.y);
    expect(c!.y).toBeGreaterThan(a!.y);
    expect(c!.x).toBeLessThan(a!.x);
    // The branch starts at `c` and ends at `a`.
    expect(lineOf(p, 0)).toMatch(new RegExp(`M${c!.x} ${c!.y}H[^M]*L${a!.x} ${a!.y}(?!\\d)`));
  });

  it('stacks the train lines of one lane, most advanced first', () => {
    const r = running('r');
    const p = packed({
      tasks: [queued('a'), after('b', 'a'), r.task, after('c', 'r')],
      agents: [r.agent],
    });
    expect(p.lanes[0]!.lines.map((l) => l.id)).toEqual(['c', 'a']);
    expect(stopOf(p, 'r').y).toBeLessThan(stopOf(p, 'a').y);
    // Two lines that end in one column: the least id first, in number order.
    const tie = packed({
      tasks: [queued('x10'), after('y', 'x10'), queued('x7'), after('z', 'x7')],
    });
    expect(tie.lanes[0]!.lines.map((l) => l.id)).toEqual(['x7', 'x10']);
  });

  it('gives the longest run of a line its top row', () => {
    const r = running('r');
    // t1 follows a, which is left of it: a thin link joins two runs in one line.
    // The run of r and a reaches further right, and the run of t1, t2, t3 is longer.
    const p = packed({
      tasks: [after('a', 'r'), next('t1', 'a'), next('t2', 't1'), next('t3', 't2'), r.task],
      agents: [r.agent],
    });
    expect(p.lanes[0]!.lines).toHaveLength(1);
    expect(['t2', 't3'].map((id) => stopOf(p, id).y)).toEqual([
      stopOf(p, 't1').y,
      stopOf(p, 't1').y,
    ]);
    expect(stopOf(p, 'r').y).toBeGreaterThan(stopOf(p, 't1').y);
  });

  it('gives a row a gap where it passes over a branch of its line', () => {
    const r = running('r');
    const built = makeTask({ id: 'B', project: 'p1', branch: 'b-B', status: 'built' });
    // Row 0: a, r, B. Row 1: x branches to B. Row 2: y branches to r, up across row 1.
    const p = packed({
      tasks: [
        built,
        { ...r.task, follows: ['B'] },
        after('a', 'r'),
        after('x', 'B'),
        after('y', 'r'),
      ],
      agents: [r.agent],
    });
    const [rr, b, x, y] = ['r', 'B', 'x', 'y'].map((id) => stopOf(p, id));
    expect(y!.y).toBeGreaterThan(x!.y);
    // One gap, on row 1, between x and B, left of r: where the branch of y rises.
    const gaps = p.lanes[0]!.lines[0]!.gaps;
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.colour).toBe(p.lanes[0]!.colour);
    const [, from, gy, to] = /^M(\d+) (\d+)H(\d+)$/.exec(gaps[0]!.d)!.map(Number);
    expect(gy).toBe(x!.y);
    expect(from).toBeGreaterThan(x!.x);
    expect(to).toBeLessThan(rr!.x);
    expect(to).toBeLessThan(b!.x);
  });

  it('draws a thin link, and no row, to a task in an earlier zone', () => {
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
    // Both are stops of one train line, which no segment draws.
    expect(back.lanes[0]!.lines).toEqual([{ id: 'q', segments: [], gaps: [] }]);
    expect(back.lanes[0]!.trunk).toBeNull();
  });

  it('puts the tasks of two projects on one train line, in the lane of the first, with a segment in each colour', () => {
    const across = packed({
      tasks: [
        queued('a', 'p2'),
        queued('b', 'p1', 'b-b', ['a']),
        queued('c', 'p2', 'b-c', ['b']),
        queued('d', 'p2'),
      ],
    });
    const [p1, p2] = across.lanes;
    expect(p1!.lines).toHaveLength(1);
    expect(p2!.lines).toEqual([]);
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => stopOf(across, id));
    expect([b!.y, c!.y]).toEqual([a!.y, a!.y]);
    expect(d!.y).toBeGreaterThan(p2!.trunk!.y);
    // Each segment has the colour of its follower, the stop at its left end.
    expect(p1!.lines[0]!.segments).toEqual([
      { d: `M${c!.x} ${c!.y}H${b!.x}`, colour: p2!.colour, dashed: false },
      { d: `M${b!.x} ${b!.y}H${a!.x}`, colour: p1!.colour, dashed: false },
    ]);
    expect(['a', 'b', 'c', 'd'].map((id) => stopOf(across, id).foreign)).toEqual([
      'p2',
      null,
      'p2',
      null,
    ]);
    expect(across.links).toEqual([]);
  });

  it('puts a project whose tasks all sit on the line of another lane in no lane, unless it has other content', () => {
    const tasks = [queued('a', 'p1'), queued('b', 'p2', 'b-b', ['a'])];
    expect(packed({ tasks }).lanes.map((l) => l.id)).toEqual(['p1']);
    // A closable worktree, or a Project warning, keeps the head.
    const idle = makeWorktree({ id: 'p2-golf', project: 'p2', nato: 'golf', branch: 'x' });
    const withTree = packed({ tasks, worktrees: [idle] }).lanes[1]!;
    expect(withTree).toMatchObject({ id: 'p2', lines: [], trunk: null });
    expect(withTree.closeRowY).not.toBeNull();
    const warned = makeProject({ id: 'p2', name: 'p2', warnings: ['main is behind'] });
    expect(packed({ tasks, projects: [warned] }).lanes.map((l) => l.id)).toEqual(['p1', 'p2']);
  });

  it('gives a lane with only a free agent a trunk, with the agent below it', () => {
    const agent = makeAgent({ id: 'free', taskId: '', project: 'p1', state: 'processing' });
    const p = packed({ agents: [agent] });
    const trunk = p.lanes[0]!.trunk!;
    expect(stopOf(p, 'free')).toMatchObject({ free: true });
    expect(stopOf(p, 'free').y).toBeGreaterThan(trunk.y);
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
    // Its only link is to a task that is not drawn: it is a Loose node.
    expect(p.lanes[0]!.lines).toEqual([]);
    expect(stopOf(p, 'q').y).toBeGreaterThan(p.lanes[0]!.trunk!.y);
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
    // The implied link has nothing to cut.
    expect(implied.cuts.map((c) => c.id).sort()).toEqual(['a->b', 'b->c']);
  });

  it('names the two tasks of each row piece, branch and thin link', () => {
    // A row d -> b -> a, a branch c -> a, and a thin link from r to the earlier q.
    const r = running('r');
    const p = packed({
      tasks: [queued('a'), after('b', 'a'), after('c', 'a'), after('d', 'b')],
    });
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => stopOf(p, id));
    expect(
      p.cuts.map(({ id, follower, followed, at }) => ({ id, follower, followed, at })),
    ).toEqual([
      // A row piece is cut at its middle.
      { id: 'b->d', follower: 'd', followed: 'b', at: { x: (d!.x + b!.x) / 2, y: d!.y } },
      { id: 'a->b', follower: 'b', followed: 'a', at: { x: (b!.x + a!.x) / 2, y: a!.y } },
      // A branch is cut on its level piece, on the row of its head.
      { id: 'a->c', follower: 'c', followed: 'a', at: { x: expect.any(Number), y: c!.y } },
    ]);
    const ca = p.cuts[2];
    expect(ca!.at.x).toBeGreaterThan(c!.x);
    expect(ca!.at.x).toBeLessThan(a!.x);
    expect(ca!.d).toMatch(new RegExp(`^M${c!.x} ${c!.y}H.*L${a!.x} ${a!.y}$`));

    const back = packed({
      tasks: [queued('q'), { ...r.task, follows: ['q'] }],
      agents: [r.agent],
    });
    const [q, rr] = ['q', 'r'].map((id) => stopOf(back, id));
    expect(back.cuts).toEqual([
      {
        id: 'q->r',
        follower: 'r',
        followed: 'q',
        d: back.links[0]!.path,
        at: { x: (q!.x + rr!.x) / 2, y: (q!.y + rr!.y) / 2 },
      },
    ]);
  });

  it('hangs a task with no follows link on a stub below a Loose row, below the train lines', () => {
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
    const path = p.lanes[0]!.trunk!.path;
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

  it('makes each worktree box hold its node cards, and starts the next row below it', () => {
    // Three unanswered agents in Running, each in its own worktree: two in the first row, one
    // in the next. Each card has a two-line title and a note, and no action row: the reply
    // field is in the Expanded node. The worktree of c runs a gate, so its card has a
    // footer.
    const ids = ['a', 'b', 'c'];
    const title = 'A task title long enough to take the two lines of its card';
    const tasks = ids.map((id) =>
      makeTask({ id, title, project: 'p1', branch: `b-${id}`, status: 'in-progress' }),
    );
    const agents = ids.map((id) =>
      makeAgent({ id: `agent-${id}`, taskId: id, state: 'idle', lastMessage: 'Done. Merge?' }),
    );
    const worktrees = ids.map((id) =>
      makeWorktree({
        id: `p1-${id}`,
        project: 'p1',
        nato: id,
        branch: `b-${id}`,
        gate:
          id === 'c' ? { jobId: '1', state: 'running', gate: 'web', queuePosition: null } : null,
      }),
    );
    const p = packed({ tasks, agents, worktrees });
    const boxOf = (id: string) => p.boxes.find((b) => b.worktree.branch === `b-${id}`)!;
    const bottomOf = (id: string) => boxOf(id).y + boxOf(id).height;
    // How far below the node each card ends: 115 px, and 135 px with a footer.
    const card = { a: 115, b: 115, c: 135 } as const;
    for (const id of ids) {
      expect(bottomOf(id)).toBeGreaterThan(stopOf(p, id).y + card[id as keyof typeof card]);
    }
    const [first, second] = [...new Set(ids.map((id) => stopOf(p, id).y))].sort((x, y) => x - y);
    const lower = ids.find((id) => stopOf(p, id).y === second)!;
    const upper = ids.filter((id) => stopOf(p, id).y === first);
    for (const id of upper) expect(boxOf(lower).y).toBeGreaterThan(bottomOf(id));
  });

  it('makes room for the footer of a quiet node, above the next Loose row', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const boxesWith = (running: boolean) => {
      const p = packed({
        tasks: ids.map((id) => queued(id)),
        worktrees: ids.map((id) =>
          makeWorktree({
            id: `p1-${id}`,
            project: 'p1',
            nato: id,
            branch: `b-${id}`,
            env: {
              state: 'partial',
              services: [{ name: 'web', optional: false, running, url: '' }],
            },
          }),
        ),
      });
      return [...p.boxes].sort((x, y) => x.y - y.y);
    };
    const [plain, footed] = [boxesWith(false), boxesWith(true)];
    expect(footed[0]!.height).toBeGreaterThan(plain[0]!.height);
    const lower = footed.find((box) => box.y > footed[0]!.y)!;
    expect(lower.y).toBeGreaterThan(footed[0]!.y + footed[0]!.height);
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
    const detached = makeWorktree({
      id: 'p1-bravo',
      project: 'p1',
      nato: 'bravo',
      branch: '',
      dirtyFiles: 2,
    });
    const idle = makeWorktree({ id: 'p1-charlie', project: 'p1', nato: 'charlie', branch: 'x' });
    const done = makeTask({ id: 'd', project: 'p1', branch: 'old', status: 'merged' });
    const p = packed({ tasks: [done, queued('q')], worktrees: [merged, detached, idle] });
    const lane = p.lanes[0]!;
    expect(lane.closable.map((c) => [c.worktree.nato, c.reason])).toEqual([
      ['alpha', '#12 merged'],
      ['bravo', 'detached, 2 dirty'],
      ['charlie', 'no task'],
    ]);
    // The done task of a worktree that can close is not drawn.
    expect(p.stops.map((s) => s.node.id)).toEqual(['q']);
    expect(lane.closable.map((c) => c.nodes.map(({ node }) => node.id))).toEqual([['d'], [], []]);
    expect(lane.closeRowY).not.toBeNull();
  });

  it('gives a project the lane colour of its place, which a filter does not change', () => {
    const tasks = [queued('a', 'p1'), queued('b', 'p2')];
    const all = packed({ tasks });
    const filtered = packed({ tasks }, { filters: { ...noFilters(), projects: ['p2'] } });
    expect(all.lanes[1]!.colour).toBe('var(--lane-2)');
    expect(filtered.lanes.map((l) => [l.id, l.colour])).toEqual([['p2', 'var(--lane-2)']]);
    const order = ['p0', 'pa', 'pb', 'pc', 'pd', 'p1'];
    const sixth = packed({ tasks: [queued('a', 'p1')] }, { order });
    expect(sixth.lanes[0]).toMatchObject({ colour: 'var(--lane-1)', dashed: true });
  });
});
