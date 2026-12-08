import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import type { TabAttribution } from '../selectors/tabs';
import { worktreeHost } from '../selectors/worktrees';
import { TaskId } from '../ui/meta/TaskId';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import styles from './TabChip.module.css';

/** A tab's identity: the task's bare id, a free agent's own id, or the worktree's chip. */
export function TabChip({ attribution }: { attribution: TabAttribution }) {
  return (
    <span className={`${styles.chip} nowrap`} data-testid="tab-chip">
      {attribution.kind === 'worktree' ? (
        <TabWorktree id={attribution.id} />
      ) : (
        <TaskId id={attribution.id} />
      )}
    </span>
  );
}

function TabWorktree({ id }: { id: string }) {
  const worktree = useWorld().world.worktrees[id];
  const { idPrefix } = useOwnHost();
  return worktree ? (
    <WorktreeChip name={worktree.nato} host={worktreeHost(worktree, idPrefix)} />
  ) : (
    <WorktreeChip name={id} />
  );
}
