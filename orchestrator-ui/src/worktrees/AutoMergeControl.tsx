import { useSetAutoMerge } from '../api/worktrees';
import type { Worktree } from '../protocol/entities';
import { Toggle } from '../ui/Toggle';
import { autoMergeApplies } from './useWorktreeMenuParts';

/**
 * Turns **Auto-merge** on or off for a worktree's pull request. When it draws:
 * `docs/dev/orchestrator-ui.md`, "The worktree area".
 */
export function AutoMergeControl({
  worktree,
  className,
}: {
  worktree: Worktree;
  className?: string;
}) {
  const setAutoMerge = useSetAutoMerge();
  const on = worktree.prAutoMerge;
  if (!autoMergeApplies(worktree)) return null;
  const differs = !on && worktree.prMatch === 'differ';

  return (
    <Toggle
      label="Auto-merge"
      className={className}
      on={on}
      disabled={differs}
      title={
        differs
          ? 'The local branch differs from the PR. Sync it first.'
          : 'GitHub merges the PR when its checks pass.'
      }
      onChange={(next) => setAutoMerge.mutateAsync({ worktreeId: worktree.id, on: next })}
    />
  );
}
