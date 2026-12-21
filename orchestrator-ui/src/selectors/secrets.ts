import type { SecretRow } from '../api/secrets';
import type { DeclaredSecret, Worktree } from '../protocol/entities';

/**
 * The **Missing secrets** of `worktree`: each Declared secret that neither its project nor the
 * global scope has. A value of the project wins over a global one at a start, so either does.
 */
export function missingSecrets(worktree: Worktree, rows: readonly SecretRow[]): DeclaredSecret[] {
  const have = new Set(
    rows.filter((r) => r.project === null || r.project === worktree.project).map((r) => r.name),
  );
  return (worktree.env?.secrets ?? []).filter((s) => !have.has(s.name));
}

/** The Missing secrets of each open worktree of `project`, each name once, by name. */
export function projectMissingSecrets(
  worktrees: readonly Worktree[],
  project: string,
  rows: readonly SecretRow[],
): string[] {
  const names = worktrees
    .filter((w) => w.project === project && !w.isClosed)
    .flatMap((w) => missingSecrets(w, rows).map((s) => s.name));
  return [...new Set(names)].sort();
}
