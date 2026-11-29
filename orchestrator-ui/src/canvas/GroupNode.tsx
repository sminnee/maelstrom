import type { NodeProps, Node } from '@xyflow/react';
import type { GraphGroup } from '../selectors/graph';
import { ProjectWarningMark } from '../ui/ProjectWarningMark';
import styles from './GroupNode.module.css';

export type GroupFlowNode = Node<{ group: GraphGroup }, 'group'>;

export function GroupNode({ data }: NodeProps<GroupFlowNode>) {
  const { group } = data;
  return (
    <div className={styles.group} data-testid="group-node" data-group-id={group.id}>
      <div className={`${styles.label} nowrap`}>
        <span>{group.label}</span>
        <ProjectWarningMark warnings={group.warnings} />
      </div>
    </div>
  );
}
