import { Icon, type IconName } from './Icon';
import styles from './SegmentedControl.module.css';

export interface Segment<T extends string> {
  id: T;
  /** The text, or with `icon` the name for the accessibility tree and the title. */
  label: string;
  /** Drawn in place of the text. */
  icon?: IconName;
  disabled?: boolean;
}

/**
 * A group of toggle buttons, one pressed: a choice of one among a few. `small` is 24 px high
 * with 12 px text, for a tool row such as the file tree's.
 */
export function SegmentedControl<T extends string>({
  label,
  items,
  pressed,
  onPress,
  size,
}: {
  label: string;
  items: Segment<T>[];
  pressed: T | undefined;
  onPress: (id: T) => void;
  size?: 'small';
}) {
  return (
    <div className={styles.group} role="group" aria-label={label} data-size={size}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`${styles.segment} nowrap`}
          aria-pressed={pressed === item.id}
          aria-label={item.icon ? item.label : undefined}
          title={item.label}
          data-icon={item.icon ? '' : undefined}
          disabled={item.disabled}
          onClick={() => onPress(item.id)}
        >
          {item.icon ? <Icon name={item.icon} /> : <span className="truncate">{item.label}</span>}
        </button>
      ))}
    </div>
  );
}
