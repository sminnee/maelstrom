import type { ReactNode } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { useUnitOperation } from '../console/useConsole';
import { laneColour } from '../canvas/lanes';
import { projectOrder } from '../canvas/projectOrder';
import type { Worktree } from '../protocol/entities';
import { worktreeName } from '../selectors/worktrees';
import { CommandSet } from '../ui/CommandSet';
import { BranchRef } from '../ui/meta/BranchRef';
import { PrRef } from '../ui/meta/PrRef';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { WorktreeActions, WorktreeMenu } from '../worktrees/WorktreeControls';
import { TaskLink } from './TaskLink';
import styles from './WorktreeBar.module.css';

/**
 * The worktree in view, above its tabs: the lane tick of its project, the worktree, its
 * branch, its PR and its task. Then two named actions, Changes and Sync, and a menu of the
 * rest. A group of no worktree has no bar. The narrow layout, which has no panel, draws it
 * under a node's detail, with the tab picker at its end.
 */
export function WorktreeBar({
  worktree,
  children,
}: {
  worktree: Worktree | null | undefined;
  /** What follows the menu: the narrow detail puts the tab picker there. */
  children?: ReactNode;
}) {
  const { world } = useWorld();
  const { idPrefix } = useOwnHost();
  const op = useUnitOperation({ worktreeId: worktree?.id ?? '' });
  if (!worktree) return null;
  const lane = laneColour(Math.max(0, projectOrder(world).indexOf(worktree.project)));
  return (
    <div className={styles.bar} data-testid="worktree-bar">
      <span
        className={styles.tick}
        style={{ background: lane.colour }}
        data-dashed={lane.dashed || undefined}
        aria-hidden="true"
      />
      <WorktreeChip name={worktreeName(worktree, idPrefix)} />
      {worktree.branch && <BranchRef branch={worktree.branch} />}
      {worktree.prNumber !== null && (
        <PrRef number={worktree.prNumber} url={worktree.prUrl || undefined} />
      )}
      <span className={styles.task}>
        <TaskLink worktree={worktree} />
      </span>
      <span className={styles.spacer} />
      {/* While an operation runs on the worktree, nothing else may act on it. */}
      <CommandSet disabled={op?.state === 'running'}>
        <WorktreeActions worktree={worktree} className={styles.act} />
        <WorktreeMenu worktree={worktree} />
      </CommandSet>
      {children}
    </div>
  );
}
