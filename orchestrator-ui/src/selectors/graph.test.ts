import { describe, expect, it } from 'vitest';
import { agentsOfTask, deriveGraph, nodeZone, startsNewSession, worktreeHolders } from './graph';
import type { Operation, Task } from '../protocol/entities';
import { cardPr } from './cardPr';
import { noFilters } from './filters';
import { deskIdForAgent } from '../protocol/deskId';
import {
  makeAgent,
  makeAttention,
  makeDeskEntry,
  makeTask,
  makeWorktree,
  onDesk,
  worldWith,
} from '../fake/fixtures';

/** A world whose every task is on the desk: what the canvas draws. */
function drawnWorld(parts: Parameters<typeof worldWith>[0]) {
  return worldWith({ ...parts, desk: parts.desk ?? onDesk(parts.tasks ?? []) });
}

const unfiltered = { filters: noFilters() };

describe('deriveGraph', () => {
  it('filters Desk tasks by their agent status', () => {
    // Has PR reads the task's Registered PR alone: not the agent, not the worktree's PR.
    const prs: Record<string, number> = { idle: 42, planned: 43 };
    const tasks = ['working', 'delegating', 'idle', 'awaiting', 'terminated', 'planned'].map((id) =>
      makeTask({ id, prs: prs[id] ? [{ number: prs[id], url: '' }] : [] }),
    );
    const world = drawnWorld({
      tasks,
      worktrees: [makeWorktree({ prNumber: 7 })],
      agents: [
        makeAgent({ id: 'working-agent', taskId: 'working', state: 'processing' }),
        makeAgent({ id: 'delegating-agent', taskId: 'delegating', state: 'delegating' }),
        makeAgent({ id: 'idle-agent', taskId: 'idle', state: 'idle' }),
        makeAgent({ id: 'awaiting-agent', taskId: 'awaiting', state: 'awaiting-question' }),
        makeAgent({ id: 'terminated-agent', taskId: 'terminated', state: 'exited', exitCode: 0 }),
      ],
    });
    const shown = (agentStatus: Parameters<typeof deriveGraph>[1]['filters']['agentStatus']) =>
      deriveGraph(world, { ...unfiltered, filters: { ...noFilters(), agentStatus } }).nodes.map(
        (node) => node.id,
      );

    expect(shown('all')).toEqual([
      'awaiting',
      'delegating',
      'idle',
      'planned',
      'terminated',
      'working',
    ]);
    expect(shown('working')).toEqual(['delegating', 'working']);
    expect(shown('idle')).toEqual(['awaiting', 'idle']);
    expect(shown('working-idle')).toEqual(['awaiting', 'delegating', 'idle', 'working']);
    expect(shown('terminated')).toEqual(['terminated']);
    expect(shown('planned')).toEqual(['planned']);
    expect(shown('has-pr')).toEqual(['idle', 'planned']);
  });

  it('filters free agents by their status, but never treats one as planned', () => {
    const agents = [
      makeAgent({ id: 'working-agent', taskId: '', state: 'processing' }),
      makeAgent({ id: 'idle-agent', taskId: '', state: 'idle' }),
      makeAgent({ id: 'awaiting-agent', taskId: '', state: 'awaiting-question' }),
      makeAgent({ id: 'terminated-agent', taskId: '', state: 'exited', exitCode: 0 }),
    ];
    const world = drawnWorld({
      agents,
      desk: agents.map((agent) => makeDeskEntry({ id: deskIdForAgent(agent.id) })),
    });
    const shown = (agentStatus: Parameters<typeof deriveGraph>[1]['filters']['agentStatus']) =>
      deriveGraph(world, { ...unfiltered, filters: { ...noFilters(), agentStatus } }).nodes.map(
        (node) => node.id,
      );

    expect(shown('all')).toEqual([
      'working-agent',
      'idle-agent',
      'awaiting-agent',
      'terminated-agent',
    ]);
    expect(shown('working')).toEqual(['working-agent']);
    expect(shown('idle')).toEqual(['idle-agent', 'awaiting-agent']);
    expect(shown('working-idle')).toEqual(['working-agent', 'idle-agent', 'awaiting-agent']);
    expect(shown('terminated')).toEqual(['terminated-agent']);
    expect(shown('planned')).toEqual([]);
    expect(shown('has-pr')).toEqual([]);
  });

  it('a task without an agent waits: ready when its turn has come, else queued', () => {
    const ready = drawnWorld({ tasks: [makeTask({ id: 'T1', status: 'todo', actionable: true })] });
    expect(deriveGraph(ready, unfiltered).nodes[0]).toMatchObject({
      id: 'T1',
      progress: expect.objectContaining({ state: 'ready' }),
      phase: 'build',
    });
    const queued = drawnWorld({
      tasks: [makeTask({ id: 'T1', status: 'todo', actionable: false })],
    });
    expect(deriveGraph(queued, unfiltered).nodes[0]).toMatchObject({
      id: 'T1',
      progress: expect.objectContaining({ state: 'queued' }),
    });
  });

  it('draws a plan-mode task as plan until its agent leaves plan mode', () => {
    const tasks = [makeTask({ id: 'T1', command: '', mode: 'plan' })];
    const phaseWith = (permissionMode: 'plan' | 'auto') =>
      deriveGraph(
        drawnWorld({ tasks, agents: [makeAgent({ taskId: 'T1', permissionMode })] }),
        unfiltered,
      ).nodes[0]?.phase;
    expect(phaseWith('plan')).toBe('plan');
    expect(phaseWith('auto')).toBe('build');
  });

  // A running agent works in one worktree, and that is how two runs are told
  // apart on a board of many.
  describe('worktree', () => {
    it('names the worktree an agent runs in', () => {
      const world = drawnWorld({
        tasks: [makeTask({ id: 'T1' })],
        agents: [makeAgent({ taskId: 'T1', worktreeId: 'northwind-golf' })],
        worktrees: [makeWorktree({ id: 'northwind-golf', nato: 'golf' })],
      });
      expect(deriveGraph(world, unfiltered).nodes[0]?.worktree?.nato).toBe('golf');
    });

    it('falls back to the open worktree on the task branch when the agent has stopped', () => {
      const world = drawnWorld({
        tasks: [makeTask({ id: 'T1', branch: 'feat/orders' })],
        worktrees: [makeWorktree({ id: 'northwind-golf', nato: 'golf', branch: 'feat/orders' })],
      });
      expect(deriveGraph(world, unfiltered).nodes[0]?.worktree?.nato).toBe('golf');
    });

    it('prefers the live agent worktree over the branch index', () => {
      const world = drawnWorld({
        tasks: [makeTask({ id: 'T1', branch: 'feat/orders' })],
        agents: [makeAgent({ taskId: 'T1', worktreeId: 'northwind-hotel' })],
        worktrees: [
          makeWorktree({ id: 'northwind-golf', nato: 'golf', branch: 'feat/orders' }),
          makeWorktree({ id: 'northwind-hotel', nato: 'hotel', branch: 'feat/other' }),
        ],
      });
      expect(deriveGraph(world, unfiltered).nodes[0]?.worktree?.nato).toBe('hotel');
    });

    it('has none when no open worktree holds the task branch', () => {
      const world = drawnWorld({ tasks: [makeTask({ id: 'T1', branch: 'feat/nowhere' })] });
      expect(deriveGraph(world, unfiltered).nodes[0]?.worktree).toBeUndefined();
    });
  });

  it('follows becomes an edge from the followed task to the follower', () => {
    const world = drawnWorld({
      tasks: [makeTask({ id: 'T1' }), makeTask({ id: 'T2', follows: ['T1'] })],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.edges).toEqual([{ id: 'T1->T2', source: 'T1', target: 'T2' }]);
  });

  // The wire crosses lanes; the layout keeps it out of each lane's placement.
  it('a follow of a task in another project is an edge too', () => {
    const world = drawnWorld({
      tasks: [
        makeTask({ id: 'T1', project: 'p1' }),
        makeTask({ id: 'T2', project: 'p2', follows: ['T1'] }),
      ],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.edges).toEqual([{ id: 'T1->T2', source: 'T1', target: 'T2' }]);
  });

  it('a done task is a done node, and a working agent makes a working node', () => {
    const world = drawnWorld({
      tasks: [
        makeTask({ id: 'T1', status: 'merged' }),
        makeTask({ id: 'T2', status: 'in-progress' }),
      ],
      agents: [makeAgent({ id: 'a2', taskId: 'T2', state: 'processing' })],
    });
    const states = Object.fromEntries(
      deriveGraph(world, unfiltered).nodes.map((n) => [n.id, n.progress.state]),
    );
    expect(states).toEqual({ T1: 'done', T2: 'working' });
  });

  it('an open attention item makes the node need attention and gives it a reason', () => {
    const world = drawnWorld({
      tasks: [makeTask({ id: 'T2', status: 'in-progress' })],
      agents: [makeAgent({ id: 'a2', taskId: 'T2', state: 'awaiting-question' })],
      attention: [makeAttention({ agentId: 'a2', taskId: 'T2', summary: 'Which colour?' })],
    });
    expect(deriveGraph(world, unfiltered).nodes[0]).toMatchObject({
      progress: expect.objectContaining({ state: 'needs-attention' }),
      reason: 'Which colour?',
    });
  });

  // A dormant item: see CONTEXT.md, Attention item.
  it('a review raised by a stopped agent gives the node no attention', () => {
    const world = drawnWorld({
      tasks: [makeTask({ id: 'T2', status: 'in-progress' })],
      agents: [makeAgent({ id: 'a2', taskId: 'T2', state: 'exited', exitCode: 0 })],
      attention: [
        makeAttention({ kind: 'document_review', agentId: 'a2', taskId: 'T2', summary: 'Plan' }),
      ],
    });
    const node = deriveGraph(world, unfiltered).nodes[0];
    expect(node?.attention).toEqual([]);
    expect(node?.reason).toBeFalsy();
  });

  it('an exit item of a faulted agent stays on the node', () => {
    const world = drawnWorld({
      tasks: [makeTask({ id: 'T2', status: 'in-progress' })],
      agents: [makeAgent({ id: 'a2', taskId: 'T2', state: 'exited', exitCode: 1 })],
      attention: [
        makeAttention({ kind: 'agent_exited', agentId: 'a2', taskId: 'T2', summary: 'Exited' }),
      ],
    });
    expect(deriveGraph(world, unfiltered).nodes[0]).toMatchObject({
      attention: [expect.objectContaining({ kind: 'agent_exited' })],
      reason: 'Exited',
    });
  });

  it('a review raised by a stopped agent shows again when a live agent runs in the task', () => {
    const world = drawnWorld({
      tasks: [makeTask({ id: 'T2', status: 'in-progress' })],
      agents: [
        makeAgent({ id: 'a2', taskId: 'T2', state: 'exited', exitCode: 0 }),
        makeAgent({ id: 'a3', taskId: 'T2', state: 'processing' }),
      ],
      attention: [
        makeAttention({ kind: 'document_review', agentId: 'a2', taskId: 'T2', summary: 'Plan' }),
      ],
    });
    expect(deriveGraph(world, unfiltered).nodes[0]).toMatchObject({
      attention: [expect.objectContaining({ kind: 'document_review' })],
      reason: 'Plan',
    });
  });

  it('groups by project with one group per project', () => {
    const world = drawnWorld({
      tasks: [
        makeTask({ id: 'T1', project: 'northwind' }),
        makeTask({ id: 'T2', project: 'maelstrom' }),
        makeTask({ id: 'T3', project: 'maelstrom' }),
      ],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.groups.map((g) => [g.id, g.nodeIds])).toEqual([
      ['maelstrom', ['T2', 'T3']],
      ['northwind', ['T1']],
    ]);
  });

  describe('empty worktrees of a project lane', () => {
    const worktrees = [
      makeWorktree({ id: 'northwind-charlie', nato: 'charlie', branch: 'feat/idle-2' }),
      makeWorktree({ id: 'northwind-alpha', nato: 'alpha', branch: 'feat/orders' }),
      makeWorktree({ id: 'northwind-bravo', nato: 'bravo', branch: 'feat/idle' }),
      makeWorktree({ id: '_main', nato: '_main', branch: 'main' }),
      makeWorktree({ id: 'northwind-delta', nato: 'delta', branch: '', isClosed: true }),
      makeWorktree({ id: 'maelstrom-alpha', project: 'maelstrom', nato: 'alpha', branch: 'x' }),
    ];
    const tasks = [makeTask({ id: 'T1', project: 'northwind', branch: 'feat/orders' })];

    // Open, of this project, holding no node. Not `_main`, not the closed one,
    // not the other project's, and not alpha, which T1 is in.
    it('lists the open worktrees of the project that hold no node, in name order', () => {
      const graph = deriveGraph(drawnWorld({ worktrees, tasks }), unfiltered);
      expect(
        graph.groups.find((g) => g.id === 'northwind')?.emptyWorktrees.map((w) => w.id),
      ).toEqual(['northwind-bravo', 'northwind-charlie']);
    });

    it('lists a worktree no longer once a free agent runs in it', () => {
      const agent = makeAgent({ id: 'A1', taskId: '', worktreeId: 'northwind-bravo' });
      const graph = deriveGraph(drawnWorld({ worktrees, tasks, agents: [agent] }), unfiltered);
      expect(
        graph.groups.find((g) => g.id === 'northwind')?.emptyWorktrees.map((w) => w.id),
      ).toEqual(['northwind-charlie']);
    });

    // A filter hides nodes, so "no node drawn" stops meaning "holds nothing".
    it.each([
      { ...noFilters(), agentStatus: 'working' as const },
      { ...noFilters(), branch: 'northwind/feat/orders' },
    ])('lists none while a filter hides nodes: %o', (filters) => {
      const agent = makeAgent({ id: 'A1', taskId: 'T1', state: 'processing' });
      const graph = deriveGraph(drawnWorld({ worktrees, tasks, agents: [agent] }), {
        filters,
      });
      expect(graph.groups.map((g) => [g.nodeIds, g.emptyWorktrees])).toEqual([[['T1'], []]]);
    });

    // The lane comes from the world here, not from a node: without it the
    // empty boxes of a project with no work on the desk would never draw.
    it('draws a lane for a project that holds only empty worktrees', () => {
      const graph = deriveGraph(drawnWorld({ worktrees, tasks }), unfiltered);
      expect(graph.groups.map((g) => [g.id, g.nodeIds, g.emptyWorktrees.map((w) => w.id)])).toEqual(
        [
          ['maelstrom', [], ['maelstrom-alpha']],
          ['northwind', ['T1'], ['northwind-bravo', 'northwind-charlie']],
        ],
      );
    });

    it('draws no such lane for a project the filter leaves out', () => {
      const graph = deriveGraph(drawnWorld({ worktrees, tasks }), {
        ...unfiltered,
        filters: { ...noFilters(), projects: ['northwind'] },
      });
      expect(graph.groups.map((g) => g.id)).toEqual(['northwind']);
    });

    it('draws no lane for a project whose only open worktree is `_main`', () => {
      const main = makeWorktree({ id: 'maelstrom-_main', project: 'maelstrom', nato: '_main' });
      const graph = deriveGraph(drawnWorld({ worktrees: [main], tasks }), unfiltered);
      expect(graph.groups.map((g) => g.id)).toEqual(['northwind']);
    });
  });

  it('filters drop nodes and the edges that dangle from them', () => {
    const world = drawnWorld({
      tasks: [
        makeTask({ id: 'T1', branch: 'feat/orders' }),
        makeTask({ id: 'T2', branch: 'feat/db', follows: ['T1'] }),
        makeTask({ id: 'T3', branch: 'feat/db', follows: ['T2'] }),
      ],
    });
    const graph = deriveGraph(world, {
      filters: { ...noFilters(), branch: 'northwind/feat/db' },
    });
    expect(graph.nodes.map((n) => n.id)).toEqual(['T2', 'T3']);
    expect(graph.edges.map((e) => e.id)).toEqual(['T2->T3']);
  });

  it('a task off the desk with no live agent is not drawn', () => {
    const drawn = makeTask({ id: 'T3', status: 'todo' });
    const world = worldWith({
      tasks: [makeTask({ id: 'T1' }), makeTask({ id: 'T2' }), drawn],
      desk: onDesk([drawn]),
      agents: [makeAgent({ id: 'a1', taskId: 'T1', state: 'exited', exitCode: 0 })],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.nodes.map((n) => n.id)).toEqual(['T3']);
  });

  it('a task off the desk is drawn while its agent is live', () => {
    const world = worldWith({
      tasks: [makeTask({ id: 'T1' }), makeTask({ id: 'T2' })],
      desk: [],
      agents: [makeAgent({ id: 'a1', taskId: 'T1', state: 'processing' })],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.nodes.map((n) => n.id)).toEqual(['T1']);
  });

  it('the project filter keeps only the picked projects and their groups', () => {
    const world = drawnWorld({
      tasks: [
        makeTask({ id: 'T1', project: 'northwind' }),
        makeTask({ id: 'T2', project: 'maelstrom' }),
        makeTask({ id: 'T3', project: 'riverbend' }),
      ],
    });
    const graph = deriveGraph(world, {
      filters: { ...noFilters(), projects: ['maelstrom', 'riverbend'] },
    });
    expect(graph.nodes.map((n) => n.id).sort()).toEqual(['T2', 'T3']);
    expect(graph.groups.map((g) => g.id).sort()).toEqual(['maelstrom', 'riverbend']);
  });

  it('the text filter keeps tasks whose id, notebook id or title holds it, whatever its case', () => {
    const world = drawnWorld({
      tasks: [
        makeTask({ id: 'northwind/NORT-7', notebookId: 'NORT-7', title: 'Add order export' }),
        makeTask({ id: 'maelstrom/MAEL-1', notebookId: 'MAEL-1', title: 'Draw the canvas' }),
      ],
    });
    const shown = (text: string) =>
      deriveGraph(world, { filters: { ...noFilters(), text } }).nodes.map((n) => n.id);
    expect(shown('ORDER')).toEqual(['northwind/NORT-7']);
    expect(shown('mael-1')).toEqual(['maelstrom/MAEL-1']);
    expect(shown('maelstrom/')).toEqual(['maelstrom/MAEL-1']);
  });

  it('a text filter hides the empty worktrees, which it cannot match', () => {
    const world = drawnWorld({
      worktrees: [makeWorktree({ id: 'northwind-bravo', nato: 'bravo' })],
      tasks: [makeTask({ id: 'T1', title: 'Add order export' })],
    });
    const graph = deriveGraph(world, { filters: { ...noFilters(), text: 'order' } });
    expect(graph.groups.map((g) => [g.id, g.nodeIds, g.emptyWorktrees])).toEqual([
      ['northwind', ['T1'], []],
    ]);
  });

  it('a node shows its own Registered PR, not one its chain registered', () => {
    const url = 'https://github.com/acme/northwind/pull/42';
    const root = makeTask({ id: 'P', notebookId: 'P', prs: [{ number: 42, url }] });
    const child = makeTask({ id: 'P.1', parent: 'P' });
    const world = worldWith({ tasks: [root, child], desk: onDesk([root, child]) });
    const byId = new Map(deriveGraph(world, unfiltered).nodes.map((n) => [n.id, n]));
    expect(cardPr(byId.get('P')!)?.number).toBe(42);
    expect(cardPr(byId.get('P.1')!)).toBeUndefined();
  });
});

describe('free agents', () => {
  const freeAgent = (over = {}) =>
    makeAgent({
      id: 'free1',
      taskId: '',
      worktreeId: 'northwind-alpha',
      state: 'processing',
      ...over,
    });

  it('a live agent with no task is a freeAgent node', () => {
    const world = worldWith({
      worktrees: [makeWorktree({ id: 'northwind-alpha', branch: 'feat/orders' })],
      agents: [freeAgent()],
      desk: [],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0]).toMatchObject({
      id: 'free1',
      kind: 'freeAgent',
      task: undefined,
      progress: expect.objectContaining({ state: 'working' }),
    });
    expect(graph.nodes[0]?.worktree?.nato).toBe('alpha');
  });

  it('an agent with a task draws as its task node, not a second node', () => {
    const world = worldWith({
      tasks: [makeTask({ id: 'T1', status: 'in-progress' })],
      agents: [makeAgent({ id: 'a1', taskId: 'T1', state: 'processing' })],
      desk: [],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.nodes.map((n) => [n.id, n.kind])).toEqual([['T1', 'task']]);
  });

  it('an exited free agent is drawn only while it is on the desk', () => {
    const exited = freeAgent({ state: 'exited', exitCode: 0 });
    const off = worldWith({ agents: [exited], desk: [] });
    expect(deriveGraph(off, unfiltered).nodes).toHaveLength(0);

    const on = worldWith({
      agents: [exited],
      desk: [makeDeskEntry({ id: deskIdForAgent('free1') })],
    });
    expect(deriveGraph(on, unfiltered).nodes.map((n) => n.id)).toEqual(['free1']);
  });

  it('a free agent takes its lane from its worktree, and one with neither takes the unnamed lane', () => {
    const world = worldWith({
      worktrees: [makeWorktree({ id: 'maelstrom-alpha', project: 'maelstrom', nato: 'alpha' })],
      agents: [
        freeAgent({ id: 'held', project: '', worktreeId: 'maelstrom-alpha' }),
        freeAgent({ id: 'lost', project: '', worktreeId: 'unread' }),
      ],
      desk: [],
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.groups.map((g) => [g.id, g.label, g.nodeIds])).toEqual([
      ['', 'No project', ['lost']],
      ['maelstrom', 'maelstrom', ['held']],
    ]);
  });

  it('the filters apply to a free agent, by the project and branch it runs in', () => {
    const world = worldWith({
      worktrees: [makeWorktree({ id: 'northwind-alpha', branch: 'feat/orders' })],
      agents: [freeAgent()],
      desk: [],
    });
    const kept = { filters: { ...noFilters(), projects: ['northwind'] } };
    expect(deriveGraph(world, kept).nodes.map((n) => n.id)).toEqual(['free1']);

    const otherProject = {
      filters: { ...noFilters(), projects: ['maelstrom'] },
    };
    expect(deriveGraph(world, otherProject).nodes).toHaveLength(0);

    const otherBranch = {
      filters: { ...noFilters(), branch: 'northwind/feat/other' },
    };
    expect(deriveGraph(world, otherBranch).nodes).toHaveLength(0);
  });

  it('the text filter matches a free agent by its id and its drawn title', () => {
    const world = worldWith({
      worktrees: [makeWorktree({ id: 'northwind-alpha', nato: 'alpha', branch: 'feat/orders' })],
      agents: [freeAgent()],
      desk: [],
    });
    const shown = (text: string) =>
      deriveGraph(world, { filters: { ...noFilters(), text } }).nodes.map((n) => n.id);
    expect(shown('FREE1')).toEqual(['free1']);
    expect(shown('alpha · feat/orders')).toEqual(['free1']);
    expect(shown('feat/db')).toEqual([]);
  });

  it("a subagent is neither its task node's agent nor a free-agent node", () => {
    const world = worldWith({
      worktrees: [makeWorktree({ id: 'northwind-alpha', branch: 'feat/orders' })],
      tasks: [makeTask({ id: 'northwind/NORT-7' })],
      agents: [
        makeAgent({ id: 'p1', taskId: 'northwind/NORT-7', state: 'idle' }),
        makeAgent({ id: 'p1.1', parent: 'p1', description: 'Scan', taskId: 'northwind/NORT-7' }),
        freeAgent(),
        makeAgent({ id: 'free1.1', parent: 'free1', description: 'Scan', taskId: '' }),
      ],
      desk: onDesk([makeTask({ id: 'northwind/NORT-7' })]),
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.nodes.map((n) => n.id).sort()).toEqual(['free1', 'northwind/NORT-7']);
    expect(graph.nodes.find((n) => n.id === 'northwind/NORT-7')?.agent?.id).toBe('p1');
  });

  it('edges stay task-only: a free agent is never an endpoint', () => {
    const world = worldWith({
      tasks: [makeTask({ id: 'T1' }), makeTask({ id: 'T2', follows: ['T1'] })],
      agents: [freeAgent()],
      desk: onDesk([makeTask({ id: 'T1' }), makeTask({ id: 'T2' })]),
    });
    const graph = deriveGraph(world, unfiltered);
    expect(graph.edges).toEqual([{ id: 'T1->T2', source: 'T1', target: 'T2' }]);
  });
});

/** An operation as the board reads it: the fields a case does not set take ordinary values. */
function op(o: Partial<Operation> & Pick<Operation, 'id' | 'kind'>): Operation {
  return {
    project: 'northwind',
    worktreeId: null,
    taskId: null,
    agentId: null,
    words: 'Working',
    state: 'running',
    startedAt: '2026-10-12T10:00:00Z',
    endedAt: null,
    seen: false,
    steps: [],
    ...o,
  };
}

const steps = (...names: string[]) =>
  names.map((name) => ({
    name,
    words: '',
    state: 'pending' as const,
    startedAt: null,
    endedAt: null,
  }));

describe('operations on the board', () => {
  const zones = (world: ReturnType<typeof worldWith>, filters = noFilters()) =>
    Object.fromEntries(deriveGraph(world, { filters }).nodes.map((n) => [n.id, nodeZone(n)]));

  it.each<[string, Operation, Record<string, string>]>([
    [
      'a running start draws an opening node in the running zone',
      op({ id: 'op1', kind: 'start', steps: steps('open_worktree', 'start_agent') }),
      { 'op:op1': 'running' },
    ],
    [
      'a plan that does not launch draws one in the next zone',
      op({ id: 'op1', kind: 'plan', steps: steps('read_issue', 'name_task', 'write_task') }),
      { 'op:op1': 'todo' },
    ],
    [
      'a refused start the user has not seen still draws',
      op({ id: 'op1', kind: 'start', state: 'refused' }),
      { 'op:op1': 'running' },
    ],
    [
      'a seen refused start draws nothing',
      op({ id: 'op1', kind: 'start', state: 'refused', seen: true }),
      {},
    ],
    ['a done start draws nothing', op({ id: 'op1', kind: 'start', state: 'done', seen: true }), {}],
  ])('%s', (_name, operation, expected) => {
    expect(zones(worldWith({ operations: [operation] }))).toEqual(expected);
  });

  it('gives way to the agent its start made, once that agent draws', () => {
    const world = worldWith({
      agents: [makeAgent({ id: 'new1', taskId: '', project: 'northwind' })],
      operations: [op({ id: 'op1', kind: 'start', agentId: 'new1' })],
    });
    expect(Object.keys(zones(world))).toEqual(['new1']);
  });

  it('hides an opening node of another project, or under a text search', () => {
    const world = worldWith({ operations: [op({ id: 'op1', kind: 'start' })] });
    expect(zones(world, { ...noFilters(), projects: ['maelstrom'] })).toEqual({});
    expect(zones(world, { ...noFilters(), text: 'export' })).toEqual({});
  });

  it('holds a task a running launch starts in the running zone, and no other', () => {
    const tasks = [makeTask({ id: 'launching' }), makeTask({ id: 'naming' })];
    const world = drawnWorld({
      tasks,
      operations: [
        op({ id: 'op1', kind: 'launch', taskId: 'launching', steps: steps('start_agent') }),
        // A create with no launch names the task and leaves it where it is.
        op({ id: 'op2', kind: 'create', taskId: 'naming', steps: steps('name_task') }),
      ],
    });
    expect(zones(world)).toEqual({ launching: 'running', naming: 'todo' });
  });

  it('keeps drawing a free agent a running Dismiss stops, off the desk', () => {
    const agent = makeAgent({ id: 'ag1', taskId: '', state: 'exited', exitCode: 0 });
    const dismissing = worldWith({
      agents: [agent],
      operations: [op({ id: 'op1', kind: 'dismiss', agentId: 'ag1' })],
    });
    expect(Object.keys(zones(dismissing))).toEqual(['ag1']);
    expect(Object.keys(zones(worldWith({ agents: [agent] })))).toEqual([]);
  });
});

describe('worktreeHolders', () => {
  const alpha = makeWorktree({ id: 'northwind-alpha', nato: 'alpha' });
  const free = makeAgent({ id: 'free-1', taskId: '', worktreeId: 'northwind-alpha' });
  const task = (running = false) => ({ kind: 'task', running });
  const holders = (parts: Parameters<typeof worldWith>[0]) =>
    Object.fromEntries(worktreeHolders(worldWith({ worktrees: [alpha], ...parts }), alpha));

  it('counts an open task on the worktree, on the desk or off it', () => {
    expect(
      holders({
        tasks: [
          makeTask({ id: 'T1', status: 'todo' }),
          makeTask({ id: 'T2', status: 'in-progress' }),
          makeTask({ id: 'T3', status: 'in-progress', actionable: false }),
        ],
        desk: [makeDeskEntry({ id: 'task:T1' })],
      }),
    ).toEqual({ 'task:T1': task(), 'task:T2': task(), 'task:T3': task() });
  });

  it('counts a done or cancelled task only while it is on the desk, and a template never off it', () => {
    expect(
      holders({
        tasks: [
          makeTask({ id: 'T1', status: 'merged' }),
          makeTask({ id: 'T2', status: 'cancelled' }),
          makeTask({ id: 'T3', status: 'merged' }),
          makeTask({ id: 'T4', status: 'template' }),
        ],
        desk: [makeDeskEntry({ id: 'task:T1' }), makeDeskEntry({ id: 'task:T2' })],
      }),
    ).toEqual({ 'task:T1': task(), 'task:T2': task() });
  });

  it('counts a task with a live agent and a desk entry once, as running', () => {
    expect(
      holders({
        tasks: [makeTask({ id: 'T1', status: 'in-progress' })],
        agents: [makeAgent({ id: 'a1', taskId: 'T1' })],
        desk: [makeDeskEntry({ id: 'task:T1' })],
      }),
    ).toEqual({ 'task:T1': task(true) });
  });

  it('counts a free agent on the desk though it has exited', () => {
    expect(
      holders({
        agents: [{ ...free, state: 'exited', exitCode: 0 }],
        desk: [makeDeskEntry({ id: 'agent:free-1' })],
      }),
    ).toEqual({ 'agent:free-1': { kind: 'agent', running: false } });
  });

  it('ignores a task on another branch, and a task with no branch on a detached worktree', () => {
    const detached = makeWorktree({ branch: '' });
    const world = worldWith({
      worktrees: [detached],
      tasks: [makeTask({ id: 'T1', branch: '' }), makeTask({ id: 'T2', branch: 'feat/other' })],
    });
    expect(worktreeHolders(world, detached).size).toBe(0);
    expect(holders({ tasks: [makeTask({ id: 'T2', branch: 'feat/other' })] })).toEqual({});
  });

  it('places a task where its agent runs, over its branch', () => {
    const bravo = makeWorktree({ id: 'northwind-bravo', nato: 'bravo', branch: 'feat/b' });
    const world = worldWith({
      worktrees: [alpha, bravo],
      tasks: [makeTask({ id: 'T1' })],
      agents: [
        makeAgent({ id: 'a1', taskId: 'T1', worktreeId: 'northwind-bravo', state: 'exited' }),
      ],
    });
    expect(worktreeHolders(world, alpha).size).toBe(0);
    expect([...worktreeHolders(world, bravo).keys()]).toEqual(['task:T1']);
  });

  it('places a task by its branch when its agent ran last in a worktree now closed', () => {
    const shelved = makeWorktree({ id: 'northwind-bravo', nato: 'bravo', isClosed: true });
    const world = worldWith({
      worktrees: [alpha, shelved],
      tasks: [makeTask({ id: 'T1', status: 'in-progress' })],
      agents: [
        makeAgent({ id: 'a1', taskId: 'T1', worktreeId: 'northwind-bravo', state: 'exited' }),
      ],
    });
    expect([...worktreeHolders(world, alpha).keys()]).toEqual(['task:T1']);
  });
});

describe('agentsOfTask', () => {
  it("lists each task's top-level agents oldest first, and skips subagents and free agents", () => {
    const world = worldWith({
      agents: [
        makeAgent({ id: 'new', taskId: 'T1', startedAt: '2026-09-03T00:00:00Z' }),
        makeAgent({ id: 'old', taskId: 'T1', startedAt: '2026-09-01T00:00:00Z' }),
        makeAgent({ id: 'old.1', taskId: 'T1', parent: 'old', startedAt: '2026-09-02T00:00:00Z' }),
        makeAgent({ id: 'other', taskId: 'T2', startedAt: '2026-09-02T00:00:00Z' }),
        makeAgent({ id: 'free', taskId: '' }),
      ],
    });
    const ids = new Map(
      [...agentsOfTask(world)].map(([task, agents]) => [task, agents.map((a) => a.id)]),
    );
    expect(ids).toEqual(
      new Map([
        ['T1', ['old', 'new']],
        ['T2', ['other']],
      ]),
    );
  });
});

describe('startsNewSession', () => {
  const ended = makeAgent({ id: 'old', taskId: 'T1', state: 'exited', exitCode: 0 });
  const follow = (status: Task['status']) => makeTask({ id: 'T0', status });
  it.each([
    ['an actionable task', makeTask({ id: 'T1', actionable: true }), [], [ended], true],
    [
      'a done task whose follows are done',
      makeTask({ id: 'T1', status: 'merged', actionable: false, follows: ['T0'] }),
      [follow('merged')],
      [ended],
      true,
    ],
    [
      'a done task whose follow is built',
      makeTask({ id: 'T1', status: 'merged', actionable: false, follows: ['T0'] }),
      [follow('built')],
      [ended],
      true,
    ],
    [
      'a done task with an unfinished follow',
      makeTask({ id: 'T1', status: 'merged', actionable: false, follows: ['T0'] }),
      [follow('in-progress')],
      [ended],
      false,
    ],
    [
      'a cancelled task',
      makeTask({ id: 'T1', status: 'cancelled', actionable: false }),
      [],
      [ended],
      false,
    ],
    [
      'a task with a live agent',
      makeTask({ id: 'T1', actionable: true }),
      [],
      [ended, makeAgent({ id: 'new', taskId: 'T1', state: 'idle' })],
      false,
    ],
  ])('%s: %s', (_name, task, others, agents, expected) => {
    const tasks = Object.fromEntries([task, ...others].map((t) => [t.id, t]));
    expect(startsNewSession(task, tasks, agents)).toBe(expected);
  });
});
