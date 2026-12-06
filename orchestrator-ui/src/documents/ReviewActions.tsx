import { useId, useState } from 'react';
import type { Document, DocumentKind } from '../protocol/documents';
import { describeError } from '../api/http';
import { describeDocumentStatus } from '../selectors/status';
import { useAppStore } from '../store/store';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { Dock } from '../ui/Dock';
import { LaterRow } from '../decisions/LaterRow';
import { Icon } from '../ui/Icon';
import { TextArea } from '../ui/TextArea';
import styles from './ReviewActions.module.css';

/** The eyebrow of a review: what waits for the user. */
const REVIEW_WORDS: Record<DocumentKind, string> = {
  plan: 'Plan review',
  tasks: 'Task review',
  pr: 'PR review',
  review: 'Review',
  verification: 'Verification',
  other: 'Review',
};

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

/** The note in the field: the version, its status and the open comments. */
function reviewNote(doc: Document, unresolved: number) {
  const parts = [`Version ${doc.version}`, describeDocumentStatus(doc.status)];
  if (unresolved) parts.push(`${unresolved} open comment${unresolved === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

/**
 * The review dock of a document: one row of a field that grows, Answer later, and one
 * primary button. With no text and no open comment the button approves; else it asks for
 * changes with the text. Answer later folds the dock to one row with Review, keyed by
 * `laterKey`, so a new version shows the dock again.
 */
export function ReviewActions({
  doc,
  members = 1,
  unresolved,
  laterKey,
  onApprove,
  onRequestChanges,
  onDismiss,
}: {
  doc: Document;
  /** How many current members `doc`'s review group has, `doc` among them. */
  members?: number;
  unresolved: number;
  /** The review's key in `UiState.later`: its group and version. */
  laterKey: string;
  onApprove: () => void | Promise<unknown>;
  onRequestChanges: (summary: string) => void | Promise<unknown>;
  /** Ends the review with no verdict. Offered only after a verdict fails. */
  onDismiss: () => void | Promise<unknown>;
}) {
  const [summary, setSummary] = useState('');
  // Set once a verdict fails: see **Dismiss a review** in CONTEXT.md.
  const [failed, setFailed] = useState(false);
  const putAside = useAppStore((s) => s.ui.later.includes(laterKey));
  const answerLater = useAppStore((s) => s.answerLater);
  const review = useAppStore((s) => s.review);
  const noteId = useId();
  // A draft blocks nothing, so it gets no review bar.
  if (doc.status === 'draft') return null;
  if (doc.status !== 'awaiting-review') {
    return (
      <Dock
        note={members > 1 ? `All ${members} are ${doc.status}.` : `This version is ${doc.status}.`}
      />
    );
  }
  const words = REVIEW_WORDS[doc.kind];
  if (putAside) {
    return <LaterRow variant="dock" kind={words} onReview={() => review(laterKey)} />;
  }
  // Approve would drop the summary and unresolved comments, so the one
  // button becomes the negative act.
  const declining = summary.trim() !== '' || unresolved > 0;
  return (
    <div className={styles.dock}>
      <label className={styles.field}>
        <span className={styles.note} id={noteId}>
          <span className="eyebrow" data-needs>
            {words}
          </span>{' '}
          {reviewNote(doc, unresolved)}
        </span>
        <TextArea
          grow
          rows={1}
          aria-label="Feedback"
          aria-describedby={noteId}
          placeholder="A change or a question. Leave this empty to approve."
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>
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
      <AppButton variant="quiet" icon={<Icon name="close" />} onClick={() => answerLater(laterKey)}>
        Answer later
      </AppButton>
      {declining ? (
        <AppButton
          key="decline"
          variant="primary"
          errorChildren={describeError}
          onError={() => setFailed(true)}
          onClick={() => onRequestChanges(summary.trim())}
        >
          {members > 1 ? `Ask for changes on all ${members}` : 'Ask for changes'}
        </AppButton>
      ) : (
        <AppButton
          key="approve"
          variant="primary"
          errorChildren={describeError}
          onError={() => setFailed(true)}
          onClick={() => onApprove()}
        >
          {approveLabel(doc, members)}
        </AppButton>
      )}
    </div>
  );
}
