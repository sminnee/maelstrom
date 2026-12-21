import { useMemo } from 'react';
import { useWorld } from '../api/useWorld';
import { useLoc } from '../nav/useNav';
import { attentionNodes, unansweredNodes } from '../selectors/attention';
import { deriveGraph, type GraphNode } from '../selectors/graph';
import { freePrompts, type PromptItem } from '../selectors/prompts';

/** What waits on the user on the desk, under the Desk filters. */
export interface Waits {
  /** Every node the desk draws. */
  nodes: GraphNode[];
  /** The attention items, in `attentionNodes` order. */
  attention: GraphNode[];
  /** The unanswered agents, in `unansweredNodes` order. */
  unanswered: GraphNode[];
  /**
   * The **Server prompts** with no owner agent. No node draws one, and no Desk filter hides
   * one: it is the server's, not a project's.
   */
  prompts: PromptItem[];
  /** The prompts, the attention items and the unanswered agents: what the tag and the foot bar count. */
  count: number;
}

/**
 * The waits of the desk. The attention tag, the foot bar and **Needs you** read them, so the
 * three cannot disagree. Grouping moves a node between lanes and changes neither its state nor
 * whether it draws, so the waits do not follow it.
 */
export function useWaits(): Waits {
  const { world } = useWorld();
  const { filters } = useLoc();
  return useMemo(() => {
    const { nodes } = deriveGraph(world, { filters });
    const attention = attentionNodes(nodes);
    const unanswered = unansweredNodes(nodes);
    const prompts = freePrompts(world);
    const count = prompts.length + attention.length + unanswered.length;
    return { nodes, attention, unanswered, prompts, count };
  }, [world, filters]);
}
