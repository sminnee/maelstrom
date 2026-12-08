import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWorld } from '../api/useWorld';
import type { Attention } from '../protocol/attention';
import { shownItems } from '../push/usePushSync';
import { attentionUri } from '../selectors/attentionUri';

/** How long one **Attention toast** shows. */
export const TOAST_MS = 6000;

/** One **Attention toast**: the item, and the words and target it draws. */
export interface AttentionToast {
  id: string;
  title: string;
  summary: string;
  uri: string;
}

/**
 * The **Attention toast** to show now, and the move that ends it.
 *
 * A shown item the app has not seen since its first world load toasts, if the page has focus
 * as it arrives. An item first seen without focus counts as seen: its push went to another
 * device. Toasts show one at a time, oldest first, each for `TOAST_MS`. A cleared item leaves
 * the queue; the toast on screen stays until it ends.
 */
export function useAttentionToasts(): { toast: AttentionToast | null; dismiss: () => void } {
  const { world, status } = useWorld();
  const shown = useMemo(() => shownItems(world), [world]);
  const seen = useRef<Set<string> | null>(null);
  const [queue, setQueue] = useState<Attention[]>([]);

  useEffect(() => {
    if (status !== 'ready') return;
    const ids = new Set(shown.map((item) => item.id));
    // The first world load holds what was open before the app: none of it is news.
    if (seen.current === null) {
      seen.current = ids;
      return;
    }
    const known = seen.current;
    const fresh = shown
      .filter((item) => !known.has(item.id))
      .sort((a, b) => a.raisedAt.localeCompare(b.raisedAt));
    for (const item of fresh) known.add(item.id);
    const toasted = document.hasFocus() ? fresh : [];
    setQueue((q) => {
      const [current, ...rest] = q;
      if (!current) return toasted.length ? toasted : q;
      const waiting = rest.filter((item) => ids.has(item.id));
      // Nothing changed: keep the queue, so the tag does not draw again.
      if (waiting.length === rest.length && !toasted.length) return q;
      return [current, ...waiting, ...toasted];
    });
  }, [shown, status]);

  const current = queue[0];
  const dismiss = useCallback(() => setQueue((q) => q.slice(1)), []);
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(dismiss, TOAST_MS);
    return () => clearTimeout(timer);
  }, [current, dismiss]);

  const toast = useMemo((): AttentionToast | null => {
    if (!current) return null;
    const task = current.taskId ? world.tasks[current.taskId] : undefined;
    const agent = current.agentId ? world.agents[current.agentId] : undefined;
    return {
      id: current.id,
      title: task?.title || agent?.description || 'maelstrom',
      summary: current.summary,
      uri: attentionUri(world, current),
    };
  }, [current, world]);
  return { toast, dismiss };
}
