import { useOwnHost } from '../api/host';
import { useSecretList } from '../api/secrets';
import { useProjectDetail } from '../nav/useOverlays';
import type { Worktree } from '../protocol/entities';
import { missingSecrets } from '../selectors/secrets';
import { isOwnWorktree } from '../selectors/worktrees';
import styles from './Secrets.module.css';

/**
 * The **Missing secrets** of a worktree, with a link to its project's Secrets tab. A Remote
 * host's worktree shows none: its store is on that host.
 */
export function MissingSecrets({ worktree }: { worktree: Worktree }) {
  const { idPrefix } = useOwnHost();
  if (!isOwnWorktree(worktree, idPrefix) || !worktree.env?.secrets?.length) return null;
  return <Missing worktree={worktree} />;
}

function Missing({ worktree }: { worktree: Worktree }) {
  const list = useSecretList();
  const detail = useProjectDetail();
  const missing = list.data ? missingSecrets(worktree, list.data.secrets) : [];
  if (missing.length === 0) return null;
  return (
    <p className={styles.missing} data-testid="missing-secrets">
      <span>Missing secrets: </span>
      <span className={styles.names}>{missing.map((s) => s.name).join(', ')}</span>{' '}
      <button
        type="button"
        className={`bareButton ${styles.linkButton}`}
        onClick={() => detail.open(worktree.project, 'secrets')}
      >
        Set them
      </button>
    </p>
  );
}
