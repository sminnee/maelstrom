import { useState } from 'react';
import type { GraphNode } from '../selectors/graph';
import { PanelLink } from '../shell/PanelLink';
import { AppButton } from '../ui/AppButton';
import { ConfirmButton } from '../ui/ConfirmButton';
import { Icon } from '../ui/Icon';
import type { NodeLook } from './nodeLook';
import type { ToolId } from './stageTools';
import { useToolActions } from './useToolActions';
import styles from './NodeAction.module.css';

/**
 * The first **Stage tool** of a collapsed node that waits on the user: a 12 px icon and a word,
 * below the title. A tab tool opens its tab. Reply opens the session, whose composer answers.
 * Start, Resume, Merge and Dismiss run their default option; Merge asks first. The other
 * options are in the Expanded node and the **Task bar**.
 */
export function NodeAction({
  node,
  look,
  first,
  primary,
  className,
}: {
  node: GraphNode;
  look: NodeLook;
  first: ToolId;
  /** The node is the first attention item of the view: the action is in Seal text. */
  primary: boolean;
  className?: string;
}) {
  const action = useToolActions(node).firstAction(first);
  const [asking, setAsking] = useState(false);
  if (!action) return null;
  const words = (
    <>
      <Icon name={action.icon} />
      {action.label}
    </>
  );
  return (
    <div
      className={className ? `${styles.acts} ${className}` : styles.acts}
      // The Merge question opens in the node: a click on it must not also open the node.
      data-no-pan
      data-testid="node-action"
      data-tool={first}
      data-card={look.prominence === 'card' || undefined}
      data-primary={primary || undefined}
    >
      {'tab' in action ? (
        <PanelLink tab={action.tab} className={styles.act} icon={false}>
          {words}
        </PanelLink>
      ) : action.confirm ? (
        <ConfirmButton
          variant="quiet"
          className={styles.act}
          question={action.confirm.question}
          confirm={action.confirm.confirm}
          confirmProcessing={action.processing}
          cancel="Not yet"
          asking={asking}
          onAsk={() => setAsking(true)}
          onDismiss={() => setAsking(false)}
          onConfirm={action.run}
        >
          {words}
        </ConfirmButton>
      ) : (
        <AppButton
          variant="quiet"
          className={styles.act}
          processingChildren={action.processing}
          onClick={action.run}
        >
          {words}
        </AppButton>
      )}
    </div>
  );
}
