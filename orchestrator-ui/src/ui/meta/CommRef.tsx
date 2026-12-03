import { Icon } from '../Icon';
import styles from './meta.module.css';

/** A comm, shown as its Comm codename beside the comm icon, in `--comm`. */
export function CommRef({ codename }: { codename: string }) {
  return (
    <span className={styles.comm}>
      <Icon name="comm" size={13} />
      {codename}
    </span>
  );
}
