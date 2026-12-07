import { useQuery } from '@tanstack/react-query';
import type { AttentionKind } from '../protocol/attention';
import { ApiError, type ApiClient } from './http';
import { useApi } from './ApiProvider';
import { keys } from './keys';

/** The attention kinds a **Push device** can push, in the order the About box lists them. */
export const PUSH_KINDS: readonly AttentionKind[] = [
  'question',
  'plan_review',
  'document_review',
  'permission',
  'agent_exited',
  'ci_failed',
];

/** A browser's push subscription, as `PushSubscription.toJSON()` gives it. */
export interface SubscriptionBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** The server's VAPID public key, base64url. Read once per page load. */
export function usePushKey() {
  const api = useApi();
  return useQuery({
    queryKey: keys.push.key(),
    queryFn: ({ signal }) => api.get<{ key: string }>('/api/push/key', { signal }),
    staleTime: Infinity,
  });
}

/** The kinds the device pushes, or `null` when it has no subscription on the server. */
export async function readDevice(api: ApiClient, id: string): Promise<AttentionKind[] | null> {
  try {
    return (await api.get<{ kinds: AttentionKind[] }>(devicePath(id))).kinds;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'unknown_id') return null;
    throw e;
  }
}

/** This browser's **Push device**: the kinds it pushes, or `null` when it has none. */
export function usePushDevice(id: string) {
  const api = useApi();
  return useQuery({ queryKey: keys.push.device(id), queryFn: () => readDevice(api, id) });
}

/** Replace the device's subscription and kinds. */
export async function saveDevice(
  api: ApiClient,
  id: string,
  subscription: SubscriptionBody,
  kinds: readonly AttentionKind[],
): Promise<AttentionKind[]> {
  return (await api.put<{ kinds: AttentionKind[] }>(devicePath(id), { subscription, kinds })).kinds;
}

export function deleteDevice(api: ApiClient, id: string): Promise<unknown> {
  return api.delete(devicePath(id));
}

/** Push a test notification to the device alone. The push service's HTTP status. */
export async function testDevice(api: ApiClient, id: string): Promise<number> {
  return (await api.post<{ status: number }>(`${devicePath(id)}/test`)).status;
}

function devicePath(id: string): string {
  return `/api/push/devices/${encodeURIComponent(id)}`;
}
