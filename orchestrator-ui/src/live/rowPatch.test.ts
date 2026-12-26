import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { ApiClient } from '../api/http';
import { keys } from '../api/keys';
import { refreshRows } from './rowPatch';

type Row = { id: string; state: string };
type Body = { agents: Row[] };

/** A deferred reply, so a test decides when a fetch lands. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** An `ApiClient` whose GETs are recorded and answered by the test. */
function fakeApi() {
  const calls: { path: string; reply: ReturnType<typeof deferred<unknown>> }[] = [];
  const api = {
    get: (path: string) => {
      const reply = deferred<unknown>();
      calls.push({ path, reply });
      return reply.promise;
    },
  } as unknown as ApiClient;
  return { api, calls };
}

const row = (id: string, state = 'idle'): Row => ({ id, state });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('refreshRows', () => {
  let queryClient: QueryClient;
  let listFetch: ReturnType<typeof deferred<Body>> | null;
  let listFetches: number;
  let unsubscribe: () => void;
  let fake: ReturnType<typeof fakeApi>;

  const body = () => queryClient.getQueryData<Body>(keys.agents.list())!;

  /** An agents list on screen, holding `rows`. */
  function onScreen(rows: Row[]) {
    queryClient.setQueryData<Body>(keys.agents.list(), { agents: rows });
    const observer = new QueryObserver(queryClient, {
      queryKey: keys.agents.list(),
      queryFn: () => {
        listFetches += 1;
        listFetch = deferred<Body>();
        return listFetch.promise;
      },
      staleTime: Infinity,
    });
    unsubscribe = observer.subscribe(() => {});
  }

  beforeEach(() => {
    queryClient = new QueryClient();
    listFetch = null;
    listFetches = 0;
    unsubscribe = () => {};
    fake = fakeApi();
  });

  afterEach(() => unsubscribe());

  it('replaces a changed row in place, and the other rows keep their objects', async () => {
    onScreen([row('ag1'), row('ag2'), row('ag3')]);
    const [first, , third] = body().agents;
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag2']);
    await flush();
    expect(fake.calls.map((c) => c.path)).toEqual(['/api/agents?ids=ag2']);
    fake.calls[0]!.reply.resolve({ agents: [row('ag2', 'working')] });
    await done;
    expect(body().agents).toEqual([row('ag1'), row('ag2', 'working'), row('ag3')]);
    expect(body().agents[0]).toBe(first);
    expect(body().agents[2]).toBe(third);
  });

  it('appends a new id, and a named id absent from the reply leaves the list', async () => {
    onScreen([row('ag1'), row('ag2')]);
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag1', 'ag9']);
    await flush();
    expect(fake.calls[0]!.path).toBe('/api/agents?ids=ag1,ag9');
    fake.calls[0]!.reply.resolve({ agents: [row('ag9')] });
    await done;
    expect(body().agents.map((r) => r.id)).toEqual(['ag2', 'ag9']);
  });

  it('writes only the named rows when the reply holds others', async () => {
    onScreen([row('ag1'), row('ag2')]);
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag2']);
    await flush();
    fake.calls[0]!.reply.resolve({ agents: [row('ag1', 'other'), row('ag2', 'processing')] });
    await done;
    expect(body().agents).toEqual([row('ag1'), row('ag2', 'processing')]);
  });

  it('keeps the list body when the reply changes nothing', async () => {
    onScreen([row('ag1'), row('ag2')]);
    const before = body();
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag2']);
    await flush();
    fake.calls[0]!.reply.resolve({ agents: [row('ag2')] });
    await done;
    expect(body()).toBe(before);
  });

  it('URL-encodes each id', async () => {
    queryClient.setQueryData(keys.tasks.list(), { tasks: [] });
    const observer = new QueryObserver(queryClient, {
      queryKey: keys.tasks.list(),
      queryFn: () => ({ tasks: [] }),
      staleTime: Infinity,
    });
    unsubscribe = observer.subscribe(() => {});
    void refreshRows(queryClient, fake.api, 'task', ['p/1', 'p,2']);
    await flush();
    expect(fake.calls[0]!.path).toBe('/api/tasks?ids=p%2F1,p%2C2');
  });

  it.each([
    ['no ids', [] as string[]],
    ['51 ids', Array.from({ length: 51 }, (_, i) => `ag${i}`)],
  ])('with %s, fetches the whole list and no rows', async (_name, ids) => {
    onScreen([row('ag1')]);
    void refreshRows(queryClient, fake.api, 'agent', ids);
    await flush();
    expect(fake.calls).toEqual([]);
    expect(listFetches).toBe(1);
  });

  it('marks a list that no view shows stale, and fetches nothing', async () => {
    queryClient.setQueryData<Body>(keys.agents.list(), { agents: [row('ag1')] });
    await refreshRows(queryClient, fake.api, 'agent', ['ag1']);
    expect(fake.calls).toEqual([]);
    expect(queryClient.getQueryState(keys.agents.list())!.isInvalidated).toBe(true);
  });

  it('fetches the whole list when the row fetch fails', async () => {
    onScreen([row('ag1')]);
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag1']);
    await flush();
    fake.calls[0]!.reply.reject(new Error('down'));
    await done;
    expect(listFetches).toBe(1);
  });

  it('joins the ids of calls made during a row fetch into one more fetch', async () => {
    onScreen([row('ag1'), row('ag2'), row('ag3')]);
    void refreshRows(queryClient, fake.api, 'agent', ['ag1']);
    await flush();
    const second = refreshRows(queryClient, fake.api, 'agent', ['ag2']);
    const third = refreshRows(queryClient, fake.api, 'agent', ['ag3']);
    expect(fake.calls).toHaveLength(1);
    fake.calls[0]!.reply.resolve({ agents: [row('ag1')] });
    await flush();
    expect(fake.calls.map((c) => c.path)).toEqual([
      '/api/agents?ids=ag1',
      '/api/agents?ids=ag2,ag3',
    ]);
    fake.calls[1]!.reply.resolve({ agents: [row('ag2', 'working'), row('ag3', 'working')] });
    await Promise.all([second, third]);
    expect(body().agents.map((r) => r.state)).toEqual(['idle', 'working', 'working']);
  });

  it('waits for a list fetch in flight, then fetches the rows', async () => {
    onScreen([row('ag1')]);
    void queryClient.refetchQueries({ queryKey: keys.agents.list() });
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag1']);
    await flush();
    expect(fake.calls).toEqual([]);
    listFetch!.resolve({ agents: [row('ag1'), row('ag2')] });
    await flush();
    expect(fake.calls.map((c) => c.path)).toEqual(['/api/agents?ids=ag1']);
    fake.calls[0]!.reply.resolve({ agents: [row('ag1', 'working')] });
    await done;
    expect(body().agents).toEqual([row('ag1', 'working'), row('ag2')]);
  });

  it('drops the patch when a list fetch began after the row fetch went out', async () => {
    onScreen([row('ag1')]);
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag1']);
    await flush();
    void queryClient.refetchQueries({ queryKey: keys.agents.list() });
    listFetch!.resolve({ agents: [row('ag1', 'newer')] });
    await flush();
    fake.calls[0]!.reply.resolve({ agents: [row('ag1', 'stale')] });
    await done;
    expect(body().agents).toEqual([row('ag1', 'newer')]);
  });

  it('drops the patch when a list fetch is still in flight as the rows land', async () => {
    onScreen([row('ag1')]);
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag1']);
    await flush();
    void queryClient.refetchQueries({ queryKey: keys.agents.list() });
    fake.calls[0]!.reply.resolve({ agents: [row('ag1', 'stale')] });
    await done;
    expect(body().agents).toEqual([row('ag1')]);
  });

  it('fetches the whole list once more after a list fetch in flight', async () => {
    onScreen([row('ag1')]);
    void queryClient.refetchQueries({ queryKey: keys.agents.list() });
    void refreshRows(queryClient, fake.api, 'agent', []);
    await flush();
    expect(listFetches).toBe(1);
    listFetch!.resolve({ agents: [row('ag1')] });
    await flush();
    expect(listFetches).toBe(2);
  });

  it('goes on when the list leaves the cache during its fetch', async () => {
    onScreen([row('ag1')]);
    void queryClient.refetchQueries({ queryKey: keys.agents.list() });
    const done = refreshRows(queryClient, fake.api, 'agent', ['ag1']);
    await flush();
    queryClient.removeQueries({ queryKey: keys.agents.list() });
    await flush();
    expect(fake.calls).toHaveLength(1);
    fake.calls[0]!.reply.resolve({ agents: [row('ag1')] });
    await done;
  });
});
