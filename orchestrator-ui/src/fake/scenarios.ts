import { ADDED_FEATURE, NEW_FEATURE, OLD_FEATURE } from '../rendered/gherkin/feature.fixture';
import { NEW_MARKDOWN, OLD_MARKDOWN } from '../rendered/markdown/markdown.fixture';
import type { Attention, AttentionKind } from '../protocol/attention';
import { deskIdForTask } from '../protocol/deskId';
import type { DocumentKind, DocumentStatus } from '../protocol/documents';
import type {
  Agent,
  FileDiff,
  Operation,
  OperationStep,
  PrState,
  Task,
  Worktree,
} from '../protocol/entities';
import type { ToolCallStatus, TranscriptItem } from '../protocol/transcript';
import {
  makeAgent,
  makeAttention,
  makeDocument,
  makeLoginAttention,
  makeLoginDetail,
  makeProject,
  makeTask,
  makeWorktree,
  onDesk,
  worldWith,
} from './fixtures';
import { askReason } from '../session/cards/decision';
import { secretStoreOf } from './fakeServer';
import { faultKey } from './operations';
import { mockupWorld } from './mockupWorld';
import { busyDesk } from './busyDesk';
import { SITE_ASK_TASK, siteDesk } from './siteDesk';
import { session as mockSession } from '../../brand/mockups/desk-data.js';
import { comm, seedWorld, T, task, type Seed } from './seedWorld';
import { defaultLoc, toHref, withLoc, type LocPatch } from '../nav/location';
import { changesTab, devEnvTab, sessionTab } from '../selectors/tabs';
import type { UiState } from '../store/uiSlice';

/**
 * The worlds the fake mode opens on. Each one is a state of the product that a
 * person must be able to look at: `/scenario/<name>/desk` draws it. See
 * `scenarios.test.tsx`.
 */
export interface Scenario {
  /** What the scenario shows, for the index page. */
  about: string;
  build: () => Seed;
  /** The URL of the screen the scenario exists to show: a path and a search. */
  screen?: string;
  /** UI state the URL cannot carry, such as a split tab. */
  ui?: Partial<UiState>;
}

/** The URL of the desk with `patch` laid over it. */
const at = (patch: LocPatch) => toHref(withLoc(defaultLoc(), patch));

const NATO = [
  'alpha',
  'bravo',
  'charlie',
  'delta',
  'echo',
  'foxtrot',
  'golf',
  'hotel',
  'india',
  'juliett',
  'kilo',
  'lima',
  'mike',
  'november',
];

/** One node of `every-state`: a task on its own worktree, with or without an agent. */
interface NodeSpec {
  title: string;
  task: Partial<Task>;
  agent?: Partial<Agent>;
  worktree?: Partial<Worktree>;
  attention?: AttentionKind;
  /** The name of the node's worktree, for a node past the end of `NATO`. */
  nato?: string;
}

/**
 * One row per node state, in the order `NodeState` lists them, then the rows
 * that exist for an agent state, a drift or a task status alone. The PR states
 * are spread over the rows, so each one draws on a real node.
 */
const NODES: NodeSpec[] = [
  { title: 'Queued behind other work', task: { status: 'todo', actionable: false } },
  { title: 'Ready to launch', task: { status: 'todo', command: 'shape' } },
  {
    title: 'Working',
    task: { status: 'in-progress', command: 'plan-next-step' },
    agent: { state: 'processing' },
    worktree: { prState: 'ci-running', env: partialEnv() },
  },
  {
    title: 'Needs a permission',
    task: { status: 'in-progress' },
    agent: { state: 'awaiting-permission', waitingOn: 'Bash: rm -rf build' },
    attention: 'permission',
    worktree: { prState: 'conflict' },
  },
  {
    title: 'Idle with nothing said',
    task: { status: 'in-progress' },
    agent: { state: 'idle' },
    worktree: { prState: 'unknown' },
  },
  {
    title: 'Unanswered',
    task: { status: 'in-progress' },
    agent: { state: 'idle', lastMessage: 'Which of the two do you want?', lastMessageAt: T(7) },
    worktree: { prState: 'checks-unreadable' },
  },
  {
    title: 'Stopped, and finished',
    task: { status: 'in-progress' },
    agent: { state: 'exited', exitCode: 0 },
    // A quiet node whose dev env still runs: the footer under its title.
    worktree: { prState: 'ready', env: runningEnv() },
  },
  {
    title: 'Finalising after the PR push',
    task: { status: 'built', command: 'watch-pr' },
    agent: { state: 'processing' },
    worktree: { prState: 'ci-running' },
  },
  {
    title: 'Awaiting merge',
    task: { status: 'built' },
    agent: {
      state: 'idle',
      lastMessage: 'The PR is pushed and CI is green.',
      lastMessageAt: T(12),
    },
    worktree: { prState: 'ready' },
  },
  {
    title: 'Done',
    task: { status: 'merged' },
    worktree: { prState: 'merged', prMergedAt: T(600) },
  },
  { title: 'Cancelled', task: { status: 'cancelled' } },
  {
    title: 'Exited with a fault',
    task: { status: 'in-progress' },
    agent: { state: 'exited', exitCode: 1 },
    attention: 'agent_exited',
    worktree: { prState: 'ci-failed' },
  },
  {
    title: 'Subagents working',
    task: { status: 'in-progress' },
    agent: { state: 'delegating' },
    // A gate with no dev env: the gate lozenge alone, at the right.
    worktree: { gate: { jobId: '52', state: 'queued', gate: null, queuePosition: 1 } },
  },
  {
    title: 'Background shell running',
    task: { status: 'in-progress' },
    agent: {
      state: 'background',
      backgroundShells: [{ id: 'sh-1', description: 'Watch the test run' }],
    },
    // A dev env and a gate at once: the node card footer has both lozenges.
    worktree: {
      env: runningEnv(),
      gate: { jobId: '51', state: 'running', gate: 'test', queuePosition: null },
    },
  },
  { title: 'In progress, and never ran', task: { status: 'in-progress' } },
  {
    title: 'Not started, with a session',
    task: { status: 'todo' },
    agent: { state: 'idle' },
  },
  {
    title: 'Parked on other work',
    task: { status: 'in-progress', actionable: false },
    agent: { state: 'exited', exitCode: 0 },
  },
  { title: 'A template', task: { status: 'template' } },
  // The stages of the **Stage tools** that no row above reaches.
  {
    title: 'Plan awaiting review',
    task: { status: 'in-progress', command: 'plan-task' },
    agent: { state: 'awaiting-plan-review' },
    attention: 'plan_review',
    nato: 'oscar',
  },
  {
    title: 'Document awaiting review',
    task: { status: 'in-progress' },
    agent: { state: 'idle' },
    attention: 'document_review',
    nato: 'papa',
  },
  {
    title: 'Built, and its checks run',
    task: { status: 'built' },
    worktree: { prState: 'ci-running', prAutoMergeAllowed: true },
    nato: 'quebec',
  },
  {
    title: 'Built, with a conflict',
    task: { status: 'built' },
    worktree: { prState: 'conflict' },
    nato: 'romeo',
  },
];

function partialEnv(): Worktree['env'] {
  return {
    state: 'partial',
    services: [
      { name: 'web', optional: false, running: true, url: 'http://localhost:4210' },
      { name: 'orchestrator', optional: false, running: false, url: '' },
      { name: 'ladle', optional: true, running: false, url: 'http://localhost:4212' },
    ],
  };
}

/** Two running web-facing services, so the dev env lozenge shows its count. */
function runningEnv(): Worktree['env'] {
  return {
    state: 'running',
    services: [
      { name: 'web', optional: false, running: true, url: 'http://localhost:4220' },
      { name: 'orchestrator', optional: false, running: true, url: '' },
      { name: 'ladle', optional: true, running: true, url: 'http://localhost:4222' },
    ],
  };
}

function everyState(): Seed {
  const tasks: Task[] = [];
  const agents: Agent[] = [];
  const worktrees: Worktree[] = [makeWorktree({ id: '_main', nato: '_main', branch: 'main' })];
  const attention: Attention[] = [];
  NODES.forEach((spec, i) => {
    const id = `NORT-${i + 20}`;
    const branch = `feat/state-${i}`;
    const nato = spec.nato ?? NATO[i % NATO.length]!;
    // More nodes than names: the tail has no worktree, as a branch nobody opened.
    const worktreeId = spec.nato || i < NATO.length ? `northwind-${nato}` : '';
    const pr: PrState | '' = (worktreeId && spec.worktree?.prState) || '';
    const prUrl = pr ? `https://github.com/acme/northwind/pull/${100 + i}` : '';
    // A task registers its PR when it is pushed: a built task has one, a task in progress has none.
    const pushed = spec.task.status === 'built' || spec.task.status === 'merged';
    const prs = pr && pushed ? [{ number: 100 + i, url: prUrl }] : [];
    const task = makeTask({ id, notebookId: id, title: spec.title, branch, prs, ...spec.task });
    tasks.push(task);
    if (worktreeId) {
      worktrees.push(
        makeWorktree({
          id: worktreeId,
          nato,
          branch,
          path: `/Users/dev/Projects/northwind/${worktreeId}`,
          prNumber: pr ? 100 + i : null,
          prCommits: pr ? 2 : null,
          prUrl,
          sessionCount: spec.agent ? 1 : 0,
          ...spec.worktree,
        }),
      );
    }
    if (spec.agent) {
      agents.push(
        makeAgent({
          id: `agent-${i}`,
          session: `sess-${i}`,
          taskId: id,
          worktreeId,
          pendingRequestIds: spec.agent.state?.startsWith('awaiting-') ? [`req-${i}`] : [],
          ...spec.agent,
        }),
      );
    }
    if (spec.attention) {
      attention.push(
        makeAttention({
          id: `att-${i}`,
          kind: spec.attention,
          agentId: spec.agent ? `agent-${i}` : null,
          taskId: id,
          requestId: spec.attention === 'permission' ? `req-${i}` : null,
          summary: spec.title,
          raisedAt: T(5),
        }),
      );
    }
  });
  // A free agent, which has no task: it runs in a worktree of its own.
  const free = makeAgent({
    id: 'agent-free',
    session: 'sess-free',
    taskId: '',
    worktreeId: 'northwind-sierra',
    state: 'processing',
  });
  agents.push(free);
  worktrees.push(
    makeWorktree({
      id: 'northwind-sierra',
      nato: 'sierra',
      branch: 'chore/free-agent',
      path: '/Users/dev/Projects/northwind/northwind-sierra',
      sessionCount: 1,
    }),
  );
  const world = worldWith({
    projects: [makeProject()],
    worktrees,
    tasks,
    agents,
    attention,
    desk: onDesk(tasks),
  });
  return { world, transcripts: {} };
}

/** A task id of the length the notebook mints. A short one flatters a layout. */
const DETAIL_TASK = 'maelstrom/2026-09-22.1';
const DETAIL_AGENT = 'f81c22ab';
const DETAIL_WORKTREE = 'maelstrom-lima';

const doc = (kind: DocumentKind, title: string, status: DocumentStatus, markdown: string) =>
  makeDocument({
    id: `doc-detail-${kind}`,
    agentId: DETAIL_AGENT,
    taskId: DETAIL_TASK,
    kind,
    title,
    status,
    markdown,
    source: { type: 'draft_file', fileId: `detail-${kind}`, filename: `.drafts/${kind}.md` },
  });

/**
 * A finished task with everything a card can carry: a milestone band, a PR, an
 * env, and one document of each kind. The narrow detail screen is drawn for it.
 */
function detail(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  const task = makeTask({
    id: DETAIL_TASK,
    notebookId: '2026-09-22.1',
    project: 'maelstrom',
    title: 'Standardise UI spacing and add a fake mode for UI work',
    status: 'merged',
    branch: 'refactor/ui-spacing-preview',
    content: '# Standard spacing\n\nOne unit, one control size.\n',
    created: T(300),
    updated: T(20),
    startedAt: T(290),
    prs: [{ number: 412, url: 'https://github.com/acme/maelstrom/pull/412' }],
  });
  world.tasks[task.id] = task;
  world.desk[deskIdForTask(task.id)] = { id: deskIdForTask(task.id), addedAt: T(300) };
  world.worktrees[DETAIL_WORKTREE] = makeWorktree({
    id: DETAIL_WORKTREE,
    project: 'maelstrom',
    nato: 'lima',
    path: '/Users/dev/Projects/maelstrom/maelstrom-lima',
    branch: task.branch,
    dirtyFiles: 2,
    localCommits: 5,
    pushedCommits: 5,
    prNumber: 412,
    prCommits: 5,
    prUrl: 'https://github.com/acme/maelstrom/pull/412',
    prState: 'ready',
    env: partialEnv(),
    sessionCount: 1,
    shellUrl: 'cmux://workspace/WS-LIMA/pane/PANE-LIMA',
  });
  world.agents[DETAIL_AGENT] = makeAgent({
    id: DETAIL_AGENT,
    session: `sess-${DETAIL_AGENT}`,
    state: 'idle',
    taskId: task.id,
    project: 'maelstrom',
    worktreeId: DETAIL_WORKTREE,
    cwd: '/Users/dev/Projects/maelstrom/maelstrom-lima',
    lastMessage: 'The PR is up and CI is green.',
    lastMessageAt: T(20),
    costUsd: 14.2,
    totalTokens: 2_410_000,
    contextTokens: 88_000,
  });
  world.milestones[DETAIL_AGENT] = [
    stage('planned', 280, 210_000, 210_000),
    stage('built', 90, 1_900_000, 1_690_000),
    stage('reviewed', 50, 2_200_000, 300_000),
    stage('presented', 25, 2_410_000, 210_000),
  ];
  const docs = [
    makeDocument({
      id: 'doc-detail-plan',
      agentId: DETAIL_AGENT,
      taskId: DETAIL_TASK,
      title: 'Plan',
      status: 'approved',
      markdown: '# Standard spacing\n\nThe unit is 8px.\n',
      source: { type: 'plan_review', requestId: 'req-detail-plan', planFilePath: '' },
    }),
    doc('tasks', 'Iteration 1', 'superseded', '## Execute\n\nOne step.\n'),
    doc('pr', 'Pull request', 'draft', '# Standard spacing\n\nFive tokens replace six.\n'),
    doc('review', 'Code review', 'changes-requested', '# Review\n\nTwo findings.\n'),
    doc('verification', 'Narrow layout', 'draft', '# Narrow layout\n\nChecked at 390px.\n'),
    doc('other', 'Spacing inventory', 'stale', '# Inventory\n\n370 values.\n'),
    makeDocument({
      id: 'doc-detail-archived',
      agentId: '',
      status: 'draft',
      taskId: DETAIL_TASK,
      kind: 'other',
      title: 'First spacing audit',
      markdown: '# First audit\n\nReplaced by the inventory.\n',
      source: { type: 'stored', name: 'audit.md' },
      archived: true,
    }),
    makeDocument({
      id: 'doc-detail-linked',
      agentId: '',
      status: 'draft',
      taskId: 'maelstrom/2026-09-20.4',
      kind: 'other',
      title: 'Design tokens',
      markdown: '# Design tokens\n\n## Spacing\n\nOne unit.\n',
      source: { type: 'stored', name: 'tokens.md' },
      links: [{ taskId: DETAIL_TASK, fragment: 'spacing' }],
    }),
  ];
  for (const d of docs) world.documents[d.id] = d;
  return seed;
}

function stage(name: string, minutesAgo: number, total: number, delta: number) {
  return {
    name,
    at: T(minutesAgo),
    recognised: true,
    total_tokens: total,
    delta_tokens: delta,
    own_delta: delta,
    subagent_delta: 0,
    cost_delta: delta / 170_000,
  };
}

const diff = (path: string, over: Partial<FileDiff> = {}): FileDiff => ({
  path,
  oldPath: null,
  status: 'modified',
  binary: false,
  additions: 2,
  deletions: 1,
  truncated: false,
  shebang: null,
  navigable: path.endsWith('.py'),
  hunks: [
    {
      header: '@@ -4,3 +4,4 @@ def rotate(token):',
      range: { start: 4, end: 7 },
      lines: [
        { kind: 'context', text: '    now = clock()', oldLine: 4, newLine: 4 },
        { kind: 'remove', text: '    if token.expiry < now:', oldLine: 5, newLine: null },
        { kind: 'add', text: '    if token.expiry <= now:', oldLine: null, newLine: 5 },
        {
          kind: 'add',
          text: '        log.info("rotating %s", token.id)',
          oldLine: null,
          newLine: 6,
        },
        { kind: 'context', text: '        return refresh(token)', oldLine: 6, newLine: 7 },
      ],
    },
  ],
  ...over,
});

const CHANGES_SHA = 'c0ffee1234567890c0ffee1234567890c0ffee12';
const CHANGES_LATER_SHA = 'decade1234567890decade1234567890decade12';

/** `auth/tokens.py` on each side, as its diff in the `changes` scenario reads. */
const OLD_TOKENS = `from clock import clock


def rotate(token):
    now = clock()
    if token.expiry < now:
        return refresh(token)
    return token
`;
const NEW_TOKENS = OLD_TOKENS.replace(
  '    if token.expiry < now:\n',
  '    if token.expiry <= now:\n        log.info("rotating %s", token.id)\n',
);

/** `auth/session.py` on its new side: 60 lines, two of them changed far apart. */
const SESSION = Array.from({ length: 60 }, (_, i) =>
  i === 4 ? '    ttl = 900' : i === 44 ? '    return Session(ttl=ttl)' : `    step_${i + 1}()`,
).join('\n');

/** Two hunks of `auth/session.py`, with 32 hidden lines between them. */
const SESSION_HUNKS = [5, 45].map((n) => ({
  header: `@@ -${n - 1},3 +${n - 1},3 @@`,
  range: { start: n - 1, end: n + 1 },
  lines: [
    { kind: 'context' as const, text: `    step_${n - 1}()`, oldLine: n - 1, newLine: n - 1 },
    { kind: 'remove' as const, text: '    pass', oldLine: n, newLine: null },
    { kind: 'add' as const, text: SESSION.split('\n')[n - 1]!, oldLine: null, newLine: n },
    { kind: 'context' as const, text: `    step_${n + 1}()`, oldLine: n + 1, newLine: n + 1 },
  ],
}));

/** Files the branch leaves alone: the file list's All view lists them, and a pick pins one. */
const UNCHANGED = {
  'README.md': '# Northwind\n\nToken rotation for the Northwind API.\n',
  'auth/__init__.py': '',
  'auth/clock.py': 'import time\n\n\ndef clock():\n    return time.time()\n',
  'docs/index.md': '# Docs\n\n- rotation.md\n',
  'pyproject.toml': '[project]\nname = "northwind"\nversion = "0.4.0"\n',
};

/** NORT-12's worktree with dirty files and two commits, covering every diff status. */
function changes(): Seed {
  const seed = seedWorld();
  const every = [
    diff('auth/tokens.py'),
    diff('auth/rotate.py', { status: 'added', deletions: 0 }),
    diff('auth/legacy.py', { status: 'deleted', additions: 0 }),
    diff('auth/expiry.py', { status: 'renamed', oldPath: 'auth/ttl.py' }),
    diff('docs/tokens.png', { binary: true, additions: 0, deletions: 0, hunks: [] }),
    diff('docs/logo.svg', {
      status: 'added',
      binary: true,
      additions: 0,
      deletions: 0,
      hunks: [],
    }),
    diff('docs/rotation.md', { additions: 5, deletions: 8 }),
    diff('auth/fixtures/tokens.json', { truncated: true, additions: 4200 }),
    diff('specs/rotation.feature', { additions: 12, deletions: 6 }),
    diff('specs/reminders.feature', { status: 'added', additions: 33, deletions: 0 }),
    diff('auth/session.py', { additions: 2, deletions: 2, hunks: SESSION_HUNKS }),
  ];
  seed.world.worktrees['northwind-delta']!.dirtyFiles = 2;
  seed.world.changes['northwind-delta'] = {
    changes: {
      dirtyFiles: [
        { path: 'auth/tokens.py', status: 'M' },
        { path: 'auth/rotate.py', status: '?' },
      ],
      commits: [
        {
          sha: CHANGES_SHA,
          shortSha: 'c0ffee1',
          subject: 'feat: rotate on expiry',
          body: 'A token past its expiry now rotates.\n\nThe old one stays:\n- for a minute\n- once',
          author: 'Sam',
          date: T(240),
          filesChanged: every.length,
        },
        {
          sha: CHANGES_LATER_SHA,
          shortSha: 'decade1',
          subject: 'fix: keep the old token a minute',
          body: '',
          author: 'Sam',
          date: T(180),
          filesChanged: 1,
        },
      ],
    },
    diffs: {
      uncommitted: every.slice(0, 2),
      branch: every,
      [CHANGES_SHA]: every,
      [CHANGES_LATER_SHA]: every.slice(0, 1),
    },
    // The Rendered view's versions, on each rev that lists these files.
    files: Object.fromEntries(
      ['branch', CHANGES_SHA].map((rev) => [
        rev,
        {
          'specs/rotation.feature': { old: OLD_FEATURE, new: NEW_FEATURE },
          'specs/reminders.feature': { old: null, new: ADDED_FEATURE },
          'auth/tokens.py': { old: OLD_TOKENS, new: NEW_TOKENS },
          'docs/rotation.md': { old: OLD_MARKDOWN, new: NEW_MARKDOWN },
        },
      ]),
    ),
    // Each rev's new side, for the file list's All view and the pins.
    tree: Object.fromEntries(
      ['uncommitted', 'branch', CHANGES_SHA, CHANGES_LATER_SHA].map((rev) => [
        rev,
        { ...UNCHANGED, 'auth/tokens.py': NEW_TOKENS, 'auth/session.py': SESSION },
      ]),
    ),
  };
  return seed;
}

const ASK_AGENT = 'd9a4c7f1';
const ASK_TASK = 'NORT-9';

/**
 * Every way an agent or the server asks for the operator. NORT-9's agent holds
 * a permission ask, an open question and a plan review at once; the other
 * attention kinds are raised on tasks of the seed.
 */
function asks(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  const items: TranscriptItem[] = [
    {
      id: 'ask-q-answered',
      ts: T(30),
      type: 'question',
      requestId: 'req-ask-answered',
      questions: [question('Stream or batch?', 'Export', false, ['Stream', 'Batch'])],
      answers: { 'Stream or batch?': 'Stream' },
    },
    {
      id: 'ask-q-declined',
      ts: T(25),
      type: 'question',
      requestId: 'req-ask-declined',
      questions: [question('Drop the old index?', 'Index', false, ['Drop', 'Keep'])],
      declined: true,
      reason: 'Not yet. Finish the migration first.',
    },
    {
      id: 'ask-perm-allowed',
      ts: T(20),
      type: 'permission_request',
      requestId: 'req-ask-allowed',
      tool: 'Bash',
      input: { command: 'pg_dump northwind > before.sql' },
      description: 'Dump the database',
      decision: 'allow',
      remembered: true,
    },
    {
      id: 'ask-perm-denied',
      ts: T(18),
      type: 'permission_request',
      requestId: 'req-ask-denied',
      tool: 'Bash',
      input: { command: 'dropdb northwind' },
      description: 'Drop the database',
      decision: 'deny',
      reason: 'Never on this host.',
    },
    {
      id: 'ask-plan-changed',
      ts: T(10),
      type: 'plan_review',
      requestId: 'req-ask-plan-changed',
      documentId: null,
      decision: 'deny',
      reason: 'Keep the export behind a flag until the backfill lands.',
    },
    {
      id: 'ask-plan-asked',
      ts: T(8),
      type: 'plan_review',
      requestId: 'req-ask-plan-asked',
      documentId: null,
      decision: 'deny',
      reason: askReason('Why stream the export rather than batch it?'),
    },
    {
      id: 'ask-plan',
      ts: T(6),
      type: 'plan_review',
      requestId: 'req-ask-plan',
      documentId: 'doc-ask-plan',
    },
    {
      id: 'ask-perm-open',
      ts: T(4),
      type: 'permission_request',
      requestId: 'req-ask-perm',
      tool: 'Bash',
      input: { command: 'psql -f migrations/016_collation.sql' },
      description: 'Run the collation migration',
      remember: 'Always allow Bash(psql -f:*)',
    },
    {
      id: 'ask-q-open',
      ts: T(2),
      type: 'question',
      requestId: 'req-ask-q',
      questions: [
        question('Which columns?', 'Columns', true, ['Id', 'Total', 'Customer']),
        question('Stream or batch?', 'Export', false, ['Stream', 'Batch']),
      ],
    },
  ];
  seed.transcripts[ASK_AGENT]!.items.push(...items);
  world.agents[ASK_AGENT] = {
    ...world.agents[ASK_AGENT]!,
    state: 'awaiting-question',
    waitingOn: 'Which columns?',
    pendingRequestIds: ['req-ask-plan', 'req-ask-perm', 'req-ask-q'],
  };
  world.documents['doc-ask-plan'] = makeDocument({
    id: 'doc-ask-plan',
    agentId: ASK_AGENT,
    taskId: ASK_TASK,
    title: 'Plan',
    markdown: '# Migrate to Postgres 16\n\nOne collation at a time.\n',
    source: { type: 'plan_review', requestId: 'req-ask-plan', planFilePath: '' },
  });
  const raise = (kind: AttentionKind, over: Partial<Attention>) =>
    makeAttention({
      id: `att-ask-${kind}`,
      kind,
      agentId: ASK_AGENT,
      taskId: ASK_TASK,
      requestId: null,
      raisedAt: T(3),
      ...over,
    });
  const raised = [
    raise('plan_review', {
      requestId: 'req-ask-plan',
      documentId: 'doc-ask-plan',
      summary: 'Plan awaiting review',
    }),
    raise('permission', { requestId: 'req-ask-perm', summary: 'Run the collation migration' }),
    raise('question', { requestId: 'req-ask-q', summary: 'Which columns?' }),
    raise('agent_exited', {
      agentId: 'e5b1d8c3',
      taskId: 'NORT-12',
      summary: 'The agent exited with code 1',
    }),
    raise('ci_failed', { agentId: null, taskId: 'NORT-12', summary: 'CI failed on PR #118' }),
    raise('login', {
      summary: makeLoginAttention().summary,
      prompt: makeLoginDetail({ expiresAt: T(13) }),
    }),
    // A start the locked Secret store refused: the server's prompt, on no agent.
    raise('secret_unlock', {
      agentId: null,
      taskId: null,
      summary: 'Unlock the secret store to start northwind/delta',
      prompt: {
        kind: 'secret_unlock',
        starts: [
          {
            worktreeId: 'northwind-delta',
            project: 'northwind',
            nato: 'delta',
            action: 'start',
            service: null,
          },
        ],
      },
    }),
  ];
  world.secretStore = { ...secretStoreOf(world), locked: true };
  for (const a of raised) world.attention[a.id] = a;
  world.agents['e5b1d8c3'] = { ...world.agents['e5b1d8c3']!, state: 'exited', exitCode: 1 };
  const delta = world.worktrees['northwind-delta']!;
  delta.prState = 'ci-failed';
  // The start waits on the store, and on a Secret no one has set.
  delta.env = {
    state: delta.env?.state ?? 'stopped',
    services: delta.env?.services ?? [],
    secrets: [{ name: 'STRIPE_KEY', services: ['web'], optional: false }],
  };
  return seed;
}

function question(text: string, header: string, multiSelect: boolean, labels: string[]) {
  return {
    question: text,
    header,
    multiSelect,
    options: labels.map((label) => ({ label, description: `Choose ${label.toLowerCase()}.` })),
  };
}

const TOOL_STATUSES: ToolCallStatus[] = ['pending', 'running', 'done', 'error', 'denied'];

/** MAEL-40.1's session, long, with every item type and every tool-call status. */
function transcript(): Seed {
  const seed = seedWorld();
  const agentId = 'c3e8f1b5';
  let n = 0;
  const base = () => {
    n += 1;
    return { id: `long-${n}`, ts: T(Math.max(0, 200 - n)) };
  };
  const items: TranscriptItem[] = [
    { ...base(), type: 'system', subtype: 'init', sessionId: `sess-${agentId}`, model: 'opus' },
    { ...base(), type: 'skill', skill: 'mael', markdown: '# Maelstrom workflow\n\nUse `mael`.\n' },
    { ...base(), type: 'message', role: 'user', markdown: 'Restamp the index on HEAD change.' },
  ];
  for (let round = 0; round < 8; round += 1) {
    items.push({
      ...base(),
      type: 'message',
      role: 'assistant',
      markdown: `Round ${round + 1}. The reader stamps the index with the HEAD it scanned, so a moved HEAD makes the stamp stale.\n\n- read the stamp\n- compare it with \`git rev-parse HEAD\`\n- rescan when they differ`,
    });
    for (const status of TOOL_STATUSES) {
      items.push({
        ...base(),
        type: 'tool_call',
        toolUseId: `toolu-long-${n}`,
        tool: status === 'done' ? 'Read' : 'Bash',
        input:
          status === 'done'
            ? { file_path: 'lib/domain/src/mael_domain/task_index.py' }
            : { command: 'uv run pytest lib/domain/tests/test_task_index.py', description: 'Run' },
        status,
        output: status === 'error' ? 'FAILED test_restamp - AssertionError' : 'ok',
      });
    }
  }
  items.push(
    {
      ...base(),
      type: 'shell',
      command: 'git status --short',
      output: ' M task_index.py',
      status: 'done',
    },
    {
      ...base(),
      type: 'permission_request',
      requestId: 'req-long-perm',
      tool: 'Write',
      input: { file_path: 'lib/domain/src/mael_domain/task_index.py' },
      description: 'Write task_index.py',
      decision: 'allow',
    },
    {
      ...base(),
      type: 'question',
      requestId: 'req-long-q',
      questions: [question('Restamp on a partial scan?', 'Restamp', false, ['Yes', 'No'])],
      answers: { 'Restamp on a partial scan?': 'No' },
    },
    {
      ...base(),
      type: 'plan_review',
      requestId: 'req-long-plan',
      documentId: null,
      decision: 'approve',
    },
    { ...base(), type: 'task_notification', status: 'completed', summary: 'The test run finished' },
    {
      ...base(),
      type: 'external_event',
      source: 'github',
      eventType: 'pr.checks_failed',
      attrs: { pr: '118', head: 'abc1234' },
      markdown:
        'CI failed on PR #118 at abc1234. Investigate with `mael gh read-pr` and ' +
        '`mael gh check-log <run> --failed-only`, fix the failures, commit fixups, and run ' +
        '`mael sync`.',
    },
    { ...base(), type: 'compact', trigger: 'auto', preTokens: 168_000, postTokens: 21_000 },
    { ...base(), type: 'compact_summary', markdown: 'The reader now restamps on a full scan.' },
    { ...base(), type: 'gap', droppedEvents: 12 },
    { ...base(), type: 'error', message: 'API Error: 529 overloaded' },
    { ...base(), type: 'raw_event', method: 'system/unknown', params: { note: 'not yet read' } },
    {
      ...base(),
      type: 'milestone',
      name: 'built',
      recognised: true,
      deltaTokens: 19_500,
      costDelta: 0.24,
    },
    { ...base(), type: 'turn_result', subtype: 'success', costUsd: 0.37, durationMs: 412_000 },
    {
      ...base(),
      type: 'message',
      role: 'assistant',
      markdown: 'Adding the HEAD staleness check to the index reader.',
    },
  );
  seed.transcripts[agentId] = { agentId, items, truncatedBefore: true };
  return seed;
}

/** A fresh install: no project, so the About box opens itself. */
function firstRun(): Seed {
  return { world: worldWith({}), transcripts: {} };
}

function empty(): Seed {
  return { world: worldWith({ projects: [makeProject()] }), transcripts: {} };
}

/**
 * The seed with both usage windows read: the 5-hour ahead of pace, so it is
 * amber and the narrow bar shows it, and the week on pace and neutral. The
 * Codex account is on pace, so only its week chip draws.
 *
 * Dated from the page load rather than {@link T}: the app reads the real
 * clock, and a reading stamped at the seed's time would draw as stale.
 */
function usage(): Seed {
  const seed = seedWorld();
  const now = Date.now();
  const resetsIn = (hours: number) => Math.round(now / 1000 + hours * 3600);
  seed.world.host = {
    ...seed.world.host!,
    usage: {
      fiveHour: { utilization: 0.55, resetsAt: resetsIn(3) },
      sevenDay: { utilization: 0.05, resetsAt: resetsIn(6 * 24) },
      at: new Date(now).toISOString(),
    },
    codexUsage: {
      fiveHour: { utilization: 0.21, resetsAt: resetsIn(4) },
      sevenDay: { utilization: 0.31, resetsAt: resetsIn(5 * 24) },
      at: new Date(now).toISOString(),
    },
  };
  return seed;
}

/** The changes scenario, with a ready PR whose head is not the local branch. */
function prDiffers(): Seed {
  const seed = changes();
  const delta = seed.world.worktrees['northwind-delta']!;
  seed.world.worktrees['northwind-delta'] = { ...delta, prState: 'ready', prMatch: 'differ' };
  return seed;
}

/**
 * Three comms over the seed: two open and one closed, and a done task at each
 * landing step. `c1` has reached live, `c2` only merged — one of its tasks is
 * still in progress, and one has no Registered PR, so it has no env to read.
 * `c1` has told its recipients about NORT-20 up to UAT, so it queues NORT-20's
 * live and every step of NORT-21; `c2` has sent nothing.
 */
function comms(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  const done = [
    task({
      id: 'NORT-20',
      project: 'northwind',
      title: 'Export orders as CSV',
      status: 'published',
      branch: 'feat/order-export-csv',
      prNumber: 120,
      landing: { status: 'live', envs: { uat: 'landed', live: 'landed' } },
      comms: ['c1'],
    }),
    task({
      id: 'NORT-21',
      project: 'northwind',
      title: 'Cap the export at 10,000 rows',
      status: 'merged',
      branch: 'feat/order-export-cap',
      prNumber: 121,
      landing: { status: 'uat', envs: { uat: 'landed', live: 'not_yet' } },
      comms: ['c1'],
    }),
    task({
      id: 'NORT-22',
      project: 'northwind',
      title: 'Retry a failed refund webhook',
      status: 'merged',
      branch: 'feat/refund-retry',
      prNumber: 122,
      landing: { status: 'merged', envs: { uat: 'not_yet', live: 'unknown' } },
      comms: ['c2'],
    }),
    task({
      id: 'NORT-23',
      project: 'northwind',
      title: 'Reword the refund email',
      status: 'merged',
      branch: 'feat/refund-email',
      landing: { status: 'done', envs: {} },
      comms: ['c2'],
    }),
  ];
  for (const t of done) world.tasks[t.id] = t;
  world.tasks['NORT-12'] = { ...world.tasks['NORT-12']!, comms: ['c2'] };
  world.tasks['NORT-3'] = {
    ...world.tasks['NORT-3']!,
    landing: { status: 'live', envs: { uat: 'landed', live: 'landed' } },
    comms: ['c3'],
  };
  for (const c of [
    comm({
      id: 'c1',
      title: 'Order export is live',
      codename: 'Lantern',
      content: 'Sales asked to hear when customers can download their orders.',
      recipients: ['#sales', 'ops@northwind.test'],
      category: 'release',
      project: 'northwind',
      updates: [
        {
          id: 'c1.1',
          commId: 'c1',
          createdAt: T(300),
          items: ['done', 'merged', 'uat'].map((step) => ({ taskId: 'NORT-20', step })),
          content: 'Order export is on UAT: try it before Friday.',
          state: 'sent',
          sentAt: T(290),
        },
      ],
    }),
    comm({
      id: 'c2',
      title: 'Refunds retry on their own',
      codename: 'Night Owl',
      content: 'Support wants to stop retrying failed refunds by hand.',
      recipients: ['#support'],
      category: 'release',
      project: 'northwind',
    }),
    comm({
      id: 'c3',
      title: 'Checkout test is stable',
      recipients: ['#eng'],
      category: 'support',
      project: 'riverbend',
      closedMinutesAgo: 60,
    }),
  ]) {
    world.comms[c.id] = c;
  }
  return seed;
}

const LONG_BRANCH = 'feat/rotate-auth-tokens-for-every-service-and-keep-the-old-one-for-a-minute';

/**
 * The changes scenario with every title too long for a phone. No view may
 * scroll sideways on it: only a table or a code block is wider than its view.
 */
function longText(): Seed {
  const seed = changes();
  const { world } = seed;
  world.tasks['NORT-12'] = {
    ...world.tasks['NORT-12']!,
    notebookId: 'northwind/2026-09-22.1-rotate-auth-tokens',
    title:
      'Rotate auth tokens in northwind/services/auth/token_rotation/scheduler_configuration.py and keep the old one for a minute',
    branch: LONG_BRANCH,
    comms: ['c-long'],
  };
  world.worktrees['northwind-delta'] = {
    ...world.worktrees['northwind-delta']!,
    branch: LONG_BRANCH,
  };
  const commits = world.changes['northwind-delta']!.changes.commits;
  commits[0] = {
    ...commits[0]!,
    subject:
      'feat: rotate an auth token on expiry in services/auth/token_rotation/scheduler_configuration.py',
  };
  const doc = world.documents['doc-nort12-tasks']!;
  world.documents[doc.id] = {
    ...doc,
    title:
      'Iteration 2: rotate the tokens in services/auth/token_rotation/scheduler_configuration.py',
  };
  const deep = diff('northwind/services/auth/token_rotation/scheduler/configuration/defaults.py');
  const diffs = world.changes['northwind-delta']!.diffs;
  diffs[CHANGES_SHA] = [...diffs[CHANGES_SHA]!, deep];
  world.comms['c-long'] = comm({
    id: 'c-long',
    codename: 'Thunderbird Lighthouse',
    title:
      'Auth tokens now rotate on their own across every northwind service, and the old token stays valid for a minute',
    recipients: ['#security-and-platform-engineering', 'platform-announcements@northwind.test'],
  });
  return seed;
}

/** One ended step of a seeded operation, `minutesAgo` minutes back. */
function endedStep(
  name: string,
  state: OperationStep['state'],
  minutesAgo: number,
  words = '',
): OperationStep {
  // A few seconds a step, fixed by the name, so a log reads like a real one.
  const seconds = 0.4 + (name.length % 7) * 1.3;
  return { name, words, state, startedAt: T(minutesAgo + seconds / 60), endedAt: T(minutesAgo) };
}

const TEARDOWN = ['stop_env', 'stop_agents', 'stop_sessions', 'rescue_env_vars'];

/** A moment `secondsAgo` before the scenario is built: a running operation's clock reads now. */
const ago = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();

/** A seeded operation: the fields a scenario does not set take their usual values. */
function seededOp(
  o: Pick<Operation, 'id' | 'kind' | 'worktreeId' | 'words' | 'state' | 'steps'> &
    Partial<Operation>,
): Operation {
  return {
    // A worktree id is `<project>-<nato>`.
    project: o.worktreeId?.slice(0, o.worktreeId.lastIndexOf('-')) ?? 'maelstrom',
    taskId: null,
    agentId: null,
    startedAt: o.steps[0]!.startedAt!,
    endedAt: o.state === 'running' ? null : o.steps.findLast((s) => s.endedAt)!.endedAt,
    seen: o.state === 'done',
    ...o,
  };
}

/** `names` as steps of a running operation: the first `done` done, the next running. */
function runningSteps(names: string[], done: number, startedSecondsAgo: number): OperationStep[] {
  const each = startedSecondsAgo / (done + 1);
  return names.map((name, i) => ({
    name,
    words: '',
    state: i < done ? 'done' : i === done ? 'running' : 'pending',
    startedAt: i <= done ? ago(startedSecondsAgo - i * each) : null,
    endedAt: i < done ? ago(startedSecondsAgo - (i + 1) * each) : null,
  }));
}

/**
 * A history of one operation of each ending, and a world that repeats them
 * live: Close on maelstrom-bravo is refused over its two unmerged commits, and
 * Sync on northwind-delta fails. Close on a clean worktree succeeds.
 */
function operations(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  const syncFault = 'git rebase exited 128: could not apply 3f9c2e1 (feat: invoice totals)';
  world.operations = {
    op1: seededOp({
      id: 'op1',
      kind: 'close',
      worktreeId: 'northwind-charlie',
      words: 'Closed charlie',
      state: 'done',
      steps: [...TEARDOWN, 'git_close', 'close_workspace'].map((n) => endedStep(n, 'done', 30)),
    }),
    op2: seededOp({
      id: 'op2',
      kind: 'close',
      worktreeId: 'maelstrom-bravo',
      words: 'Worktree has 2 commit(s) not merged to origin/main',
      state: 'refused',
      steps: [
        ...TEARDOWN.map((n) => endedStep(n, 'done', 12)),
        endedStep('git_close', 'refused', 12, 'Worktree has 2 commit(s) not merged to origin/main'),
        { name: 'close_workspace', words: '', state: 'pending', startedAt: null, endedAt: null },
      ],
    }),
    op3: seededOp({
      id: 'op3',
      kind: 'sync',
      worktreeId: 'northwind-delta',
      words: `Could not sync the worktree: ${syncFault}`,
      state: 'failed',
      steps: [endedStep('rebase', 'failed', 4, syncFault)],
    }),
  };
  world.operationLogs = {
    op1: {
      stop_env: ['Stopped the environment.'],
      git_close: ["Closing worktree 'charlie'...", 'Worktree detached at origin/main.'],
      close_workspace: ["Closed cmux workspace 'northwind-charlie'."],
    },
    op2: {
      stop_env: ['Stopped the environment.'],
      stop_agents: ['Stopped 1 agent.'],
      git_close: ["Closing worktree 'bravo'..."],
    },
    op3: {
      rebase: [
        'Fetching origin...',
        'Rebasing feat/invoices onto origin/main...',
        'CONFLICT (content): Merge conflict in src/invoices/totals.ts',
      ],
    },
  };
  world.operationFaults = { [faultKey('sync', 'northwind-delta')]: syncFault };
  return seed;
}

/**
 * The console with work in it: three operations running, a close refused over
 * unmerged commits and a merge failed, both unseen, and two done earlier.
 * The running ones hold their step, so the strip and the meter can be read.
 */
function operationsLive(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  const closeSteps = [...TEARDOWN, 'git_close', 'close_workspace'];
  const mergeFault =
    'gh pr merge exited 1: Pull request is not mergeable: the base branch policy prohibits the merge';
  world.operations = {
    op1: seededOp({
      id: 'op1',
      kind: 'close',
      worktreeId: 'northwind-charlie',
      words: 'Closed charlie',
      state: 'done',
      steps: closeSteps.map((n) => endedStep(n, 'done', 40)),
    }),
    op2: seededOp({
      id: 'op2',
      kind: 'env',
      worktreeId: 'northwind-delta',
      words: 'Started the environment of delta',
      state: 'done',
      // Newer than both unseen ends, so only the pin keeps them above it.
      steps: ['stop_env', 'start_env'].map((n) => endedStep(n, 'done', 1)),
    }),
    op3: seededOp({
      id: 'op3',
      kind: 'merge',
      worktreeId: 'northwind-delta',
      words: `Could not merge the pull request: ${mergeFault}`,
      state: 'failed',
      steps: [endedStep('merge_pr', 'failed', 6, mergeFault)],
    }),
    op4: seededOp({
      id: 'op4',
      kind: 'close',
      worktreeId: 'maelstrom-bravo',
      words: 'Worktree has 2 commit(s) not merged to origin/main',
      state: 'refused',
      steps: [
        ...TEARDOWN.map((n) => endedStep(n, 'done', 3)),
        endedStep('git_close', 'refused', 3, 'Worktree has 2 commit(s) not merged to origin/main'),
        { name: 'close_workspace', words: '', state: 'pending', startedAt: null, endedAt: null },
      ],
    }),
    op5: seededOp({
      id: 'op5',
      kind: 'close',
      worktreeId: 'maelstrom-alpha',
      words: 'Closing alpha',
      state: 'running',
      steps: runningSteps(closeSteps, 2, 9),
    }),
    op6: seededOp({
      id: 'op6',
      kind: 'sync',
      worktreeId: 'northwind-alpha',
      words: 'Syncing alpha',
      state: 'running',
      steps: runningSteps(['rebase'], 0, 4),
    }),
    op7: seededOp({
      id: 'op7',
      kind: 'env',
      worktreeId: 'northwind-bravo',
      words: 'Restarting the environment of bravo',
      state: 'running',
      steps: runningSteps(['stop_env', 'start_env'], 1, 2),
    }),
  };
  world.operationLogs = {
    op1: {
      stop_env: ['Stopped the environment.'],
      git_close: ["Closing worktree 'charlie'...", 'Worktree detached at origin/main.'],
      close_workspace: ["Closed cmux workspace 'northwind-charlie'."],
    },
    op2: { start_env: ['web: started on :3501', 'api: started on :3502'] },
    op3: {
      merge_pr: [
        'Merging pull request #212 (feat/invoices) into main...',
        'X Pull request sminnee/northwind#212 is not mergeable: the base branch policy prohibits the merge.',
        'To have the pull request merged after all the requirements have been met, add the `--auto` flag.',
      ],
    },
    op4: {
      stop_env: ['Stopped the environment.'],
      stop_agents: ['Stopped 1 agent.'],
      git_close: [
        "Closing worktree 'bravo'...",
        '2 commits are not on origin/main:',
        '  4be1c07 feat: desk prune',
        '  9a03d2f test: prune keeps uncovered projects',
      ],
    },
    op5: { stop_env: ['Stopped the environment.'], stop_agents: ['Stopped 2 agents.'] },
    op6: { rebase: ['Fetching origin...'] },
    op7: { stop_env: ['web: stopped', 'api: stopped'] },
  };
  return seed;
}

/**
 * The board under operations: on the desk, a close runs on maelstrom-alpha, a
 * close on maelstrom-bravo is refused and a shelve on northwind-delta failed,
 * both unseen. A sync runs on northwind-bravo, whose agent works: its box
 * marks, and its node does not.
 */
function operationsBoard(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  const closeSteps = [...TEARDOWN, 'git_close', 'close_workspace'];
  const shelveFault = 'git push exited 1: the remote branch moved under the worktree';
  world.operations = {
    op1: seededOp({
      id: 'op1',
      kind: 'close',
      worktreeId: 'maelstrom-alpha',
      words: 'Closing alpha',
      state: 'running',
      steps: runningSteps(closeSteps, 2, 9),
    }),
    op2: seededOp({
      id: 'op2',
      kind: 'close',
      worktreeId: 'maelstrom-bravo',
      words: 'Worktree has 2 commit(s) not merged to origin/main',
      state: 'refused',
      steps: [
        ...TEARDOWN.map((n) => endedStep(n, 'done', 3)),
        endedStep('git_close', 'refused', 3, 'Worktree has 2 commit(s) not merged to origin/main'),
        { name: 'close_workspace', words: '', state: 'pending', startedAt: null, endedAt: null },
      ],
    }),
    op3: seededOp({
      id: 'op3',
      kind: 'shelve',
      worktreeId: 'northwind-delta',
      words: `Could not shelve the worktree: ${shelveFault}`,
      state: 'failed',
      steps: [endedStep('stop_env', 'done', 5), endedStep('git_shelve', 'failed', 5, shelveFault)],
    }),
    op4: seededOp({
      id: 'op4',
      kind: 'sync',
      worktreeId: 'northwind-bravo',
      words: 'Syncing bravo',
      state: 'running',
      steps: runningSteps(['fetch', 'rebase', 'push'], 1, 4),
    }),
  };
  world.operationLogs = {
    op1: { stop_env: ['Stopped the environment.'], stop_agents: ['Stopped 1 agent.'] },
    op2: { git_close: ["Closing worktree 'bravo'...", '2 commits are not on origin/main:'] },
    op3: { git_shelve: [shelveFault] },
    op4: { fetch: ['Fetching origin...'] },
  };
  return seed;
}

/** The kinds a long history cycles through, with the words each ends on. */
const HISTORY: { kind: Operation['kind']; steps: string[]; words: (nato: string) => string }[] = [
  { kind: 'sync', steps: ['rebase'], words: (n) => `Synced ${n}` },
  {
    kind: 'env',
    steps: ['stop_env', 'start_env'],
    words: (n) => `Restarted the environment of ${n}`,
  },
  {
    kind: 'close',
    steps: [...TEARDOWN, 'git_close', 'close_workspace'],
    words: (n) => `Closed ${n}`,
  },
  { kind: 'merge', steps: ['merge_pr'], words: (n) => `Merged the pull request of ${n}` },
];

/**
 * Sixty operations over the last day, so the console's list scrolls. Every
 * seventh one failed and every eleventh was refused; all have been seen.
 */
function operationsHistory(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  const worktrees = Object.values(world.worktrees).filter((w) => w.nato !== '_main');
  world.operations = {};
  world.operationLogs = {};
  for (let i = 1; i <= 60; i++) {
    const id = `op${i}`;
    const shape = HISTORY[i % HISTORY.length]!;
    const worktree = worktrees[i % worktrees.length]!;
    const minutesAgo = (61 - i) * 23;
    const state: Operation['state'] = i % 7 === 0 ? 'failed' : i % 11 === 0 ? 'refused' : 'done';
    const fault = state === 'failed' ? 'git fetch exited 128: could not read from remote' : '';
    const refusal = state === 'refused' ? 'Worktree has uncommitted changes' : '';
    const last = shape.steps.length - 1;
    world.operations[id] = seededOp({
      id,
      kind: shape.kind,
      worktreeId: worktree.id,
      words: fault || refusal || shape.words(worktree.nato),
      state,
      seen: true,
      steps: shape.steps.map((n, s) =>
        s < last
          ? endedStep(n, 'done', minutesAgo)
          : endedStep(n, state, minutesAgo, fault || refusal),
      ),
    });
    world.operationLogs[id] = {
      [shape.steps[last]!]: [fault || refusal || 'Done.'].filter(Boolean),
    };
  }
  return seed;
}

/** NORT-7's worktree with two commits not on main, so its Dismiss is refused at `git_close`. */
function dismissRefused(): Seed {
  const seed = seedWorld();
  const alpha = seed.world.worktrees['northwind-alpha']!;
  seed.world.worktrees[alpha.id] = { ...alpha, localCommits: 2 };
  return seed;
}

/** NORT-7.1 ready to launch, with a fault planted on the launch's `write_env` step. */
function launchFails(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  world.tasks['NORT-7.1'] = { ...world.tasks['NORT-7.1']!, actionable: true };
  world.operationFaults = {
    [faultKey('launch', 'NORT-7.1')]: {
      step: 'write_env',
      words: '.env is not writable: Permission denied',
    },
  };
  return seed;
}

/**
 * cobalt's own view: monolith's **Delegated agent** works in delta. cobalt has
 * `host_name: cobalt`, so delta's id carries the prefix; the seed's other ids
 * stay bare, and read as cobalt's too.
 */
function delegatedAgent(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  world.host = { ...world.host!, name: 'cobalt', idPrefix: 'cobalt' };
  const delta = 'cobalt:northwind-delta';
  world.worktrees[delta] = { ...world.worktrees['northwind-delta']!, id: delta };
  delete world.worktrees['northwind-delta'];
  for (const agent of Object.values(world.agents))
    if (agent.worktreeId === 'northwind-delta')
      world.agents[agent.id] = {
        ...agent,
        worktreeId: delta,
        parentUrl: agent.parent ? '' : 'https://monolith.tailbaef49.ts.net:2772',
      };
  return seed;
}

/** NORT-7.1 can launch; the remote host `cobalt` is online, `zinc` is not, and `tin` is not tried yet. */
function remoteHost(): Seed {
  const seed = seedWorld();
  const { world } = seed;
  world.tasks['NORT-7.1'] = { ...world.tasks['NORT-7.1']!, actionable: true };
  world.agents['d9a4c7f1'] = { ...world.agents['d9a4c7f1']!, host: 'zinc' };
  // A worktree cobalt owns, closing there: its operation is merged here.
  const echo = 'cobalt:northwind-echo';
  world.worktrees[echo] = {
    ...world.worktrees['northwind-delta']!,
    id: echo,
    nato: 'echo',
    branch: 'feat/echo',
  };
  world.operations['cobalt:op3'] = seededOp({
    id: 'cobalt:op3',
    kind: 'close',
    project: 'northwind',
    worktreeId: echo,
    words: 'Closing echo',
    state: 'running',
    steps: runningSteps([...TEARDOWN, 'git_close'], 1, 6),
  });
  world.host = {
    ...world.host!,
    remoteHosts: [
      { name: 'cobalt', online: true, since: T(9), reason: '', cmux: true, ssh: false },
      {
        name: 'zinc',
        online: false,
        since: T(9),
        reason: 'Cannot connect to host zinc.ts.net:2772',
        cmux: true,
        ssh: true,
      },
      // Not tried yet.
      { name: 'tin', online: false, since: '', reason: '', cmux: null, ssh: null },
    ],
  };
  return seed;
}

function hostDown(): Seed {
  const seed = seedWorld();
  seed.world.host = { ...seed.world.host!, reachable: false, since: T(3) };
  return seed;
}

/** NORT-9's agent at rest with 152k of context, its last request an hour and a half ago. */
function coldCache(state: 'idle' | 'exited'): Seed {
  const seed = seedWorld();
  const agent = seed.world.agents['d9a4c7f1']!;
  seed.world.agents['d9a4c7f1'] = {
    ...agent,
    state,
    exitCode: state === 'exited' ? 0 : null,
    lastRequestAt: T(90),
  };
  return seed;
}

function signedOut(): Seed {
  const seed = seedWorld();
  seed.world.auth = { state: 'anonymous' };
  return seed;
}

function pendingPasskey(): Seed {
  const seed = seedWorld();
  seed.world.auth = { state: 'pending', code: 'K7QF-2M9D', label: 'Chrome on macOS' };
  return seed;
}

export const SCENARIOS = {
  'busy-desk': {
    about: 'A desk as busy as a real one, for the phone: three lanes and full zones.',
    build: busyDesk,
    screen: at({ view: 'desk', mode: 'list', zone: 'running' }),
  },
  site: {
    about: "The public site's desk: three made-up projects, a chain, and a permission ask.",
    build: siteDesk,
  },
  'site-decision': {
    about: "The site's desk, with the asking node expanded: its Decision shows.",
    build: siteDesk,
    screen: at({ card: { kind: 'task', id: SITE_ASK_TASK } }),
  },
  desk: { about: 'The seed: two projects, working agents and three open asks.', build: seedWorld },
  'every-state': {
    about: 'One node for each node state, each PR state, and a partial env.',
    build: everyState,
  },
  detail: {
    about: 'A finished task with a milestone band, a PR, and a document of each kind.',
    build: detail,
    screen: at({ card: { kind: 'task', id: DETAIL_TASK } }),
  },
  changes: {
    about: 'A worktree with dirty files and commits, and a diff of each status.',
    build: changes,
    screen: at({ panel: changesTab('northwind-delta') }),
  },
  'pr-differs': {
    about: 'A ready PR whose head is not the local branch: Merge waits for a sync.',
    build: prDiffers,
    screen: at({ card: { kind: 'task', id: 'NORT-12' }, panel: changesTab('northwind-delta') }),
  },
  asks: {
    about: 'Each ask: permission, question, plan review, and the five server items.',
    build: asks,
    screen: at({ panel: sessionTab(ASK_AGENT) }),
  },
  transcript: {
    about: 'A long session with every item type and every tool-call status.',
    build: transcript,
    screen: at({ panel: sessionTab('c3e8f1b5') }),
  },
  usage: {
    about: 'The seed with both usage windows read, one ahead of pace, and a Codex reading.',
    build: usage,
  },
  devenv: {
    about: "The seed, with delta's session and its dev env tab side by side.",
    build: seedWorld,
    screen: at({ panel: sessionTab('e5b1d8c3') }),
    ui: {
      tabs: [sessionTab('e5b1d8c3'), devEnvTab('northwind-delta', 'web')],
      splitTabs: { 'northwind-delta': devEnvTab('northwind-delta', 'web').key },
    },
  },
  'cold-cache': {
    about: 'An idle agent with a large context and a cold cache: Compact first is on.',
    build: () => coldCache('idle'),
    screen: at({ panel: sessionTab('d9a4c7f1') }),
  },
  'stopped-session': {
    about: 'A Stopped session with a cold cache: a send resumes it, and compacts first.',
    build: () => coldCache('exited'),
    screen: at({ panel: sessionTab('d9a4c7f1') }),
  },
  empty: { about: 'An empty desk, with no worktree.', build: empty },
  'first-run': { about: 'A fresh install with no project: the About box.', build: firstRun },
  'host-down': { about: 'The agent host does not answer.', build: hostDown },
  'signed-out': { about: 'A browser with no sign-in: the Sign-in screen.', build: signedOut },
  'pending-passkey': {
    about: 'A new passkey that waits for `mael auth verify` on the host.',
    build: pendingPasskey,
  },
  comms: {
    about: 'Two open comms and a closed one, over tasks at each landing step.',
    build: comms,
    screen: at({ view: 'comms' }),
  },
  operations: {
    about: 'An operation of each ending, and worktrees that close, refuse and fail live.',
    build: operations,
    screen: at({ view: 'projects', projectDetail: 'northwind', projectTab: 'worktrees' }),
  },
  'operations-live': {
    about:
      'Three operations running, one refused and one failed: the console strip and its reading.',
    build: operationsLive,
  },
  'operations-board': {
    about: 'A close running, a close refused, a shelve failed and a sync: the board marks each.',
    build: operationsBoard,
  },
  'operations-history': {
    about: 'Sixty operations over a day, so the console list scrolls.',
    build: operationsHistory,
  },
  dismiss: {
    about: "NORT-7's card: its Dismiss closes alpha, then takes the node off the desk.",
    build: seedWorld,
    screen: at({ card: { kind: 'task', id: 'NORT-7' } }),
  },
  'dismiss-refused': {
    about: "NORT-7's card: alpha has unmerged commits, so its Dismiss is refused.",
    build: dismissRefused,
    screen: at({ card: { kind: 'task', id: 'NORT-7' } }),
  },
  'launch-fails': {
    about: "NORT-7.1's card: its launch fails writing the worktree's .env.",
    build: launchFails,
    screen: at({ card: { kind: 'task', id: 'NORT-7.1' } }),
  },
  'remote-host': {
    about: "NORT-7.1's card: it launches here, or on cobalt; zinc is offline.",
    build: remoteHost,
    screen: at({ card: { kind: 'task', id: 'NORT-7.1' } }),
  },
  'delegated-agent': {
    about: "cobalt's board: monolith's delegated agent works in delta.",
    build: delegatedAgent,
  },
  'long-text': {
    about: 'Titles, ids, a branch, a commit and a comm too long for a phone.',
    build: longText,
    screen: at({ view: 'list' }),
  },
  mockup: {
    about: 'The desk of the brand mockups, from their data file, for the fidelity check.',
    build: mockupWorld,
  },
  'mockup-asks': {
    about:
      "The mockups' asks state: the session waits on its plan review, a permission and a question.",
    build: () => mockupWorld({ asks: true }),
    screen: at({ panel: sessionTab(mockSession.agent) }),
  },
} satisfies Record<string, Scenario>;

/** The URL a scenario opens on: the desk, for one whose first screen is the point. */
export const screenOf = (name: ScenarioName): string =>
  (SCENARIOS[name] as Scenario).screen ?? '/desk/graph';

export type ScenarioName = keyof typeof SCENARIOS;

export function isScenarioName(name: string | null): name is ScenarioName {
  return name !== null && Object.hasOwn(SCENARIOS, name);
}
