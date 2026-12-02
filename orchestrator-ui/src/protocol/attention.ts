import type { Agent } from './entities';
import type { AgentId, AttentionId, DocumentId, RequestId, TaskId } from './ids';

export type AttentionKind =
  'question' | 'permission' | 'plan_review' | 'document_review' | 'agent_exited' | 'ci_failed';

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
