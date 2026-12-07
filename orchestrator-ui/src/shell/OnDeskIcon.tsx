import { Icon } from '../ui/Icon';
import styles from './DeskIcon.module.css';

/** A desk with an arrow coming down at it: "puts on the desk". Decorative; the button names itself. */
export function OnDeskIcon({ className }: { className?: string }) {
  return (
    <Icon name="onDesk" size="1em" className={[styles.on, className].filter(Boolean).join(' ')} />
  );
}
