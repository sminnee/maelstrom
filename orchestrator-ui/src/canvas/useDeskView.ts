import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDeskViewStore } from './deskViewStore';

/** A move under this many px, across and down together, is a click and not a drag. */
export const DRAG_THRESHOLD = 4;
/** The wheel distance of one zoom step. A pinch or a trackpad sends many small wheel events. */
const WHEEL_STEP = 40;
/** "Show this node" puts it this far across and down the frame. */
export const SHOW_AT = { x: 0.55, y: 0.3 } as const;

/** Scroll the frame to `left`, `top`. jsdom has no `scrollTo`, so set the two fields there. */
export function scrollFrame(el: HTMLElement, left: number, top: number, smooth: boolean) {
  if (typeof el.scrollTo === 'function') {
    el.scrollTo({ left, top, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
    return;
  }
  el.scrollLeft = left;
  el.scrollTop = top;
}

function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** A press on one of these is for the control, not for a pan. */
const NO_PAN = 'input, textarea, select, [contenteditable], [data-no-pan], [popover]';

export interface DeskView {
  /** The scroll container. Give it to the frame's `ref`. */
  frameRef: (el: HTMLDivElement | null) => void;
  /** The frame element, after it mounts. */
  frame: HTMLDivElement | null;
  /** Spread on the frame: the drag pan, and the click a drag holds back. */
  frameProps: {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
    onClickCapture: (e: React.MouseEvent<HTMLDivElement>) => void;
  };
  /** Scroll so the plane point sits 55 % across the frame and 30 % down. */
  showPoint: (x: number, y: number, smooth?: boolean) => void;
}

/**
 * The view of the desk graph: a scroll container round the world. This hook
 * writes the zoom store's zoom on the frame as `--desk-zoom`, and the world
 * scales by it, so a zoom step re-renders no graph component.
 *
 * - A drag pans. A move of more than 4 px is a drag, and the click at its end
 *   does nothing.
 * - The wheel, with or without Ctrl, and a pinch step the zoom and keep the
 *   point under the pointer. A sideways scroll pans. Over a card or a
 *   control, the wheel scrolls it.
 * - The zoom tools step the zoom about the centre of the frame.
 * - Fit fits the width of the world, at most 100 %.
 * - `showPoint` scrolls a plane point to 55 % across and 30 % down.
 *
 * `width` is the width of the world at 100 %. `top` is the height of the row
 * above the plane that does not scale: the zone heads.
 */
export function useDeskView({ width, top }: { width: number; top: number }): DeskView {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const setFitZoom = useDeskViewStore((s) => s.setFitZoom);
  const step = useDeskViewStore((s) => s.step);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const dragged = useRef(false);

  // The frame takes the zoom from the store, not from a render. It reads the
  // zoom as it subscribes, before the fit below can change it, and before the
  // first paint. A zoom change keeps one point of the frame on the same point
  // of the plane: the pointer of a wheel, else the centre. The scroll is set
  // with the new scale, so the browser draws both in one frame.
  useLayoutEffect(() => {
    if (!frame) return;
    frame.style.setProperty('--desk-zoom', String(useDeskViewStore.getState().zoom));
    return useDeskViewStore.subscribe((state, prev) => {
      const before = prev.zoom;
      const zoom = state.zoom;
      if (before === zoom) return;
      frame.style.setProperty('--desk-zoom', String(zoom));
      const anchor = state.anchor ?? { x: frame.clientWidth / 2, y: frame.clientHeight / 2 };
      const x = (frame.scrollLeft + anchor.x) / before;
      const y = (frame.scrollTop + anchor.y - top) / before;
      scrollFrame(frame, x * zoom - anchor.x, top + y * zoom - anchor.y, false);
    });
  }, [frame, top]);

  // The zoom that fits the width, as the frame and the world change size.
  useEffect(() => {
    if (!frame) return;
    const measure = () => {
      const fit = frame.clientWidth > 0 ? Math.min(1, (frame.clientWidth - 2) / width) : 1;
      setFitZoom(fit);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [frame, width, setFitZoom]);

  const showPoint = useCallback(
    (x: number, y: number, smooth = true) => {
      if (!frame) return;
      const z = useDeskViewStore.getState().zoom;
      scrollFrame(
        frame,
        x * z - frame.clientWidth * SHOW_AT.x,
        top + y * z - frame.clientHeight * SHOW_AT.y,
        smooth,
      );
    },
    [frame, top],
  );

  // The wheel and a pinch zoom. The listener is not passive, so it can keep
  // the browser from scrolling or zooming the page.
  useEffect(() => {
    if (!frame) return;
    let sum = 0;
    const onWheel = (e: WheelEvent) => {
      // A card or a control scrolls itself, and a sideways scroll pans.
      if ((e.target as Element).closest?.(NO_PAN)) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      sum += e.deltaY;
      if (Math.abs(sum) < WHEEL_STEP) return;
      const rect = frame.getBoundingClientRect();
      step(sum < 0 ? 1 : -1, { x: e.clientX - rect.left, y: e.clientY - rect.top });
      sum = 0;
    };
    frame.addEventListener('wheel', onWheel, { passive: false });
    return () => frame.removeEventListener('wheel', onWheel);
  }, [frame, step]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (e.button !== 0 || !frame || (e.target as Element).closest?.(NO_PAN)) return;
    drag.current = { x: e.clientX, y: e.clientY, left: frame.scrollLeft, top: frame.scrollTop };
    const onMove = (m: PointerEvent) => {
      const from = drag.current;
      if (!from) return;
      const dx = m.clientX - from.x;
      const dy = m.clientY - from.y;
      if (!dragged.current && Math.abs(dx) + Math.abs(dy) <= DRAG_THRESHOLD) return;
      dragged.current = true;
      scrollFrame(frame, from.left - dx, from.top - dy, false);
    };
    const onUp = () => {
      drag.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // The click that ends a drag is not a click on what it ends over.
  const onClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragged.current) return;
    dragged.current = false;
    e.stopPropagation();
    e.preventDefault();
  };

  return {
    frameRef: setFrame,
    frame,
    frameProps: { onPointerDown, onClickCapture },
    showPoint,
  };
}
