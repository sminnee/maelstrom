import type { QueryKey } from '@tanstack/react-query';
import type { ApiClient } from './http';

/**
 * One list of rows the server serves: its query key, its route, and the field
 * of the reply that holds the rows. The list query, the world store and the
 * row patch read it, so each is written once.
 */
export interface ListSource {
  readonly queryKey: QueryKey;
  readonly path: string;
  readonly field: string;
}

/** The options of the query that reads `source` whole. */
export function listQuery<B>(source: ListSource, api: ApiClient) {
  return {
    queryKey: source.queryKey,
    queryFn: ({ signal }: { signal: AbortSignal }) => api.get<B>(source.path, { signal }),
  };
}
