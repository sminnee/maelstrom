import { useEffect, useMemo } from 'react';
import { useApi } from '../api/ApiProvider';
import { useWorld } from '../api/useWorld';
import { isShown, type Attention } from '../protocol/attention';
import { isTerminal } from '../protocol/entities';
import { isTurning } from '../protocol/progress';
import { agentsByTask } from '../selectors/graph';
import type { WorldView } from '../selectors/world';
import { browserPushEnv, resyncPush, storedDeviceId } from './subscribe';

/**
 * Keep this browser's **Push notifications** right while the app is open.
 *
 * At start, it sends the subscription again. On each world change, it sets the Home Screen
 * badge to the count of shown open attention items, and closes each notification whose task
 * has no shown item left: a clear sends no push, so the app tidies up.
 */
export function usePushSync(): void {
  const api = useApi();
  const { world, status } = useWorld();

  useEffect(() => {
    // A browser that never turned notifications on has nothing to send.
    const id = storedDeviceId();
    if (!id) return;
    const resync = async () => resyncPush(api, browserPushEnv(), id);
    resync().catch((e: unknown) => console.warn('push: could not send the subscription again', e));
  }, [api]);

  const shown = useMemo(() => shownItems(world), [world]);
  useEffect(() => {
    if (status !== 'ready') return;
    void syncBadge(shown).catch((e: unknown) => console.warn('push: badge sync failed', e));
  }, [shown, status]);
}

/**
 * The open items a surface shows, less those of a history task: `waiting_on_user` holds the
 * same rule on the server, and gives the badge of each push.
 */
export function shownItems(world: WorldView): Attention[] {
  const byTask = agentsByTask(world);
  return Object.values(world.attention).filter((item) => {
    const task = item.taskId ? world.tasks[item.taskId] : undefined;
    const agent = item.taskId ? byTask.get(item.taskId) : world.agents[item.agentId ?? ''];
    const history = task !== undefined && isTerminal(task) && !(agent && isTurning(agent));
    return !history && isShown(item, agent);
  });
}

/** What one notification is for: `_group` in the server's `push.py`. */
export function notificationTag(item: Attention): string {
  return item.taskId ?? item.agentId ?? item.id;
}

async function syncBadge(shown: Attention[]): Promise<void> {
  const nav = navigator as Navigator & {
    setAppBadge?: (count: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  if (shown.length) await nav.setAppBadge?.(shown.length);
  else await nav.clearAppBadge?.();
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return;
  const open = new Set(shown.map(notificationTag));
  for (const notification of await registration.getNotifications()) {
    if (notification.tag !== 'test' && !open.has(notification.tag)) notification.close();
  }
}
