import type { Attention } from '../protocol/attention';
import type { Agent, Phase, Task, Worktree } from '../protocol/entities';
import type { NodeState } from '../protocol/progress';
import { phaseForTask } from '../protocol/phase';
import { progressOf } from '../protocol/progress';
import type { GraphNode } from '../selectors/graph';

/**
 * Nodes to look at without a server.
 *
 * The node's hardest problems are visual — whether a stopped run reads as
 * quieter than an idle one without reading as finished, whether the drained
 * phase bar still names its phase — and jsdom computes no layout, so tests
 * cannot answer them. These nodes let a story draw the real component in every
 * state, side by side, in both colour schemes.
 *
 * Every node is built through `progressOf`, never a hand-written `Progress`:
 * a hand-written one could draw a state the code cannot produce.
 */

function task(over: Partial<Task> = {}): Task {
  return {
    id: 'MAEL-40',
    notebookId: 'MAEL-40',
    project: 'maelstrom',
    title: 'Tell a stopped agent from an idle one',
    status: 'in-progress',
    command: '',
    mode: 'auto',
    branch: 'feat/idle-vs-stopped',
    parent: '',
    follows: [],
    priority: 'medium',
    model: '',
    executeModel: '',
    prs: [],
    postMerge: '',
    done: false,
    content: '',
    log: [],
    created: '2026-09-07T09:00:00Z',
    updated: '2026-09-08T11:00:00Z',
    actionable: true,
    startedAt: '',
    landing: null,
    comms: [],
    schedule: '',
    trigger: '',
    lastRun: '',
    scheduleZone: '',
    sessions: [],
    ...over,
  };
}

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: 'f0a6f965',
    parent: '',
    description: '',
    state: 'processing',
    session: 'sess-1',
    cwd: '/Users/dev/Projects/maelstrom/maelstrom-kilo',
    model: 'claude-opus-5',
    permissionMode: 'auto',
    waitingOn: '',
    lastMessage: '',
    lastMessageAt: '',
    lastNote: '',
    lastNoteAt: '',
    startedAt: '',
    costUsd: 4.2,
    totalTokens: 148_000,
    subagentTokens: 0,
    contextTokens: 62_400,
    taskId: 'MAEL-40',
    project: 'maelstrom',
    worktreeId: 'maelstrom-kilo',
    exitCode: null,
    pendingRequestIds: [],
    pid: 4711,
    backgroundShells: [],
    harness: 'claude',
    host: '',
    parentUrl: '',
    foreman: false,
    ...over,
  };
}

function worktree(over: Partial<Worktree> = {}): Worktree {
  return {
    id: 'maelstrom-kilo',
    project: 'maelstrom',
    nato: 'kilo',
    path: '/Users/dev/Projects/maelstrom/maelstrom-kilo',
    branch: 'feat/idle-vs-stopped',
    isClosed: false,
    dirtyFiles: 0,
    localCommits: 0,
    prNumber: null,
    prCommits: null,
    pushedCommits: null,
    prUrl: '',
    prState: '',
    prDraft: false,
    prMergedAt: '',
    prMatch: '',
    prStale: false,
    prAutoMerge: false,
    prAutoMergeAllowed: false,
    appUrl: '',
    appRunning: false,
    env: { state: 'stopped', services: [] },
    sessionCount: 1,
    shellUrl: '',
    sshTarget: '',
    gate: null,
    ...over,
  };
}

/** One node, its progress read by the same function the board reads it with. */
function node(over: {
  id?: string;
  task?: Task | undefined;
  agent?: Agent | undefined;
  worktree?: Worktree;
}): GraphNode {
  const t = 'task' in over ? over.task : task();
  const a = 'agent' in over ? over.agent : agent();
  const wt = over.worktree ?? worktree();
  return {
    id: over.id ?? t?.id ?? a?.id ?? 'node',
    kind: t ? 'task' : 'freeAgent',
    task: t,
    agent: a,
    worktree: wt,
    progress: progressOf(t, a, [], wt.gate),
    // Read from the task, never set by hand: a free agent has no task and so
    // no phase, exactly as `deriveGraph` has it.
    phase: t ? phaseForTask(t, a) : null,
    groupId: 'maelstrom',
    attention: [],
    reason: '',
  };
}

/**
 * A node per state, in the order the operator meets them: waiting, then
 * running, then ended. The pair this set exists to separate — `idle` and
 * `stopped` — sits adjacent on purpose.
 */
export const byState: { state: NodeState; label: string; node: GraphNode }[] = [
  {
    state: 'queued',
    label: 'Waiting on other work',
    node: node({ task: task({ status: 'todo', actionable: false }), agent: undefined }),
  },
  {
    state: 'ready',
    label: 'Waiting on the operator',
    node: node({ task: task({ status: 'todo' }), agent: undefined }),
  },
  { state: 'working', label: 'A turn in flight', node: node({}) },
  {
    state: 'needs-attention',
    label: 'Blocked on the operator',
    node: needsAttention(),
  },
  {
    state: 'unanswered',
    label: 'Turn ended with a message, task unfinished',
    node: node({
      agent: agent({
        state: 'idle',
        lastMessage: 'Two defaults are plausible. Which do you want?',
        lastMessageAt: '2026-09-08T10:40:00Z',
      }),
    }),
  },
  {
    state: 'idle',
    label: 'Process up, nothing said yet',
    node: node({ agent: agent({ state: 'idle' }) }),
  },
  {
    state: 'stopped',
    label: 'Process ended, a resume brings it back',
    node: node({ agent: agent({ state: 'exited', exitCode: 0 }) }),
  },
  {
    state: 'finalising',
    label: 'Task closed, an agent still carries the PR',
    node: node({
      task: task({ status: 'merged', done: true }),
      agent: agent({ state: 'processing' }),
    }),
  },
  {
    state: 'awaiting-merge',
    label: 'PR pushed, nothing works on it, the operator merges',
    node: node({ task: task({ status: 'built' }), agent: agent({ state: 'idle' }) }),
  },
  {
    state: 'done',
    label: 'Settled',
    node: node({ task: task({ status: 'merged', done: true }), agent: undefined }),
  },
  {
    state: 'cancelled',
    label: 'Terminal, not a success',
    node: node({ task: task({ status: 'cancelled' }), agent: undefined }),
  },
  {
    state: 'exited',
    label: 'A fault: exited non-zero',
    node: node({ agent: agent({ state: 'exited', exitCode: 1 }) }),
  },
];

/**
 * The one state that needs an open attention item to reach it. The item rides
 * on `attention` and `reason` as well as `progress`: `deriveGraph` fills all
 * three from the same item, so a node carrying only the progress would draw a
 * shape the board cannot produce -- the state words in place of the reason line.
 */
function needsAttention(): GraphNode {
  const t = task();
  const a = agent({ state: 'awaiting-permission', pendingRequestIds: ['req-1'] });
  const attention: Attention[] = [
    {
      id: 'att-1',
      kind: 'permission',
      taskId: t.id,
      agentId: a.id,
      documentId: null,
      requestId: 'req-1',
      summary: 'Run the full suite unsandboxed',
      raisedAt: '2026-09-08T11:02:00Z',
      // `isOpen` reads null, not empty: an item is open until it is cleared.
      clearedAt: null,
    },
  ];
  return {
    ...node({ task: t, agent: a }),
    progress: progressOf(t, a, attention, null),
    attention,
    reason: attention[0]!.summary,
  };
}

/** The pair the split exists for, drawn from one worktree so only state differs. */
export const idle = byState.find((n) => n.state === 'idle')!;
export const stopped = byState.find((n) => n.state === 'stopped')!;

/**
 * One stopped node per phase. The phase bar drains to `--phase-dormant`, and
 * this is the set that shows whether it still names its phase after draining.
 */
export const stoppedByPhase: { phase: Phase; node: GraphNode }[] = (
  [
    ['shape', 'shape'],
    ['plan', 'plan-next-step'],
    ['build', ''],
    ['land', 'watch-pr'],
  ] as const
).map(([phase, command]) => ({
  phase,
  node: node({
    id: `stopped-${phase}`,
    task: task({ command }),
    agent: agent({ state: 'exited', exitCode: 0 }),
  }),
}));

/**
 * An agent that ended its turn on `tangier gate run` exit 3, with its gate job
 * running and then queued. Each reads working, not unanswered.
 */
export const gated: { label: string; node: GraphNode }[] = (
  [
    ['running', { jobId: '43', state: 'running', gate: 'test', queuePosition: null }],
    ['queued', { jobId: '44', state: 'queued', gate: null, queuePosition: 2 }],
  ] as const
).map(([label, gate]) => ({
  label,
  node: node({
    id: `gated-${label}`,
    agent: agent({ state: 'idle', lastMessage: 'The gates run in the background.' }),
    worktree: worktree({ gate }),
  }),
}));

/**
 * Nodes that feed comms: one, then three, then one with a long two-word codename. The story
 * seeds the comms on its fake server. Check the chip holds the
 * meta row at 220px and cuts a long codename before it pushes out the id.
 */
export const withComms: { label: string; node: GraphNode }[] = [
  { label: 'one comm', comms: ['c1'] },
  { label: 'three comms', comms: ['c1', 'c2', 'c3'] },
  { label: 'a long codename', comms: ['c-long'] },
].map(({ label, comms }) => ({
  label,
  node: node({ id: `MAEL-40-${comms.length}`, task: task({ comms }) }),
}));
