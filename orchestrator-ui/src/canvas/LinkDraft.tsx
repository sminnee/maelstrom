import { useDraft, type DraftStore } from './useLinkDrag';
import styles from './LinkCuts.module.css';

/** The line of a running **Link drag**, from its handle to the pointer, in Ink. */
export function LinkDraft({ store }: { store: DraftStore }) {
  const draft = useDraft(store);
  if (!draft) return null;
  const { from, to } = draft;
  return (
    <svg className={styles.svg} width={1} height={1} aria-hidden="true" data-testid="link-draft">
      <path className={styles.draft} d={`M${from.x} ${from.y}L${to.x} ${to.y}`} />
    </svg>
  );
}
