import { Icon } from '../Icon';
import styles from './meta.module.css';

/**
 * The clean-up a task needs, such as "Conflict" or "CI failed": the warn icon
 * and the word, in Ink at 700. `iconOnly` hides the word, which stays the
 * accessible name and the title.
 */
export function CleanUpFlag({ kind, iconOnly = false }: { kind: string; iconOnly?: boolean }) {
  return (
    <span
      className={styles.cleanUp}
      title={kind}
      role={iconOnly ? 'img' : undefined}
      aria-label={iconOnly ? kind : undefined}
    >
      <Icon name="warn" size={13} />
      {!iconOnly && kind}
    </span>
  );
}
