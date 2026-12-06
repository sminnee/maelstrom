import { AppButton } from '../ui/AppButton';
import { Dock } from '../ui/Dock';
import { Icon } from '../ui/Icon';
import styles from './LaterRow.module.css';

/** What a put-aside row says when the agent names nothing it waits on. */
const WAITS = 'Waits for your answer.';

/**
 * A wait put aside with **Answer later**, folded to one row: the wait kind in Seal text, what
 * waits, then Review, which opens it again. `dock` is the foot of a document; `bar` is the
 * pill above the session composer.
 */
export function LaterRow({
  kind,
  words,
  variant,
  onReview,
}: {
  kind: string;
  words?: string;
  variant: 'dock' | 'bar';
  onReview: () => void;
}) {
  const text = words || WAITS;
  const review = (
    <AppButton variant="quiet" icon={<Icon name="doc" />} onClick={onReview}>
      Review
    </AppButton>
  );
  const eyebrow = (
    <span className={`${styles.kind} eyebrow`} data-needs>
      {kind}
    </span>
  );
  if (variant === 'dock') {
    return (
      <Dock
        note={
          <>
            {eyebrow} {text}
          </>
        }
      >
        {review}
      </Dock>
    );
  }
  return (
    <div className={styles.bar} data-testid="waits-row">
      {eyebrow}
      <span className={`${styles.words} truncate`} title={text}>
        {text}
      </span>
      {review}
    </div>
  );
}
