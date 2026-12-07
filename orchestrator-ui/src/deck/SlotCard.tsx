import { useEffect, useRef, type ReactNode } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { ExpandedCard } from '../canvas/ExpandedCard';
import { nodeLook } from '../canvas/nodeLook';
import { WorktreeCardBody, worktreeCardLabel } from '../canvas/WorktreeCard';
import { useCard } from '../nav/useCard';
import { nodeTitle } from '../selectors/graph';
import { worktreeName } from '../selectors/worktrees';
import { useEscape } from '../ui/useEscape';
import { useDeck } from './useDeck';
import { CollapseButton } from '../canvas/CollapseButton';
import styles from './SlotCard.module.css';

/**
 * The open card in kanban and list mode, at the right edge of the desk, over the
 * view: the expanded node's card, or the Worktree card of an open worktree.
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
