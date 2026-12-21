import type { DragEvent } from 'react';
import { Link } from 'react-router';
import { useOwnHost } from '../api/host';
import { useUnitOperation } from '../console/useConsole';
import { NodeAction } from '../canvas/NodeAction';
import { NodeFooter } from '../canvas/NodeFooter';
import type { NodeLook } from '../canvas/nodeLook';
import { useWaitingTool } from '../canvas/useWaitingTool';
import { CommRefs, NodeText } from '../canvas/NodeText';
import { useLinkState } from '../nav/useNav';
import { cardPr } from '../selectors/cardPr';
import type { GraphNode } from '../selectors/graph';
import { nodeTitle } from '../selectors/graph';
import { nodeUnit } from '../selectors/operations';
import { NodeIcon } from '../ui/NodeIcon';
import { CleanUpFlag } from '../ui/meta/CleanUpFlag';
import { PrRef } from '../ui/meta/PrRef';
import textStyles from '../canvas/NodeText.module.css';
import styles from './KanbanCard.module.css';

/** The drag's data type. The value is the node id. */
export const DRAG_TYPE = 'application/x-mael-node';

/**
 * One node on the kanban. A node that works or waits is a card: its node, its
 * title, its facts and its note. Each other node is one quiet row. A built
 * quiet row has no room for the words of a flag, so the icon is the flag,
 * then its PR. A task drags while no operation runs on it.
 */
export function KanbanCard({
  node,
  look,
  selected,
  primary = false,
  to,
  onDragStart,
  onDragEnd,
}: {
  node: GraphNode;
  look: NodeLook;
  /** The node's card is open. */
  selected: boolean;
  /** The node is the first attention item of the view: its action is in Seal text. */
  primary?: boolean;
  /** The href of the node's card. */
  to: string;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const op = useUnitOperation(nodeUnit(node));
  const linkState = useLinkState();
  const title = nodeTitle(node, useOwnHost().idPrefix);
  const draggable = node.kind === 'task' && op?.state !== 'running';
  const live = look.prominence === 'card';
  const pr = cardPr(node);
  const waiting = useWaitingTool(node, look);
  return (
    <div
      className={live ? `${textStyles.card} ${styles.item} ${styles.live}` : styles.item}
      data-testid="kanban-card"
      data-task-id={node.id}
      data-prominence={look.prominence}
      data-waits={look.waits}
      data-selected={selected || undefined}
      data-acts={waiting ? true : undefined}
      draggable={draggable}
      onDragStart={
        draggable
          ? (e: DragEvent) => {
              e.dataTransfer.setData(DRAG_TYPE, node.id);
              e.dataTransfer.effectAllowed = 'move';
              onDragStart();
            }
          : undefined
      }
      onDragEnd={draggable ? onDragEnd : undefined}
    >
      {/* The link covers the card, so a click anywhere opens it. A PR link sits over it. */}
      <Link
        to={to}
        state={linkState}
        className={styles.open}
        draggable={false}
        aria-label={title}
      />
      <NodeIcon
        state={look.mark}
        built={look.built}
        waits={look.waits}
        size={live ? 16 : 12}
        selected={selected}
      />
      <div className={styles.text}>
        {live ? (
          <NodeText node={node} look={look} interactive={false} />
        ) : (
          <>
            <div className={`${styles.quietTitle} truncate`} title={title}>
              {title}
            </div>
            <CommRefs ids={node.task?.comms ?? []} />
            <NodeFooter worktree={node.worktree} interactive={false} />
          </>
        )}
        {waiting && (
          <NodeAction
            node={node}
            look={look}
            first={waiting}
            primary={primary}
            className={live ? undefined : styles.quietAction}
          />
        )}
      </div>
      {!live && look.cleanUp && <CleanUpFlag kind={look.cleanUp} iconOnly />}
      {!live && look.built && pr && (
        <span className={styles.pr}>
          <PrRef pr={pr} />
        </span>
      )}
    </div>
  );
}
