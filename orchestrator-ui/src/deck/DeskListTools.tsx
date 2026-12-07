import { activeFilterCount } from '../selectors/filterCount';
import { useLoc } from '../nav/useNav';
import { DeskModeSwitch } from '../shell/DeskModeSwitch';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { IconButton } from '../ui/IconButton';
import styles from './DeskListTools.module.css';

/** The two **Desk modes** of a phone: a phone has no room for the kanban's columns. */
const PHONE_MODES = ['list', 'graph'] as const;

/**
 * The tools row of the desk on a phone: the List or Graph switch, Filter with the count of
 * filters in force, and search. Filter and search both open the Filters side sheet; search
 * focuses its Search field.
 */
export function DeskListTools({
  filtersOpen,
  onFilters,
  onSearch,
}: {
  filtersOpen: boolean;
  onFilters: () => void;
  onSearch: () => void;
}) {
  const { view, filters, listFilters } = useLoc();
  const count = activeFilterCount(view, filters, listFilters);
  return (
    <div className={styles.tools} data-testid="desk-tools">
      <DeskModeSwitch modes={PHONE_MODES} />
      <AppButton
        variant="quiet"
        icon={actionIcon('filter')}
        aria-haspopup="dialog"
        aria-expanded={filtersOpen}
        onClick={onFilters}
      >
        {count ? `Filter · ${count}` : 'Filter'}
      </AppButton>
      <span className={styles.spacer} />
      <IconButton label="Search" icon="search" aria-haspopup="dialog" onClick={onSearch} />
    </div>
  );
}
