import { useLoc } from '../nav/useNav';
import { activeFilterCount } from '../selectors/filterCount';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';

/** Filter in a phone's tools row: it opens the Filters side sheet, and counts the filters in force. */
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
