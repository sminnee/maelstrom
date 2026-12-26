import {
  hashKey,
  replaceEqualDeep,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
} from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';
import { timed } from '../perf/marks';
import { byId, type WorldView } from '../selectors/world';
import { agentsList, agentsQuery } from './agents';
import { useApi } from './ApiProvider';
import { attentionQuery } from './attention';
import { deskQuery } from './desk';
import { documentsList, documentsQuery } from './documents';
import type { ApiClient } from './http';
import { operationsQuery } from './operations';
import { projectsQuery } from './projects';
import { tasksList, tasksQuery } from './tasks';
import { worktreesQuery } from './worktrees';

/**
 * The eight lists of the world: each table, the options of its list query, and
 * the field of the list body that holds its rows. `required` marks the six
 * tables the canvas draws from.
 */
export const WORLD_LISTS = [
  { table: 'projects', query: projectsQuery, field: 'projects', required: true },
  { table: 'worktrees', query: worktreesQuery, field: 'worktrees', required: true },
  { table: 'tasks', query: tasksQuery, field: tasksList.field, required: true },
  { table: 'agents', query: agentsQuery, field: agentsList.field, required: true },
  { table: 'attention', query: attentionQuery, field: 'attention', required: true },
  { table: 'desk', query: deskQuery, field: 'desk', required: true },
  { table: 'documents', query: documentsQuery, field: documentsList.field, required: false },
  { table: 'operations', query: operationsQuery, field: 'operations', required: false },
] as const satisfies readonly {
  table: keyof WorldView;
  query: (api: ApiClient) => { queryKey: QueryKey };
  field: string;
  required: boolean;
}[];

// A factory's key does not depend on the client: only its `queryFn` calls the client.
const KEYS = WORLD_LISTS.map(({ query }) => query(null as unknown as ApiClient).queryKey);
const HASHES = new Set(KEYS.map((key) => hashKey(key)));

const tables = new WeakMap<readonly unknown[], Record<string, unknown>>();
const EMPTY: Record<string, never> = {};

/** The table of a list, built once per server response and shared by every reader. */
function sharedById<T extends { id: string }>(items: readonly T[] | undefined): Record<string, T> {
  if (!items) return EMPTY;
  let table = tables.get(items) as Record<string, T> | undefined;
  if (!table) {
    table = byId(items);
    tables.set(items, table);
  }
  return table;
}

/** The world of one query client: a snapshot, and a notice when it changes. */
interface WorldStore {
  /** The world now. The same object while none of the eight lists has new data. */
  getSnapshot: () => WorldView;
  subscribe: (listener: () => void) => () => void;
}

const stores = new WeakMap<QueryClient, WorldStore>();

/**
 * The world store of `queryClient`: the `WorldView` built from the query
 * cache's eight lists. One per client, so each test harness has its own.
 */
export function worldStore(queryClient: QueryClient): WorldStore {
  let store = stores.get(queryClient);
  if (!store) {
    store = createWorldStore(queryClient);
    stores.set(queryClient, store);
  }
  return store;
}

function createWorldStore(queryClient: QueryClient): WorldStore {
  let lastData: unknown[] = [];
  let world: WorldView | undefined;
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;

  const getSnapshot = (): WorldView => {
    const data = KEYS.map((key) => queryClient.getQueryData(key));
    if (world && data.every((d, i) => d === lastData[i])) return world;
    lastData = data;
    world = timed('world.build', () => {
      const next: Record<string, Record<string, unknown>> = {};
      WORLD_LISTS.forEach(({ table, field }, i) => {
        const body = data[i] as Record<string, readonly { id: string }[]> | undefined;
        next[table] = sharedById(body?.[field]);
      });
      return next as unknown as WorldView;
    });
    return world;
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    // One cache listener for every reader, started by the first.
    unsubscribe ??= queryClient.getQueryCache().subscribe((event) => {
      // A sign-out removes the lists: a removal changes the world as an update does.
      if (event.type !== 'updated' && event.type !== 'removed' && event.type !== 'added') return;
      if (!HASHES.has(event.query.queryHash)) return;
      const before = world;
      if (getSnapshot() === before) return;
      for (const notify of [...listeners]) notify();
    });
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        unsubscribe?.();
        unsubscribe = undefined;
      }
    };
  };

  return { getSnapshot, subscribe };
}

/**
 * Keep the eight lists fetched and live, and never re-render for them: the
 * world store tells a reader of a change.
 */
function useWorldQueries(): void {
  const api = useApi();
  for (const { query } of WORLD_LISTS) {
    const options: UseQueryOptions = query(api);
    // The list is fixed, so the hooks run in the same order each render.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useQuery({ ...options, notifyOnChangeProps: [] });
  }
}

/**
 * A reader's memory of its last slice. It selects again only for a new world
 * or a new `select`, and keeps the last slice when the new one is equal.
 */
function sliceMemo<T>(): (world: WorldView, select: (world: WorldView) => T) => T {
  let last: { world: WorldView; select: (world: WorldView) => T; slice: T } | undefined;
  return (world, select) => {
    if (last && last.world === world && last.select === select) return last.slice;
    const next = select(world);
    // An unequal slice is the new one as `select` gave it, not `replaceEqualDeep`'s copy, so
    // its tables and rows stay the world's own objects.
    const slice = last && replaceEqualDeep(last.slice, next) === last.slice ? last.slice : next;
    last = { world, select, slice };
    return last.slice;
  };
}

/**
 * One slice of the world: `select(world)`, where `world` is the `WorldView`
 * that `useWorld()` gives at the same moment. The reader re-renders only when
 * the slice changes by structural equality: an equal slice keeps its last
 * object. It keeps the eight lists fetched, so a lone reader loads the world.
 *
 * A slice with a function, a `Map` or a class instance in it is never equal, so its reader
 * re-renders on each world change: select plain rows, arrays, counts and flags.
 */
export function useWorldSelect<T>(select: (world: WorldView) => T): T {
  useWorldQueries();
  const store = worldStore(useQueryClient());
  const [memo] = useState(sliceMemo<T>);
  const getSlice = () => memo(store.getSnapshot(), select);
  return useSyncExternalStore(store.subscribe, getSlice);
}

/** The whole world from the store, with no slice to compare. */
export function useWorldView(): WorldView {
  const store = worldStore(useQueryClient());
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/**
 * The world at the moment of a call, for a handler that reads it when it runs.
 * Its reader never re-renders for a world change. It fetches nothing: call it
 * only under a reader that keeps the world loaded, as the desk and the panel do.
 */
export function useWorldAtCall(): () => WorldView {
  return worldStore(useQueryClient()).getSnapshot;
}
