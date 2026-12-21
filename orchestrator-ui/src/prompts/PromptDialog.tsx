import { useEffect, useRef } from 'react';
import { useWorld } from '../api/useWorld';
import { usePromptDialog } from '../nav/useOverlays';
import { promptItems } from '../selectors/prompts';
import { Dialog, DialogHeader } from '../ui/Dialog';
import { PromptCard } from './PromptCard';
import styles from './PromptDialog.module.css';

/**
 * The prompt dialog: one **Server prompt**, over any view. A prompt with no owner agent has no
 * node to draw it, so its link, its toast and its push open it here. A prompt that clears while
 * the dialog shows it closes the dialog: the answer was given. A link to a prompt that was
 * already cleared says so.
 */
export function PromptDialog({ promptId }: { promptId: string }) {
  const { world, status } = useWorld();
  const { close } = usePromptDialog();
  const item = world.attention[promptId];
  const [open] = item ? promptItems([item]) : [];
  const shown = useRef(false);
  useEffect(() => {
    if (open) shown.current = true;
    else if (shown.current) {
      shown.current = false;
      close();
    }
  }, [open, close]);
  const title = open?.prompt.kind === 'secret_unlock' ? 'Secret store' : 'Prompt';
  return (
    <Dialog label={title} onClose={close} testId="prompt-dialog">
      <DialogHeader title={title} onClose={close} />
      {open ? (
        <PromptCard item={open} />
      ) : (
        <p className={styles.closed}>
          {status === 'ready' ? 'This prompt is closed.' : 'Loading…'}
        </p>
      )}
    </Dialog>
  );
}
