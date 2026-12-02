import type { Attention } from './attention';
import { isShown } from './attention';
import {
  isPastBuild,
  isTerminal,
  type Agent,
  type StatusMove,
  type Task,
  type WorktreeGate,
} from './entities';

/** Where a node sits in the progression of work. See `Zone` in `CONTEXT.md`. */
export type Zone = 'queued' | 'todo' | 'running' | 'built' | 'done';

/** The zones in board order, leftmost first. */
export const ZONES = ['queued', 'todo', 'running', 'built', 'done'] as const;

/** A record with one value per zone, each made by `make`, so no site lists the zones. */
export function zoneRecord<T>(make: (zone: Zone) => T): Record<Zone, T> {
  return Object.fromEntries(ZONES.map((zone) => [zone, make(zone)])) as Record<Zone, T>;
}

/** How a node draws: the state axis, orthogonal to phase. */
export type NodeState =
  | 'queued'
  | 'ready'
  | 'working'
  | 'needs-attention'
  | 'idle'
  | 'unanswered'
  | 'stopped'
  | 'finalising'
  | 'awaiting-merge'
  | 'done'
  | 'cancelled'
  | 'exited';

/** Which way the task file and the agent record disagree. Mirrors `RECONCILE_*`. */
export type DriftKind = 'finished' | 'never-ran' | 'orphan-session';

/** One reading of a node's progress: how it draws, what it says, what disagrees. */
export interface Progress {
  state: NodeState;
  /** The state in words. Raw agent states such as `awaiting-question` never reach the screen. */
  words: string;
  /** Null when the task file and the agent agree, or there is no task. */
  drift: DriftKind | null;
  /** The status the task should move to, or null when there is nothing to correct. */
  fixStatus: StatusMove | null;
  /** Whether `words` only restate `task.status`, so a view with a status control can drop them. */
  echoesStatus: boolean;
}

/** The task fields a reading needs. A free agent passes `undefined`. */
type TaskFacts = Pick<Task, 'id' | 'status' | 'done' | 'actionable'>;

/**
 * The one reading of a node's state, its words, and the disagreement between
 * the task file and the agent observed on it.
 *
 * The agent wins when the two disagree: an agent state is observed from
 * events, a task status is a file that goes out of date. The exception is a
 * terminal task, where the session is finalising the work, not disagreeing.
 *
 * `attention` is required, not defaulted: a caller that passes none reads a
 * blocked agent as idle, and every view that draws a node holds the table.
 * `gate`, the worktree's live gate job, is required for the same reason: a
 * caller that passes none reads an agent that waits on its gate as unanswered.
 */
export function progressOf(
  task: TaskFacts | undefined,
  agent: Agent | undefined,
  attention: readonly Attention[],
  gate: WorktreeGate | null,
): Progress {
  const state = nodeState(task, agent, attention, gate);
  const drift = driftOf(task, agent);
  return {
    state,
    words: describeState(state, task, agent, gate),
    drift,
    fixStatus: drift ? fixStatusFor(drift, task) : null,
    echoesStatus: !drift && restatesStatus(task, state),
  };
}

function nodeState(
  task: TaskFacts | undefined,
  agent: Agent | undefined,
  attention: readonly Attention[],
  gate: WorktreeGate | null,
): NodeState {
  // The task closes when the PR is pushed, and watch-pr keeps running to take
  // CI green. That tail is the ordinary end of a task, so it draws as its own
  // state rather than reading as a task status fighting its agent. Once
  // nothing is running the task is history, and an item still open against it
  // is stale bookkeeping rather than the user's turn.
  // A dead agent is the stronger signal: the node draws red rather than
  // orange, whatever items it holds. Only an observed nonzero code is a
  // fault — see `mark_exited` in `normalise.py`.
  const live = agent !== undefined && isTurning(agent);
  if (task && isTerminal(task) && !live) return task.done ? 'done' : 'cancelled';
  if (agent?.state === 'exited' && agent.exitCode !== 0 && agent.exitCode !== null) return 'exited';
  const open = attention.some(
    (item) =>
      isShown(item, agent) &&
      ((task && item.taskId === task.id) || (agent && item.agentId === agent.id)),
  );
  // A running agent asking for the user reaches them however the task is filed.
  if (open) return 'needs-attention';
  // A built task's agent is still about: it watches CI, or does post-merge work.
  if (task && isPastBuild(task) && live) return 'finalising';
  // Awaiting merge: see docs/specs/tasks/CONTEXT.md. A merged task with
  // post-merge work is past the merge, so it falls through.
  if (task?.status === 'built') return 'awaiting-merge';
  // Ready and awaiting-merge wait on the operator, so they get a hue; queued
  // waits on other work, so it does not.
  if (!agent) return task?.actionable ? 'ready' : 'queued';
  // A stopped agent on a task that is not actionable waits on other work,
  // not on the user: see CONTEXT.md, Parked task.
  if (agent.state === 'exited') return task && !task.actionable ? 'queued' : 'stopped';
  if (isWorking(agent)) return 'working';
  // Waiting on its gate: see CONTEXT.md, Unanswered agent.
  if (agent.state === 'idle' && gate) return 'working';
  // An Unanswered agent: see CONTEXT.md.
  if (task && agent.state === 'idle' && agent.lastMessage !== '') return 'unanswered';
  return 'idle';
}

/**
 * The state in words. It switches on the state, not on a second walk of the
 * task and the agent, so the words and the way the node draws cannot disagree.
 * The task only ever supplies the noun for a state that does not name itself:
 * `queued` covers waiting, parked and template alike.
 */
function describeState(
  state: NodeState,
  task: TaskFacts | undefined,
  agent: Agent | undefined,
  gate: WorktreeGate | null,
): string {
  switch (state) {
    case 'done':
      return 'Done';
    case 'cancelled':
      return 'Cancelled';
    case 'exited':
      // Only an observed nonzero code reaches here, so there is always a
      // code to name.
      return `Exited (code ${agent?.exitCode})`;
    case 'working':
      return workingWords(agent, gate);
    case 'finalising':
      return 'Finalising';
    case 'awaiting-merge':
      return 'Awaiting merge';
    case 'ready':
      return 'Ready to launch';
    case 'queued':
      return queuedWords(task);
    case 'needs-attention':
      return needsYouWords(agent);
    case 'stopped':
      // An observed clean exit is the work finishing, not a fault, and a resume
      // brings the session back, so it says finished rather than naming the
      // exit. An unobserved one is not a fault either, but nobody saw it
      // finish — and this state offers to mark the task done, so the words must
      // not claim a completion no one witnessed.
      return agent?.exitCode === 0 ? 'Finished' : 'Stopped';
    case 'unanswered':
      return 'Unanswered';
    case 'idle':
      return 'Idle';
  }
}

/** The words a working node uses. The work after a turn says what runs it. */
function workingWords(agent: Agent | undefined, gate: WorktreeGate | null): string {
  if (agent?.state === 'delegating') return 'Subagents working';
  if (agent?.state === 'background') return 'Background tasks working';
  if (agent?.state === 'idle' && gate) return `Gate ${gate.state}`;
  return 'Working';
}

/** The words a waiting node uses. A template says what it is. */
function queuedWords(task: TaskFacts | undefined): string {
  if (task?.status === 'template') return 'Template';
  return 'Queued';
}

function needsYouWords(agent: Agent | undefined): string {
  // The agent's single state cannot name several waits. See
  // `docs/dev/agent-daemon.md`, "A subagent's permission ask".
  const open = agent?.pendingRequestIds.length ?? 0;
  if (open > 1) return `Needs you · ${open} asks`;
  switch (agent?.state) {
    case 'awaiting-question':
      return 'Needs you · question';
    case 'awaiting-permission':
      return 'Needs you · permission';
    case 'awaiting-plan-review':
      return 'Needs you · plan review';
    default:
      return 'Needs you';
  }
}

/**
 * Whether the agent's work runs: its own turn, or its subagents or background
 * shells after the turn ended.
 */
export function isWorking(agent: Agent | undefined): boolean {
  return (
    agent?.state === 'processing' || agent?.state === 'delegating' || agent?.state === 'background'
  );
}

/**
 * Whether the agent's work is in hand: it is working, or it waits on the
 * operator. Narrower than `isLive` in `selectors/graph.ts`, which asks only
 * whether the process is up and so counts an idle agent.
 */
function isTurning(agent: Agent): boolean {
  return isWorking(agent) || agent.state.startsWith('awaiting-');
}

/**
 * Which way the two fields disagree, mirroring `reconcile()` in `task.py`.
 * An agent record means the task ran and stopped; no record means it never
 * launched. A free agent has no task to disagree with.
 */
function driftOf(task: TaskFacts | undefined, agent: Agent | undefined): DriftKind | null {
  if (!task) return null;
  if (task.status === 'in-progress') {
    // A Parked task waits on other work: no session is expected.
    if (!task.actionable) return null;
    if (!agent) return 'never-ran';
    // A stopped session just means the work ended: there is no
    // completed-versus-aborted signal on disk.
    return agent.state === 'exited' ? 'finished' : null;
  }
  if (!agent) return null;
  // Divergence from `reconcile()`: an agent on a built or terminal task is the
  // happy path, not an orphan row. A live one is finalising the work; an idle
  // one is the session outliving the PR push.
  if (isPastBuild(task)) return null;
  return isTurning(agent) || agent.state === 'idle' ? 'orphan-session' : null;
}

/**
 * The status the task should move to. Mirrors `ReconcileRow.fix_status`, with
 * one refusal: `never-ran` offers none.
 *
 * Python splits `never-ran` from `finished` on a transcript on disk. The
 * client splits them on whether an agent record exists, and a server that has
 * just restarted has no record of an agent that ran before it. So finished
 * work can present as `never-ran`, and `todo` would send it back to the queue.
 * The card still names what the client saw; the operator moves the task.
 */
function fixStatusFor(drift: DriftKind, task: TaskFacts | undefined): StatusMove | null {
  switch (drift) {
    case 'finished':
      return 'done';
    case 'never-ran':
      return null;
    case 'orphan-session':
      // A terminal task with a lingering session is listed, not auto-corrected.
      return task && isPastBuild(task) ? null : 'in-progress';
  }
}

/**
 * Whether the words only restate the task's status, so a view that already
 * shows the status can drop them rather than say the same thing twice.
 */
function restatesStatus(task: TaskFacts | undefined, state: NodeState): boolean {
  if (!task) return false;
  // The words say what the status cannot while an agent still carries the PR.
  if (state === 'finalising') return false;
  // "Awaiting merge" says no more than `built`.
  if (state === 'awaiting-merge') return true;
  return isTerminal(task);
}

/**
 * The disagreement in one sentence, naming both values. A view that shows the
 * task status beside it still gets both, because the sentence is what says
 * which way the two disagree.
 */
export function driftSentence(progress: Progress, status: Task['status']): string {
  switch (progress.drift) {
    case 'finished':
      return 'The agent has stopped, but the task is still in-progress.';
    case 'never-ran':
      return 'The task is in-progress, but this session has seen no agent run it.';
    case 'orphan-session':
      return progress.fixStatus
        ? `An agent is running, but the task is ${status}.`
        : `An agent is still running on a ${status} task.`;
    case null:
      return '';
  }
}

/** The caret's label. It has no adjacent text repeating what it says. */
export function driftLabel(progress: Progress): string {
  switch (progress.drift) {
    case 'finished':
      return 'the agent has stopped, but the task is still in-progress';
    case 'never-ran':
      return 'the task is in-progress, but no agent ever ran it';
    case 'orphan-session':
      return 'an agent is running, but the task says otherwise';
    case null:
      return '';
  }
}

/** What the fix button offers, for each status a fix moves a task to. */
export function driftFixLabel(status: StatusMove): string {
  switch (status) {
    case 'done':
      return 'Mark done';
    case 'todo':
      return 'Send back to todo';
    case 'in-progress':
      return 'Mark in-progress';
    default:
      return `Set ${status}`;
  }
}

/** Which of the five progress zones a state falls in. See `Zone` in `CONTEXT.md`. */
export function zoneForState(state: NodeState): Zone {
  switch (state) {
    case 'done':
    case 'cancelled':
      return 'done';
    // `stopped` and `exited` sit here rather than in done: a run that ended
    // without the task being marked done is unfinished work, not history, and
    // the done zone is for work that is actually settled.
    case 'working':
    case 'needs-attention':
    case 'idle':
    case 'unanswered':
    case 'stopped':
    case 'finalising':
    case 'exited':
      return 'running';
    case 'awaiting-merge':
      return 'built';
    case 'ready':
      return 'todo';
    case 'queued':
      return 'queued';
  }
}
