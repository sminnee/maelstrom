import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { mockupWorld } from '../fake/mockupWorld';
import { isLive } from '../selectors/graph';
import { noFilters } from '../selectors/filters';
import type { WorldView } from '../selectors/world';
import type { Box, Packed } from './lanes';
import { useDeskLayout } from './useDeskLayout';

const filters = noFilters();

/**
 * The keys of the parts of `after` that are new objects. A part with no equal key in `before`
 * counts as new, so a lost part fails too.
 */
function renewed<T>(before: T[], after: T[], key: (part: T) => string): string[] {
  expect(after.map(key)).toEqual(before.map(key));
  return after.filter((part, i) => part !== before[i]).map(key);
}

const boxKey = (b: Box) => `${b.worktree.id}:${b.x}:${b.y}`;

function layoutOf(world: WorldView) {
  return renderHook(({ world }) => useDeskLayout(world, filters), { initialProps: { world } });
}

describe('useDeskLayout', () => {
  it('keeps every other stop when one agent’s message changes', () => {
    const world: WorldView = mockupWorld().world;
    const { result, rerender } = layoutOf(world);
    const before = result.current.packed;
    const agent = Object.values(world.agents).find(
      (a) => isLive(a) && before.stops.some((s) => s.node.agent?.id === a.id),
    )!;
    const agentNode = (p: Packed) => p.stops.find((s) => s.node.agent?.id === agent.id)!.node.id;
    const agentLane = (p: Packed) =>
      p.lanes.find((l) => l.nodes.some((n) => n.node.agent?.id === agent.id))!.id;

    rerender({
      world: {
        ...world,
        agents: { ...world.agents, [agent.id]: { ...agent, lastMessage: 'Something new' } },
      },
    });

    const after = result.current.packed;
    expect(after).not.toBe(before);
    expect(renewed(before.stops, after.stops, (s) => s.node.id)).toEqual([agentNode(after)]);
    expect(renewed(before.boxes, after.boxes, boxKey)).toEqual([]);
    expect(renewed(before.lanes, after.lanes, (l) => l.id)).toEqual([agentLane(after)]);
  });

  it('keeps the layout object when the world changes nothing the desk draws', () => {
    const world: WorldView = mockupWorld().world;
    const { result, rerender } = layoutOf(world);
    const before = result.current;
    rerender({ world: { ...world } });
    expect(result.current.packed).toBe(before.packed);
    expect(result.current.byId).toBe(before.byId);
  });
});
