import { queryOptions, useQuery } from '@tanstack/react-query';
import type { Host } from '../protocol/entities';
import { useApi } from './ApiProvider';
import type { ApiClient } from './http';
import { keys } from './keys';

export interface HostBody {
  /** `null` until the server's first agent poll has settled. */
  host: Host | null;
  /** Whether the server keeps a **Perf log**. */
  perfLog: boolean;
}

const hostQuery = (api: ApiClient) =>
  queryOptions({
    queryKey: keys.host(),
    queryFn: ({ signal }) => api.get<HostBody>('/api/host', { signal }),
  });

/** The host body: whether the agent host answers. It is not part of the world. */
export function useHost() {
  return useQuery(hostQuery(useApi()));
}

/** Whether the server keeps a **Perf log**; `false` until the host loads. */
export function usePerfLogOn(): boolean {
  const { data } = useQuery({
    ...hostQuery(useApi()),
    // Selected, so a change of the host does not render the caller again.
    select: (body) => body.perfLog === true,
  });
  return data ?? false;
}

/** This server's name and **Id prefix**, `''` each until the host loads. */
export function useOwnHost(): { name: string; idPrefix: string } {
  const host = useHost().data?.host;
  return { name: host?.name ?? '', idPrefix: host?.idPrefix ?? '' };
}
