import { useWorld } from '../api/useWorld';
import type { GraphNode } from '../selectors/graph';
import type { WorldView } from '../selectors/world';
import type { NodeLook } from './nodeLook';
import { nodeToolFacts, stageTools, type ToolId } from './stageTools';

/**
 * The first **Stage tool** a collapsed node shows: the first tool of its stage, when the next
 * move is the user's. `null` on a node that works, is queued, or was terminated. It reads pure
 * facts only, so each node of the desk can ask. The client only decides cmux, which is never a
 * first tool, so a node does not read it.
 */
export function waitingTool(world: WorldView, node: GraphNode, look: NodeLook): ToolId | null {
  const tools = stageTools(node, look, nodeToolFacts(world, undefined, node));
  return tools.waitsOnUser ? tools.first : null;
}

/** `waitingTool` in the current world. */
export function useWaitingTool(node: GraphNode, look: NodeLook): ToolId | null {
  return waitingTool(useWorld().world, node, look);
}
