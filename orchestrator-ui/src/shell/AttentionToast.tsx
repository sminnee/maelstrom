import { useRef, useState } from 'react';
import { usePresence } from '../ui/usePresence';
import type { AttentionToast as Toast } from './useAttentionToasts';
import styles from './AttentionToast.module.css';

/**
 * The **Attention toast**: a short note under the attention tag for a new shown item. A click
 * opens the item. It keeps its words while it leaves.
 */
export function AttentionToast({
  toast,
  onOpen,
}: {
  toast: Toast | null;
  onOpen: (toast: Toast) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const { mounted, leaving } = usePresence(toast !== null, ref);
  const [last, setLast] = useState(toast);
  if (toast && toast !== last) setLast(toast);
  const shown = toast ?? last;
  if (!mounted || !shown) return null;
  // The live region wraps the button, so a screen reader reads the note and still offers a
  // control.
  return (
    <div role="status" aria-live="polite" className={styles.region}>
      <button
        ref={ref}
        type="button"
        className={`bareButton ${styles.toast}`}
        data-testid="attention-toast"
        data-presence={leaving ? 'out' : 'in'}
        inert={leaving || undefined}
        onClick={() => onOpen(shown)}
      >
        <span className={styles.title}>{shown.title}</span>
        <span className={styles.summary}>{shown.summary}</span>
      </button>
    </div>
  );
}
