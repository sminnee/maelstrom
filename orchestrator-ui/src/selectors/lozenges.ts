import type { Worktree, WorktreeService } from '../protocol/entities';

/** The running services of a worktree, in the order of `env.services`. */
export function runningServices(worktree: Worktree | undefined): WorktreeService[] {
  return (worktree?.env?.services ?? []).filter((s) => s.running);
}

/** The running services the user can open: the ones with a URL. */
export function webFacingServices(worktree: Worktree): WorktreeService[] {
  return runningServices(worktree).filter((s) => s.url);
}

/** Whether a node in this worktree has a footer: a service or a Gate job runs, or a job waits. */
export function hasNodeFooter(worktree: Worktree | undefined): boolean {
  return Boolean(worktree?.gate) || runningServices(worktree).length > 0;
}
