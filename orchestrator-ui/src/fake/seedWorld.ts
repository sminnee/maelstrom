import type { Attention } from '../protocol/attention';
import { deskIdForAgent, deskIdForTask } from '../protocol/deskId';
import type { Document } from '../protocol/documents';
import type {
  Agent,
  Comm,
  CommUpdate,
  GateJob,
  GateState,
  MetricsSample,
  Project,
  Task,
  TaskLanding,
  Worktree,
} from '../protocol/entities';
import type { AgentId } from '../protocol/ids';
import { doneStatuses, isTerminal } from '../protocol/entities';
import { isActionable } from '../protocol/phase';
import type { Transcript, TranscriptItem } from '../protocol/transcript';
import { fakeSystem, type FakeWorld } from './fakeServer';

/** The seed is stamped before this moment. */
export const SEED_TIME = '2026-09-02T09:00:00.000Z';

export interface Seed {
  world: FakeWorld;
  transcripts: Record<AgentId, Transcript>;
  /** The machine metrics history the fake's metrics socket opens with; none when absent. */
  metrics?: MetricsSample[];
  /** A remote host's own history, by name; a host with none shares `metrics`. */
  hostMetrics?: Record<string, MetricsSample[]>;
}

/** A moment `minutesAgo` before {@link SEED_TIME}. Exported so a test can
 *  name the same instant the seed stamped. */
export const T = (minutesAgo: number) =>
  new Date(Date.parse(SEED_TIME) - minutesAgo * 60_000).toISOString();

function gateJob(
  id: string,
  state: GateJob['state'],
  worktree: string | null,
  minutesAgo: number,
  gates: [string, GateState['state']][],
  usage: GateJob['usage'],
): GateJob {
  return {
    id,
    state,
    queuePosition: null,
    worktree,
    path: worktree ? `/Users/dev/Projects/${worktree.split('-')[0]}/${worktree}` : '',
    head: `${id}c0ffee${id}`.padEnd(40, '0'),
    dirty: false,
    started: T(minutesAgo),
    usage,
    gates: gates.map(([name, gateState]) => ({ name, state: gateState })),
  };
}

function project(id: string, hasLinear = false, taskSkills: Project['taskSkills'] = []): Project {
  return {
    id,
    name: id,
    hasLinear,
    warnings: [],
    taskSkills,
    repoUrl: `https://github.com/example/${id}`,
    links: [{ label: 'Live', url: `https://${id}.example.com` }],
  };
}

function worktree(
  project: string,
  nato: string,
  over: Partial<Omit<Worktree, 'id' | 'project' | 'nato'>> = {},
): Worktree {
  // `_main` takes no project prefix, in its folder name or its id — see
  // `get_worktree_folder_name`.
  const folder = nato === '_main' ? '_main' : `${project}-${nato}`;
  return {
    id: folder,
    project,
    nato,
    path: `/Users/dev/Projects/${project}/${folder}`,
    branch: '',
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
    sessionCount: 0,
    shellUrl: '',
    sshTarget: `dev@monolith.ts.net:/Users/dev/Projects/${project}/${folder}`,
    gate: null,
    ...over,
  };
}

interface TaskSpec {
  id: string;
  project: string;
  title: string;
  status: Task['status'];
  branch: string;
  command?: string;
  parent?: string;
  follows?: string[];
  createdMinutesAgo?: number;
  content?: string;
  /** The Registered PR's number; its URL is built from the project. */
  prNumber?: number;
  /** The task's landing; a done task with none given has reached `done` alone. */
  landing?: TaskLanding | null;
  comms?: string[];
}

export function task(spec: TaskSpec): Task {
  const command = spec.command ?? '';
  const created = T(spec.createdMinutesAgo ?? 120);
  return {
    id: spec.id,
    // One project space, so a notebook id is already unique here; the real
    // server qualifies its own with the project.
    notebookId: spec.id,
    project: spec.project,
    title: spec.title,
    status: spec.status,
    command,
    mode: command === '' ? 'auto' : 'normal',
    branch: spec.branch,
    parent: spec.parent ?? '',
    follows: spec.follows ?? [],
    priority: 'medium',
    model: '',
    executeModel: '',
    prs: spec.prNumber
      ? [
          {
            number: spec.prNumber,
            url: `https://github.com/acme/${spec.project}/pull/${spec.prNumber}`,
          },
        ]
      : [],
    postMerge: '',
    sensitive: false,
    done: doneStatuses('').includes(spec.status),
    content: spec.content ?? `# ${spec.title}\n\n${spec.title} for ${spec.project}.\n`,
    log: [],
    created,
    updated: created,
    actionable: false,
    startedAt: '',
    landing:
      spec.landing !== undefined
        ? spec.landing
        : spec.status === 'built' || doneStatuses('').includes(spec.status)
          ? { status: 'done', envs: {} }
          : null,
    comms: spec.comms ?? [],
    schedule: '',
    trigger: '',
    lastRun: '',
    scheduleZone: '',
    sessions: [],
  };
}

interface CommSpec {
  id: string;
  title: string;
  content?: string;
  recipients?: string[];
  category?: string;
  project?: string;
  codename?: string;
  createdMinutesAgo?: number;
  /** Left out for an open comm. */
  closedMinutesAgo?: number;
  updates?: CommUpdate[];
}

/**
 * A comm with no linked tasks. The fake server derives `taskIds` and `queued` from the
 * tasks' `comms`, as the real one does, so a seed names a link on the task.
 */
export function comm(spec: CommSpec): Comm {
  return {
    id: spec.id,
    title: spec.title,
    content: spec.content ?? '',
    recipients: spec.recipients ?? [],
    category: spec.category ?? '',
    project: spec.project ?? '',
    codename: spec.codename ?? '',
    createdAt: T(spec.createdMinutesAgo ?? 600),
    closedAt: spec.closedMinutesAgo === undefined ? '' : T(spec.closedMinutesAgo),
    taskIds: [],
    queued: [],
    updates: spec.updates ?? [],
  };
}

function agent(id: string, t: Task, worktreeId: string, over: Partial<Agent> = {}): Agent {
  return {
    id,
    parent: '',
    description: '',
    state: 'processing',
    session: `sess-${id}`,
    cwd: `/Users/dev/Projects/${t.project}/${worktreeId}`,
    model: 'claude-opus-5',
    permissionMode: 'normal',
    waitingOn: '',
    lastMessage: '',
    lastMessageAt: '',
    lastNote: '',
    lastNoteAt: '',
    startedAt: '',
    costUsd: 0.42,
    totalTokens: 42_000,
    subagentTokens: 0,
    contextTokens: 24_500,
    lastRequestAt: '',
    taskId: t.id,
    project: t.project,
    worktreeId,
    exitCode: null,
    pendingRequestIds: [],
    pid: null,
    backgroundShells: [],
    harness: 'claude',
    host: '',
    parentUrl: '',
    foreman: false,
    ...over,
  };
}

/** An agent with no task: started by hand, so no task session id links it. */
function freeAgent(
  id: string,
  project: string,
  worktreeId: string,
  over: Partial<Agent> = {},
): Agent {
  return {
    id,
    parent: '',
    description: '',
    state: 'processing',
    session: `sess-${id}`,
    cwd: `/Users/dev/Projects/${project}/${worktreeId}`,
    model: 'claude-opus-5',
    permissionMode: 'normal',
    waitingOn: '',
    lastMessage: '',
    lastMessageAt: '',
    lastNote: '',
    lastNoteAt: '',
    startedAt: '',
    costUsd: 0,
    totalTokens: 0,
    subagentTokens: 0,
    contextTokens: 0,
    lastRequestAt: '',
    taskId: '',
    project,
    worktreeId,
    exitCode: null,
    pendingRequestIds: [],
    pid: null,
    backgroundShells: [],
    harness: 'claude',
    host: '',
    parentUrl: '',
    foreman: false,
    ...over,
  };
}

export const FREE_NOTES = `# Index reader notes

The reader stamps HEAD onto every row it writes, so a scan that ran against an
older HEAD is thrown away rather than trusted.
`;

export const NORT12_NOTES = `# What is red on PR #118

The integration job fails on collation, not on the migration itself: two
queries order by name without one, so the row order moves between runs.
`;

export const NORT12_TASKS = `# Iteration 2

- Give both queries an explicit collation.
- Assert the row order in the integration test, so a silent move fails.
`;

export const NORT7_PLAN = `# Order export

## Context

Customers want a CSV of their orders. The orders table already carries every
column the export needs, so this is a read path plus a download endpoint.

## Change

1. Add \`OrderExport\` in \`app/exports/orders.py\` that streams rows as CSV.
2. Add \`GET /orders/export\` behind the existing session auth.
3. Cap the export at 10,000 rows and return 413 above it.

## Test plan

- \`OrderExport.rows()\` against an in-memory order set.
- The endpoint, with a client fixture: status, content type, first row.
`;

/**
 * The world the app tests run against: two projects, a plan awaiting review,
 * a question being asked, working agents, a free agent, history and a queued
 * task. Every id the app tests name lives here.
 */
export function seedWorld(): Seed {
  seq = 0;
  // Two projects name a Linear team and one does not, so the panel's Linear
  // kind has every case: shown, hidden, and carried across a project change.
  // One names a task skill, so the Planning field has a radio past the levels.
  const projects = [
    project('maelstrom', true),
    project('northwind', true, [
      { label: 'Provision project', command: 'provision-project', mode: 'normal' },
    ]),
    project('riverbend'),
  ];

  const worktrees = [
    worktree('maelstrom', '_main', { branch: 'main' }),
    worktree('maelstrom', 'alpha', {
      branch: 'feat/orchestrator-ui',
      dirtyFiles: 3,
      sessionCount: 1,
      // Each worktree gate matches a seeded gate job below. Both sit on agents
      // with an open ask, which outranks the gate.
      gate: { jobId: '41', state: 'running', gate: 'web', queuePosition: null },
      // Running beside its gate, so the node card footer shows both lozenges.
      env: {
        state: 'running',
        services: [
          { name: 'web', optional: false, running: true, url: 'http://localhost:4110' },
          { name: 'api', optional: false, running: true, url: '' },
        ],
      },
    }),
    worktree('maelstrom', 'bravo', {
      branch: 'feat/task-index',
      localCommits: 2,
      // Pushed with no PR open, so the row has a remote count and no PR count.
      pushedCommits: 2,
      sessionCount: 1,
    }),
    worktree('maelstrom', 'charlie', { isClosed: true }),
    worktree('northwind', 'alpha', {
      branch: 'feat/orders',
      sessionCount: 1,
      gate: { jobId: '42', state: 'running', gate: 'test', queuePosition: null },
    }),
    worktree('northwind', 'bravo', { branch: 'feat/db-migrate', dirtyFiles: 7, sessionCount: 1 }),
    worktree('northwind', 'charlie', { isClosed: true }),
    worktree('northwind', 'delta', {
      // Long on purpose: App.canvas.test.tsx reads this branch on an expanded
      // card, where a short one would not exercise the meta line.
      branch: 'feat/rotate-auth-tokens-for-every-service',
      prNumber: 118,
      prCommits: 4,
      prUrl: 'https://github.com/acme/northwind/pull/118',
      prState: 'ci-running',
      prMatch: 'match',
      env: {
        state: 'running',
        services: [
          { name: 'web', optional: false, running: true, url: 'http://localhost:4210' },
          { name: 'ladle', optional: true, running: false, url: 'http://localhost:4212' },
        ],
      },
      sessionCount: 1,
      shellUrl: 'cmux://workspace/WS-DELTA/pane/PANE-DELTA',
      // `web` runs, so its jig is connected; `ladle` is stopped.
      liveFeedback: [
        {
          service: 'web',
          params: {
            jig: {
              label: 'Jig',
              type: 'boolean',
              description: 'Show the jig on each page',
              value: false,
            },
          },
        },
      ],
    }),
    worktree('northwind', 'echo', { isClosed: true }),
  ];

  const tasks: Task[] = [
    task({
      id: 'MAEL-40',
      project: 'maelstrom',
      title: 'Task index cache',
      status: 'merged',
      branch: 'feat/task-index',
      parent: 'linear.MAEL-40',
      createdMinutesAgo: 400,
    }),
    task({
      id: 'MAEL-40.1',
      project: 'maelstrom',
      title: 'Restamp the index on HEAD change',
      status: 'in-progress',
      branch: 'feat/task-index',
      parent: 'linear.MAEL-40',
      follows: ['MAEL-40'],
      createdMinutesAgo: 380,
    }),
    task({
      id: 'MAEL-40.2',
      project: 'maelstrom',
      title: 'Watch the task index PR',
      status: 'todo',
      command: 'watch-pr',
      branch: 'feat/task-index',
      parent: 'linear.MAEL-40',
      follows: ['MAEL-40.1'],
      createdMinutesAgo: 380,
    }),
    task({
      id: 'MAEL-52',
      project: 'maelstrom',
      title: 'Shape the orchestrator UI',
      status: 'in-progress',
      command: 'shape',
      branch: 'feat/orchestrator-ui',
      parent: 'linear.MAEL-52',
      createdMinutesAgo: 90,
    }),
    task({
      id: 'MAEL-52.1',
      project: 'maelstrom',
      title: 'Plan the canvas',
      status: 'todo',
      command: 'plan-next-step',
      branch: 'feat/orchestrator-ui',
      parent: 'linear.MAEL-52',
      follows: ['MAEL-52'],
      createdMinutesAgo: 85,
    }),
    task({
      id: 'MAEL-52.2',
      project: 'maelstrom',
      title: 'Build the canvas',
      status: 'todo',
      branch: 'feat/orchestrator-ui',
      parent: 'linear.MAEL-52',
      follows: ['MAEL-52.1'],
      createdMinutesAgo: 85,
    }),
    task({
      id: 'NORT-7',
      project: 'northwind',
      title: 'Plan the order export',
      status: 'in-progress',
      command: 'plan-next-step',
      branch: 'feat/orders',
      parent: 'linear.NORT-7',
      createdMinutesAgo: 60,
    }),
    task({
      id: 'NORT-7.1',
      project: 'northwind',
      title: 'Build the order export',
      status: 'todo',
      branch: 'feat/orders',
      parent: 'linear.NORT-7',
      follows: ['NORT-7'],
      createdMinutesAgo: 55,
      content: `Export an order as CSV from the orders table.

## Test plan

The HTTP endpoint. One fixture per column type, asserted through the response
body rather than the query builder.
`,
    }),
    task({
      id: 'NORT-9',
      project: 'northwind',
      title: 'Migrate to Postgres 16',
      status: 'in-progress',
      branch: 'feat/db-migrate',
      parent: 'linear.NORT-9',
      createdMinutesAgo: 200,
    }),
    task({
      id: 'NORT-9.1',
      project: 'northwind',
      title: 'Watch the migration PR',
      status: 'todo',
      command: 'watch-pr',
      branch: 'feat/db-migrate',
      parent: 'linear.NORT-9',
      follows: ['NORT-9'],
      createdMinutesAgo: 200,
    }),
    task({
      id: 'NORT-12',
      project: 'northwind',
      title: 'Rotate auth tokens',
      status: 'in-progress',
      command: 'watch-pr',
      branch: 'feat/rotate-auth-tokens-for-every-service',
      parent: 'linear.NORT-12',
      createdMinutesAgo: 300,
      prNumber: 118,
    }),
    task({
      id: 'NORT-3',
      project: 'northwind',
      title: 'Fix the flaky checkout test',
      status: 'merged',
      branch: 'fix/checkout-flake',
      createdMinutesAgo: 900,
    }),
    task({
      id: 'NORT-5',
      project: 'northwind',
      title: 'Spike GraphQL gateway',
      status: 'cancelled',
      branch: 'spike/graphql',
      createdMinutesAgo: 800,
    }),
    // Follows nothing, so it is ready to launch: the one task of the Next zone.
    task({
      id: 'NORT-20',
      project: 'northwind',
      title: 'Add a search to the orders table',
      status: 'todo',
      branch: 'feat/order-search',
      createdMinutesAgo: 30,
    }),
    task({
      id: 'NORT-15',
      project: 'northwind',
      title: 'Shape the reporting module',
      status: 'todo',
      command: 'shape',
      branch: 'feat/reporting',
      follows: ['NORT-12'],
      createdMinutesAgo: 40,
    }),
  ];

  const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));
  for (const t of tasks) t.actionable = isActionable(t, byId);

  const nort7 = byId['NORT-7']!;
  const mael52 = byId['MAEL-52']!;
  const mael401 = byId['MAEL-40.1']!;
  const nort9 = byId['NORT-9']!;
  const nort12 = byId['NORT-12']!;

  const agents: Agent[] = [
    agent('a1f3c9e2', nort7, 'northwind-alpha', {
      state: 'awaiting-plan-review',
      permissionMode: 'plan',
      waitingOn: 'Plan: order export',
      lastMessage: 'The plan is ready for review.',
      lastMessageAt: T(4),
      pendingRequestIds: ['req-nort7-plan'],
      costUsd: 0.81,
      totalTokens: 81_400,
      subagentTokens: 0,
      contextTokens: 34_800,
    }),
    agent('b7d2e4a0', mael52, 'maelstrom-alpha', {
      state: 'awaiting-question',
      waitingOn: 'Should the canvas group by project or by branch first?',
      lastMessage: 'Two grouping defaults are plausible; I need a steer.',
      lastMessageAt: T(11),
      pendingRequestIds: ['req-mael52-q'],
      costUsd: 1.12,
      totalTokens: 112_900,
      subagentTokens: 0,
      contextTokens: 48_200,
    }),
    agent('c3e8f1b5', mael401, 'maelstrom-bravo', {
      lastMessage: 'Adding the HEAD staleness check to the index reader.',
      lastMessageAt: T(1),
      costUsd: 0.37,
      totalTokens: 37_200,
      subagentTokens: 0,
      contextTokens: 21_600,
    }),
    agent('d9a4c7f1', nort9, 'northwind-bravo', {
      lastMessage: 'Rewriting the migration for the new collation.',
      lastMessageAt: T(22),
      costUsd: 2.05,
      // The two must stay far apart: the header test asserts it draws the
      // context and not the cumulative total, which needs them tellable apart.
      totalTokens: 1_240_000,
      subagentTokens: 0,
      contextTokens: 152_000,
    }),
    agent('e5b1d8c3', nort12, 'northwind-delta', {
      lastMessage: 'CI is red on the integration job; reading the log.',
      lastMessageAt: T(96),
      costUsd: 0.66,
      totalTokens: 66_800,
      subagentTokens: 0,
      contextTokens: 29_400,
    }),
    // A subagent of NORT-9's agent.
    agent('d9a4c7f1.1', nort9, 'northwind-bravo', {
      parent: 'd9a4c7f1',
      description: 'Find every collation-sensitive query',
      lastMessage: 'Three queries order by name without a collation.',
      lastMessageAt: T(25),
      costUsd: 0,
      totalTokens: 0,
      subagentTokens: 0,
      contextTokens: 0,
    }),
    freeAgent('f2c6a9d4', 'maelstrom', 'maelstrom-bravo', {
      lastMessage: 'Reading the index reader before I touch it.',
      lastMessageAt: T(2),
      costUsd: 0.19,
      totalTokens: 19_500,
      subagentTokens: 0,
      contextTokens: 12_300,
    }),
  ];

  const documents: Document[] = [
    {
      // A free agent's document: it has no task, so only its agent names it.
      id: 'doc-free-notes',
      agentId: 'f2c6a9d4',
      taskId: '',
      kind: 'other',
      title: 'Index reader notes',
      markdown: FREE_NOTES,
      version: 1,
      status: 'draft',
      source: { type: 'draft_file', fileId: 'f2c6a9d4-9-notes.md', filename: '.drafts/notes.md' },
      group: { id: 'grp-free-notes', title: 'Index reader notes', position: 0 },
      archived: false,
      links: [],
    },
    {
      id: 'doc-nort12-notes',
      agentId: 'e5b1d8c3',
      taskId: 'NORT-12',
      kind: 'other',
      title: 'What is red on PR #118',
      markdown: NORT12_NOTES,
      version: 1,
      // A tagged draft: something to read, with no verdict to give on it.
      status: 'draft',
      source: { type: 'draft_file', fileId: 'e5b1d8c3-9-red.md', filename: '.drafts/red.md' },
      group: { id: 'grp-nort12-notes', title: 'What is red on PR #118', position: 0 },
      archived: false,
      links: [],
    },
    {
      id: 'doc-nort12-tasks',
      agentId: 'e5b1d8c3',
      taskId: 'NORT-12',
      kind: 'tasks',
      title: 'Iteration 2',
      markdown: NORT12_TASKS,
      version: 1,
      // The same agent asked for a verdict on this one, so it raises an item.
      status: 'awaiting-review',
      source: {
        type: 'draft_file',
        fileId: 'e5b1d8c3-12-draft-iter2.md',
        filename: '.drafts/draft-iter2.md',
      },
      group: { id: 'grp-nort12-tasks', title: 'Iteration 2', position: 0 },
      archived: false,
      links: [],
    },
    {
      id: 'doc-nort7-plan',
      agentId: 'a1f3c9e2',
      taskId: 'NORT-7',
      kind: 'plan',
      title: 'Plan',
      markdown: NORT7_PLAN,
      version: 1,
      status: 'awaiting-review',
      source: {
        type: 'plan_review',
        requestId: 'req-nort7-plan',
        planFilePath: '/Users/dev/.claude/plans/order-export.md',
      },
      group: { id: 'doc-nort7-plan', title: 'Plan', position: 0 },
      archived: false,
      links: [],
    },
  ];

  const attention: Attention[] = [
    {
      id: 'att-nort7-plan',
      kind: 'plan_review',
      agentId: 'a1f3c9e2',
      taskId: 'NORT-7',
      documentId: 'doc-nort7-plan',
      requestId: 'req-nort7-plan',
      summary: 'Plan awaiting review',
      raisedAt: T(4),
      clearedAt: null,
    },
    {
      id: 'att-nort12-doc',
      kind: 'document_review',
      agentId: 'e5b1d8c3',
      taskId: 'NORT-12',
      documentId: 'doc-nort12-tasks',
      requestId: null,
      summary: 'Iteration 2 awaiting review',
      raisedAt: T(3),
      clearedAt: null,
    },
    {
      id: 'att-mael52-q',
      kind: 'question',
      agentId: 'b7d2e4a0',
      taskId: 'MAEL-52',
      documentId: null,
      requestId: 'req-mael52-q',
      summary: 'Should the canvas group by project or by branch first?',
      raisedAt: T(9),
      clearedAt: null,
    },
  ];

  const world: FakeWorld = {
    system: fakeSystem(),
    remoteSystems: {},
    client: { local: true, host: '' },
    perfLog: false,
    auth: { state: 'signed_in', label: 'Chrome on macOS' },
    host: {
      id: 'agent-host',
      name: 'monolith',
      idPrefix: '',
      reachable: true,
      since: T(9),
      socket: '',
      usage: null,
      codexUsage: null,
      remoteHosts: [],
      cmux: true,
      ssh: true,
    },
    // Every worktree reads as clean; a test that needs changes seeds them.
    changes: {},
    // No operation has run yet; the `operations` scenario seeds a history.
    operations: {},
    operationLogs: {},
    operationFaults: {},
    // One agent past a stage, the rest with none: the card's band is the
    // exception, not a row every card pays for.
    milestones: {
      c3e8f1b5: [
        {
          name: 'planned',
          at: T(48),
          recognised: true,
          total_tokens: 12_400,
          delta_tokens: 12_400,
          own_delta: 12_400,
          subagent_delta: 0,
          cost_delta: 0.11,
        },
        {
          name: 'built',
          at: T(6),
          recognised: true,
          total_tokens: 31_900,
          delta_tokens: 19_500,
          own_delta: 19_500,
          subagent_delta: 0,
          cost_delta: 0.24,
        },
      ],
    },
    linearIssues: {
      maelstrom: [
        { id: 'MAEL-70', title: 'Add a Linear kind to the new panel', status: 'Todo' },
        { id: 'MAEL-71', title: 'Retire the Linear integration', status: 'Planned' },
      ],
      northwind: [{ id: 'NORT-9', title: 'Something else entirely', status: 'Todo' }],
    },
    projects: keyed(projects),
    worktrees: keyed(worktrees),
    tasks: byId,
    agents: keyed(agents),
    documents: keyed(documents),
    earlierVersions: {},
    olderHostDocuments: [],
    attention: keyed(attention),
    comms: {},
    // Two jobs run and one waits, as when worktrees share tangier's slots.
    // The queued one runs in a worktree this server does not know.
    // The older job has the higher number, so a list drawn in key order shows it:
    // an object puts number-like keys in ascending order, whatever the insertion.
    gateJobs: keyed([
      gateJob('41', 'running', 'maelstrom-alpha', 4, [['web', 'running']], {
        cpuPercent: 212.3,
        rssBytes: 1_288_490_189,
        processes: 9,
      }),
      gateJob(
        '42',
        'running',
        'northwind-alpha',
        12,
        [
          ['lint', 'passed'],
          ['test', 'running'],
        ],
        { cpuPercent: 94.4, rssBytes: 112_197_632, processes: 3 },
      ),
      {
        ...gateJob('43', 'queued', null, 2, [['test-backend.unit', 'pending']], {
          cpuPercent: 0,
          rssBytes: 4_194_304,
          processes: 1,
        }),
        path: '/Users/dev/Projects/askastro/askastro-bravo',
        queuePosition: 1,
      },
    ]),
    // The desk holds every task still in play, so the canvas opens with work
    // on it. Done and cancelled tasks live in the task list only. The free
    // agent is on the desk as the server's auto-join would put it there.
    desk: keyed([
      ...Object.values(byId)
        .filter((t) => !isTerminal(t))
        .map((t) => ({ id: deskIdForTask(t.id), addedAt: T(120) })),
      ...agents.filter((a) => !a.taskId).map((a) => ({ id: deskIdForAgent(a.id), addedAt: T(30) })),
    ]),
  };

  const transcripts: Record<AgentId, Transcript> = {
    a1f3c9e2: transcript('a1f3c9e2', [
      init('a1f3c9e2', 30),
      message(
        'a1f3c9e2',
        'user',
        'Plan the order export. Read the brief in the task body first.',
        29,
      ),
      message('a1f3c9e2', 'assistant', 'Reading the orders model and the existing exports.', 28),
      tool(
        'a1f3c9e2',
        'Read',
        { file_path: 'app/models/order.py' },
        'class Order(Base):\n    ...',
        27,
      ),
      message('a1f3c9e2', 'assistant', 'The plan is ready for review.', 5),
      {
        id: 'a1f3c9e2-plan',
        ts: T(4),
        type: 'plan_review',
        requestId: 'req-nort7-plan',
        documentId: 'doc-nort7-plan',
      },
    ]),
    b7d2e4a0: transcript('b7d2e4a0', [
      init('b7d2e4a0', 40),
      message('b7d2e4a0', 'user', 'Shape the orchestrator UI from the brief.', 39),
      tool('b7d2e4a0', 'Read', { file_path: 'orchestrator-ui/PRODUCT.md' }, '# Product', 11),
      message('b7d2e4a0', 'assistant', 'Two grouping defaults are plausible; I need a steer.', 10),
      {
        id: 'b7d2e4a0-q',
        ts: T(9),
        type: 'question',
        requestId: 'req-mael52-q',
        questions: [
          {
            question: 'Should the canvas group by project or by branch first?',
            header: 'Grouping',
            multiSelect: false,
            options: [
              { label: 'Project', description: 'One lane per project; branches inside.' },
              { label: 'Branch', description: 'One lane per branch, labelled with its worktree.' },
            ],
          },
        ],
      },
    ]),
    c3e8f1b5: transcript('c3e8f1b5', [
      init('c3e8f1b5', 20),
      message('c3e8f1b5', 'user', 'Restamp the index on HEAD change.', 19),
      message('c3e8f1b5', 'assistant', 'Adding the HEAD staleness check to the index reader.', 3),
    ]),
    d9a4c7f1: transcript('d9a4c7f1', [
      init('d9a4c7f1', 120),
      message('d9a4c7f1', 'user', 'Migrate to Postgres 16.', 119),
      tool(
        'd9a4c7f1',
        'Agent',
        { description: 'Find every collation-sensitive query', prompt: 'Grep for ORDER BY name.' },
        'Three queries order by name without a collation.',
        3,
      ),
      message('d9a4c7f1', 'assistant', 'Rewriting the migration for the new collation.', 2),
    ]),
    'd9a4c7f1.1': transcript('d9a4c7f1.1', [
      message('d9a4c7f1.1', 'user', 'Grep for ORDER BY name.', 4),
      tool('d9a4c7f1.1', 'Bash', { command: 'grep -rn "ORDER BY name" app/' }, 'app/q.py:12', 4),
      message('d9a4c7f1.1', 'assistant', 'Three queries order by name without a collation.', 3),
    ]),
    e5b1d8c3: transcript('e5b1d8c3', [
      init('e5b1d8c3', 15),
      message('e5b1d8c3', 'user', 'Watch PR #118 and take CI to green.', 14),
      message('e5b1d8c3', 'assistant', 'CI is red on the integration job; reading the log.', 1),
    ]),
  };

  return { world, transcripts, metrics: seedMetrics() };
}

function keyed<T extends { id: string }>(items: T[]): Record<string, T> {
  return Object.fromEntries(items.map((i) => [i.id, i]));
}

function transcript(agentId: string, items: TranscriptItem[]): Transcript {
  return { agentId, items, truncatedBefore: false };
}

function init(agentId: string, minutesAgo: number): TranscriptItem {
  return {
    id: `${agentId}-init`,
    ts: T(minutesAgo),
    type: 'system',
    subtype: 'init',
    sessionId: `sess-${agentId}`,
    model: 'claude-opus-5',
  };
}

// Reset at the top of seedWorld(), so two seeds in one process agree on ids.
let seq = 0;
function message(
  agentId: string,
  role: 'user' | 'assistant',
  markdown: string,
  minutesAgo: number,
): TranscriptItem {
  seq += 1;
  return { id: `${agentId}-m${seq}`, ts: T(minutesAgo), type: 'message', role, markdown };
}

function tool(
  agentId: string,
  toolName: string,
  input: Record<string, unknown>,
  output: string,
  minutesAgo: number,
): TranscriptItem {
  seq += 1;
  return {
    id: `${agentId}-t${seq}`,
    ts: T(minutesAgo),
    type: 'tool_call',
    toolUseId: `toolu_seed_${seq}`,
    tool: toolName,
    input,
    status: 'done',
    output,
  };
}

/**
 * 15 minutes of machine metrics to {@link SEED_TIME}, one sample per 15 s. Gate
 * job 41 runs in the last five minutes. The last sample is the one a test names.
 */
export function seedMetrics(): MetricsSample[] {
  const GIB = 1024 ** 3;
  return Array.from({ length: 60 }, (_, i) => {
    const gating = i >= 40;
    const last = i === 59;
    return {
      at: T((59 - i) / 4),
      cpuPercent: last ? 47 : Math.round(12 + 6 * Math.sin(i / 5) + (gating ? 28 : 0)),
      cpuCount: 8,
      memoryUsedBytes: Math.round(
        (last ? 12.5 : 10 + (gating ? 2.2 : 0) + Math.sin(i / 9) * 0.3) * GIB,
      ),
      memoryTotalBytes: 32 * GIB,
      cpuTemperatureC: last ? 62 : Math.round(48 + (gating ? 12 : 0) + 2 * Math.sin(i / 4)),
      gates: gating
        ? [
            {
              jobId: '41',
              worktree: 'maelstrom-alpha',
              path: '/Users/dev/Projects/maelstrom/maelstrom-alpha',
              usage: { cpuPercent: 212.3, rssBytes: 1_288_490_189, processes: 9 },
            },
          ]
        : [],
    };
  });
}
