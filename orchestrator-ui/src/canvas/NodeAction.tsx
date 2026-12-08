import { useState } from 'react';
import { useWorldSelect } from '../api/worldStore';
import { useEditor } from '../nav/useOverlays';
import type { Worktree } from '../protocol/entities';
import { nodeWorktree, type GraphNode } from '../selectors/graph';
import { useEndOfWork } from '../session/useEndOfWork';
import { START, useLaunchOptions } from '../session/useLaunchOptions';
import { useResumeOptions } from '../session/useResumeOptions';
import { PanelLink } from '../shell/PanelLink';
import { AppButton } from '../ui/AppButton';
import { ConfirmButton } from '../ui/ConfirmButton';
import { Icon } from '../ui/Icon';
import type { NodeLook } from './nodeLook';
import type { ToolId } from './stageTools';
import { useWorktreeMenuParts } from '../worktrees/useWorktreeMenuParts';
import {
  defaultOf,
  launchTarget,
  ofItem,
  ofOption,
  resumeTarget,
  TOOL_WORDS,
  toolTab,
  type FirstAction,
} from './useToolActions';
import styles from './NodeAction.module.css';

/**
 * The first **Stage tool** of a collapsed node that waits on the user: a 12 px icon and a word,
 * below the title. A tab tool opens its tab. Reply opens the session, whose composer answers.
 * Start, Resume, Merge and Dismiss run their default option; Merge asks first. The other
 * options are in the Expanded node and the **Task bar**.
 *
 * Each tool runs only the hooks it acts through, and reads only its slice of the world.
 */
export function NodeAction(props: NodeActionProps) {
  switch (props.first) {
    case 'start':
      return <StartAction {...props} />;
    case 'resume':
      return <ResumeAction {...props} />;
    case 'merge':
      return <MergeAction {...props} />;
    case 'dismiss':
      return <DismissAction {...props} />;
    case 'edit':
      return <EditAction {...props} />;
    case 'changes':
      return <ChangesAction {...props} />;
    default:
      return <TabAction {...props} />;
  }
}

interface NodeActionProps {
  node: GraphNode;
  look: NodeLook;
  first: ToolId;
  /** The node is the first attention item of the view: the action is in Seal text. */
  primary: boolean;
  className?: string;
}

function StartAction(props: NodeActionProps) {
  const launch = useLaunchOptions(launchTarget(props.node), { words: START });
  return <ActionView {...props} action={ofOption('play', defaultOf(launch))} />;
}

function ResumeAction(props: NodeActionProps) {
  const resume = useResumeOptions(resumeTarget(props.node));
  return <ActionView {...props} action={ofOption('play', defaultOf(resume))} />;
}

function MergeAction(props: NodeActionProps) {
  const where = useWorldSelect((w) => nodeWorktree(w, props.node));
  const parts = useWorktreeMenuParts(where);
  return <ActionView {...props} action={ofItem(parts.merge[0])} />;
}

function DismissAction(props: NodeActionProps) {
  const { agent, task } = props.node;
  const where = useWorldSelect((w) => nodeWorktree(w, props.node));
  const endOfWork = useEndOfWork({ agent, taskId: task?.id, where });
  return <ActionView {...props} action={ofOption('close', defaultOf(endOfWork), 'Dismiss')} />;
}

function EditAction(props: NodeActionProps) {
  const { task } = props.node;
  const { open: editor } = useEditor();
  const action: FirstAction | null = task
    ? { icon: 'edit', label: 'Edit', run: async () => editor(task.id, { editing: true }) }
    : null;
  return <ActionView {...props} action={action} />;
}

/** Changes: the one tab tool that reads the world, for the node's open worktree. */
function ChangesAction(props: NodeActionProps) {
  const where = useWorldSelect((w) => nodeWorktree(w, props.node));
  return <TabView {...props} open={where && !where.isClosed ? where : undefined} />;
}

/** A tool that opens a tab of the node's session or document. Reply opens the session. */
function TabAction(props: NodeActionProps) {
  return <TabView {...props} />;
}

function TabView(props: NodeActionProps & { open?: Worktree }) {
  const { node, first, open } = props;
  const words = TOOL_WORDS[first];
  const tab = toolTab(node, open, first === 'reply' ? 'open-session' : first);
  const action: FirstAction | null =
    tab && words ? { icon: words.icon, label: words.label, tab } : null;
  return <ActionView {...props} action={action} />;
}

function ActionView({
  first,
  look,
  primary,
  className,
  action,
}: NodeActionProps & { action: FirstAction | null }) {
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
