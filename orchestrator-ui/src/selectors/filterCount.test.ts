import { describe, expect, it } from 'vitest';
import type { View } from '../store/uiSlice';
import { activeFilterCount } from './filterCount';
import { noFilters, type Filters } from './filters';
import { noListFilters, type ListFilters } from './taskList';

const count = (view: View, filters: Partial<Filters> = {}, list: Partial<ListFilters> = {}) =>
  activeFilterCount(view, { ...noFilters(), ...filters }, { ...noListFilters(), ...list });

describe('activeFilterCount', () => {
  it('counts nothing at the defaults', () => {
    for (const view of ['desk', 'list', 'comms'] as const) expect(count(view)).toBe(0);
  });

  // One row per control: the views that draw it count it, the others do not.
  it.each<[string, Partial<Filters>, Partial<ListFilters>, View[]]>([
    // Needs you holds the Desk filters.
    ['project', { projects: ['northwind'] }, {}, ['desk', 'needs', 'list', 'comms']],
    ['branch', { branch: 'northwind/feat/db' }, {}, ['desk', 'needs', 'list']],
    ['agent status', { agentStatus: 'planned' }, {}, ['desk', 'needs']],
    ['search', { text: 'order' }, {}, ['desk', 'needs', 'list']],
    ['status', {}, { statuses: ['merged'] }, ['list']],
  ])('counts %s only where it is drawn', (_, filters, list, counted) => {
    for (const view of ['desk', 'needs', 'list', 'comms'] as const)
      expect(count(view, filters, list)).toBe(counted.includes(view) ? 1 : 0);
  });

  it('counts no search for text that is only spaces', () => {
    expect(count('desk', { text: '   ' })).toBe(0);
  });

  it('counts the Open statuses in any order as the default', () => {
    expect(count('list', {}, { statuses: ['built', 'todo', 'in-progress'] })).toBe(0);
  });
});
