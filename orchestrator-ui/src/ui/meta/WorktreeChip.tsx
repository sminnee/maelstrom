import styles from './meta.module.css';

/** A worktree's name, with the host first in Slate when it is on another host. */
export function WorktreeName({ name, host }: { name: string; host?: string }) {
  return (
    <>
      {host && <span className={styles.host}>{`${host} / `}</span>}
      {name}
    </>
  );
}

/** A worktree: its name in a dashed Slate chip, the outline of the worktree box. */
export function WorktreeChip({ name, host }: { name: string; host?: string }) {
  return (
    <span className={styles.worktree}>
      <WorktreeName name={name} host={host} />
    </span>
  );
}
