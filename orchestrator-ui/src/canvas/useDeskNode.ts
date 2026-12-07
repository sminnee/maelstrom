import { useMemo } from 'react';
import { useWorld } from '../api/useWorld';
import { noFilters } from '../selectors/filters';
import { deriveGraph, type GraphNode } from '../selectors/graph';
import { nodeLook, type NodeLook } from './nodeLook';

/**
 * The node of desk id `id` and its look, read on the whole desk: a filter on the desk does not
 * hide it. `undefined` for a null id or a node that is not on the desk.
 */
export function useDeskNode(id: string | null): { node: GraphNode; look: NodeLook } | undefined {
  const { world } = useWorld();
  return useMemo(() => {
    if (!id) return undefined;
    const node = deriveGraph(world, { filters: noFilters() }).nodes.find((n) => n.id === id);
    return node ? { node, look: nodeLook(node) } : undefined;
  }, [world, id]);
}
