import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { ApiProvider } from '../api/ApiProvider';
import { createFakeServer } from '../fake/fakeServer';
import { MemoryNav } from '../nav/MemoryNav';
import { nodeLook } from './nodeLook';
import { byState } from './taskNode.fixture';
import { TaskNode } from './TaskNode';

function renderNode(foreign: string | null) {
  const { node } = byState[0]!;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider api={createFakeServer().api} queryClient={queryClient}>
      <MemoryNav>
        <TaskNode
          node={node}
          look={nodeLook(node)}
          x={0}
          y={0}
          boxed={false}
          expanded={false}
          selected={false}
          focused={false}
          foreign={foreign}
          waiting={null}
        />
      </MemoryNav>
    </ApiProvider>,
  );
  return node;
}

describe('TaskNode', () => {
  it('names the project of a foreign node before its title', () => {
    const node = renderNode('Askastro');
    expect(screen.getByTestId('task-node')).toHaveTextContent(`Askastro · ${node.task!.title}`);
  });

  it('names no project for a node of its own lane', () => {
    const node = renderNode(null);
    expect(screen.getByTestId('task-node').textContent).toBe(node.task!.title);
  });
});
