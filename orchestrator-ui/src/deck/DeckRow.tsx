import type { DragEvent } from 'react';
import { FactsRow } from '../ui/meta/FactsRow';
import { Link } from 'react-router';
import { useLinkState } from '../nav/useNav';
import { useOwnHost } from '../api/host';
import { worktreeHost } from '../selectors/worktrees';
import type { GraphNode } from '../selectors/graph';
import { nodeTitle } from '../selectors/graph';
import { cardPr } from '../selectors/cardPr';
import { DevEnvLozenge } from '../shell/DevEnvLozenge';
import { GateLozenge } from '../shell/GateLozenge';
import { MergeRequestChip } from '../shell/MergeRequestChip';
import { useSwipeAction } from '../gesture/useSwipeAction';
import { useUnitOperation } from '../console/useConsole';
import { nodeUnit, unitWords } from '../selectors/operations';
import { nodeLook } from '../canvas/nodeLook';
import { DriftFlag, stateWords } from '../canvas/NodeText';
import { NodeIcon } from '../ui/NodeIcon';
import { CleanUpFlag } from '../ui/meta/CleanUpFlag';
import { PrRef } from '../ui/meta/PrRef';
import { WorktreeName } from '../ui/meta/WorktreeChip';
import { useNow } from '../ui/useNow';
import styles from './DeckRow.module.css';
import { useRowAction } from './useRowAction';

/**
 * One node in the deck list.
 *
 * It reads as the kanban does: a node that works or waits is live, with its node at 20 px, its
 * title at 700 and its state words. Each other node is quiet: a 14 px node and a plain title.
 * Then the facts: the worktree as plain text, the PR, the clean-up flag, the dev env, the gate and the
 * Merge request, and no comm. An attention item has a Seal rule on its left. The row is a link: a tap
 * opens the node.
 *
 * A row whose work can start or has ended swipes left to Launch or Dismiss
 * (CONTEXT.md, "Swipe action"). The action shows behind the row as it moves.
 * With `drag`, the row is a card the kanban can drag to another column.
 */
export function DeckRow({
  node,
  showProject,
  to,
  drag,
}: {
  node: GraphNode;
  /** Whether the row names its project. False when the project filter already does. */
  showProject: boolean;
  /** Where a tap goes: the node's card, which the narrow layout draws as its detail. */
  to: string;
  /** The kanban's drag handlers. Without them the row does not drag. */
  drag?: { onDragStart: (e: DragEvent) => void; onDragEnd: () => void };
}) {
  const linkState = useLinkState();
  const { idPrefix } = useOwnHost();
  const now = useNow();
  const op = useUnitOperation(nodeUnit(node));
  // While an operation runs on the unit, nothing else may act on it.
  const rowAction = useRowAction(node);
  const action = op?.state === 'running' ? null : rowAction;
  const swipe = useSwipeAction(action?.run ?? null);
  const look = nodeLook(node);
  const live = look.prominence === 'card';
  // The words of the row: its operation, else the state of a live node, else a stop.
  const words = op
    ? unitWords(op)
    : live
      ? stateWords(node, look, now)
      : look.mark === 'stopped'
        ? node.progress.words
        : null;
  const pr = cardPr(node);
  return (
    <div
      className={styles.row}
      data-swipe={action?.kind}
      data-swiping={swipe.offset !== 0 || undefined}
      data-testid="deck-row"
      data-task-id={node.id}
      data-state={node.progress.state}
      data-live={live || undefined}
      data-waits={look.waits}
      data-operation={op?.state}
      draggable={drag !== undefined}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
    >
      {action && (
        <div
          className={styles.reveal}
          data-testid="swipe-reveal"
          data-armed={swipe.armed}
          aria-hidden="true"
        >
          <span className={styles.revealIcon}>{action.icon}</span>
          <span className={styles.revealLabel}>
            {swipe.state.kind === 'error'
              ? swipe.state.message
              : swipe.state.kind === 'processing'
                ? `${action.label}…`
                : action.label}
          </span>
        </div>
      )}
      <Link
        to={to}
        state={linkState}
        className={styles.open}
        draggable={false}
        data-dragging={swipe.dragging || undefined}
        style={action && swipe.offset ? { transform: `translateX(${swipe.offset}px)` } : undefined}
        // Always on: a world change can take the action away mid-drag, and the
        // release must still reach the hook to end it.
        {...swipe.handlers}
      >
        <NodeIcon
          state={look.mark}
          built={look.built}
          waits={look.waits}
          size={live ? 20 : 14}
          decorative
        />
        <span className={styles.text}>
          <span className={styles.title}>{nodeTitle(node, idPrefix)}</span>
          <FactsRow className={styles.facts} as="span">
            {words && (
              <span
                className={`${look.waits === 'attention' ? styles.needs : ''} truncate`}
                title={words}
              >
                {words}
              </span>
            )}
            {showProject && node.task && (
              <span className="truncate" title={node.task.project}>
                {node.task.project}
              </span>
            )}
            {node.worktree && (
              <span className={`${styles.worktree} truncate`}>
                <WorktreeName
                  name={node.worktree.nato}
                  host={worktreeHost(node.worktree, idPrefix)}
                />
              </span>
            )}
            {/* Not a link: the whole row is one, and an anchor may not nest inside one. */}
            {pr && <PrRef pr={{ ...pr, url: '' }} />}
            {look.cleanUp && <CleanUpFlag kind={look.cleanUp} />}
            <DriftFlag node={node} />
            {node.worktree && <DevEnvLozenge worktree={node.worktree} interactive={false} />}
            {node.worktree?.gate && <GateLozenge gate={node.worktree.gate} interactive={false} />}
            <MergeRequestChip mr={node.worktree?.mergeRequest} interactive={false} />
          </FactsRow>
        </span>
      </Link>
    </div>
  );
}
