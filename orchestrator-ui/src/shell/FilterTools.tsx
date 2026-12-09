import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { statusWords } from '../selectors/status';
import { useComms } from '../api/comms';
import { useWorldStatus } from '../api/useWorld';
import { useWorldSelect } from '../api/worldStore';
import { useGo, useLoc } from '../nav/useNav';
import { TASK_STATUSES } from '../protocol/entities';
import { commLabel } from '../selectors/comms';
import { filterOptions } from '../selectors/filterOptions';
import { AGENT_STATUS_LABELS, type AgentStatusFilter, type Filters } from '../selectors/filters';
import { OPEN_STATUSES, clearedFilters, filtersSet, statusPicked } from '../selectors/taskList';
import type { View } from '../store/uiSlice';
import { AppButton } from '../ui/AppButton';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { MultiSelect } from '../ui/MultiSelect';
import { useAnchorName } from '../ui/useAnchorName';
import { CommField } from './FilterBar';
import { SearchField } from './SearchField';
import menuStyles from '../ui/popoverMenu.module.css';
import barStyles from './FilterBar.module.css';
import styles from './FilterTools.module.css';

const TASK_STATUS_OPTIONS = TASK_STATUSES.map((status) => ({
  value: status,
  label: statusWords(status),
}));

/** One chosen filter: its field, its value in words, and how it comes off. */
interface Chip {
  field: string;
  value: string;
  remove: () => void;
}

const NO_OPTIONS: ReturnType<typeof filterOptions> = { projects: [], branches: [] };

/**
 * A popout that opens below its button: a `popover="auto"`, so a click
 * outside or Escape closes it. It is not a menu: it holds fields.
 */
function usePopout() {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openRef = useRef(false);
  const openAtPress = useRef<boolean | null>(null);
  useEffect(() => {
    if (!el) return;
    const onToggle = (e: Event) => {
      const isOpen = (e as Event & { newState: string }).newState === 'open';
      openRef.current = isOpen;
      setOpen(isOpen);
    };
    // `beforetoggle` fires inside the click that opens the popout, so its fields
    // render in the same frame as the popout.
    el.addEventListener('beforetoggle', onToggle);
    return () => el.removeEventListener('beforetoggle', onToggle);
  }, [el]);
  return {
    open,
    popoutProps: {
      ref: setEl,
      onKeyDown: (e: KeyboardEvent) => {
        // The Escape is the popout's: an open card must not hear it too.
        if (e.key !== 'Escape' || !openRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        el?.hidePopover();
        trigger.current?.focus();
      },
    },
    triggerProps: {
      ref: trigger,
      'aria-expanded': open,
      // A click outside an open popover closes it before `click` fires, so the
      // button reads the state as the press began.
      onPointerDown: () => {
        openAtPress.current = openRef.current;
      },
      onClick: () => {
        const wasOpen = openAtPress.current ?? openRef.current;
        openAtPress.current = null;
        if (wasOpen) el?.hidePopover();
        else el?.showPopover();
      },
    },
  };
}

/**
 * The filter tools of the desk and of Tasks: the Filter button with its
 * popout, a chip for each chosen filter, and the search. `view` is the view
 * they filter: the desk offers Agent state, Tasks offers Status. The URL
 * holds each filter. Tasks draws its own search field, so it passes `search` false.
 *
 * Tasks' Open or All switch sets the status; the Status chip shows only a pick
 * that is neither.
 */
export function FilterTools({
  view,
  search = true,
}: {
  view: Extract<View, 'desk' | 'list'>;
  search?: boolean;
}) {
  const { status } = useWorldStatus();
  const { filters, listFilters } = useLoc();
  const go = useGo();
  const comms = useComms().data?.comms ?? [];
  const setFilters = (patch: Partial<Filters>) => go({ filters: patch });
  const { project, branch } = filters;
  const popout = usePopout();
  // The desk options run the graph over every task, so build them only on a change of the
  // world or the filters, and only while the popout shows them or a branch chip names one.
  const needed = popout.open || branch !== null;
  const options = useWorldSelect(
    useCallback(
      (world) => (needed ? filterOptions(world, { project, branch }, [view]) : NO_OPTIONS),
      [needed, project, branch, view],
    ),
  );
  // Not while the world loads: a branch from a copied link names work that has not arrived.
  const stale =
    status === 'ready' &&
    filters.branch !== null &&
    !options.branches.some((b) => b.key === filters.branch);
  useEffect(() => {
    // A branch that left the world would filter to nothing while no chip says
    // why. A replace: the branch was never the user's pick to go back to.
    if (stale) go({ filters: { branch: null } }, { replace: true });
  }, [stale, go]);

  const { anchorStyle } = useAnchorName();

  const agentStatus = filters.agentStatus ?? 'all';
  const chips: Chip[] = [
    filters.project !== null && {
      field: 'Project',
      value: filters.project,
      remove: () => setFilters({ project: null }),
    },
    filters.branch !== null && {
      field: 'Branch',
      value: options.branches.find((b) => b.key === filters.branch)?.label ?? filters.branch,
      remove: () => setFilters({ branch: null }),
    },
    view === 'desk' &&
      agentStatus !== 'all' && {
        field: 'Agent state',
        value: AGENT_STATUS_LABELS[agentStatus],
        remove: () => setFilters({ agentStatus: 'all' }),
      },
    filters.comm !== null && {
      field: 'Comm',
      value: (() => {
        const comm = comms.find((c) => c.id === filters.comm);
        return comm ? commLabel(comm) : filters.comm;
      })(),
      remove: () => setFilters({ comm: null }),
    },
    view === 'list' &&
      statusPicked(listFilters) && {
        field: 'Status',
        value: listFilters.statuses.join(', '),
        remove: () => go({ listFilters: { statuses: [...OPEN_STATUSES] } }),
      },
  ].filter((chip): chip is Chip => !!chip);
  const clearable = filtersSet(filters, listFilters, view);
  const clear = () => go(clearedFilters(view));

  return (
    <div className={styles.tools}>
      <AppButton
        variant="quiet"
        icon={<Icon name="filter" />}
        aria-haspopup="dialog"
        style={anchorStyle}
        className={styles.trigger}
        {...popout.triggerProps}
      >
        Filter
      </AppButton>
      <div
        {...popout.popoutProps}
        popover="auto"
        role="dialog"
        aria-label="Filter"
        className={`${menuStyles.menu} ${styles.popout}`}
        style={anchorStyle}
      >
        <div className={menuStyles.group}>Add a filter</div>
        <div className={barStyles.stack}>
          <label className={barStyles.field}>
            <span>Project</span>
            <select
              value={filters.project ?? ''}
              onChange={(e) => setFilters({ project: e.target.value || null, branch: null })}
            >
              <option value="">all</option>
              {options.projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className={barStyles.field}>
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
          {view === 'desk' && (
            <label className={barStyles.field}>
              <span>Agent state</span>
              <select
                value={agentStatus}
                onChange={(e) => setFilters({ agentStatus: e.target.value as AgentStatusFilter })}
              >
                {Object.entries(AGENT_STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {view === 'list' && (
            <MultiSelect
              className={barStyles.field}
              label="Status"
              options={TASK_STATUS_OPTIONS}
              value={listFilters.statuses}
              onChange={(statuses) => go({ listFilters: { statuses } })}
              // The list reads an empty pick as no filter.
              emptyLabel="all"
            />
          )}
          <CommField value={filters.comm} onChange={(comm) => setFilters({ comm })} />
        </div>
      </div>
      {chips.map((chip) => (
        <span key={chip.field} className={styles.chip} data-testid="filter-chip">
          <span className="truncate">
            {chip.field}: {chip.value}
          </span>
          <button
            type="button"
            className={styles.remove}
            aria-label={`Remove the ${chip.field} filter`}
            title={`Remove the ${chip.field} filter`}
            onClick={chip.remove}
          >
            <Icon name="close" size={13} />
          </button>
        </span>
      ))}
      {clearable && (
        <AppButton variant="quiet" className={styles.clear} onClick={clear}>
          Clear filters
        </AppButton>
      )}
      {search && <Search />}
    </div>
  );
}

/** The search button. It opens the search field. A field with text stays open. */
function Search() {
  const committed = useLoc().filters.text;
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState(committed);
  const shown = opened || draft !== '' || committed !== '';
  if (!shown) {
    return <IconButton label="Open the search" icon="search" onClick={() => setOpened(true)} />;
  }
  return (
    <SearchField
      className={styles.search}
      labelVisible={false}
      autoFocus={opened}
      onDraft={setDraft}
      onBlur={() => setOpened(false)}
    />
  );
}
