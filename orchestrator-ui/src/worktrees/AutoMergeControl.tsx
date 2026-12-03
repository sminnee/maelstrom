import { useSetAutoMerge } from '../api/worktrees';
import type { PrState, Worktree } from '../protocol/entities';
import { Toggle } from '../ui/Toggle';

/** The **PR states** in which GitHub has not yet said ready, nor said it will not be. */
const WAITING: readonly (PrState | '')[] = ['ci-running', 'unknown', 'checks-unreadable'];

/**
 * Turns **Auto-merge** on or off for a worktree's pull request. When it draws:
 * `docs/dev/orchestrator-ui.md`, "The worktree area".
 */
export function AutoMergeControl({ worktree }: { worktree: Worktree }) {
  const setAutoMerge = useSetAutoMerge();
  const on = worktree.prAutoMerge;
  const open = worktree.prState !== 'merged';
  if (!worktree.prNumber || worktree.prDraft || !worktree.prAutoMergeAllowed) return null;
  if (!(open && on) && !WAITING.includes(worktree.prState)) return null;
  const differs = !on && worktree.prMatch === 'differ';

  return (
    <Toggle
      label="Auto-merge"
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
