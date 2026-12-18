import { useDraft, type DraftStore } from './useLinkDrag';
import styles from './LinkCuts.module.css';

/** The least pull of a curve's control points, in plane px, so a short line still bends. */
const MIN_PULL = 40;

/**
 * The line of a running **Link drag**: from its handle to the pointer, or to the landing
 * handle of a node that can take the link. It is a curve that leaves its handle straight out
 * of the side, and comes straight into the landing handle from the side.
 */
export function LinkDraft({ store }: { store: DraftStore }) {
  const draft = useDraft(store);
  if (!draft) return null;
  const { from, to, side } = draft;
  const pull = (side === 'follower' ? -1 : 1) * Math.max(MIN_PULL, Math.abs(to.x - from.x) / 2);
  const d = `M${from.x} ${from.y}C${from.x + pull} ${from.y} ${to.x - pull} ${to.y} ${to.x} ${to.y}`;
  return (
    <svg className={styles.svg} width={1} height={1} aria-hidden="true" data-testid="link-draft">
      <path className={styles.draft} d={d} />
    </svg>
  );
}
