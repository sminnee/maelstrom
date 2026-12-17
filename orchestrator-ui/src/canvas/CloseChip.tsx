import { useOwnHost } from '../api/host';
import type { Worktree } from '../protocol/entities';
import { worktreeHost } from '../selectors/worktrees';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import styles from './CloseChip.module.css';

/**
 * A worktree chip and a reason, which opens the Worktree card. In the graph's
 * Can close row and the kanban's expanded "can close" line, the reason is why
 * it can close; in the kanban's refused group, why its close was refused. `box` marks it as the graph's box of an empty worktree.
 */
export function CloseChip({
  worktree,
  reason,
  box = false,
  onOpen,
}: {
  worktree: Worktree;
  reason: string;
  box?: boolean;
  onOpen: (worktree: Worktree) => void;
}) {
  const { idPrefix } = useOwnHost();
  return (
    <button
      type="button"
      className={`bareButton ${styles.chip}`}
      data-testid={box ? 'worktree-box' : 'close-chip'}
      data-worktree-id={worktree.id}
      data-empty={box || undefined}
      title={worktree.branch || undefined}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(worktree);
      }}
    >
      <WorktreeChip name={worktree.nato} host={worktreeHost(worktree, idPrefix)} />
      {reason}
    </button>
  );
}
