import markUrl from '../../brand/mark.svg?url&no-inline';
import styles from './Mark.module.css';

/** The cut of the mark for a size, as `brand/mark.svg` names them. */
const cut = (size: number) => (size < 20 ? 'mark-16' : size < 48 ? 'mark-32' : 'mark');

/**
 * The brand mark, in `currentColor` with the arc in Seal. It reads the one
 * drawing in `brand/mark.svg`: no second copy. Decorative; with `lockup`, the
 * name "maelstrom" follows it.
 */
export function Mark({ size, lockup = false }: { size: number; lockup?: boolean }) {
  const mark = (
    <svg className={styles.mark} width={size} height={size} aria-hidden="true" data-cut={cut(size)}>
      <use href={`${markUrl}#${cut(size)}`} />
    </svg>
  );
  if (!lockup) return mark;
  return (
    <span className={styles.lockup}>
      {mark}
      maelstrom
    </span>
  );
}
