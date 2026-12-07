import type { ReactNode } from 'react';
import { nodeLook } from '../canvas/nodeLook';
import type { GraphNode } from '../selectors/graph';
import { NodeIcon } from '../ui/NodeIcon';
import styles from './SessionStatus.module.css';

/**
 * The status row of a session on a phone, under the node tabs: the node, the session's facts
 * (the id, the state words, the model and the context), then Stop. The caller leaves Stop out
 * while a Decision shows: the Decision is the act there.
 */
export function SessionStatus({
  node,
  facts,
  stop,
}: {
  node: GraphNode | undefined;
  facts: ReactNode;
  stop: ReactNode;
}) {
  const look = node && nodeLook(node);
  return (
    <div className={styles.status} data-testid="session-status">
      {look && (
        <NodeIcon state={look.mark} built={look.built} waits={look.waits} size={16} decorative />
      )}
      <div className={styles.facts}>{facts}</div>
      {stop}
    </div>
  );
}
