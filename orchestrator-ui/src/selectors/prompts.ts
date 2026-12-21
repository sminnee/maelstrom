import type { Attention, PromptDetail } from '../protocol/attention';
import type { AgentId } from '../protocol/ids';
import { byRank } from './attention';
import type { WorldView } from './world';

/** An open **Server prompt**, with the detail it carries. */
export type PromptItem = Attention & { prompt: PromptDetail };

/** The open Server prompts of `items`, each with its detail. */
export function promptItems(items: readonly Attention[]): PromptItem[] {
  return items.filter((a): a is PromptItem => a.clearedAt === null && a.prompt !== undefined);
}

/**
 * The open Server prompts with no owner agent, by kind, oldest first. No node draws one, so
 * each surface that counts waits reads them here.
 */
export function freePrompts(world: WorldView): PromptItem[] {
  return promptItems(Object.values(world.attention).filter((a) => !a.agentId)).sort(byRank);
}

/** The open Server prompts of the agent `agentId`. */
export function agentPrompts(world: WorldView, agentId: AgentId): PromptItem[] {
  return promptItems(Object.values(world.attention).filter((a) => a.agentId === agentId));
}
