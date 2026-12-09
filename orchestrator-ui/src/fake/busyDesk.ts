import { deskIdForTask } from '../protocol/deskId';
import type { Agent, Task, Worktree } from '../protocol/entities';
import {
  makeAgent,
  makeAttention,
  makeProject,
  makeTask,
  makeWorktree,
  worldWith,
} from './fixtures';
import { comm, T, type Seed } from './seedWorld';

/** One running node of the busy desk: a task on a worktree, with an agent. */
interface RunSpec {
  project: string;
  title: string;
  nato: string;
  agent: Partial<Agent>;
  worktree?: Partial<Worktree>;
  task?: Partial<Task>;
}

const RUNNING: RunSpec[] = [
  {
    project: 'askastro',
    title: 'Content transfer: every content type',
    nato: 'alpha',
    agent: { state: 'exited', exitCode: null, host: 'cobalt' },
    worktree: { id: 'cobalt:askastro-alpha' },
    task: { comms: ['sovereign'] },
  },
  {
    project: 'askastro',
    title: 'Clean up images after registry.sminn.ee / linode is retired',
    nato: 'uniform',
    agent: { state: 'exited', exitCode: null },
    task: { comms: ['skylift'] },
  },
  {
    project: 'askastro',
    title: 'Stub integration: Figured',
    nato: 'echo',
    agent: { state: 'idle' },
  },
  {
    project: 'askastro',
    title: 'MCP connector: Claude reads and writes Ask Astro data, and asks Ask Astro',
    nato: 'victor',
    agent: { state: 'idle' },
    worktree: { gate: { jobId: 'g1', state: 'running', gate: 'test', queuePosition: null } },
  },
  {
    project: 'harpsicord',
    title: 'Effects chain: chorus, distortion and reverb, each with on/off and dry/wet',
    nato: 'alpha',
    agent: { state: 'idle' },
    worktree: { prNumber: 5, prUrl: 'https://github.com/acme/harpsicord/pull/5', prState: 'ready' },
    task: { prs: [{ number: 5, url: 'https://github.com/acme/harpsicord/pull/5' }] },
  },
  {
    project: 'harpsicord',
    title: 'MIDI learn for every knob',
    nato: 'bravo',
    agent: { state: 'awaiting-question', pendingRequestIds: ['q1'] },
  },
  {
    project: 'tangier',
    title: 'tangier deploy waits on and rolls back',
    nato: 'alpha',
    agent: { state: 'processing' },
  },
  {
    project: 'tangier',
    title: 'Gate weights in the queue',
    nato: 'bravo',
    agent: { state: 'awaiting-permission', pendingRequestIds: ['p1'], waitingOn: 'Bash: rm' },
  },
  {
    project: 'tangier',
    title: 'Keep a local pass across a rebase',
    nato: 'charlie',
    agent: { state: 'awaiting-plan-review', pendingRequestIds: ['r1'] },
  },
];

const PROJECTS = ['askastro', 'harpsicord', 'tangier'];

/** Short titles for the zones the screen does not open on. */
const WORDS = [
  'Retry the import',
  'Sort the lane heads',
  'Trim the log',
  'Cache the reading',
  'Name the hosts',
  'Drop the old flag',
  'Split the store',
  'Fold the menu',
  'Page the history',
  'Mark the drift',
  'Read the config',
  'Bind the port',
];

/**
 * A desk as busy as a real one: three lanes, a run zone with stops, idles, a gate, a PR and
 * comms, and three asks, over full queued, next, built and done zones. Drawn on a phone.
 */
export function busyDesk(): Seed {
  const tasks: Task[] = [];
  const worktrees: Worktree[] = [];
  const agents: Agent[] = [];
  RUNNING.forEach((spec, i) => {
    const id = `RUN-${i + 1}`;
    const worktreeId = spec.worktree?.id ?? `${spec.project}-${spec.nato}`;
    tasks.push(
      makeTask({
        id,
        notebookId: id,
        project: spec.project,
        title: spec.title,
        status: 'in-progress',
        branch: `feat/run-${i + 1}`,
        created: T(300 - i),
        ...spec.task,
      }),
    );
    worktrees.push(
      makeWorktree({
        project: spec.project,
        nato: spec.nato,
        path: `/Users/dev/Projects/${spec.project}/${worktreeId}`,
        branch: `feat/run-${i + 1}`,
        ...spec.worktree,
        id: worktreeId,
      }),
    );
    agents.push(
      makeAgent({
        id: `agent-run-${i + 1}`,
        session: `sess-run-${i + 1}`,
        taskId: id,
        project: spec.project,
        worktreeId,
        ...spec.agent,
      }),
    );
  });
  const fill = (prefix: string, count: number, over: Partial<Task>) => {
    for (let i = 0; i < count; i++) {
      const id = `${prefix}-${i + 1}`;
      tasks.push(
        makeTask({
          id,
          notebookId: id,
          project: PROJECTS[i % PROJECTS.length],
          title: `${WORDS[i % WORDS.length]} ${Math.floor(i / WORDS.length) + 1}`,
          branch: `feat/${id.toLowerCase()}`,
          ...over,
        }),
      );
    }
  };
  fill('Q', 59, { status: 'todo', actionable: false });
  fill('NEXT', 84, { status: 'todo', actionable: true });
  fill('BUILT', 10, { status: 'built', landing: { status: 'done', envs: {} } });
  fill('DONE', 1, { status: 'merged', done: true, landing: { status: 'done', envs: {} } });
  const attention = agents
    .filter((a) => a.pendingRequestIds.length > 0)
    .map((a, i) =>
      makeAttention({
        id: `att-${i + 1}`,
        kind: 'question',
        agentId: a.id,
        taskId: a.taskId,
        requestId: a.pendingRequestIds[0],
        raisedAt: T(5 + i),
      }),
    );
  const world = worldWith({
    projects: PROJECTS.map((id) => makeProject({ id, name: id })),
    worktrees,
    tasks,
    agents,
    attention,
    desk: tasks.map((t) => ({ id: deskIdForTask(t.id), addedAt: T(400) })),
  });
  world.comms = {
    sovereign: comm({
      id: 'sovereign',
      title: 'Content moves to the new store',
      codename: 'Sovereign',
    }),
    skylift: comm({ id: 'skylift', title: 'The old registry goes', codename: 'Skylift' }),
  };
  // Dated from the page load: the app reads the real clock.
  const now = Date.now();
  world.host = {
    ...world.host!,
    usage: {
      fiveHour: { utilization: 0.3, resetsAt: Math.round(now / 1000 + 3 * 3600) },
      sevenDay: { utilization: 0.62, resetsAt: Math.round(now / 1000 + 5 * 24 * 3600) },
      at: new Date(now).toISOString(),
    },
    remoteHosts: [
      { name: 'cobalt', online: true, since: T(9), reason: '', cmux: true, ssh: false },
    ],
  };
  return { world, transcripts: {} };
}
