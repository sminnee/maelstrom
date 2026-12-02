import type { AgentId, DocumentId, RequestId, TranscriptItemId } from './ids';

// Render-ready items. The wire never carries raw stream-json: the server's
// normaliser turns the daemon's events into these.

/** The tools whose `tool_use` raises a question and a plan review. */
export const QUESTION_TOOL = 'AskUserQuestion';
export const PLAN_TOOL = 'ExitPlanMode';

interface Base {
  id: TranscriptItemId;
  /** When the item's source event happened, ISO 8601 — not when it was normalised. */
  ts: string;
}

export interface MessageItem extends Base {
  type: 'message';
  role: 'user' | 'assistant';
  markdown: string;
  /** Shown before the daemon's own echo confirms the turn reached the agent. */
  pending?: true;
  /**
   * A partial message: the agent is still writing it, and `markdown` is the
   * text so far. The update that ends it sets this `false`.
   */
  partial?: boolean;
}

export type ToolCallStatus = 'pending' | 'running' | 'done' | 'error' | 'denied';

/** A `tool_use` block and its later `tool_result` merged into one item. */
export interface ToolCallItem extends Base {
  type: 'tool_call';
  toolUseId: string;
  tool: string;
  input: Record<string, unknown>;
  status: ToolCallStatus;
  output?: string;
  diff?: string;
  /**
   * The picture a `Read` returned. `url` serves the file from disk, or is
   * `null` when the file registry refused the path. `sha256` is the hash of
   * the bytes the agent saw, so the card can tell when the file has changed.
   * It is `null` when the host resized the picture: those bytes are not the
   * file's, so no hash could match.
   */
  image?: { url: string | null; sha256: string | null };
}

export interface QuestionOption {
  label: string;
  description: string;
}

export interface Question {
  question: string;
  header: string;
  multiSelect: boolean;
  options: QuestionOption[];
}

export interface QuestionItem extends Base {
  type: 'question';
  requestId: RequestId;
  questions: Question[];
  /** Keyed by question text, as the daemon files them. */
  answers?: Record<string, string>;
  /** The user refused the question — see `CONTEXT.md`, "Decline". */
  declined?: true;
  /** The reason the deny carried, when declined. */
  reason?: string;
  /** The wait ended with nobody answering — see `CONTEXT.md`, "Stale prompt". */
  stale?: true;
}

export interface PermissionRequestItem extends Base {
  type: 'permission_request';
  requestId: RequestId;
  tool: string;
  input: Record<string, unknown>;
  description: string;
  decision?: 'allow' | 'deny';
  reason?: string;
  /** The wait ended with nobody answering — see `CONTEXT.md`, "Stale prompt". */
  stale?: true;
  /** What a remembered approval remembers, when the agent offers one — see `CONTEXT.md`, "Remembered approval". */
  remember?: string;
  /** The allow told the agent not to ask again. */
  remembered?: true;
}

export interface PlanReviewItem extends Base {
  type: 'plan_review';
  requestId: RequestId;
  documentId: DocumentId | null;
  decision?: 'approve' | 'deny';
  /** Why it was denied: the deny message, which the agent gets as its tool result. */
  reason?: string;
  /** The wait ended with nobody answering — see `CONTEXT.md`, "Stale prompt". */
  stale?: true;
}

export interface TurnResultItem extends Base {
  type: 'turn_result';
  subtype: string;
  costUsd: number;
  durationMs: number;
}

/**
 * Where the agent's context was compacted — see `CONTEXT.md`, "Compact
 * boundary". The one event that says a compact finished rather than was
 * refused, so the Compact button waits on this item's arrival.
 *
 * Both figures are `0` when the boundary carried no counts.
 */
export interface CompactItem extends Base {
  type: 'compact';
  /** `manual` or `auto`; the normaliser defaults an unreadable one to `manual`. */
  trigger: string;
  preTokens: number;
  postTokens: number;
}

/**
 * The continuation prompt a compact injects to carry the conversation on.
 *
 * Written by the harness rather than the operator, and thousands of characters
 * long, so it folds: read as an ordinary turn it buries the boundary it sits
 * under. Same treatment as {@link SkillItem}, for the same reason.
 */
export interface CompactSummaryItem extends Base {
  type: 'compact_summary';
  markdown: string;
}

export interface SystemItem extends Base {
  type: 'system';
  subtype: 'init';
  sessionId: string;
  model: string;
}

export interface ErrorItem extends Base {
  type: 'error';
  message: string;
}

/** Events the agent host dropped before the server could read them stood here. */
export interface GapItem extends Base {
  type: 'gap';
  droppedEvents: number;
}

/** A skill the agent loaded, and the body the harness injected for it. */
export interface SkillItem extends Base {
  type: 'skill';
  skill: string;
  markdown: string;
}

/** Background work the harness reported finishing, folded to its status and summary. */
export interface TaskNotificationItem extends Base {
  type: 'task_notification';
  /** `completed`, `failed` or `stopped` — and `''` where the turn named none. */
  status: string;
  summary: string;
}

/**
 * A turn the server wrote to the agent from outside its conversation: an
 * External event. `attrs` are its facts; `markdown` is what it asks.
 */
export interface ExternalEventItem extends Base {
  type: 'external_event';
  source: string;
  eventType: string;
  attrs: Record<string, string>;
  markdown: string;
}

/** A shell command the host ran for a `!` line, and what it wrote. */
export interface ShellItem extends Base {
  type: 'shell';
  command: string;
  output: string;
  status: ToolCallStatus;
}

/**
 * A stage of the work the agent marked as reached — see `CONTEXT.md`,
 * "Milestone". A boundary the reading crosses, not a state: the node's
 * progress is already that.
 *
 * The figures are the stage's own delta, not the running total: the ledger
 * exists to say which stage the spend went to.
 */
export interface MilestoneItem extends Base {
  type: 'milestone';
  name: string;
  /** Whether `name` is one the flow declares; a typo shows rather than hides. */
  recognised: boolean;
  /** Own + subagent tokens this stage alone consumed. */
  deltaTokens: number;
  /** Dollars this stage alone cost. Parent-only, as everywhere. */
  costDelta: number;
}

/** An unsupported harness event, retained until it has a native Session card. */
export interface RawEventItem extends Base {
  type: 'raw_event';
  method: string;
  params: Record<string, unknown>;
}

export type TranscriptItem =
  | MessageItem
  | ToolCallItem
  | QuestionItem
  | PermissionRequestItem
  | PlanReviewItem
  | TurnResultItem
  | CompactItem
  | CompactSummaryItem
  | SystemItem
  | ErrorItem
  | GapItem
  | SkillItem
  | TaskNotificationItem
  | ExternalEventItem
  | ShellItem
  | MilestoneItem
  | RawEventItem;

export interface Transcript {
  agentId: AgentId;
  items: TranscriptItem[];
  /** True when the daemon's 200-event window dropped older items. */
  truncatedBefore: boolean;
}
