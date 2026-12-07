import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { makeAgent, makeQuestionItem, makeTask, makeWorktree, worldWith } from '../fake/fixtures';
import { createFakeServer } from '../fake/fakeServer';
import { useAgent, useAgents } from './agents';
import { ApiProvider } from './ApiProvider';
import { useAttention } from './attention';
import { useDesk } from './desk';
import { useDocument, useDocuments } from './documents';
import { useMarkSeen, useOperationLog, useOperations, useRetryOperation } from './operations';
import { useProjects } from './projects';
import { useTask, useTasks } from './tasks';
import { useWorld } from './useWorld';
import { useWorktrees } from './worktrees';

function harness() {
  const agent = makeAgent({ id: 'ag1', taskId: 'northwind/NORT-7', pendingRequestIds: ['req-1'] });
  const task = makeTask({ id: 'northwind/NORT-7', content: 'The prose.' });
  const server = createFakeServer({
    world: worldWith({ tasks: [task], agents: [agent] }),
    transcripts: {
      ag1: {
        agentId: 'ag1',
        items: [makeQuestionItem({ requestId: 'req-1' })],
        truncatedBefore: false,
      },
    },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiProvider api={server.api} queryClient={queryClient}>
      {children}
    </ApiProvider>
  );
  return { server, queryClient, wrapper };
}

describe('the resource hooks', () => {
  it.each([
    ['useProjects', () => useProjects(), '/api/projects'],
    ['useWorktrees', () => useWorktrees(), '/api/worktrees'],
    ['useTasks', () => useTasks(), '/api/tasks'],
    ['useTask', () => useTask('northwind/NORT-7'), '/api/tasks/northwind/NORT-7'],
    ['useAgents', () => useAgents(), '/api/agents'],
    ['useAgent', () => useAgent('ag1'), '/api/agents/ag1'],
    ['useAttention', () => useAttention(), '/api/attention'],
    ['useDesk', () => useDesk(), '/api/desk'],
    ['useDocuments', () => useDocuments(), '/api/documents'],
    ['useDocument', () => useDocument('d1'), '/api/documents/d1'],
  ] as [string, () => { isFetching: boolean }, string][])(
    '%s GETs %s',
    async (_name, hook, path) => {
      const { server, wrapper } = harness();
      const { result } = renderHook(hook, { wrapper });
      await waitFor(() => expect(result.current.isFetching).toBe(false));
      expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET ${path}`]);
    },
  );

  it('a task row has no prose and the detail has it', async () => {
    const { wrapper } = harness();
    const { result } = renderHook(
      () => ({ list: useTasks(), detail: useTask('northwind/NORT-7') }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.detail.data).toBeDefined());
    expect(result.current.list.data?.tasks[0]).not.toHaveProperty('content');
    expect(result.current.detail.data?.content).toBe('The prose.');
  });

  it('an agent detail carries the request it waits on', async () => {
    const { wrapper } = harness();
    const { result } = renderHook(() => useAgent('ag1'), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.pendingRequests?.[0]).toMatchObject({
      type: 'question',
      requestId: 'req-1',
    });
  });

  it('a detail hook with no id fetches nothing', () => {
    const { server, wrapper } = harness();
    renderHook(() => useTask(null), { wrapper });
    expect(server.requests).toEqual([]);
  });
});

describe('useWorld', () => {
  it('is loading until the six required tables have data, then ready with them keyed by id', async () => {
    const { wrapper } = harness();
    const { result } = renderHook(() => useWorld(), { wrapper });
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(Object.keys(result.current.world.tasks)).toEqual(['northwind/NORT-7']);
    expect(result.current.world.agents.ag1?.taskId).toBe('northwind/NORT-7');
  });

  it('keeps the world object when a refetch changes nothing', async () => {
    const { server, queryClient, wrapper } = harness();
    const { result } = renderHook(() => useWorld(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const before = result.current.world;
    const requests = server.requests.length;
    await act(async () => {
      await queryClient.refetchQueries();
    });
    // Every list was fetched again, and the same data kept its identity.
    expect(server.requests.length).toBeGreaterThan(requests);
    expect(result.current.world).toBe(before);
  });

  it('two readers share one table per response', async () => {
    const { wrapper } = harness();
    const { result } = renderHook(() => [useWorld(), useWorld()] as const, { wrapper });
    await waitFor(() => expect(result.current[0].status).toBe('ready'));
    const [first, second] = result.current;
    for (const table of Object.keys(first.world) as (keyof typeof first.world)[]) {
      expect(second.world[table]).toBe(first.world[table]);
    }
  });

  it('reports an error with its message when a required table fails', async () => {
    const { server, wrapper } = harness();
    server.refuse(/GET \/api\/agents$/, { status: 502, code: 'invalid', message: 'bad gateway' });
    const { result } = renderHook(() => useWorld(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errors[0]?.message).toBe('bad gateway');
  });
});

describe('the operation hooks', () => {
  /** A worktree whose close the fake refuses over its two unmerged commits. */
  function refusedClose() {
    const worktree = makeWorktree({ localCommits: 2 });
    const server = createFakeServer({ world: worldWith({ worktrees: [worktree] }), stepMs: 0 });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ApiProvider api={server.api} queryClient={queryClient}>
        {children}
      </ApiProvider>
    );
    const ended = async () => {
      await server.api.post(`/api/worktrees/${worktree.id}/close`);
      await waitFor(() => expect(server.world.operations['op1']?.state).toBe('refused'));
    };
    return { server, wrapper, worktree, ended };
  }

  it('lists the operations and reads one log by step', async () => {
    const { wrapper, ended } = refusedClose();
    await ended();
    const { result } = renderHook(() => ({ list: useOperations(), log: useOperationLog('op1') }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.log.data).toBeDefined());
    expect(result.current.list.data?.operations[0]).toMatchObject({
      id: 'op1',
      state: 'refused',
      words: 'Worktree has 2 commit(s) not merged to origin/main',
      seen: false,
    });
    expect(result.current.log.data?.steps.find((s) => s.name === 'git_close')).toEqual({
      name: 'git_close',
      lines: ["Closing worktree 'alpha'..."],
    });
  });

  it('marks an operation seen', async () => {
    const { server, wrapper, ended } = refusedClose();
    await ended();
    const { result } = renderHook(() => useMarkSeen(), { wrapper });
    await act(() => result.current.mutateAsync({ operationId: 'op1' }));
    expect(server.world.operations['op1']?.seen).toBe(true);
  });

  it('retries a refused operation under the same id', async () => {
    const { server, wrapper, worktree, ended } = refusedClose();
    await ended();
    // The commits were pushed and merged meanwhile, so the close goes through.
    server.world.worktrees[worktree.id] = { ...worktree, localCommits: 0 };
    const { result } = renderHook(() => useRetryOperation(), { wrapper });
    const started = await act(() => result.current.mutateAsync({ operationId: 'op1' }));
    expect(started).toEqual({ operationId: 'op1' });
    await waitFor(() => expect(server.world.operations['op1']?.state).toBe('done'));
  });
});
