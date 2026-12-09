import { useState } from 'react';
import { actionIcon } from '../../ui/actionIcons';
import { AppButton } from '../../ui/AppButton';
import { TextArea } from '../../ui/TextArea';
import type { Decision } from './decision';
import styles from './cards.module.css';

/**
 * The acts a decision offers: approve it, or deny it, with an optional reason in the field
 * below. A permission request and a plan review ask the same thing of the user, so they ask it
 * in the same shape. A permission the agent can remember adds approve and remember, labelled
 * with what it remembers. A plan review adds Ask, which needs a question in the field.
 *
 * On a permission, Deny always shows: an empty field denies with no reason. While the field
 * holds text, approve-and-remember hides, so the text goes with an act that sends it.
 *
 * A plan review hides Approve while the field holds text, so the text cannot be lost under an
 * approve.
 */
export function DecideRow({
  onDecide,
  remember,
  planReview = false,
}: {
  /** A deny carries the reason the agent gets as its tool result. */
  onDecide?: (decision: Decision, reason: string) => void | Promise<unknown>;
  /** The label of the remember button; no button without one. */
  remember?: string;
  /** A plan review: offer Ask beside the deny, and call the deny Change. */
  planReview?: boolean;
}) {
  const [reason, setReason] = useState('');
  const commented = reason.trim() !== '';
  const approves = !planReview || !commented;
  const denies = !planReview || commented;
  return (
    <div className={`${styles.options} ${styles.decide}`} data-role="prompt-actions">
      <div className={styles.buttons}>
        {approves && (
          <AppButton
            icon={actionIcon('approve')}
            variant="primary"
            disabled={!onDecide}
            onClick={() => onDecide?.('approve', '')}
          >
            Approve
          </AppButton>
        )}
        {denies && (
          <AppButton
            icon={actionIcon('deny')}
            variant="danger"
            disabled={!onDecide}
            onClick={() => onDecide?.('deny', reason.trim())}
          >
            {planReview ? 'Change' : 'Deny'}
          </AppButton>
        )}
        {planReview && commented && (
          <AppButton
            icon={actionIcon('ask')}
            disabled={!onDecide}
            onClick={() => onDecide?.('ask', reason.trim())}
          >
            Ask
          </AppButton>
        )}
        {remember && !commented && (
          <AppButton
            icon={actionIcon('approve')}
            disabled={!onDecide}
            onClick={() => onDecide?.('remember', '')}
          >
            {remember}
          </AppButton>
        )}
      </div>
      <TextArea
        grow
        rows={1}
        className={styles.reasonInput}
        aria-label={planReview ? 'Change or question' : 'Deny reason'}
        placeholder={planReview ? 'Change or question (optional)' : 'Reason to deny (optional)'}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </div>
  );
}
