import type { PermissionMode } from './modes';
import type { AgentId, DeskId, OperationId, ProjectId, RequestId, TaskId, WorktreeId } from './ids';

/**
 * Which of the four stages a task's work is in, named as the imperative of the
 * work itself. Read from the task's `command`; never sent on the wire.
 */
export type Phase = 'shape' | 'plan' | 'build' | 'land';

/** The folder a task sits in. Mirrors the notebook's five statuses. */
export type TaskStatus =
  'todo' | 'in-progress' | 'built' | 'merged' | 'published' | 'cancelled' | 'template';

export const TASK_STATUSES = [
  'todo',
  'in-progress',
  'built',
  'merged',
  'published',
  'cancelled',
  'template',
] as const satisfies readonly TaskStatus[];

/**
 * A status a move may name: each stored status, and `done`, which the server
 * resolves to the task's done status. See docs/specs/tasks/CONTEXT.md, "Done".
 */
export type StatusMove = TaskStatus | 'done';

/**
 * The statuses that count as done for a task with this `postMerge`. Mirrors
 * `done_statuses` in `task.py`: with post-merge work, only `published` is done.
 */
export function doneStatuses(postMerge: string): readonly TaskStatus[] {
  return postMerge.trim() ? ['published'] : ['merged', 'published'];
}

/**
 * Whether the task's build has ended: `built`, `merged` or `published`. It
 * frees the tasks that follow it. Mirrors `build_ended` in `task.py`. See
 * docs/specs/tasks/CONTEXT.md, "Build ended".
 */
export const buildEnded = (task: Pick<Task, 'status'> | undefined): boolean =>
  task !== undefined &&
  (task.status === 'built' || task.status === 'merged' || task.status === 'published');

/** Whether the task is done or cancelled: nothing it follows gates it now. */
export const isTerminal = (task: Pick<Task, 'status' | 'done'>) =>
  task.done || task.status === 'cancelled';

/** Whether the task's work is pushed or closed: built, merged, published, done or cancelled. */
export const isPastBuild = (task: Pick<Task, 'status' | 'done'>) =>
  isTerminal(task) ||
  task.status === 'built' ||
  task.status === 'merged' ||
  task.status === 'published';

export type TaskMode = PermissionMode;

/** A **Task skill**: one `task_skills:` entry of the project's `.maelstrom.yaml`. */
export interface TaskSkill {
  label: string;
  command: string;
  mode: PermissionMode;
}

export interface Project {
  id: ProjectId;
  name: string;
  /** Whether the project names a Linear team in its `.maelstrom.yaml`. */
  hasLinear: boolean;
  /** The **Project warning** list. See `CONTEXT.md`. */
  warnings: string[];
  /** The project's task skills, in config order. */
  taskSkills: TaskSkill[];
  /** The web URL of the project's repo, from `remote.origin.url`; `null` with none. */
  repoUrl: string | null;
  /** The **Project link** list: `links:` of the project's `.maelstrom.yaml`, in config order. */
  links: ProjectLink[];
}

/** A **Project link**: one `links:` entry of the project's `.maelstrom.yaml`. */
export interface ProjectLink {
  label: string;
  url: string;
}

/** One doc of a **Doc section**: a repo-relative path and the title the tree shows. */
export interface ProjectDoc {
  path: string;
  title: string;
}

/** One **Doc section**: `tree` shows folders, `flat` one list of titles. */
export interface DocSection {
  label: string;
  layout: 'tree' | 'flat';
  docs: ProjectDoc[];
}

/** `GET /api/projects/{id}/docs`: the **Project docs** of `_main` at HEAD. */
export interface ProjectDocs {
  sections: DocSection[];
}

/** `GET /api/projects/{id}/docs/file`: one file of `_main` at HEAD. `text` is `null` for a binary file, and when `truncated`. */
export interface ProjectDocFile {
  path: string;
  text: string | null;
  truncated: boolean;
}

/** How close a pull request is to merging. Decided in Python — see **PR state** in `CONTEXT.md`. */
export type PrState =
  'merged' | 'ci-failed' | 'ci-running' | 'conflict' | 'checks-unreadable' | 'unknown' | 'ready';

/** A worktree's env state — see **Env state** in `CONTEXT.md`. */
export type EnvStateName = 'running' | 'partial' | 'stopped';

/** One per-worktree service. `url` is `''` unless the service is web-facing. */
export interface WorktreeService {
  name: string;
  optional: boolean;
  running: boolean;
  url: string;
}

export interface WorktreeEnv {
  state: EnvStateName;
  /**
   * The declared per-worktree services in config order, optional ones included.
   * A Procfile project lists its tracked services and a synthetic `app`.
   */
  services: WorktreeService[];
  /** Each **Declared secret**. Absent from a Remote host on an older release. */
  secrets?: DeclaredSecret[];
  /** The name of each **Shared service**. Absent from a Remote host on an older release. */
  sharedServices?: string[];
}

/** One **Declared secret** of a worktree, and the services that need it. */
export interface DeclaredSecret {
  name: string;
  /** Each service that lists it, shared ones too. */
  services: string[];
  /** Only optional services need it, so a default start does not. */
  optional: boolean;
}

/** Mirrors one row of `mael --json list-all`. */
export interface Worktree {
  id: WorktreeId;
  project: ProjectId;
  nato: string;
  path: string;
  branch: string;
  isClosed: boolean;
  dirtyFiles: number;
  localCommits: number;
  prNumber: number | null;
  /** Commits on the open PR, or `null` when there is no PR. */
  prCommits: number | null;
  /**
   * Commits pushed with no open PR, or `null` when a PR is open. A branch
   * whose PR merged and which now waits on a new one reads its remote commits
   * here.
   */
  pushedCommits: number | null;
  /** The PR's browse URL, or `''` when there is no PR or no browse URL for the repo. */
  prUrl: string;
  /** How close the PR is to merging, or `''` when there is no PR. */
  prState: PrState | '';
  prDraft: boolean;
  /** When the PR merged, ISO 8601, or `''` when there is no PR or it is open. */
  prMergedAt: string;
  /**
   * The **PR match**: `'match'` when the local `HEAD` is the PR head, `'differ'`
   * when not, `''` with no open PR or an unknown head.
   */
  prMatch: '' | 'match' | 'differ';
  /**
   * **Stale PR state**: the last PR read failed, timed out or stood off, so the
   * `pr*` fields are the last known state, not the current one.
   */
  prStale: boolean;
  /** **Auto-merge** is on: GitHub merges the PR when it is `ready`. */
  prAutoMerge: boolean;
  /** The repository lets a PR turn **Auto-merge** on. */
  prAutoMergeAllowed: boolean;
  /** The worktree's first web-facing port as a URL, or `''` with none. */
  appUrl: string;
  /** Whether something listens on `appUrl`'s port: a port probe, not the tracked pid. */
  appRunning: boolean;
  /** Absent from a server older than the UI; read it as stopped with no services. */
  env?: WorktreeEnv;
  sessionCount: number;
  /** The `cmux://` link to the pane of the worktree's first terminal, or `''` with none. */
  shellUrl: string;
  /** The SSH target `user@host:/path` of the worktree, or `''` when the server has no `dev_host`. */
  sshTarget: string;
  /** Absent from a server older than the UI; read it as no service connected. */
  liveFeedback?: LiveFeedbackService[];
  /** The worktree's live **Gate job**, or `null` with none. The server picks it. */
  gate: WorktreeGate | null;
  /**
   * The branch's current **Merge request** in a `merge: local` project, or
   * `null`. Absent from a server older than the UI; read it as none.
   */
  mergeRequest?: WorktreeMergeRequest | null;
}

/** A **Merge request**'s status: see `mael_domain.merge_request.Status`. */
export type MergeRequestStatus =
  'queued' | 'building' | 'passed' | 'stale' | 'failed' | 'withdrawn' | 'merged';

/** The branch's current **Merge request**, as its worktree node shows it. */
export interface WorktreeMergeRequest {
  id: string;
  /** `<project>/<task id>`: the task the request belongs to. */
  task: string;
  status: MergeRequestStatus;
  sha: string;
  /** The submitted `.drafts/pr.md` text, which the Merge confirm shows; `''` with none. */
  description: string;
  /** The linked Build's failed gates and log, or its failed step; `''` with none. */
  detail: string;
  /** The running Build's **Gate job**, in its Build worktree; `null` while none runs. */
  gate: WorktreeGate | null;
}

/** The one gate job a worktree shows. */
export interface WorktreeGate {
  jobId: string;
  state: GateJob['state'];
  /** The name of the gate that runs now, or `null` with none running. */
  gate: string | null;
  /** The place in tangier's queue, from 1; `null` once the job runs. */
  queuePosition: number | null;
}

/**
 * One dev server of the worktree with a **Live feedback** client connected,
 * and the params it exposes, by name. Its preview draws a switch for each boolean param.
 */
export interface LiveFeedbackService {
  service: string;
  params: Record<string, LiveFeedbackParam>;
}

/** One **Live feedback param**. `boolean` is the one type the server takes. */
export interface LiveFeedbackParam {
  label: string;
  type: 'boolean';
  description: string;
  value: boolean;
}

/** One **Dirty file**: its path and `git status`'s letter, `?` when untracked. */
export interface ChangedFile {
  path: string;
  status: string;
}

/** One commit on a worktree's branch that `main` does not have. */
export interface BranchCommit {
  sha: string;
  shortSha: string;
  subject: string;
  /** The message after its subject line; `''` when there is none. */
  body: string;
  author: string;
  /** ISO 8601, the author date. */
  date: string;
  filesChanged: number;
}

/** `GET /api/worktrees/{id}/changes`: what the Changes tab can show. */
export interface WorktreeChanges {
  dirtyFiles: ChangedFile[];
  /** Oldest first. */
  commits: BranchCommit[];
}

export interface DiffLine {
  kind: 'context' | 'add' | 'remove';
  text: string;
  /** `null` on an added line. */
  oldLine: number | null;
  /** `null` on a removed line. */
  newLine: number | null;
}

/**
 * New-side lines `start` to `end`, 1-based and inclusive. A range that holds
 * no lines ends one before it starts: the hunk of a deleted file is `{1, 0}`.
 */
export interface LineRange {
  start: number;
  end: number;
}

/** A range in one file of a rev. */
export interface FileRange {
  path: string;
  range: LineRange;
}

/** Consecutive lines of one file. Every line is context when it is not from a diff. */
export interface LineSpan {
  range: LineRange;
  lines: DiffLine[];
}

export interface DiffHunk extends LineSpan {
  /** The `@@ -a,b +c,d @@` line as git wrote it. */
  header: string;
}

/** One file of `GET /api/worktrees/{id}/diff`. */
export interface FileDiff {
  path: string;
  /** The path before a rename, else `null`. */
  oldPath: string | null;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  binary: boolean;
  additions: number;
  deletions: number;
  /** The file passed the line cap, so `hunks` holds its first lines only. */
  truncated: boolean;
  /** The file's `#!` line, read only for a name with no extension, else `null`. */
  shebang: string | null;
  /** A **Language server** reads the file, so a name in it can be followed. */
  navigable: boolean;
  hunks: DiffHunk[];
}

/** One **Diff group** of `GET /api/worktrees/{id}/diff`, with its files. */
export interface FileGroup {
  name: string;
  collapsed: boolean;
  /** The group's file paths, in diff order. */
  paths: string[];
}

/** `GET /api/worktrees/{id}/excerpt`: lines of one file on the new side of a rev. */
export interface FileExcerpt {
  rev: string;
  path: string;
  /** A **Language server** reads the file, so a name in it can be followed. */
  navigable: boolean;
  /** The file's line count: 0 for a binary file, or one past the size cap. */
  total: number;
  /** The range passed the line cap, so `span` holds its first lines only. */
  truncated: boolean;
  /** Every line `context`, with `oldLine` equal to `newLine`. */
  span: LineSpan;
}

/** One place a name is defined or used. */
export interface CodeTarget {
  /** Relative to the worktree; absolute for a file outside it, such as typeshed. */
  path: string;
  /**
   * The lines to pin: the **Fragment** that holds the name, else a window around it.
   * Outside the rev, the name's own lines.
   */
  range: LineRange;
  /** The rev holds `path`. A file outside the worktree, or one the rev does not track, is in no rev. */
  inRev: boolean;
  /** The 1-based line of the name. Absent: `range.start`. */
  anchor?: number;
  /** The dotted name of the function, method or class that holds the name, such as `Order.total`. */
  symbol?: string;
}

/** `GET /api/worktrees/{id}/definition`: where a name is defined, and its uses when the click is on the definition. */
export interface Definition {
  rev: string;
  targets: CodeTarget[];
  /** Each use of the name in the rev, when the click is on its definition. `null` for a use. */
  references: CodeTarget[] | null;
  /** The references past the cap, which `references` leaves out. */
  moreReferences?: number;
  /**
   * `no_server`: no **Language server** reads the file. `no_definition`: the server found none.
   * `no_references`: the click is on the definition, and the rev holds no use of it.
   */
  reason: 'ok' | 'no_server' | 'no_definition' | 'no_references';
}

/** `GET /api/worktrees/{id}/tree`: every file path on the new side of a rev. */
export interface FileList {
  rev: string;
  paths: string[];
}

/** `GET /api/worktrees/{id}/file`: one file whole, on each side of a rev. */
export interface FileVersions {
  rev: string;
  path: string;
  /** `null` when the file is added, binary, or past the size cap. */
  old: string | null;
  /** `null` when the file is deleted, binary, or past the size cap. */
  new: string | null;
  /** A side passed the size cap, so its text was dropped. */
  truncated: boolean;
}

/** One comment of `POST /api/worktrees/{id}/comments`. See CONTEXT.md, "Change comment". */
export interface ChangeComment {
  /** Made by the client, which keys its own list on it. */
  id: string;
  /** `uncommitted`, `branch` or a commit sha, as the diff route names it. */
  rev: string;
  path: string;
  /** `old` only when no selected row has a new line number. */
  side: 'new' | 'old';
  startLine: number;
  endLine: number;
  /** The selected rows, each with its sign, as the user saw them. */
  lines: string[];
  body: string;
}

export interface TaskLogEntry {
  ts: string;
  text: string;
}

/**
 * Mirrors a task file's frontmatter plus the fields the backend derives.
 *
 * `id` is the wire id, `<project>/<notebook id>`; `notebookId` is the bare id
 * the notebook itself uses. Notebook ids repeat across projects, so only the
 * qualified one is unique in the world.
 */
export interface Task {
  id: TaskId;
  notebookId: string;
  project: ProjectId;
  title: string;
  status: TaskStatus;
  command: string;
  mode: TaskMode;
  branch: string;
  parent: string;
  follows: TaskId[];
  priority: string;
  model: string;
  /** The model the session switches to when its plan is approved; '' = no switch. */
  executeModel: string;
  /** The Registered PRs, oldest first. See docs/specs/tasks/CONTEXT.md, "Registered PR". */
  prs: LinkedPr[];
  /** The work after the merge; `''` for none. See docs/specs/tasks/CONTEXT.md, "Post-merge work". */
  postMerge: string;
  /** See `docs/specs/tasks/CONTEXT.md`, "Sensitive task". */
  sensitive: boolean;
  /** Whether the status is one the task counts as done. Derived by the backend. */
  done: boolean;
  content: string;
  log: TaskLogEntry[];
  created: string;
  updated: string;
  /** Derived by the backend: may maelstrom launch it now. */
  actionable: boolean;
  /**
   * When the task's first agent started, ISO 8601, or `''` when none has.
   * Unlike an agent's, it outlives the agent.
   */
  startedAt: string;
  /** The task's **Landing**: `null` until the task is built. */
  landing: TaskLanding | null;
  /** The ids of the comms the task feeds, e.g. `c3`. */
  comms: string[];
  /** A template's cron schedule, and what else fires it. */
  schedule: string;
  trigger: string;
  /** When a template last fired, ISO 8601, or `''` when it never has. */
  lastRun: string;
  /** The **Schedule zone** the cron is read in, as a label, or `''` with no `schedule`. */
  scheduleZone: string;
  /** The task's sessions, oldest first. See docs/specs/tasks/CONTEXT.md, "Task session id". */
  sessions: TaskSession[];
}

/** One Registered PR of a task. `url` is `''` when none was given. */
export interface LinkedPr {
  number: number;
  url: string;
}

/** One of a task's agent sessions: the harness's own id, and the harness. */
export interface TaskSession {
  id: string;
  harness: 'claude' | 'codex';
}

/** One deploy environment's reading for a done task. `unknown` never counts as reached. */
export type EnvLandingState = 'landed' | 'not_yet' | 'unknown';

/**
 * A done task's **Landing**: the highest step it reached — `done`, `merged`,
 * then each deploy step — and each deploy step's state. `envs` is in step
 * order, and empty for a task with no Registered PR.
 */
export interface TaskLanding {
  status: string;
  envs: Record<string, EnvLandingState>;
}

/** One step a **Comm update** reports: the task, and the step it reached. */
export interface CommItem {
  taskId: TaskId;
  step: string;
}

/** One **Comm update**: the news a comm sends. `content` can change only while it is a draft. */
export interface CommUpdate {
  id: string;
  commId: string;
  createdAt: string;
  items: CommItem[];
  content: string;
  state: 'draft' | 'sent';
  /** `''` while a draft. */
  sentAt: string;
}

/**
 * One **Comm**: something to tell people outside the team when work lands. `taskIds` are the
 * wire ids of the tasks whose `comms` name it, derived by the server. `queued` are the steps of
 * those tasks no update holds yet; `updates` are its updates, oldest first.
 */
export interface Comm {
  id: string;
  title: string;
  content: string;
  recipients: string[];
  createdAt: string;
  /** `''` while the comm is open. */
  closedAt: string;
  /** Free text. See `docs/specs/tasks/CONTEXT.md`, "Comm category". */
  category: string;
  /** The project a task made from the comm goes to, or `''`. */
  project: string;
  /** See `docs/specs/tasks/CONTEXT.md`, "Comm codename". `''` before one is made: show the id. */
  codename: string;
  taskIds: TaskId[];
  queued: CommItem[];
  updates: CommUpdate[];
}

/** How an **Operation** stands. See `CONTEXT.md`, "Refused". */
export type OperationState = 'running' | 'done' | 'refused' | 'failed';

/** What runs as an operation. */
export type OperationKind =
  | 'close'
  | 'shelve'
  | 'trash'
  | 'delete'
  | 'sync'
  | 'merge'
  // No command starts one; `state.db` keeps earlier ones, and the console lists them.
  | 'autoMerge'
  | 'env'
  | 'dismiss'
  | 'terminate'
  | 'resume'
  | 'launch'
  | 'start'
  | 'create'
  | 'plan'
  | 'addProject';

/** One **Step** of an operation. Its log lines are a separate read: `useOperationLog`. */
export interface OperationStep {
  name: string;
  /** The refusal or the error; `''` otherwise. */
  words: string;
  state: 'pending' | OperationState;
  startedAt: string | null;
  endedAt: string | null;
}

/** One **Operation**: a slow change to the world, run on the server as steps. */
export interface Operation {
  id: OperationId;
  kind: OperationKind;
  /** The lane an **Opening node** draws in, before any task, agent or worktree exists. */
  project: ProjectId;
  /** `null` until the operation knows it: a launch learns it when the worktree opens. */
  worktreeId: WorktreeId | null;
  taskId: TaskId | null;
  agentId: AgentId | null;
  /** The work while it runs; the refusal or the error once it ended badly. */
  words: string;
  state: OperationState;
  startedAt: string;
  endedAt: string | null;
  /** `false` while an operation that ended badly is **Unseen**. */
  seen: boolean;
  steps: OperationStep[];
}

/** From `agent_model.py`: every state is observed from an event, never inferred. */
export type AgentState =
  | 'idle'
  | 'processing'
  /** The turn ended while a background subagent still runs. */
  | 'delegating'
  /** The turn ended while a background shell still runs, and no subagent does. */
  | 'background'
  | 'awaiting-permission'
  | 'awaiting-question'
  | 'awaiting-plan-review'
  | 'exited';

/** Mirrors `build_agent_row` plus what links the agent to the rest of the world. */
export interface Agent {
  id: AgentId;
  /** The parent's id for a subagent (whose own id is dotted, `X.1`); `''` for a top-level agent. */
  parent: AgentId | '';
  /** What the parent asked a subagent to do; `''` for a top-level agent. */
  description: string;
  state: AgentState;
  session: string;
  cwd: string;
  model: string;
  /** The mode the child last announced; `''` until its `system`/`init` arrives. */
  permissionMode: PermissionMode | '';
  waitingOn: string;
  lastMessage: string;
  /** When the agent last said that, ISO 8601; `''` until it has said anything. */
  lastMessageAt: string;
  /**
   * What the agent said it is doing, from the `<note>` it wrote. Its own
   * summary of the work, where `lastMessage` is whatever prose ended a turn.
   *
   * `''` for a subagent, which writes none, and for an agent that has not
   * written one.
   */
  lastNote: string;
  /** When the agent wrote that note, ISO 8601; `''` until it writes one. */
  lastNoteAt: string;
  /**
   * When the orchestrator started the agent, or first saw one it did not
   * start, ISO 8601, or `''` with no Agent record. A resume keeps it.
   */
  startedAt: string;
  costUsd: number;
  /**
   * Tokens the session has consumed, summed over its turns: how much work it
   * has done. Not how full its context is — a turn re-reads its prompt from
   * cache each request, so this counts the same context again and again and
   * runs past any window. `contextTokens` is the figure for that.
   *
   * A subagent reports its own figure here, summed off its `assistant`
   * events. It is not in its parent's: a subagent emits no `result`, so the
   * parent's total covers the parent's own requests alone.
   */
  totalTokens: number;
  /** What this agent's subagents consumed, summed. Disjoint from
   * `totalTokens`, which is the agent's own; their sum is the tree's total. */
  subagentTokens: number;
  /**
   * What the agent's prompt last held, off the newest `assistant` event: a
   * level, not a total, so it falls when the agent compacts. This is what a
   * reader deciding whether to compact wants.
   *
   * `0` for a subagent, whose context is the parent's prompt.
   */
  contextTokens: number;
  /**
   * When the agent's newest model request was made, ISO 8601, off its newest
   * `assistant` event; `''` before the first. The prompt cache lives an hour
   * from it. A resume keeps it until the next request.
   */
  lastRequestAt: string;
  taskId: TaskId;
  project: ProjectId;
  worktreeId: WorktreeId;
  exitCode: number | null;
  /**
   * Every ask the agent is blocked on, oldest first. Several can be open at
   * once — see `docs/dev/agent-daemon.md`, "A subagent's permission ask".
   */
  pendingRequestIds: RequestId[];
  /** The child's pid while it is alive; `null` before the spawn and after the exit. */
  pid: number | null;
  /** The background shells running now, oldest first. Empty for a subagent. */
  backgroundShells: BackgroundShell[];
  /** The harness that runs the agent. */
  harness: Harness;
  /** The host whose **Id prefix** the agent's id carries; `''` for a bare id. */
  host: string;
  /** The **Parent server** of a **Delegated agent**; `''` when its task is on the server that runs it. */
  parentUrl: string;
  /** Whether the agent is the **Foreman**. */
  foreman: boolean;
}

/** What runs an agent. */
export type Harness = 'claude' | 'codex';

/** One background shell an agent runs: the task id and its `Bash` description. */
export interface BackgroundShell {
  id: string;
  description: string;
}

/** One entry on the desk: a task or a free agent the canvas keeps drawing. */
export interface DeskEntry {
  id: DeskId;
  addedAt: string;
}

/** One rolling budget the account spends against. */
export interface UsageWindow {
  /**
   * How much of the window is spent, 0 to 1. The source quantises this to
   * whole percent, so a reader shows what it was given and nothing finer.
   */
  utilization: number;
  /** When the window rolls over, unix seconds. */
  resetsAt: number;
}

/**
 * The account's budget, as the host last heard it.
 *
 * A window nobody has reported is `null`. `at` is when the reading was taken:
 * a reading only arrives while an agent takes a turn, so one taken long ago is
 * stale and a reader needs the time to know whether to trust it.
 */
export interface HostUsage {
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
  at: string;
}

/**
 * Whether the agent host answers the server, and since when it has not. One
 * entity, id `agent-host`. The server never exits an agent for the host being
 * away, so this is how the app knows the agents it shows are the last known.
 */
export interface Host {
  id: 'agent-host';
  /** The name a reader sees for this server. */
  name: string;
  /** This server's **Id prefix**: `''` when its ids are bare. */
  idPrefix: string;
  reachable: boolean;
  /** When `reachable` last changed. */
  since: string;
  /** The socket the server reaches the host on. */
  socket: string;
  /** The account's budget, or `null` until a reading arrives. */
  usage: HostUsage | null;
  /** The Codex account's budget, or `null` until a Codex turn reports one. */
  codexUsage: HostUsage | null;
  /** Each **Remote host** the server names, and whether its link is up. */
  remoteHosts: RemoteHostState[];
  /** Whether a cmux app answers on this machine, as of the last worktree read. `null` before it. */
  cmux: boolean | null;
  /** Whether this server's worktrees have an **SSH target**: `dev_host:` is set. */
  ssh: boolean;
}

/** One **Remote host**, as the server's link to it last saw it. */
export interface RemoteHostState {
  name: string;
  online: boolean;
  /** When `online` last changed; `''` before the first change. */
  since: string;
  /** Why the last try failed, while offline. `''` while online, and before the first try. */
  reason: string;
  /** The host's own `Host.cmux`. `null` until the first read; an offline host keeps the last value. */
  cmux: boolean | null;
  /** The host's own `Host.ssh`. `null` until the first read; an offline host keeps the last value. */
  ssh: boolean | null;
}

/** One gate inside a gate job, as tangier reports it. */
export interface GateState {
  name: string;
  state:
    | 'pending'
    | 'running'
    | 'passed'
    | 'failed'
    | 'not-needed'
    | 'verified'
    | 'unrecorded'
    | 'error'
    | 'cancelled'
    | 'died';
}

/** What one gate job uses: one `ps` sample of its process group. */
export interface GateUsage {
  /** Above 100 when the job uses more than one core. */
  cpuPercent: number;
  rssBytes: number;
  processes: number;
}

/** One running gate job's usage, as a metrics sample keeps it. */
export interface GateMetrics {
  jobId: string;
  /** As `GateJob.worktree`. */
  worktree: WorktreeId | null;
  path: string;
  usage: GateUsage;
}

/** One reading of the machine. See CONTEXT.md, "Machine metrics". */
export interface MetricsSample {
  at: string;
  /** 0-100, the whole machine, the mean over the period. */
  cpuPercent: number;
  cpuCount: number;
  /** Total less available. */
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  /** `null` when the host gives no CPU sensor. */
  cpuTemperatureC: number | null;
  /** The running gate jobs with a usage. */
  gates: GateMetrics[];
}

/**
 * One gate job on the machine, queued or running. See CONTEXT.md, "Gate job".
 * Tangier's own list, so it covers every project, not only this server's.
 */
export interface GateJob {
  /** Tangier's job number. */
  id: string;
  /** `stopping`: a cancel is stopping it. `orphaned`: the job process is gone, but
   *  commands it ran are not. Neither waits in the queue. */
  state: 'queued' | 'running' | 'stopping' | 'orphaned';
  /** The place in tangier's queue, from 1; `null` once the job runs. */
  queuePosition: number | null;
  /** The worktree whose path the job runs in, or `null` when the server knows none. */
  worktree: WorktreeId | null;
  path: string;
  head: string;
  dirty: boolean;
  /** When the job was asked for. */
  started: string;
  /** `null` when tangier's last sample found no live process, or `ps` failed. */
  usage: GateUsage | null;
  gates: GateState[];
}
