import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useCard } from '../nav/useCard';
import { useEscape } from '../ui/useEscape';
import styles from './CanvasCard.module.css';

const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';
const GROW_MS = 260;
const SHRINK_MS = 180;
const FADE_MS = 120;

/**
 * The frame of a card on the desk graph: a node's card and a worktree's card
 * are both this, round their own content.
 *
 * It is a child of the world, at `position` in plane px, so it pans and zooms
 * with the graph. It grows from `from`, the size of what was clicked. Esc
 * collapses it. `open` false plays the collapse, then calls `onClosed`.
 * `onHeight` hears the card's height, so the caller can place it.
 *
 * `className` is the caller's own card class, which composes `card` from
 * `CanvasCard.module.css` and sets the width.
 */
export function CanvasCard({
  label,
  className,
  position,
  from,
  open,
  onClosed,
  onHeight,
  waits,
  children,
}: {
  /** The dialog's accessible name. */
  label: string;
  className: string | undefined;
  position: { x: number; y: number };
  from: { width: number; height: number };
  open: boolean;
  onClosed: () => void;
  onHeight?: (height: number) => void;
  /** The node waits on the user: the card of an attention item has a Seal edge. */
  waits?: string;
  children: ReactNode;
}) {
  const { collapse } = useCard();
  const card = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  // Read once: a card grows from what was clicked, and that does not change.
  const start = useRef(from);
  const heard = useRef(onHeight);
  useLayoutEffect(() => {
    heard.current = onHeight;
  });

  // The card's height comes from its content: tell the caller each time it changes.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const tell = () => {
      if (el.offsetHeight > 0) heard.current?.(el.offsetHeight);
    };
    tell();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(tell);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Grow from the clicked thing's size to the card's measured size; the content fades in after.
  useLayoutEffect(() => {
    const el = card.current;
    const body = inner.current;
    el?.focus({ preventScroll: true });
    if (!el || !body || typeof el.animate !== 'function') return;
    if (reducedMotion()) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS });
      return;
    }
    const { width, height } = start.current;
    el.animate(
      [
        { width: `${width}px`, height: `${height}px` },
        { width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px` },
      ],
      { duration: GROW_MS, easing: EASE },
    );
    body.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: GROW_MS - FADE_MS,
      delay: FADE_MS,
      fill: 'backwards',
    });
  }, []);

  // Collapse reverses the grow, then the card unmounts.
  useEffect(() => {
    if (open) return;
    const el = card.current;
    if (!el || typeof el.animate !== 'function') {
      onClosed();
      return;
    }
    const { width, height } = start.current;
    const to = reducedMotion()
      ? { opacity: 0 }
      : { width: `${width}px`, height: `${height}px`, opacity: 0 };
    const animation = el.animate([{ opacity: 1 }, to], {
      duration: SHRINK_MS,
      easing: 'ease-in',
      fill: 'forwards',
    });
    let live = true;
    const done = () => {
      if (live) onClosed();
    };
    animation.finished.then(done, done);
    // Reopened mid-collapse: keep the card rather than unmounting it.
    return () => {
      live = false;
      animation.cancel();
    };
  }, [open, onClosed]);

  useEscape(collapse);

  return (
    <div
      ref={card}
      className={className}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-no-pan=""
      data-waits={waits}
      style={{ left: position.x, top: position.y }}
    >
      <div ref={inner} className={styles.inner}>
        {children}
      </div>
    </div>
  );
}

function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
