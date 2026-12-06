import type { WorldView } from '../selectors/world';

/**
 * Every project id, in the order that gives each its lane colour. A filter
 * does not change it, so a project keeps its colour.
 */
export function projectOrder(world: Pick<WorldView, 'projects'>): string[] {
  return Object.keys(world.projects).sort();
}
