import { Icon } from './Icon';
import styles from './SearchField.module.css';

/**
 * The library's search field: a pill with the search icon first. It holds no text of its
 * own: the caller keeps `value` and hears each change. `label` names the field for the
 * accessibility tree, and is the placeholder unless `placeholder` is given.
 */
export function SearchField({
  value,
  onChange,
  label,
  placeholder = label,
  autoFocus = false,
  onBlur,
  className,
}: {
  value: string;
  onChange: (text: string) => void;
  label: string;
  placeholder?: string;
  autoFocus?: boolean;
  onBlur?: () => void;
  className?: string;
}) {
  return (
    <span className={className ? `${styles.field} ${className}` : styles.field}>
      <Icon name="search" size={14} />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        // A field opened by a press of a search button takes the focus.
        autoFocus={autoFocus}
        onBlur={onBlur}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
}
