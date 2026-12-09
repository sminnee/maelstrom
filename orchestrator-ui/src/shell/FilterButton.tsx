import { useLoc } from '../nav/useNav';
import { activeFilterCount } from '../selectors/filterCount';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { IconButton } from '../ui/IconButton';
import styles from './FilterButton.module.css';

/** Filter in the tools row of Tasks on a phone: it opens the Filters side sheet, and counts the filters in force. */
export function FilterButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const { view, filters, listFilters } = useLoc();
  const count = activeFilterCount(view, filters, listFilters);
  return (
    <AppButton
      variant="quiet"
      inline
      icon={actionIcon('filter')}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={onOpen}
    >
      {count ? `Filter · ${count}` : 'Filter'}
    </AppButton>
  );
}

/**
 * Filter in the top bar of the desk on a phone: an icon that opens the Filters side sheet. Its
 * name counts the filters in force, and a badge shows the count.
 */
export function FilterIconButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const { view, filters, listFilters } = useLoc();
  const count = activeFilterCount(view, filters, listFilters);
  return (
    <span className={styles.badged}>
      <IconButton
        label={count ? `Filter · ${count}` : 'Filter'}
        icon="filter"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onOpen}
      />
      {count > 0 && (
        <span className={styles.badge} aria-hidden="true">
          {count}
        </span>
      )}
    </span>
  );
}
