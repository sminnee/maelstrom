import type { Attention, LoginDetail } from '../protocol/attention';
import type { AgentId } from '../protocol/ids';
import type { WorldView } from './world';

/** An open `login` item, with the prompt it carries. */
export type LoginItem = Attention & { login: LoginDetail };

/** The open `login` items of `items`, each with its prompt. */
export function loginItems(items: readonly Attention[]): LoginItem[] {
  return items.filter(
    (a): a is LoginItem => a.kind === 'login' && a.clearedAt === null && a.login !== undefined,
  );
}

/** The open `login` items of the agent `agentId`. */
export function agentLogins(world: WorldView, agentId: AgentId): LoginItem[] {
  return loginItems(Object.values(world.attention).filter((a) => a.agentId === agentId));
}
