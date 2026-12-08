import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { ApiProvider } from '../api/ApiProvider';
import { makeAgent, makeTask, makeWorktree, worldWith } from '../fake/fixtures';
import { createFakeServer } from '../fake/fakeServer';
import { MemoryNav } from '../nav/MemoryNav';
import type { GraphNode } from '../selectors/graph';
import { NodeAction } from './NodeAction';
import { nodeLook } from './nodeLook';
import { byState } from './taskNode.fixture';
import type { ToolId } from './stageTools';

const TOOLS = ['merge', 'dismiss', 'resume'] as const satisfies readonly ToolId[];

/**
 * The Merge, Dismiss and Resume actions of agent A's node, each in a `Profiler`
 * that counts its commits, and agent B working in another worktree.
 */
async function renderActions() {
  const agentA = makeAgent({ id: 'agA', taskId: 'NORT-7', state: 'exited' });
  const agentB = makeAgent({
    id: 'agB',
    taskId: 'NORT-8',
    worktreeId: 'northwind-bravo',
    state: 'processing',
  });
  const server = createFakeServer({
    world: worldWith({
      tasks: [makeTask({ id: 'NORT-7' }), makeTask({ id: 'NORT-8', branch: 'feat/other' })],
      agents: [agentA, agentB],
      worktrees: [
        makeWorktree({ id: 'northwind-alpha', prNumber: 12, prDraft: false, prState: 'ready' }),
        makeWorktree({ id: 'northwind-bravo', nato: 'bravo', branch: 'feat/other' }),
      ],
    }),
  });
  const node: GraphNode = {
    ...byState[0]!.node,
    task: server.world.tasks['NORT-7'],
    agent: agentA,
    worktree: undefined,
  };
  const commits: Record<string, number> = {};
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <ApiProvider api={server.api} queryClient={queryClient}>
      <MemoryNav>
        {TOOLS.map((first) => (
          <Profiler
            key={first}
            id={first}
            onRender={(id) => (commits[id] = (commits[id] ?? 0) + 1)}
          >
            <NodeAction node={node} look={nodeLook(node)} first={first} primary={false} />
          </Profiler>
        ))}
      </MemoryNav>
    </ApiProvider>,
  );
  await waitFor(() => expect(screen.getAllByTestId('node-action')).toHaveLength(TOOLS.length));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  /** Change the world on the server, read every list again, and give the commits since. */
  const change = async (mutate: () => void) => {
    const before = { ...commits };
    mutate();
    await act(async () => {
      await queryClient.refetchQueries();
    });
    return Object.fromEntries(TOOLS.map((t) => [t, (commits[t] ?? 0) - (before[t] ?? 0)]));
  };
  return { server, change };
}

describe('NodeAction', () => {
  it("does not commit an action of agent A when agent B's last message changes", async () => {
    const { server, change } = await renderActions();
    const commits = await change(() => {
      server.world.agents['agB']!.lastMessage = 'Reading the tests.';
      server.world.agents['agB']!.totalTokens = 1200;
    });
    expect(commits).toEqual({ merge: 0, dismiss: 0, resume: 0 });
  });

  it("commits the Merge action when its worktree's PR state changes", async () => {
    const { server, change } = await renderActions();
    await change(() => {
      server.world.worktrees['northwind-alpha']!.prState = 'ci-failed';
    });
    expect(screen.queryByText('Merge')).toBeNull();
  });
});
