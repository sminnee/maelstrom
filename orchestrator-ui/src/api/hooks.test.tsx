import { describe, expect, it } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { makeAgent, makeQuestionItem, makeTask, makeWorktree, worldWith } from '../fake/fixtures';
import { createFakeServer, type FakeServer } from '../fake/fakeServer';
import type { WorldView } from '../selectors/world';
import { useAgent, useAgents } from './agents';
import { ApiProvider } from './ApiProvider';
import { useAttention } from './attention';
import { useDesk } from './desk';
import { useDocument, useDocuments } from './documents';
import { useMarkSeen, useOperationLog, useOperations, useRetryOperation } from './operations';
import { useProjects } from './projects';
import { useTask, useTasks } from './tasks';
import { useWorld, useWorldStatus } from './useWorld';
import { useWorldSelect } from './worldStore';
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

  it('shares its tables with useWorldSelect', async () => {
    const { wrapper } = harness();
    const { result } = renderHook(
      () => ({ read: useWorld(), agents: useWorldSelect((w) => w.agents) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.read.status).toBe('ready'));
    expect(result.current.agents).toBe(result.current.read.world.agents);
  });

  it('reports an error with its message when a required table fails', async () => {
    const { server, wrapper } = harness();
    server.refuse(/GET \/api\/agents$/, { status: 502, code: 'invalid', message: 'bad gateway' });
    const { result } = renderHook(() => useWorld(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.errors[0]?.message).toBe('bad gateway');
  });
});

describe('useWorldSelect', () => {
  /** A reader of `select` that counts its renders. */
  function reader<T>(select: (w: WorldView) => T) {
    const h = harness();
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders++;
        return useWorldSelect(select);
      },
      { wrapper: h.wrapper },
    );
    /** Change the world on the server, read every list again, and give the renders since. */
    const change = async (mutate: (world: FakeServer['world']) => void) => {
      const before = renders;
      mutate(h.server.world);
      await act(async () => {
        await h.queryClient.refetchQueries();
      });
      return renders - before;
    };
    return { ...h, result, change };
  }

  const title = (w: WorldView) => w.tasks['northwind/NORT-7']?.title;

  it('a lone reader loads its slice once the lists arrive', async () => {
    const { result } = reader(title);
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toBe('Add order export'));
  });

  it("a reader of one task's title does not re-render when an agent changes", async () => {
    const { result, change } = reader(title);
    await waitFor(() => expect(result.current).toBeDefined());
    const renders = await change((world) => {
      world.agents['ag1']!.lastMessage = 'Reading the tests.';
    });
    expect(renders).toBe(0);
  });

  it('a reader re-renders with the new value when its slice changes', async () => {
    const { result, change } = reader(title);
    await waitFor(() => expect(result.current).toBeDefined());
    await change((world) => {
      world.tasks['northwind/NORT-7']!.title = 'A new title';
    });
    expect(result.current).toBe('A new title');
  });

  it('an equal slice built as a new array keeps the last object', async () => {
    const { result, change } = reader((w) => Object.keys(w.agents));
    await waitFor(() => expect(result.current).toEqual(['ag1']));
    const before = result.current;
    await change((world) => {
      world.agents['ag1']!.lastMessage = 'Reading the tests.';
    });
    expect(result.current).toBe(before);
  });

  it('a new select over the same world gives its own slice', async () => {
    const { wrapper } = harness();
    const { result, rerender } = renderHook(
      ({ field }: { field: 'title' | 'status' }) =>
        useWorldSelect((w) => w.tasks['northwind/NORT-7']?.[field]),
      { wrapper, initialProps: { field: 'title' as 'title' | 'status' } },
    );
    await waitFor(() => expect(result.current).toBe('Add order export'));
    rerender({ field: 'status' });
    expect(result.current).toBe('todo');
  });

  it('a removed list empties its slice', async () => {
    const { result, queryClient } = reader((w) => Object.keys(w.agents));
    await waitFor(() => expect(result.current).toEqual(['ag1']));
    act(() => queryClient.removeQueries());
    expect(result.current).toEqual([]);
  });
});

describe('useWorldStatus', () => {
  it('does not re-render when the data of a loaded list changes', async () => {
    const { server, queryClient, wrapper } = harness();
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders++;
        return useWorldStatus();
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const before = renders;
    server.world.agents['ag1']!.lastMessage = 'Reading the tests.';
    await act(async () => {
      await queryClient.refetchQueries();
    });
    expect(renders).toBe(before);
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
