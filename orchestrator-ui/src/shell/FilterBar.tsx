import { useEffect, useMemo } from 'react';
import { statusWords } from '../selectors/status';
import type { AgentStatusFilter, Filters } from '../selectors/filters';
import { AGENT_STATUS_LABELS, projectsPicked } from '../selectors/filters';
import { clearedFilters, filtersSet } from '../selectors/taskList';
import { AppButton } from '../ui/AppButton';
import { filterOptions, filterView } from '../selectors/filterOptions';
import { useComms } from '../api/comms';
import { commLabel } from '../selectors/comms';
import { useWorld } from '../api/useWorld';
import { TASK_STATUSES } from '../protocol/entities';
import { MultiSelect } from '../ui/MultiSelect';
import { useGo, useLoc } from '../nav/useNav';
import type { View } from '../store/uiSlice';
import { SearchField } from './SearchField';
import styles from './FilterBar.module.css';

const TASK_STATUS_OPTIONS = TASK_STATUSES.map((status) => ({
  value: status,
  label: statusWords(status),
}));

const AGENT_STATUS_OPTIONS = Object.entries(AGENT_STATUS_LABELS).map(([value, label]) => ({
  value: value as AgentStatusFilter,
  label,
}));

/**
 * The narrow layout's filters: the shared filters, plus the controls of the
 * view on screen. `stack` draws them as a column, for the Filters side sheet.
 * The wide and medium layouts use `FilterTools` in place of this.
 */
export function FilterBar({ layout = 'bar' }: { layout?: 'bar' | 'stack' }) {
  const { world, status } = useWorld();
  const { filters, listFilters, view } = useLoc();
  const showing: readonly View[] = useMemo(() => [filterView(view)], [view]);
  const go = useGo();
  const setFilters = (patch: Partial<Filters>) => go({ filters: patch });
  const views = showing;
  const { projects, branch } = filters;
  // The canvas options run the graph over every task, so build them only on a change.
  const options = useMemo(
    () => filterOptions(world, { projects, branch }, views),
    [world, projects, branch, views],
  );
  // Not while the world loads: a branch from a copied link names work that has not arrived.
  const stale =
    status === 'ready' &&
    filters.branch !== null &&
    !options.branches.some((b) => b.key === filters.branch);
  useEffect(() => {
    // A branch that left the world would filter to an empty canvas while the
    // select shows "all"; drop it so the control says what the canvas does.
    // A replace: the branch was never the user's pick to go back to.
    if (stale) go({ filters: { branch: null } }, { replace: true });
  }, [stale, go]);

  // The Comms and Projects views do not filter by project, so they have no use for this control.
  const projectApplies = !views.every((v) => v === 'comms' || v === 'projects');
  const filtered = filtersSet(filters, listFilters, filterView(view));

  return (
    <div className={layout === 'stack' ? styles.stack : styles.bar}>
      {projectApplies && <ProjectField projects={options.projects} />}
      {/* Only for the Desk and Tasks, which name branches through their work. */}
      {(showing.includes('desk') || showing.includes('list')) && (
        <label className={styles.field}>
          <span>Branch</span>
          <select
            value={filters.branch ?? ''}
            onChange={(e) => setFilters({ branch: e.target.value || null })}
          >
            <option value="">all</option>
            {options.branches.map((b) => (
              <option key={b.key} value={b.key}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {showing.includes('desk') && (
        <label className={styles.field}>
          <span>Agent status</span>
          <select
            value={filters.agentStatus ?? 'all'}
            onChange={(e) => setFilters({ agentStatus: e.target.value as AgentStatusFilter })}
          >
            {AGENT_STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {showing.includes('list') && (
        <MultiSelect
          className={styles.field}
          label="Status"
          options={TASK_STATUS_OPTIONS}
          value={listFilters.statuses}
          onChange={(statuses) => go({ listFilters: { statuses } })}
          // The list reads an empty pick as no filter.
          emptyLabel="all"
        />
      )}
      {(showing.includes('desk') || showing.includes('list')) && (
        <CommField value={filters.comm} onChange={(comm) => setFilters({ comm })} />
      )}
      {(showing.includes('desk') || showing.includes('list')) && (
        <SearchField className={styles.field} />
      )}
      {filtered && (
        <AppButton variant="quiet" onClick={() => go(clearedFilters(filterView(view)))}>
          Clear filters
        </AppButton>
      )}
    </div>
  );
}

/** The Project filter: a check item for each offered project. */
export function ProjectField({ projects }: { projects: readonly string[] }) {
  const { filters } = useLoc();
  const go = useGo();
  return (
    <MultiSelect
      className={styles.field}
      label="Project"
      options={projects.map((p) => ({ value: p, label: p }))}
      value={filters.projects}
      onChange={(picked) => go({ filters: projectsPicked(filters, picked) })}
      emptyLabel="all"
    />
  );
}

/** The Comm filter: the open comms, and the one in force even when it is closed. */
export function CommField({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (comm: string | null) => void;
}) {
  const comms = useComms().data?.comms ?? [];
  const offered = comms.filter((c) => !c.closedAt || c.id === value);
  return (
    <label className={styles.field}>
      <span>Comm</span>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">all</option>
        {/* Held before the comms load, so a copied link's comm still shows as picked. */}
        {value && !offered.some((c) => c.id === value) && <option value={value}>{value}</option>}
        {offered.map((c) => (
          <option key={c.id} value={c.id}>
            {commLabel(c)} · {c.title}
          </option>
        ))}
      </select>
    </label>
  );
}
