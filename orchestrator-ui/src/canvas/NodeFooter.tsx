import type { Worktree } from '../protocol/entities';
import { hasNodeFooter } from '../selectors/lozenges';
import { DevEnvLozenge } from '../shell/DevEnvLozenge';
import { GateLozenge } from '../shell/GateLozenge';
import styles from './NodeFooter.module.css';

/**
 * The footer of a node card: the **Dev env lozenge** when its worktree's environment runs, then
 * the **Gate lozenge** when a Gate job runs or waits. Nothing when neither does.
 */
export function NodeFooter({
  worktree,
  interactive = true,
}: {
  worktree: Worktree | undefined;
  interactive?: boolean;
}) {
  if (!worktree || !hasNodeFooter(worktree)) return null;
  return (
    <div className={styles.footer} data-testid="node-footer">
      <DevEnvLozenge worktree={worktree} interactive={interactive} className={styles.env} />
      {worktree.gate && (
        <GateLozenge
          gate={worktree.gate}
          interactive={interactive}
          compact
          className={styles.gate}
        />
      )}
    </div>
  );
}
