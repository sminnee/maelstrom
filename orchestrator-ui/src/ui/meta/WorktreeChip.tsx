import styles from './meta.module.css';

/**
 * A worktree: its name in a dashed Slate chip, the outline of the worktree box.
 * A worktree on another host shows the host first.
 */
export function WorktreeChip({ name, host }: { name: string; host?: string }) {
  return (
    <span className={styles.worktree}>
      {host && <span className={styles.host}>{host}</span>}
      {name}
    </span>
  );
}
