import {
  projects as mockProjects,
  readings,
  session,
  tasks as mockTasks,
  worktrees as mockWorktrees,
  type MockTask,
  type MockWorktree,
} from '../../brand/mockups/desk-data.js';
import { about } from '../../brand/mockups/views-data.js';
import type { Attention, AttentionKind } from '../protocol/attention';
import { deskIdForAgent } from '../protocol/deskId';
import type { Document } from '../protocol/documents';
import type {
  Agent,
  AgentState,
  Comm,
  MetricsSample,
  PrState,
  Task,
  Worktree,
} from '../protocol/entities';
import {
  makeAgent,
  makeAttention,
  makeDeskEntry,
  makeDocument,
  makeProject,
  makeTask,
  makeWorktree,
  onDesk,
  worldWith,
} from './fixtures';
import { fakeSystem } from './fakeServer';
import { seedMachineUsage } from './machineUsage';
import { mockupChanges, mockupPlan, mockupTranscript, mockupWaits } from './mockupPanel';
import { comm, T, type Seed } from './seedWorld';

/**
 * The desk of the mockups in `brand/mockups/desk-data.js`, as a fake world. The
 * fidelity check draws the app and the mockup from the same tasks. Each mockup
 * state becomes the task status, agent and attention item that `progressOf`
 * reads as the same node state, in the same zone.
 *
 * With `asks`, the desk is the mockups' second session state (`session=asks`): the
 * session's agent waits on its plan review, and a permission and a question wait behind it.
 */
export function mockupWorld({ asks = false }: { asks?: boolean } = {}): Seed {
  const worktrees = new Map(mockWorktrees.map((w) => [w.key, worktreeOf(w)]));
  const sourceTasks = asks ? mockTasks.map(asksState) : mockTasks;
  const comms = commsOf(sourceTasks);
  const tasks: Task[] = [];
  const agents: Agent[] = [];
  const attention: Attention[] = [];
  const documents: Document[] = [];

  sourceTasks.forEach((t, i) => {
    const worktree = t.worktree ? worktrees.get(t.worktree) : undefined;
    const agentId = t.id === session.task ? session.agent : `ag${String(i).padStart(6, '0')}`;
    const agent = agentOf(t, agentId, worktree);
    if (t.free) {
      // A free agent has no task.
      if (agent) agents.push(agent);
      return;
    }
    const task = taskOf(t, i, worktree, comms);
    tasks.push(task);
    if (!agent) return;
    agents.push({ ...agent, taskId: task.id });
    if (worktree) worktree.sessionCount = 1;
    if (t.state !== 'attention') return;
    const kind = waitOf(t.wait).kind;
    const documentId = kind === 'document_review' ? `doc-${agentId}` : null;
    if (documentId) {
      documents.push(
        makeDocument({
          id: documentId,
          agentId,
          taskId: task.id,
          kind: 'other',
          title: t.title,
          markdown: `# ${t.title}\n\n${t.note ?? ''}\n`,
          source: { type: 'draft_file', fileId: documentId, filename: '.drafts/mockups.md' },
        }),
      );
    }
    attention.push(
      makeAttention({
        id: `att-${agentId}`,
        kind,
        agentId,
        taskId: task.id,
        documentId,
        requestId: kind === 'document_review' ? null : `req-${agentId}`,
        summary: t.wait ?? 'Needs you',
        raisedAt: T(5),
      }),
    );
  });

  // A built task's clean-up is its PR's state: a conflict, or a failed CI run.
  for (const t of sourceTasks) {
    const worktree = t.worktree ? worktrees.get(t.worktree) : undefined;
    if (worktree && t.zone === 'built' && t.trouble) worktree.prState = TROUBLE_PR[t.trouble];
  }

  const world = worldWith({
    projects: mockProjects.map((p) => makeProject({ id: p.id, name: p.id })),
    worktrees: [...worktrees.values()],
    tasks,
    agents,
    attention,
    documents,
    desk: [
      ...onDesk(tasks),
      ...agents.filter((a) => !a.taskId).map((a) => makeDeskEntry({ id: deskIdForAgent(a.id) })),
    ],
  });
  for (const c of comms.values()) world.comms[c.id] = c;

  // The panel: the session's task has its plan, and its worktree has the changeset.
  const sessionTask = tasks.find((t) => t.notebookId === session.task)!;
  const plan = mockupPlan(sessionTask.id);
  world.documents[plan.latest.id] = plan.latest;
  world.earlierVersions[plan.latest.id] = plan.earlier;
  const sessionWorktree = agents.find((a) => a.id === session.agent)!.worktreeId;
  world.changes[sessionWorktree] = mockupChanges();
  const transcript = mockupTranscript();
  if (asks) {
    const { said, waits } = mockupWaits(plan.latest.id);
    transcript.items.push(...said, ...waits.map((w) => w.item));
    const agent = world.agents[session.agent]!;
    world.agents[session.agent] = {
      ...agent,
      pendingRequestIds: waits.map((w) => w.item.requestId),
    };
    // The plan review's attention item is the loop's; the other waits raise their own.
    for (const [i, w] of waits.entries()) {
      const id = i === 0 ? `att-${session.agent}` : `att-${session.agent}-${w.kind}`;
      world.attention[id] = makeAttention({
        id,
        kind: w.kind,
        agentId: session.agent,
        taskId: agent.taskId,
        documentId: w.kind === 'plan_review' ? plan.latest.id : null,
        requestId: w.item.requestId,
        summary: w.summary,
        raisedAt: T(i === 0 ? 5 : 1),
      });
    }
  }
  // The About box: the release and the hosts of `views-data.js`.
  const [own, ...remotes] = about.hosts;
  const version = { tag: about.version, commit: about.release.split('-').at(-1)!, dirty: false };
  world.system = { ...world.system, version, updateChannel: about.channel };
  for (const remote of remotes) world.remoteSystems[remote.name] = { ...fakeSystem(), version };
  world.host = {
    ...world.host!,
    name: own!.name,
    cmux: true,
    usage: usageOf(readings.detail),
    remoteHosts: [...new Set(mockWorktrees.flatMap((w) => (w.host ? [w.host] : [])))].map(
      (name) => ({ name, online: true, since: T(60), reason: '', cmux: true, ssh: false }),
    ),
  };
  return {
    world,
    transcripts: { [session.agent]: transcript },
    metrics: samplesOf(own!.load),
    machineUsage: seedMachineUsage(),
    hostMetrics: Object.fromEntries(remotes.map((r) => [r.name, samplesOf(r.load)])),
  };
}

const GIB = 1024 ** 3;

/** A host's history from its CPU load: one sample a minute and a quarter, to the seed's time. */
function samplesOf(load: number[]): MetricsSample[] {
  return load.map((cpu, i) => ({
    at: T(((load.length - 1 - i) * 5) / 4),
    cpuPercent: cpu,
    cpuCount: 16,
    memoryUsedBytes: Math.round((0.3 + cpu / 250) * 64 * GIB),
    memoryTotalBytes: 64 * GIB,
    cpuTemperatureC: null,
    gates: [],
  }));
}

/** The PR state of each clean-up a built task needs. */
const TROUBLE_PR: Record<NonNullable<MockTask['trouble']>, PrState> = {
  Conflict: 'conflict',
  'CI failed': 'ci-failed',
};

/** The PR state of each mockup PR state. An open PR with no clean-up is ready to merge. */
const PR_STATE: Record<NonNullable<MockWorktree['pr']>[1], PrState> = {
  open: 'ready',
  'ci-running': 'ci-running',
  merged: 'merged',
  conflict: 'conflict',
};

/** The command that puts a task in each mockup phase. `phaseForCommand` reads it back. */
const COMMAND: Record<NonNullable<MockTask['phase']>, string> = {
  shape: 'shape',
  plan: 'plan-next-step',
  build: '',
  land: 'watch-pr',
  chat: '',
};

const prUrl = (project: string, number: number) =>
  `https://github.com/acme/${project}/pull/${number}`;

/** A worktree on a remote host carries the host's Id prefix. */
function worktreeOf(w: MockWorktree): Worktree {
  const folder = `${w.project}-${w.name}`;
  const pr = w.pr;
  return makeWorktree({
    id: w.host ? `${w.host}:${folder}` : folder,
    project: w.project,
    nato: w.name,
    path: `/Users/dev/Projects/${w.project}/${folder}`,
    // A detached worktree has no branch.
    branch: w.branch ?? '',
    dirtyFiles: w.dirty ?? 0,
    localCommits: w.ahead ?? 0,
    pushedCommits: pr ? (w.ahead ?? 1) : null,
    prNumber: pr ? pr[0] : null,
    prCommits: pr ? (w.ahead ?? 1) : null,
    prUrl: pr ? prUrl(w.project, pr[0]) : '',
    prState: pr ? PR_STATE[pr[1]] : '',
    prMergedAt: pr?.[1] === 'merged' ? T(600) : '',
  });
}

/** One comm per Comm codename, linked from the tasks that name it. */
function commsOf(tasks: MockTask[]): Map<string, Comm> {
  const comms = new Map<string, Comm>();
  for (const t of tasks) {
    if (!t.comm || comms.has(t.comm)) continue;
    comms.set(
      t.comm,
      comm({
        id: `comm-${t.comm.toLowerCase()}`,
        title: `${t.comm} update`,
        codename: t.comm,
        project: t.project,
      }),
    );
  }
  return comms;
}

/**
 * The task of a mockup task. The status gives the zone: todo before the run,
 * in-progress while it runs, built in the built zone and merged when done. A
 * todo task is actionable in the Next zone only. A stopped task is actionable,
 * so `progressOf` reads it as stopped and not as parked.
 */
function taskOf(
  t: MockTask,
  index: number,
  worktree: Worktree | undefined,
  comms: Map<string, Comm>,
): Task {
  const status: Task['status'] =
    t.zone === 'done'
      ? 'merged'
      : t.zone === 'built'
        ? 'built'
        : t.zone === 'running'
          ? 'in-progress'
          : 'todo';
  const pr = worktree?.prNumber;
  const registered = pr && (t.zone === 'built' || t.zone === 'done');
  return makeTask({
    id: `${t.project}/${t.id}`,
    notebookId: t.id,
    project: t.project,
    title: t.title,
    status,
    command: COMMAND[t.phase ?? 'build'],
    // The branch is what finds the worktree of a task with no agent.
    branch: worktree?.branch ?? '',
    follows: t.follows ? [`${t.project}/${t.follows}`] : [],
    prs: registered ? [{ number: pr, url: prUrl(t.project, pr) }] : [],
    actionable: t.zone === 'next' || t.zone === 'running',
    // Older first, so the desk keeps the mockup's order.
    created: T(2000 - index),
    updated: T(2000 - index),
    startedAt: status === 'todo' ? '' : T(600),
    landing: status === 'merged' ? { status: 'done', envs: {} } : null,
    comms: t.comm ? [comms.get(t.comm)!.id] : [],
  });
}

/** A task of the asks state: the session's task waits on its plan review, as `kit.js` draws it. */
function asksState(t: MockTask): MockTask {
  if (t.id !== session.task) return t;
  const { decision } = session;
  return { ...t, state: 'attention', phase: 'plan', wait: decision.wait, note: decision.note };
}

/** The agent of a mockup task, or undefined for a state with no agent. */
function agentOf(t: MockTask, id: string, worktree: Worktree | undefined): Agent | undefined {
  const state = agentStateOf(t);
  if (!state) return undefined;
  const note = t.note ?? '';
  return makeAgent({
    id,
    session: `sess-${id}`,
    state,
    taskId: '',
    project: t.project,
    worktreeId: worktree?.id ?? '',
    cwd: worktree?.path ?? `/Users/dev/Projects/${t.project}`,
    startedAt: T(90),
    lastNote: note,
    lastNoteAt: note ? T(2) : '',
    // An idle agent with something said is unanswered. It waits since `since`.
    lastMessage: t.state === 'unanswered' || t.state === 'attention' ? note : '',
    lastMessageAt: t.state === 'unanswered' ? T(minutesOf(t.since)) : '',
    // An unobserved exit: the node says "Stopped", not "Finished".
    exitCode: null,
    pendingRequestIds:
      t.state === 'attention' && state.startsWith('awaiting-') ? [`req-${id}`] : [],
    costUsd: 1.2,
    totalTokens: 180_000,
    contextTokens: 64_000,
  });
}

/**
 * The agent state of each mockup state. A working task in the built zone is a
 * finalising agent on a built task. A stopped task in the built zone keeps its
 * exited agent, but a built task with no live agent draws as awaiting merge.
 */
function agentStateOf(t: MockTask): AgentState | undefined {
  switch (t.state) {
    case 'working':
      return 'processing';
    case 'unanswered':
      return 'idle';
    case 'attention':
      return waitOf(t.wait).agent;
    case 'stopped':
      return 'exited';
    case 'queued':
    case 'built':
    case 'done':
      return undefined;
  }
}

/** The attention item and the agent state of each wait. A document review leaves the agent idle. */
function waitOf(wait: string | undefined): { kind: AttentionKind; agent: AgentState } {
  const words = (wait ?? '').toLowerCase();
  if (words.includes('plan')) return { kind: 'plan_review', agent: 'awaiting-plan-review' };
  if (words.includes('permission')) return { kind: 'permission', agent: 'awaiting-permission' };
  if (words.includes('question')) return { kind: 'question', agent: 'awaiting-question' };
  return { kind: 'document_review', agent: 'idle' };
}

/** The minutes in a mockup age such as "2 h" or "1 d". */
function minutesOf(since: string | undefined): number {
  const match = /^(\d+)\s*(m|h|d)$/.exec(since ?? '');
  if (!match) return 5;
  return Number(match[1]) * { m: 1, h: 60, d: 1440 }[match[2] as 'm' | 'h' | 'd'];
}

/** The usage reading of the top bar: "5 h window 42% · week 18% · …". */
function usageOf(detail: string) {
  const percent = (re: RegExp) => Number(re.exec(detail)?.[1] ?? 0) / 100;
  const now = Date.now();
  const resetsIn = (hours: number) => Math.round(now / 1000 + hours * 3600);
  return {
    fiveHour: { utilization: percent(/window (\d+)%/), resetsAt: resetsIn(3) },
    sevenDay: { utilization: percent(/week (\d+)%/), resetsAt: resetsIn(4 * 24) },
    at: new Date(now).toISOString(),
  };
}
