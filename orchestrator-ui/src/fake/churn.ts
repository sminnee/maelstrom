import { isLive } from '../selectors/graph';
import type { FakeServer } from './fakeServer';

/**
 * Changes one agent every `ms` milliseconds, in turn over the live agents, and
 * sends its `agent` change notice: a steady stream of world changes to profile.
 * With no live agent, it changes the first agent. Returns the stop.
 */
export function startChurn(server: FakeServer, ms: number): () => void {
  let tick = 0;
  const timer = setInterval(() => {
    const agents = Object.values(server.world.agents);
    const live = agents.filter(isLive);
    const pool = live.length > 0 ? live : agents.slice(0, 1);
    const agent = pool[tick % pool.length];
    tick += 1;
    if (!agent) return;
    server.change({ kind: 'agent', ids: [agent.id] }, (w) => {
      w.agents[agent.id] = {
        ...agent,
        lastMessage: `Churn update ${tick}`,
        lastMessageAt: new Date().toISOString(),
        totalTokens: agent.totalTokens + 1000,
      };
    });
  }, ms);
  return () => clearInterval(timer);
}
