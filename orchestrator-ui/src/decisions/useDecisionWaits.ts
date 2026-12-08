import { useAgent } from '../api/agents';
import type { PendingRequest } from '../api/agents';
import type { Agent } from '../protocol/entities';
import { useAppStore } from '../store/store';

/**
 * Which surface draws the Decision. `block` is the expanded node card, `dock` the band under
 * a document, `session` the foot of a session.
 */
export type DecisionVariant = 'block' | 'dock' | 'session';

/**
 * The waits a Decision draws for `agent` on `variant`, oldest first. The Decision draws the
 * first; the others fold to one row under it. Empty when no Decision draws: the agent waits on
 * nothing, or its detail has not loaded yet.
 *
 * The waits come from the agent's detail, so they draw with no transcript open. In the session
 * and the dock, a wait the user put aside with Answer later drops out, and the Answer-later row
 * names it instead; the expanded node has no Answer later.
 */
export function useDecisionWaits(
  agent: Agent | null | undefined,
  variant: DecisionVariant,
): PendingRequest[] {
  const detail = useAgent(agent?.id ?? null);
  const later = useAppStore((s) => s.ui.later);
  if (!agent) return [];
  const held = new Set(agent.pendingRequestIds);
  return (detail.data?.pendingRequests ?? []).filter(
    (w) => held.has(w.requestId) && !(variant !== 'block' && later.includes(w.requestId)),
  );
}
