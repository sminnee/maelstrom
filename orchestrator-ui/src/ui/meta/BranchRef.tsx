import { Icon } from '../Icon';
import styles from './meta.module.css';

/** A branch: the branch icon and the name in mono, cut with an ellipsis. The title is the whole name. */
export function BranchRef({ branch }: { branch: string }) {
  return (
    <span className={styles.branch} title={branch}>
      <Icon name="branch" size={13} />
      <span className="truncate">{branch}</span>
    </span>
  );
}
