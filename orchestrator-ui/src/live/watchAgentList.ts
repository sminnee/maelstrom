import { hashKey, type QueryClient } from '@tanstack/react-query';
import type { AgentsBody } from '../api/agents';
import { keys } from '../api/keys';
import type { Agent } from '../protocol/entities';
import type { AgentId } from '../protocol/ids';

/**
 * Calls `onSeen` each time the agent list is fetched and names the agent, or
 * a row patch writes the agent's row anew. Only a write after the subscribe
 * counts, so a stale list that still names an agent the server ended does not
 * loop. A patch of another agent leaves this agent's row object as it was,
 * so it does not count. Returns the unsubscribe.
 */
export function watchAgentList(
  queryClient: QueryClient,
  agentId: AgentId,
  onSeen: () => void,
): () => void {
  const listHash = hashKey(keys.agents.list());
  const rowOf = (body: AgentsBody | undefined): Agent | undefined =>
    body?.agents.find((agent) => agent.id === agentId);
  let last = rowOf(queryClient.getQueryData<AgentsBody>(keys.agents.list()));
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    if (event.query.queryHash !== listHash) return;
    const row = rowOf(event.query.state.data as AgentsBody | undefined);
    const patched = event.action.manual === true;
    const before = last;
    last = row;
    if (!row || (patched && row === before)) return;
    onSeen();
  });
}
