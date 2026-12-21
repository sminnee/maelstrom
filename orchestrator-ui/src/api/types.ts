import type { Task, TaskMode, TaskStatus } from '../protocol/entities';
import type { TaskId } from '../protocol/ids';

/** A task as the list carries it: everything but the prose. */
export type TaskRow = Omit<Task, 'content' | 'log'>;

/**
 * The fields of a task the UI may edit, all optional. Only the keys present
 * are written, matching the notebook's own "an omitted field is left as-is"
 * contract. `status` is folder-derived: the editor writes it through
 * `useSetStatus`, not this shape's own PATCH, but it drafts alongside the
 * rest so Save reads as one batch.
 */
export interface TaskEdit {
  title?: string;
  content?: string;
  status?: TaskStatus;
  branch?: string;
  command?: string;
  mode?: TaskMode;
  priority?: string;
  model?: string;
  executeModel?: string;
  /** Every id the task follows, in full: the write replaces the list. */
  follows?: TaskId[];
  /** Whether the task's attachments and transcripts are purged when it is done. */
  sensitive?: boolean;
}

/** What inference reads off a draft's prose: the fields a new task needs naming. */
export interface InferredTask {
  title: string;
  branch: string;
  command: string;
  mode: TaskMode;
}

/**
 * A new task, as the form sends it. Every field but the project and the title
 * may be left out, taking the notebook's own default. `launch` starts the task
 * as well as writing it, the way `mael task add --run` does.
 */
export interface TaskCreate extends TaskEdit {
  project: string;
  title: string;
  /** The comms the task is linked to as it is written. */
  comms?: string[];
  launch?: boolean;
  /** The **Remote host** the launch runs on. Needs `launch`. */
  host?: string;
}

/**
 * A free agent, as the form sends it. It carries no task: the branch says
 * where it runs and the prompt says what to do, and that is all.
 */
export interface AgentStart {
  project: string;
  branch: string;
  prompt: string;
  mode: TaskMode;
  model?: string;
  executeModel?: string;
  /** An investigation: the agent is told not to change code. Never `plan`. */
  investigate?: boolean;
}

/** The server's refusal codes, plus the two the client makes for itself. */
export const ERROR_CODES = [
  'unknown_id',
  'agent_exited',
  'not_waiting',
  'stale_request',
  'wrong_wait_kind',
  'stale_version',
  'invalid',
  'not_implemented',
  'auth_required',
  'forbidden',
  'passkey_pending',
  'secret_store_locked',
  'wrong_passphrase',
  'voice_unavailable',
  'push_unavailable',
  'too_large',
  'upstream_failed',
  'timeout',
  'transport',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** A code off the wire, or `invalid` for one this client does not know. */
export function errorCode(raw: unknown): ErrorCode {
  return (ERROR_CODES as readonly unknown[]).includes(raw) ? (raw as ErrorCode) : 'invalid';
}

/** The kinds a change notice may name. */
export type NoticeKind =
  | 'project'
  | 'worktree'
  | 'task'
  | 'agent'
  | 'attention'
  | 'document'
  | 'desk'
  | 'host'
  | 'comm'
  | 'operation'
  | 'gateJob';

export interface ChangeNotice {
  kind: NoticeKind;
  ids: string[];
}
