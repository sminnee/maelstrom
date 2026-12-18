import {
  createContext,
  useEffect,
  useLayoutEffect,
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useUpdateTask } from '../api/tasks';
import type { TaskRow } from '../api/types';
import type { TaskId } from '../protocol/ids';
import { useEscape } from '../ui/useEscape';
import { linkWrite, type LinkSide } from './connect';
import { useDeskViewStore } from './deskViewStore';
import type { Stop } from './lanes';
import { nodeSize } from './nodeLook';
import { DRAG_THRESHOLD } from './useDeskView';

/** A point in plane px. */
export interface PlanePoint {
  x: number;
  y: number;
}

/** The line of a running **Link drag**, from its handle to the pointer, in plane px. */
export interface Draft {
  from: PlanePoint;
  to: PlanePoint;
  /** The handle the line leaves: it leaves outward, away from the shape. */
  side: LinkSide;
}

/** Half the height of a **Link handle**, and the radius of its round end. */
export const HANDLE_HALF = 7;

/** From the edge of a node's shape to the centre of the round end of its **Link handle**. */
export const HANDLE_GAP = 10 + HANDLE_HALF;

/**
 * The round outer end of the handle of `side`: left of the shape for a follower, right for a
 * followed. A drag line starts and ends here, so it does not cover the `+`.
 */
export function handleTip({ x, y, look }: Stop, side: LinkSide): PlanePoint {
  const reach = nodeSize(look) / 2 + HANDLE_GAP + HANDLE_HALF;
  return { x: side === 'follower' ? x - reach : x + reach, y };
}

/** A tiny store of the draft line, so a pointer move re-renders only `LinkDraft`. */
function draftStore() {
  let draft: Draft | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => draft,
    set(next: Draft | null) {
      draft = next;
      for (const l of listeners) l();
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
export type DraftStore = ReturnType<typeof draftStore>;

/** The draft line of a **Link drag**, or null. */
export function useDraft(store: DraftStore): Draft | null {
  return useSyncExternalStore(store.subscribe, store.get);
}

/** What a **Link handle** calls as a press starts on it. Stable over renders. */
export type HandleDown = (e: React.PointerEvent, nodeId: string, side: LinkSide) => void;

/** The handle press of the desk, for each memoised `TaskNode`. Null draws no handles. */
export const LinkHandleContext = createContext<HandleDown | null>(null);
export const useHandleDown = () => useContext(LinkHandleContext);

export interface LinkDrag {
  onHandleDown: HandleDown;
  /** A drag runs: only the pressed handle and the landing handle show. */
  linking: boolean;
  draft: DraftStore;
}

/** The element of the task node under a pointer event, if any. */
const nodeElementOf = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>('[data-task-id]') : null;

/**
 * The **Link drag** of the desk: a press on a **Link handle** that moves more than
 * `DRAG_THRESHOLD` px, and the write `linkWrite` gives on release. The pressed handle gets
 * `data-link-from` while the drag runs. The node under the pointer gets `data-link-ok`, set to
 * the side where the link lands, while the link can land. See "Canvas" in docs/dev/orchestrator-ui.md.
 */
export function useLinkDrag(
  byId: ReadonlyMap<string, Stop>,
  tasks: Record<TaskId, TaskRow>,
): LinkDrag {
  const update = useUpdateTask();
  const [linking, setLinking] = useState(false);
  const [draft] = useState(draftStore);
  // The latest reads, for the stable press handler.
  const latest = useRef({ byId, tasks, mutate: update.mutate });
  useLayoutEffect(() => {
    latest.current = { byId, tasks, mutate: update.mutate };
  });
  /** Ends the running drag: `stop` removes it whole, `cancel` keeps only the release. */
  const end = useRef<{ stop: () => void; cancel: () => void } | null>(null);

  const onHandleDown = useCallback<HandleDown>(
    (e, nodeId, side) => {
      if (e.button !== 0) return;
      end.current?.stop();
      // A touch press captures the pointer to the handle; the drop must see the node under it.
      const handle = e.currentTarget as Element;
      if (handle.hasPointerCapture?.(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      const plane = handle.closest<HTMLElement>('[data-desk-plane]');
      // The node under the pointer shows its handle on the other side, where the link lands.
      const landing: LinkSide = side === 'follower' ? 'followed' : 'follower';
      const start = { x: e.clientX, y: e.clientY };
      let dragging = false;
      let cancelled = false;
      let lit: HTMLElement | null = null;
      const toPlane = (m: { clientX: number; clientY: number }): PlanePoint => {
        const rect = plane?.getBoundingClientRect();
        const zoom = useDeskViewStore.getState().zoom;
        return {
          x: (m.clientX - (rect?.left ?? 0)) / zoom,
          y: (m.clientY - (rect?.top ?? 0)) / zoom,
        };
      };
      /** The node under `target` that can take the link, its stop, and the write a drop makes. */
      const landingAt = (target: EventTarget | null) => {
        const { byId, tasks } = latest.current;
        const from = byId.get(nodeId);
        const el = nodeElementOf(target);
        const to = byId.get(el?.dataset.taskId ?? '');
        const write = from && to ? linkWrite(side, from.node, to.node, tasks) : null;
        return write && el && to ? { el, stop: to, write } : null;
      };
      const light = (el: HTMLElement | null) => {
        if (el === lit) return;
        lit?.removeAttribute('data-link-ok');
        el?.setAttribute('data-link-ok', landing);
        lit = el;
      };
      const onMove = (m: PointerEvent) => {
        if (!dragging) {
          if (Math.abs(m.clientX - start.x) + Math.abs(m.clientY - start.y) <= DRAG_THRESHOLD) {
            return;
          }
          dragging = true;
          setLinking(true);
          handle.setAttribute('data-link-from', '');
        }
        const stop = latest.current.byId.get(nodeId);
        if (!stop) return;
        const land = landingAt(m.target);
        light(land?.el ?? null);
        const to = land ? handleTip(land.stop, landing) : toPlane(m);
        draft.set({ from: handleTip(stop, side), to, side });
      };
      const onUp = (u: PointerEvent) => {
        const wasDragging = dragging;
        const write = dragging && !cancelled ? (landingAt(u.target)?.write ?? null) : null;
        stop();
        if (!wasDragging) return;
        // The handle took the focus on the press: a focused node shows its handles.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        // The click that ends a drag opens no New work and no card.
        const eat = (c: Event) => {
          c.stopPropagation();
          c.preventDefault();
        };
        window.addEventListener('click', eat, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 0);
        if (write)
          latest.current.mutate({ taskId: write.taskId, fields: { follows: write.follows } });
      };
      const clear = () => {
        window.removeEventListener('pointermove', onMove);
        light(null);
        handle.removeAttribute('data-link-from');
        draft.set(null);
        setLinking(false);
      };
      const stop = () => {
        clear();
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', stop);
        end.current = null;
      };
      // Esc writes nothing, but the release still drops the focus and eats its click.
      const cancel = () => {
        cancelled = true;
        clear();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', stop);
      end.current = { stop, cancel };
    },
    [draft],
  );

  const cancel = useCallback(() => end.current?.cancel(), []);
  useEscape(cancel, linking);
  useEffect(() => () => end.current?.stop(), []);

  return { onHandleDown, linking, draft };
}
