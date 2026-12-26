import type { Query, QueryClient } from '@tanstack/react-query';
import { agentsList } from '../api/agents';
import { commsList } from '../api/comms';
import { documentsList } from '../api/documents';
import type { ApiClient } from '../api/http';
import type { ListSource } from '../api/listSource';
import { tasksList } from '../api/tasks';

/** The kinds of change notice whose list a patch brings up to date. */
export type RowKind = 'agent' | 'task' | 'document' | 'comm';

export const LIST_OF: Record<RowKind, ListSource> = {
  agent: agentsList,
  task: tasksList,
  document: documentsList,
  comm: commsList,
};

/** More ids than this in one fetch, and the whole list is cheaper to read. */
export const MAX_PATCH_IDS = 50;

type Row = { id: string };
type Body = Record<string, unknown>;

interface KindQueue {
  /** The ids the next row fetch asks for. */
  pending: Set<string>;
  /** The run that drains `pending`, while one runs. */
  drain: Promise<void> | null;
}

const queues = new WeakMap<QueryClient, Map<RowKind, KindQueue>>();

function queueOf(queryClient: QueryClient, kind: RowKind): KindQueue {
  let byKind = queues.get(queryClient);
  if (!byKind) {
    byKind = new Map();
    queues.set(queryClient, byKind);
  }
  let queue = byKind.get(kind);
  if (!queue) {
    queue = { pending: new Set(), drain: null };
    byKind.set(kind, queue);
  }
  return queue;
}

/**
 * Bring the cached list of `kind` up to date for `ids`: fetch only those rows
 * and write them into the list. A named id absent from the reply leaves the
 * list. Every other row keeps its object.
 *
 * The whole list is invalidated instead when `ids` is empty or holds more
 * than `MAX_PATCH_IDS`, when no view shows the list or it holds no data yet,
 * or when the row fetch fails. A row fetch waits for a list fetch in flight,
 * and its patch is dropped when a list fetch overtakes it. Calls for one kind
 * run one at a time: ids that arrive during a row fetch join the next one. Resolves when the ids of this call are written, or
 * their list is invalidated.
 */
export function refreshRows(
  queryClient: QueryClient,
  api: ApiClient,
  kind: RowKind,
  ids: readonly string[],
): Promise<void> {
  const source = LIST_OF[kind];
  if (ids.length === 0) {
    invalidateList(queryClient, source);
    return Promise.resolve();
  }
  const queue = queueOf(queryClient, kind);
  for (const id of ids) queue.pending.add(id);
  queue.drain ??= drain(queryClient, api, source, queue);
  return queue.drain;
}

async function drain(
  queryClient: QueryClient,
  api: ApiClient,
  source: ListSource,
  queue: KindQueue,
): Promise<void> {
  while (queue.pending.size > 0) {
    const batch = [...queue.pending];
    queue.pending.clear();
    // A patch that throws must not end the run: `drain` would stay set, and the kind stop.
    await patch(queryClient, api, source, batch).catch(() => invalidateList(queryClient, source));
  }
  // In the same step as the loop's last check, so a call after it starts a new run.
  queue.drain = null;
}

async function patch(
  queryClient: QueryClient,
  api: ApiClient,
  source: ListSource,
  ids: string[],
): Promise<void> {
  const list = findList(queryClient, source);
  if (!list || !list.isActive() || list.state.data === undefined || ids.length > MAX_PATCH_IDS) {
    invalidateList(queryClient, source);
    return;
  }
  await settled(queryClient, list);
  const sentAt = list.state.dataUpdatedAt;
  const query = ids.map((id) => encodeURIComponent(id)).join(',');
  let reply: Body;
  try {
    reply = await api.get<Body>(`${source.path}?ids=${query}`);
  } catch {
    invalidateList(queryClient, source);
    return;
  }
  // A list fetch that began after the row fetch went out holds data at least
  // as new as the notice: drop the patch rather than write over it.
  const now = findList(queryClient, source);
  if (!now || now.state.fetchStatus === 'fetching' || now.state.dataUpdatedAt !== sentAt) return;
  const rows = reply[source.field];
  if (!Array.isArray(rows)) {
    invalidateList(queryClient, source);
    return;
  }
  // `setQueryData` shares each equal row with the old list, so an unchanged row keeps its object.
  queryClient.setQueryData<Body>(source.queryKey, (old) =>
    // Each list body holds its rows, with an `id`, at `source.field`.
    old ? { ...old, [source.field]: merged(old[source.field] as Row[], ids, rows as Row[]) } : old,
  );
}

/** `old` with each row of `ids` replaced by its row in `fresh`, or removed when it has none. */
function merged(old: Row[], ids: string[], fresh: Row[]): Row[] {
  const named = new Set(ids);
  // Only the named rows: a server that ignores `?ids=` answers the whole list.
  const byId = new Map(fresh.filter((row) => named.has(row.id)).map((row) => [row.id, row]));
  const kept: Row[] = [];
  for (const row of old) {
    if (!named.has(row.id)) kept.push(row);
    else if (byId.has(row.id)) {
      kept.push(byId.get(row.id)!);
      byId.delete(row.id);
    }
  }
  // A new row goes last, as in the server's insertion order. Each view sorts its own.
  return [...kept, ...byId.values()];
}

function findList(queryClient: QueryClient, source: ListSource): Query | undefined {
  return queryClient.getQueryCache().find({ queryKey: source.queryKey, exact: true });
}

/**
 * Mark the whole list stale, and refetch it when a view shows it. Does not wait for the fetch.
 * A list fetch in flight clears the invalidation when it succeeds, and its data can predate
 * the change: so it gets one more fetch after it, as in the change stream's `invalidate`.
 */
function invalidateList(queryClient: QueryClient, source: ListSource): void {
  const filters = { queryKey: source.queryKey, exact: true };
  const fetching = queryClient.isFetching(filters) > 0;
  const done = queryClient.invalidateQueries(filters, { cancelRefetch: false });
  if (fetching)
    void done.finally(() => queryClient.invalidateQueries(filters, { cancelRefetch: false }));
}

/** Resolves once `query` is not fetching, or has left the cache. */
function settled(queryClient: QueryClient, query: Query): Promise<void> {
  if (query.state.fetchStatus !== 'fetching') return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.query !== query) return;
      // A removed query keeps `fetching`: its cancel dispatches no state change.
      if (event.type !== 'removed' && query.state.fetchStatus === 'fetching') return;
      unsubscribe();
      resolve();
    });
  });
}
