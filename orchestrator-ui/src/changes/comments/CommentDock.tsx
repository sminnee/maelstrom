import { AppButton } from '../../ui/AppButton';
import { Dock } from '../../ui/Dock';
import { Icon } from '../../ui/Icon';
import { WorktreeChip } from '../../ui/meta/WorktreeChip';
import styles from './comments.module.css';

/**
 * The dock under the Changes tab while change comments are held. The note names the
 * agents that the post reaches and their worktree, because the post goes to every agent
 * in the worktree. Clear, then the one Ink button, are on the right.
 */
export function CommentDock({
  count,
  recipients,
  worktree,
  onPost,
  onClear,
}: {
  count: number;
  /** A name for each agent the post reaches. */
  recipients: string[];
  /** The worktree's name. */
  worktree: string;
  onPost: () => Promise<unknown>;
  onClear: () => void;
}) {
  const held = `${count} ${count === 1 ? 'comment' : 'comments'}`;
  return (
    <Dock
      label="Change comments"
      className={styles.dock}
      note={
        <>
          <Icon name="comment" size={14} />
          {recipients.length > 0 ? (
            <span>
              <b>{held}</b> to {recipients.join(', ')} in <WorktreeChip name={worktree} />
            </span>
          ) : (
            <span>
              <b>{held}</b>. No agent is running in this worktree.
            </span>
          )}
        </>
      }
    >
      <AppButton variant="quiet" onClick={onClear}>
        Clear
      </AppButton>
      <AppButton
        variant="ink"
        disabled={recipients.length === 0}
        processingChildren="Posting"
        errorChildren={(err) => (err instanceof Error ? err.message : 'Failed')}
        onClick={onPost}
      >
        {count === 1 ? 'Post the comment' : 'Post the comments'}
      </AppButton>
    </Dock>
  );
}
