import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { ExpandedCard } from '../canvas/ExpandedCard';
import { nodeLook } from '../canvas/nodeLook';
import { WorktreeCardBody, worktreeCardLabel } from '../canvas/WorktreeCard';
import { useCard } from '../nav/useCard';
import { useLoc } from '../nav/useNav';
import { nodeTitle } from '../selectors/graph';
import { worktreeName } from '../selectors/worktrees';
import { useEscape } from '../ui/useEscape';
import { placeBeside } from './placeBeside';
import { useDeck } from './useDeck';
import { CollapseButton } from '../canvas/CollapseButton';
import styles from './SlotCard.module.css';

/**
 * The open card in kanban and list mode, over the view: the expanded node's card, or the
 * Worktree card of an open worktree. In kanban, a node's card opens beside the card it was
 * clicked on, as the graph opens it beside the node, and follows it as the board scrolls.
 * Else it sits at the right edge of the desk.
 */
export function SlotCard() {
  const { world, status } = useWorld();
  const { expandedNodeId, expandedWorktreeId, collapse } = useCard();
  const node = useDeck().byId.get(expandedNodeId ?? '');
  const worktree = expandedWorktreeId ? world.worktrees[expandedWorktreeId] : undefined;
  const openWorktree = worktree && !worktree.isClosed ? worktree : undefined;
  const { idPrefix } = useOwnHost();
  const card = useRef<HTMLDivElement>(null);

  // The kanban draws no worktree boxes, so a worktree's card lasts while the worktree
  // is open. Replace, not push: Back must not return to a card that cannot draw.
  const gone =
    status === 'ready' &&
    ((expandedNodeId !== null && !node) || (expandedWorktreeId !== null && !openWorktree));
  useEffect(() => {
    if (gone) collapse({ replace: true });
  }, [gone, collapse]);

  const shownId = node?.id ?? openWorktree?.id;
  useEffect(() => {
    if (shownId) card.current?.focus({ preventScroll: true });
  }, [shownId]);
  useEscape(collapse, shownId !== undefined);

  const { mode } = useLoc();
  const anchorId = mode === 'kanban' ? node?.id : undefined;
  useLayoutEffect(() => {
    const el = card.current;
    const view = el?.parentElement;
    if (!el || !view || !anchorId) return;
    const place = () => {
      // Found again each time: the board can redraw the clicked card, such as on a move.
      const anchor = view.querySelector(`[data-task-id="${CSS.escape(anchorId)}"]`);
      // A card opened from a URL, or one the filters hide, has no clicked card: the open card
      // keeps its place at the right edge.
      if (!anchor) return unplace();
      const origin = view.getBoundingClientRect();
      const a = anchor.getBoundingClientRect();
      const { left, top } = placeBeside(
        {
          left: a.left - origin.left,
          top: a.top - origin.top,
          right: a.right - origin.left,
          bottom: a.bottom - origin.top,
        },
        { width: el.offsetWidth, height: el.offsetHeight },
        { left: 0, top: 0, right: origin.width, bottom: origin.height },
      );
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      el.dataset.anchor = anchorId;
    };
    const unplace = () => {
      el.style.left = '';
      el.style.top = '';
      delete el.dataset.anchor;
    };
    place();
    // A scroll of the board moves the clicked card, so the open card moves with it.
    view.addEventListener('scroll', place, { capture: true, passive: true });
    window.addEventListener('resize', place);
    // The card grows as its transcript arrives: it moves up to stay inside the desk.
    const grows = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    grows?.observe(el);
    return () => {
      view.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
      grows?.disconnect();
      unplace();
    };
  }, [anchorId]);

  const frame = (label: string, body: ReactNode, data: Record<string, string | undefined> = {}) => (
    <div
      ref={card}
      className={styles.card}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-testid="slot-card"
      {...data}
    >
      <div className={styles.inner}>{body}</div>
    </div>
  );

  if (node) {
    return frame(
      nodeTitle(node, idPrefix),
      <ExpandedCard node={node} onDone={() => collapse()} closeControl={<CollapseButton />} />,
      { 'data-state': node.progress.state, 'data-waits': nodeLook(node).waits },
    );
  }
  if (openWorktree) {
    return frame(
      worktreeCardLabel(openWorktree, worktreeName(openWorktree, idPrefix)),
      <WorktreeCardBody worktree={openWorktree} open />,
    );
  }
  return null;
}
