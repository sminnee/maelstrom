import { deskIdForTask } from '../protocol/deskId';
import { doneStatuses } from '../protocol/entities';
import type {
  Agent,
  DeskEntry,
  Operation,
  Project,
  Task,
  Worktree,
  WorktreeMergeRequest,
} from '../protocol/entities';
import type { Attention, LoginDetail } from '../protocol/attention';
import type { Document } from '../protocol/documents';
import type { PermissionRequestItem, PlanReviewItem, QuestionItem } from '../protocol/transcript';
import { emptyFakeWorld, type FakeWorld } from './fakeServer';

export function makeProject(over: Partial<Project> = {}): Project {
  return {
    id: 'northwind',
    name: 'northwind',
    hasLinear: false,
    warnings: [],
    taskSkills: [],
    repoUrl: null,
    links: [],
    ...over,
  };
}

/** A branch's **Merge request** as its worktree node shows it: `passed`, with no Build running. */
export function makeMergeRequest(over: Partial<WorktreeMergeRequest> = {}): WorktreeMergeRequest {
  return {
    id: 'mr3',
    task: 'northwind/t1',
    status: 'passed',
    sha: 'a'.repeat(40),
    description: '',
    detail: '',
    gate: null,
    ...over,
  };
}

export function makeWorktree(over: Partial<Worktree> = {}): Worktree {
  return {
    id: 'northwind-alpha',
    project: 'northwind',
    nato: 'alpha',
    path: '/Users/dev/Projects/northwind/northwind-alpha',
    branch: 'feat/orders',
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
    sshTarget: '',
    gate: null,
    ...over,
  };
}

export function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: 'NORT-7',
    notebookId: 'NORT-7',
    project: 'northwind',
    title: 'Add order export',
    status: 'todo',
    command: '',
    mode: 'auto',
    branch: 'feat/orders',
    parent: '',
    follows: [],
    priority: 'medium',
    model: '',
    executeModel: '',
    prs: [],
    postMerge: '',
    sensitive: false,
    // Derived as the server derives it, unless the caller says otherwise.
    done: doneStatuses(over.postMerge ?? '').includes(over.status ?? 'todo'),
    content: '',
    log: [],
    created: '2026-09-01T00:00:00Z',
    updated: '2026-09-01T00:00:00Z',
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

export function makeAgent(over: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-1',
    parent: '',
    description: '',
    state: 'processing',
    session: 'sess-1',
    cwd: '/Users/dev/Projects/northwind/northwind-alpha',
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
    taskId: 'NORT-7',
    project: 'northwind',
    worktreeId: 'northwind-alpha',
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

export function makeDocument(over: Partial<Document> = {}): Document {
  return {
    id: 'doc-1',
    agentId: 'agent-1',
    taskId: 'NORT-7',
    kind: 'plan',
    title: 'Plan',
    markdown: '# Plan\n\nDo the thing.\n',
    version: 1,
    status: 'awaiting-review',
    source: { type: 'plan_review', requestId: 'req-1', planFilePath: '' },
    // A group of one, unless the test is about a group.
    group: { id: over.id ?? 'doc-1', title: over.title ?? 'Plan', position: 0 },
    archived: false,
    links: [],
    ...over,
  };
}

export function makePermissionRequest(
  over: Partial<PermissionRequestItem> = {},
): PermissionRequestItem {
  return {
    id: 'p1',
    ts: '',
    type: 'permission_request',
    requestId: 'req-1',
    tool: 'Write',
    input: { file_path: '/tmp/hello.txt' },
    description: 'Write hello.txt',
    ...over,
  };
}

export function makeQuestionItem(over: Partial<QuestionItem> = {}): QuestionItem {
  return { id: 'q1', ts: '', type: 'question', requestId: 'req-1', questions: [], ...over };
}

export function makePlanReview(over: Partial<PlanReviewItem> = {}): PlanReviewItem {
  return { id: 'pr1', ts: '', type: 'plan_review', requestId: 'req-1', documentId: null, ...over };
}

export function makeAttention(over: Partial<Attention> = {}): Attention {
  return {
    id: 'att-1',
    kind: 'plan_review',
    agentId: 'agent-1',
    taskId: 'NORT-7',
    documentId: null,
    requestId: 'req-1',
    summary: 'Plan awaiting review',
    raisedAt: '2026-09-01T00:00:00Z',
    clearedAt: null,
    ...over,
  };
}

/** The detail of a Login prompt, as `mael aws login` raises it. */
export function makeLoginDetail(over: Partial<LoginDetail> = {}): LoginDetail {
  return {
    kind: 'login',
    title: 'AWS SSO: example',
    loginAs: 'the agent user, in a private browser window',
    facts: [
      { label: 'Start URL', value: 'https://example.awsapps.com/start' },
      { label: 'dev', value: '111111111111 / dev-read' },
    ],
    url: 'https://example.awsapps.com/start/#/device?user_code=ABCD-EFGH',
    code: 'ABCD-EFGH',
    expiresAt: '2026-09-01T00:10:00Z',
    ...over,
  };
}

/** An open `login` item, as `mael aws login` raises it. */
export function makeLoginAttention(over: Partial<Attention> = {}): Attention {
  return makeAttention({
    id: 'login-1',
    kind: 'login',
    requestId: null,
    summary: 'AWS SSO: example: enter code ABCD-EFGH',
    prompt: makeLoginDetail(),
    ...over,
  });
}

export function makeDeskEntry(over: Partial<DeskEntry> = {}): DeskEntry {
  return { id: deskIdForTask('NORT-7'), addedAt: '2026-09-01T00:00:00Z', ...over };
}

/** Desk entries for every one of `tasks`, for a world drawn whole. */
export function onDesk(tasks: Task[]): DeskEntry[] {
  return tasks.map((t) => makeDeskEntry({ id: deskIdForTask(t.id) }));
}

/** A world holding the given entities, keyed by id. A `WorldView` reads it as-is. */
export function worldWith(parts: {
  projects?: Project[];
  worktrees?: Worktree[];
  tasks?: Task[];
  agents?: Agent[];
  documents?: Document[];
  attention?: Attention[];
  desk?: DeskEntry[];
  operations?: Operation[];
}): FakeWorld {
  const world = emptyFakeWorld();
  for (const p of parts.projects ?? []) world.projects[p.id] = p;
  for (const w of parts.worktrees ?? []) world.worktrees[w.id] = w;
  for (const t of parts.tasks ?? []) world.tasks[t.id] = t;
  for (const a of parts.agents ?? []) world.agents[a.id] = a;
  for (const d of parts.documents ?? []) world.documents[d.id] = d;
  for (const a of parts.attention ?? []) world.attention[a.id] = a;
  for (const e of parts.desk ?? []) world.desk[e.id] = e;
  for (const o of parts.operations ?? []) world.operations[o.id] = o;
  return world;
}
