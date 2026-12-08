import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import type { WorldView } from '../selectors/world';
import { useApi } from './ApiProvider';
import { ApiError } from './http';
import { useWorldView, WORLD_LISTS } from './worldStore';

export type WorldStatus = 'loading' | 'error' | 'ready';

export interface WorldRead {
  world: WorldView;
  /** `ready` once every required table has data; a later refetch failure keeps the data. */
  status: WorldStatus;
  errors: ApiError[];
  retry: () => void;
}

/** The load status of the world, its errors and a retry, with no table. */
export type WorldStatusRead = Omit<WorldRead, 'world'>;

/** A list has data: all a status reader needs of it, so a refetch does not re-render it. */
const loaded = () => true;

/**
 * The world's load status, its errors and a retry. It keeps the eight lists
 * fetched. It re-renders when a list loads or fails, not when its data changes.
 *
 * `ready` needs the six tables the canvas draws from. Documents are the
 * seventh, and operations the eighth: a lane can draw without them.
 */
export function useWorldStatus(): WorldStatusRead {
  const api = useApi();
  const lists = WORLD_LISTS.map(({ query, required }) => {
    const options: UseQueryOptions<unknown, Error, boolean> = query(api);
    // The list is fixed, so the hooks run in the same order each render.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const result = useQuery({
      ...options,
      select: loaded,
      notifyOnChangeProps: ['data', 'error', 'isError'],
    });
    return { required, result };
  });
  const required = lists.filter((l) => l.required).map((l) => l.result);
  const status: WorldStatus = required.every((q) => q.data !== undefined)
    ? 'ready'
    : required.some((q) => q.isError)
      ? 'error'
      : 'loading';
  // Only the tables that block the render: a documents failure never does.
  const errors = required.map((q) => q.error).filter((e): e is ApiError => e instanceof ApiError);
  const retry = () => {
    for (const { result } of lists) if (result.isError) void result.refetch();
  };
  return { status, errors, retry };
}

/**
 * The whole world from the world store, its load status, its errors and a
 * retry. It re-renders on each change to any of the eight lists. A reader that
 * needs a part of the world reads it with `useWorldSelect`.
 */
export function useWorld(): WorldRead {
  return { world: useWorldView(), ...useWorldStatus() };
}
