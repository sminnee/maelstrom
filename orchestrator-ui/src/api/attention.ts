import { useQuery } from '@tanstack/react-query';
import type { Attention } from '../protocol/attention';
import { useApi } from './ApiProvider';
import type { ApiClient } from './http';
import { keys } from './keys';

export interface AttentionBody {
  attention: Attention[];
}

/** The options of the attention list. */
export const attentionQuery = (api: ApiClient) => ({
  queryKey: keys.attention(),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api.get<AttentionBody>('/api/attention', { signal }),
});

/** Every attention item, cleared ones included: the selectors decide what is open. */
export function useAttention() {
  const api = useApi();
  return useQuery(attentionQuery(api));
}
