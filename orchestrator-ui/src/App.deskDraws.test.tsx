import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import type * as NodeLook from './canvas/nodeLook';
import { isLive } from './selectors/graph';
import { renderApp } from './test/renderApp';

/**
 * Which nodes drew. `TaskNode` calls `nodeSize` once per render, and no other component on the
 * desk calls it while no card is open. Production code has no hook that counts a render.
 */
const draws = vi.hoisted(() => ({ looks: [] as unknown[] }));
vi.mock('./canvas/nodeLook', async (importOriginal) => {
  const real = await importOriginal<typeof NodeLook>();
  return {
    ...real,
    nodeSize: (look: NodeLook.NodeLook) => {
      draws.looks.push(look);
      return real.nodeSize(look);
    },
  };
});

describe('the desk on an agent change', () => {
  it('draws the node of that agent only', async () => {
    const { server } = await renderApp();
    const drawn = new Set(screen.getAllByTestId('task-node').map((n) => n.dataset.taskId));
    const agent = Object.values(server.world.agents).find(
      (a) => isLive(a) && !a.parent && drawn.has(a.taskId),
    )!;
    draws.looks = [];

    server.change({ kind: 'agent', ids: [agent.id] }, (w) => {
      w.agents[agent.id] = { ...agent, lastMessage: 'Something new' };
    });

    await waitFor(() => expect(draws.looks.length).toBeGreaterThan(0));
    // StrictMode draws a render twice; any other node would add more.
    expect(draws.looks.length).toBeLessThanOrEqual(2);
  });
});
