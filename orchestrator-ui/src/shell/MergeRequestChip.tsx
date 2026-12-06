import type { MergeRequestStatus, WorktreeMergeRequest } from '../protocol/entities';
import { Tag } from '../ui/Tag';
import { GateLozenge } from './GateLozenge';
import styles from './MergeRequestChip.module.css';

/** The statuses that wait on the user: the Build went wrong, or `main` moved under it. */
const NEEDS_YOU: ReadonlySet<MergeRequestStatus> = new Set(['failed', 'stale']);

/**
 * A `merge: local` branch's **Merge request**: a Tag of its id and its status, in Seal when it
 * waits on the user.
 * While its Build runs, the Build's **Gate lozenge** follows it, though the
 * gate job runs in a Build worktree that has no node of its own.
 */
export function MergeRequestChip({
  mr,
  interactive = true,
  className,
}: {
  mr?: WorktreeMergeRequest | null;
  /** Set false inside a link or a button: the lozenge then draws as text. */
  interactive?: boolean;
  className?: string;
}) {
  if (!mr) return null;
  const label = `Merge request ${mr.id}, ${mr.status}`;
  return (
    <span className={[styles.mr, className].filter(Boolean).join(' ')} data-state={mr.status}>
      <span aria-label={label} title={label}>
        <Tag tone={NEEDS_YOU.has(mr.status) ? 'attention' : undefined}>
          {mr.id} {mr.status}
        </Tag>
      </span>
      {mr.status === 'building' && mr.gate && (
        <GateLozenge gate={mr.gate} interactive={interactive} />
      )}
    </span>
  );
}
