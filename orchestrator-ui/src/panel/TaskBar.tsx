import type { ReactNode } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { useUnitOperation } from '../console/useConsole';
import { laneColour } from '../canvas/lanes';
import { projectOrder } from '../canvas/projectOrder';
import { StageToolRow } from '../canvas/StageToolRow';
import { useDeskNode } from '../canvas/useDeskNode';
import { useEditor } from '../nav/useOverlays';
import type { Worktree } from '../protocol/entities';
import { worktreePr } from '../selectors/cardPr';
import { nodeIdLine, nodeTitle } from '../selectors/graph';
import { tabDeskId } from '../selectors/worktreeTabs';
import { worktreeName } from '../selectors/worktrees';
import type { PanelTab } from '../store/uiSlice';
import { CommandSet } from '../ui/CommandSet';
import { BranchRef } from '../ui/meta/BranchRef';
import { PrRef } from '../ui/meta/PrRef';
import { TaskId } from '../ui/meta/TaskId';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { WorktreeActions, WorktreeMenu } from '../worktrees/WorktreeControls';
import { TaskLink } from './TaskLink';
import linkStyles from './TaskLink.module.css';
import styles from './TaskBar.module.css';

const noop = () => {};

/**
 * The **Task bar**. `tab` picks the node whose **Stage tools** it draws. With no worktree and
 * no node, it draws nothing. The narrow layout passes `tools={false}` and the tab picker as
 * `children`.
 */
export function TaskBar({
  worktree,
  tab = null,
  tools = true,
  children,
}: {
  worktree: Worktree | null | undefined;
  /** The tab in view. Its node gives the tools. */
  tab?: PanelTab | null;
  /** False draws the worktree facts and `children` only. */
  tools?: boolean;
  /** What follows the tools: the narrow detail puts the tab picker there. */
  children?: ReactNode;
}) {
  const { world } = useWorld();
  const { idPrefix } = useOwnHost();
  const { open: openTask } = useEditor();
  const desk = useDeskNode(tools ? tabDeskId(world, tab, worktree) : null);
  // While an operation runs on the worktree, nothing else may act on it.
  const op = useUnitOperation({ worktreeId: worktree?.id ?? '' });
  if (!worktree && !desk) return null;
  const lane = worktree && laneColour(Math.max(0, projectOrder(world).indexOf(worktree.project)));
  const pr = worktreePr(worktree ?? undefined);
  return (
    <div className={styles.bar} data-testid="task-bar">
      {lane && (
        <span
          className={styles.tick}
          style={{ background: lane.colour }}
          data-dashed={lane.dashed || undefined}
          aria-hidden="true"
        />
      )}
      {worktree && <WorktreeChip name={worktreeName(worktree, idPrefix)} />}
      {worktree?.branch && <BranchRef branch={worktree.branch} />}
      {pr && <PrRef pr={pr} />}
      {desk ? (
        <span className={styles.task}>
          {/* A free agent has no task to open. */}
          {desk.node.task && (
            <button
              type="button"
              className={linkStyles.link}
              onClick={() => desk.node.task && openTask(desk.node.task.id)}
              aria-label={`${nodeIdLine(desk.node)} ${nodeTitle(desk.node, idPrefix)}`}
            >
              <TaskId id={nodeIdLine(desk.node)} />
            </button>
          )}
          <span className={`${styles.title} truncate`}>{nodeTitle(desk.node, idPrefix)}</span>
        </span>
      ) : (
        worktree && (
          <span className={styles.task}>
            <TaskLink worktree={worktree} />
          </span>
        )
      )}
      <span className={styles.spacer} />
      {tools && (
        <CommandSet disabled={op?.state === 'running'}>
          {desk ? (
            <StageToolRow
              node={desk.node}
              look={desk.look}
              // The Decision or the review dock of the tab in view holds the primary button.
              firstVariant={desk.look.waits === 'attention' ? 'ghost' : 'ink'}
              tabInView={tab}
              onDone={noop}
              oneLine
            />
          ) : (
            worktree && (
              <>
                <WorktreeActions worktree={worktree} className={styles.act} />
                <WorktreeMenu worktree={worktree} />
              </>
            )
          )}
        </CommandSet>
      )}
      {children}
    </div>
  );
}
