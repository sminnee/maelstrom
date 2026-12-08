import { useEffect, useMemo, useRef, useState } from 'react';
import { ProjectRef } from '../ui/meta/ProjectRef';
import { waitWords } from '../selectors/status';
import type { TaskRow } from '../api/types';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { laneColour, projectOrder } from '../selectors/laneColour';
import { CommRefs } from '../canvas/NodeText';
import type { Attention } from '../protocol/attention';
import type { Agent, WorktreeGate } from '../protocol/entities';
import type { TaskId as TaskIdValue } from '../protocol/ids';
import { driftLabel, openAttention, progressOf } from '../protocol/progress';
import { gateOf } from '../selectors/gate';
import { sessionTab } from '../selectors/tabs';
import { listTasks, OPEN_STATUSES, type ListRow } from '../selectors/taskList';
import { worktreeHost } from '../selectors/worktrees';
import { PanelLink } from '../shell/PanelLink';
import { Link } from 'react-router';
import { toHref, withLoc } from '../nav/location';
import { useGo, useLinkState, useLoc } from '../nav/useNav';
import { useEditor } from '../nav/useOverlays';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { IconButton } from '../ui/IconButton';
import { KnobSwitch } from '../ui/KnobSwitch';
import { NodeIcon } from '../ui/NodeIcon';
import { BranchRef } from '../ui/meta/BranchRef';
import { CleanUpFlag } from '../ui/meta/CleanUpFlag';
import { PrRef } from '../ui/meta/PrRef';
import { StatusState } from '../ui/meta/StatusState';
import { TaskId } from '../ui/meta/TaskId';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { FilterTools } from '../shell/FilterTools';
import { FilterButton } from '../shell/FilterButton';
import { SearchField } from '../shell/SearchField';
import { useLayoutMode } from '../layout/useLayoutMode';
import { BulkActions } from './BulkActions';
import { DeskToggle } from './DeskToggle';
import { nodeLook, offDeskLook } from '../canvas/nodeLook';
import styles from './TaskList.module.css';

const COLUMNS = 7;

type Show = 'open' | 'all';
const SHOW_OPTIONS = [
  { id: 'open', label: 'Open' },
  { id: 'all', label: 'All' },
] as const;

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

/** Which switch option a status set is: Open, All (no status picked), or neither. */
function showOf(statuses: readonly string[]): Show | null {
  if (statuses.length === 0) return 'all';
  return sameSet(statuses, OPEN_STATUSES) ? 'open' : null;
}

/** Every task in the world, each with its node, its status and state, and its desk toggle. */
export function TaskList({
  tools,
}: {
  /** A phone's tools row: its Filter and search open the Filters side sheet. */
  tools?: { filtersOpen: boolean; onFilters: () => void; onSearch: () => void };
} = {}) {
  const { world, status, errors, retry } = useWorld();
  const { filters, listFilters, edit } = useLoc();
  const go = useGo();
  const { open: editTask } = useEditor();
  const attention = useMemo(() => Object.values(world.attention), [world.attention]);
  // Re-derived only when the world or the filters move, not on every frame
  // the server publishes.
  const rows = useMemo(() => listTasks(world, filters, listFilters), [world, filters, listFilters]);
  const lanes = useMemo(() => projectOrder(world), [world]);
  // The ticked rows, only ever listed ones: a task the filter hides is
  // unticked, so the bar never acts on a row the user cannot see.
  const [ticked, setTicked] = useState<ReadonlySet<TaskIdValue>>(new Set());
  // Why the last bulk run failed. It describes that run's rows, so any tick clears it.
  const [failure, setFailure] = useState<string | null>(null);
  // Pruned while rendering, not in an effect, so no frame draws a hidden tick.
  const [prunedFor, setPrunedFor] = useState(rows);
  if (prunedFor !== rows) {
    setPrunedFor(rows);
    const listed = new Set(rows.map((r) => r.task.id));
    if (![...ticked].every((id) => listed.has(id))) {
      setTicked(new Set([...ticked].filter((id) => listed.has(id))));
    }
  }
  const selected = rows.filter((r) => ticked.has(r.task.id));
  const allTicked = rows.length > 0 && selected.length === rows.length;
  const tickAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (tickAll.current) tickAll.current.indeterminate = selected.length > 0 && !allTicked;
  }, [selected.length, allTicked]);
  const retick = (change: (prev: ReadonlySet<TaskIdValue>) => ReadonlySet<TaskIdValue>) => {
    setFailure(null);
    setTicked(change);
  };
  // The narrow layout has a tools row, and keeps its filters in the Filters side sheet.
  const narrow = useLayoutMode() === 'narrow';
  const toggle = (taskId: TaskIdValue) =>
    retick((prev) => {
      const next = new Set(prev);
      if (!next.delete(taskId)) next.add(taskId);
      return next;
    });
  const show = showOf(listFilters.statuses);

  const showSwitch = (
    <KnobSwitch
      label="Show"
      options={SHOW_OPTIONS}
      value={show}
      onChange={(next) =>
        go({ listFilters: { statuses: next === 'all' ? [] : [...OPEN_STATUSES] } })
      }
    />
  );
  const countWords = (
    <span className={styles.count}>
      {rows.length} {show === 'open' ? 'open ' : ''}
      {rows.length === 1 ? 'task' : 'tasks'}
    </span>
  );

  return (
    <div className={styles.view} data-testid="task-list">
      {narrow && tools && (
        <div className={styles.tools} data-testid="task-tools">
          {showSwitch}
          <FilterButton open={tools.filtersOpen} onOpen={tools.onFilters} />
          {countWords}
          <IconButton
            label="Search"
            icon="search"
            aria-haspopup="dialog"
            onClick={tools.onSearch}
          />
        </div>
      )}
      {!narrow && (
        <div className={styles.head}>
          <SearchField label="Search the tasks" className={styles.search} labelVisible={false} />
          {showSwitch}
          <FilterTools view="list" search={false} />
          {countWords}
        </div>
      )}
      {selected.length > 0 && (
        <BulkActions
          rows={selected}
          failure={failure}
          // Unticks only the rows that went through, so a row ticked during
          // the run stays ticked.
          onDone={(done, why) => {
            setTicked((prev) => new Set([...prev].filter((id) => !done.includes(id))));
            setFailure(why);
          }}
          onClear={() => retick(() => new Set())}
        />
      )}
      <table className={styles.table} data-ticking={selected.length > 0 || undefined}>
        <thead className={styles.columns}>
          <tr>
            <th className={styles.node}>
              <input
                ref={tickAll}
                type="checkbox"
                aria-label="Select all"
                checked={allTicked}
                onChange={() => retick(() => new Set(allTicked ? [] : rows.map((r) => r.task.id)))}
              />
            </th>
            <th>Id</th>
            <th>Title</th>
            <th>Project</th>
            <th>Worktree or branch</th>
            <th>Status</th>
            <th>Desk</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row
              key={row.task.id}
              row={row}
              open={edit === row.task.id}
              ticked={ticked.has(row.task.id)}
              onTick={() => toggle(row.task.id)}
              onOpen={() => editTask(row.task.id)}
              lane={Math.max(0, lanes.indexOf(row.task.project))}
              stateCell={stateCell(row.task, row.agent, attention, gateOf(world, row.agent))}
            />
          ))}
          {status === 'loading' && (
            <tr>
              <td colSpan={COLUMNS} className={styles.empty}>
                Loading…
              </td>
            </tr>
          )}
          {status === 'error' && (
            <tr>
              <td colSpan={COLUMNS} className={styles.empty} role="alert">
                Could not load the tasks: {errors[0]?.message ?? 'unknown error'}{' '}
                <AppButton icon={actionIcon('retry')} onClick={retry}>
                  Retry
                </AppButton>
              </td>
            </tr>
          )}
          {status === 'ready' && rows.length === 0 && (
            <tr>
              <td colSpan={COLUMNS} className={styles.empty}>
                No task matches these filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** One task: its node (the checkbox on hover), id, title, project, where, status and desk. */
function Row({
  row,
  open,
  ticked,
  onTick,
  onOpen,
  lane,
  stateCell,
}: {
  row: ListRow;
  open: boolean;
  ticked: boolean;
  onTick: () => void;
  onOpen: () => void;
  lane: number;
  stateCell: React.ReactNode;
}) {
  const { task, onDesk, node, worktree, pr } = row;
  const look = node ? nodeLook(node) : offDeskLook(task);
  const loc = useLoc();
  const linkState = useLinkState();
  const { idPrefix } = useOwnHost();
  const live = look.prominence === 'card';
  const tick = laneColour(lane);
  return (
    <tr
      data-task-id={task.id}
      data-on-desk={onDesk}
      data-open={open || undefined}
      aria-selected={open || undefined}
      // A click on a control in the row is that control's, not the
      // row's. Asked of the target rather than stopped per cell, so a
      // control added later needs no guard of its own.
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button, select, input, a')) onOpen();
      }}
    >
      <td className={styles.node}>
        <span className={styles.icon}>
          <NodeIcon
            state={look.mark}
            built={look.built}
            waits={look.waits}
            size={live ? 16 : 12}
            decorative
          />
        </span>
        <input
          type="checkbox"
          className={styles.check}
          aria-label={`Select ${task.id}`}
          checked={ticked}
          onChange={onTick}
        />
      </td>
      <td>
        {/* On the desk, the id opens the task's card. */}
        {onDesk ? (
          <Link
            to={toHref(withLoc(loc, { card: { kind: 'task', id: task.id } }))}
            state={linkState}
            className={styles.idLink}
          >
            <TaskId id={task.notebookId} />
          </Link>
        ) : (
          <TaskId id={task.notebookId} />
        )}
      </td>
      <td className={styles.titleCell}>
        <div className={styles.line}>
          {/* A real button: a row reaches no keyboard. */}
          <button type="button" className={`${styles.title} truncate`} onClick={onOpen}>
            {task.title}
          </button>
          {look.cleanUp && <CleanUpFlag kind={look.cleanUp} />}
          <CommRefs ids={task.comms} interactive />
        </div>
      </td>
      <td>
        <ProjectRef name={task.project} lane={tick} />
      </td>
      <td className={styles.where}>
        <span className={styles.line}>
          {worktree ? (
            <WorktreeChip name={worktree.nato} host={worktreeHost(worktree, idPrefix)} />
          ) : (
            task.branch && <BranchRef branch={task.branch} />
          )}
          {pr && <PrRef pr={pr} />}
        </span>
      </td>
      <td className={styles.status}>{stateCell}</td>
      <td>
        <DeskToggle taskId={task.id} onDesk={onDesk} hideLabel />
      </td>
    </tr>
  );
}

/**
 * The status tag, then the state in words, plus the caret when the status and
 * the agent disagree. The words are dropped where they only restate the status.
 */
function stateCell(
  task: TaskRow,
  agent: Agent | undefined,
  attention: readonly Attention[],
  gate: WorktreeGate | null,
) {
  const progress = progressOf(task, agent, attention, gate);
  const needsYou = progress.state === 'needs-attention';
  // The tag says "Needs you" already, so the words name the wait.
  const wait = needsYou ? openAttention(task, agent, attention) : undefined;
  const words = wait ? waitWords(wait.kind) : progress.echoesStatus ? '' : progress.words;
  return (
    <StatusState
      status={task.status}
      needsYou={needsYou}
      // The list's one way into the panel: the state is the agent's, so it
      // opens the agent's session.
      words={agent && words ? <PanelLink tab={sessionTab(agent.id)}>{words}</PanelLink> : words}
      after={
        progress.drift && (
          <span
            className={styles.drift}
            role="img"
            aria-label={driftLabel(progress)}
            data-drift={progress.drift}
          >
            ▲
          </span>
        )
      }
    />
  );
}
