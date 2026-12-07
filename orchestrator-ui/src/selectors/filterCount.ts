import type { View } from '../store/uiSlice';
import type { Filters } from './filters';
import { searching } from './filters';
import type { ListFilters } from './taskList';
import { OPEN_STATUSES } from './taskList';

/**
 * How many of `view`'s filters are off their default: the narrow Filters
 * button's count. Which view has which control mirrors `shell/FilterBar.tsx`;
 * a control added there is counted here too.
 */
export function activeFilterCount(shown: View, filters: Filters, listFilters: ListFilters): number {
  // Needs you holds the Desk filters.
  const view = shown === 'needs' ? 'desk' : shown;
  const work = view === 'desk' || view === 'list';
  return [
    filters.project !== null,
    work && filters.branch !== null,
    view === 'desk' && (filters.agentStatus ?? 'all') !== 'all',
    work && searching(filters),
    work && !!filters.comm,
    view === 'list' && !sameStatuses(listFilters.statuses, OPEN_STATUSES),
  ].filter(Boolean).length;
}

const sameStatuses = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((s) => b.includes(s));
