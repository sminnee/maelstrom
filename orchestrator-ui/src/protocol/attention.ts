import type { Agent } from './entities';
import type { AgentId, AttentionId, DocumentId, RequestId, TaskId } from './ids';

export type AttentionKind =
  | 'question'
  | 'permission'
  | 'plan_review'
  | 'document_review'
  | 'agent_exited'
  | 'ci_failed'
  | 'login';

/** One row of a **Login prompt**: what the approval covers. */
export interface LoginFact {
  label: string;
  value: string;
}

/** What a `login` item shows: see **Login prompt** in `CONTEXT.md`. */
export interface LoginDetail {
  kind: 'login';
  title: string;
  /** Who to log in as; `''` when the project config gives no text. */
  loginAs: string;
  facts: LoginFact[];
  /** The page to open; `https` only. */
  url: string;
  code: string;
  /** When the code expires, and the server clears the item. */
  expiresAt: string;
}

/** The detail of a **Server prompt**, tagged by its kind. */
export type PromptDetail = LoginDetail;

export interface Attention {
  id: AttentionId;
  kind: AttentionKind;
  agentId: AgentId | null;
  taskId: TaskId | null;
  documentId: DocumentId | null;
  requestId: RequestId | null;
  summary: string;
  raisedAt: string;
  clearedAt: string | null;
  /** A **Server prompt**'s detail, tagged by its kind. Only a Server prompt has it. */
  prompt?: PromptDetail;
}

export function isOpen(item: Attention): boolean {
  return item.clearedAt === null;
}

/**
 * Whether a surface shows the item: it is open and not dormant (see **Attention item** in
 * `CONTEXT.md`). `agent` is the node's agent, the live one first. `_is_dormant` in
 * `waiting.py` holds the same rule.
 */
export function isShown(item: Attention, agent: Pick<Agent, 'state'> | undefined): boolean {
  if (!isOpen(item)) return false;
  return item.kind === 'agent_exited' || (agent !== undefined && agent.state !== 'exited');
}
