import { memo } from 'react';
import { useUnitOperation } from '../console/useConsole';
import type { GraphNode } from '../selectors/graph';
import { nodeUnit } from '../selectors/operations';
import { NodeIcon } from '../ui/NodeIcon';
import { nodeSize, type NodeLook } from './nodeLook';
import { LinkHandles } from './LinkHandles';
import { NodeAction } from './NodeAction';
import { NodeText } from './NodeText';
import type { ToolId } from './stageTools';
import textStyles from './NodeText.module.css';
import styles from './TaskNode.module.css';

/**
 * One node of the desk graph: its shape at the point (`x`, `y`), and its text
 * below it. A node that works or waits is a card; each other node is a quiet
 * title. The canvas reads a click on it from `data-task-id`.
 *
 * `expanded` draws the shape with an Ink fill, as the mockup marks the node of
 * the open card. `selected` marks a node of the **Selection**.
 *
 * Memoised: it re-renders only when its stop changes; see `useDeskLayout`.
 */
export const TaskNode = memo(function TaskNode({
  node,
  look,
  x,
  y,
  boxed,
  expanded,
  selected,
  focused,
  primary = false,
  foreign = null,
  waiting,
}: {
  node: GraphNode;
  look: NodeLook;
  x: number;
  y: number;
  /** The node sits in a worktree box, whose label shows the PR. */
  boxed: boolean;
  expanded: boolean;
  selected: boolean;
  /** The node is the source of the panel's open tab. */
  focused: boolean;
  /** The node is the first attention item of the view: its action is in Seal text. */
  primary?: boolean;
  /** The node's project, when it sits on a train line in the lane of another project. */
  foreign?: string | null;
  /** The first **Stage tool**, when the next move is the user's: see `waitingTool`. */
  waiting: ToolId | null;
}) {
  const op = useUnitOperation(nodeUnit(node));
  const card = look.prominence === 'card';
  return (
    <div
      className={styles.node}
      style={{ left: x, top: y }}
      data-testid="task-node"
      data-task-id={node.id}
      data-state={node.progress.state}
      data-prominence={look.prominence}
      data-zone={look.zone}
      data-expanded={expanded || undefined}
      data-selected={selected || undefined}
      data-focused={focused || undefined}
      data-kind={node.kind}
    >
      <span className={styles.shape}>
        <NodeIcon
          state={look.mark}
          built={look.built}
          waits={look.waits}
          size={nodeSize(look)}
          selected={expanded}
          decorative
        />
      </span>
      <LinkHandles node={node} size={nodeSize(look)} />
      <div
        className={`${styles.text} ${card ? `${textStyles.card} ${styles.card}` : styles.quiet}`}
        data-waits={look.waits}
        data-selected={expanded || undefined}
        data-operation={op?.state}
      >
        <NodeText node={node} look={look} boxed={boxed} project={foreign} />
        {waiting && <NodeAction node={node} look={look} first={waiting} primary={primary} />}
      </div>
    </div>
  );
});
