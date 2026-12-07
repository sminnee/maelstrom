import { Icon } from '../ui/Icon';
import styles from './DeskIcon.module.css';

/** A desk with an arrow going up from it: "takes off the desk". Decorative; the button names itself. */
export function OffDeskIcon({ className }: { className?: string }) {
  return (
    <Icon name="offDesk" size="1em" className={[styles.off, className].filter(Boolean).join(' ')} />
  );
}
