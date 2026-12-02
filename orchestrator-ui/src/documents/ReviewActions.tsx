import { useState } from 'react';
import type { Document } from '../protocol/documents';
import { describeError } from '../api/http';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { TextArea } from '../ui/TextArea';
import styles from './ReviewActions.module.css';

/**
 * What Approve does, said plainly. Approving a task set writes the drafts into
 * the notebook, so the button names that rather than reading as mere agreement.
 * For a review group, the label counts its members.
 */
function approveLabel(doc: Document, members: number) {
  if (doc.kind === 'tasks' && doc.source.type === 'draft_file') {
    return members > 1 ? `Approve and create ${members} tasks` : 'Approve and create tasks';
  }
  return members > 1 ? `Approve all ${members}` : 'Approve';
}

export function ReviewActions({
  doc,
  members = 1,
  unresolved,
  onApprove,
  onRequestChanges,
  onDismiss,
}: {
  doc: Document;
  /** How many current members `doc`'s review group has, `doc` among them. */
  members?: number;
  unresolved: number;
  onApprove: () => void | Promise<unknown>;
  onRequestChanges: (summary: string) => void | Promise<unknown>;
  /** Ends the review with no verdict. Offered only after a verdict fails. */
  onDismiss: () => void | Promise<unknown>;
}) {
  const [summary, setSummary] = useState('');
  // Set once a verdict fails: see **Dismiss a review** in CONTEXT.md.
  const [failed, setFailed] = useState(false);
  // A draft blocks nothing, so it gets no review bar.
  if (doc.status === 'draft') return null;
  if (doc.status !== 'awaiting-review') {
    return (
      <div className={styles.bar}>
        {members > 1 ? `All ${members} are ${doc.status}.` : `This version is ${doc.status}.`}
      </div>
    );
  }
  // Approve would drop the summary and unresolved comments, so the one
  // button becomes the negative act.
  const declining = summary.trim() !== '' || unresolved > 0;
  return (
    <div className={styles.bar}>
      <TextArea
        grow
        rows={1}
        aria-label="Summary of requested changes"
        placeholder={
          unresolved ? `${unresolved} comment(s) go back with this` : 'Summary of requested changes'
        }
        value={summary}
        onChange={(e) => setSummary(e.target.value)}
      />
      <div className={styles.buttons}>
        {declining ? (
          <AppButton
            key="decline"
            icon={actionIcon('decline')}
            variant="danger"
            errorChildren={describeError}
            onError={() => setFailed(true)}
            onClick={() => onRequestChanges(summary.trim())}
          >
            {members > 1 ? `Decline all ${members}` : 'Decline'}
          </AppButton>
        ) : (
          <AppButton
            key="approve"
            icon={actionIcon('approve')}
            variant="primary"
            errorChildren={describeError}
            onError={() => setFailed(true)}
            onClick={() => onApprove()}
          >
            {approveLabel(doc, members)}
          </AppButton>
        )}
        {failed && (
          <AppButton
            key="dismiss"
            icon={actionIcon('dismiss')}
            variant="quiet"
            errorChildren={describeError}
            title="End this review with no verdict. The agent is not told."
            onClick={() => onDismiss()}
          >
            Dismiss
          </AppButton>
        )}
      </div>
    </div>
  );
}
