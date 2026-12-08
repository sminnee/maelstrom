import { useMemo } from 'react';
import { useOwnHost } from '../api/host';
import { useWorld } from '../api/useWorld';
import { useRefreshWorktrees } from '../api/worktrees';
import type { Worktree } from '../protocol/entities';
import type { ProjectId } from '../protocol/ids';
import { worktreePr } from '../selectors/cardPr';
import { projectWorktrees, worktreeHost } from '../selectors/worktrees';
import { BranchRef } from '../ui/meta/BranchRef';
import { WorktreeChip } from '../ui/meta/WorktreeChip';
import { PrChip } from '../shell/PrChip';
import { useGo, useLoc } from '../nav/useNav';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { useUnitOperation } from '../console/useConsole';
import { endedBadly, unitWords } from '../selectors/operations';
import { CommandSet } from '../ui/CommandSet';
import { KnobSwitch } from '../ui/KnobSwitch';
import { StepMeter } from '../ui/StepMeter';
import { WorktreeCommands, WorktreeLinks } from './WorktreeControls';
import styles from './WorktreeTable.module.css';

const SHOW_OPTIONS = [
  { id: 'open', label: 'Open' },
  { id: 'all', label: 'All' },
] as const;

/**
 * One project's worktrees, and the operations over them. The Project dialog's Worktrees tab
 * draws it.
 *
 * The rows come from the world, so an idle open worktree is as visible as a
 * busy one, and a closed one can be listed. The canvas draws the open ones as
 * worktree boxes; this is where `mael remove` reaches a button.
 */
export function WorktreeTable({ project }: { project: ProjectId }) {
  const { world, status, errors, retry } = useWorld();
  const { worktreeFilters } = useLoc();
  const go = useGo();
  const refresh = useRefreshWorktrees();
  // Re-derived only when the world or the filters move, not on every frame
  // the server publishes.
  const rows = useMemo(
    () => projectWorktrees(world, project, worktreeFilters),
    [world, project, worktreeFilters],
  );

  const terminal =
    status === 'loading' ? (
      <p className={styles.terminal}>Loading…</p>
    ) : status === 'error' ? (
      <p className={styles.terminal} role="alert">
        Could not load the worktrees: {errors[0]?.message ?? 'unknown error'}{' '}
        <AppButton icon={actionIcon('retry')} onClick={retry}>
          Retry
        </AppButton>
      </p>
    ) : rows.length === 0 ? (
      <p className={styles.terminal}>No worktree to show.</p>
    ) : null;

  return (
    <div className={styles.view} data-testid="worktree-table">
      <div className={styles.toolbar}>
        <KnobSwitch
          label="Show"
          options={SHOW_OPTIONS}
          value={worktreeFilters.showClosed ? 'all' : 'open'}
          onChange={(show) =>
            go({ worktreeFilters: { showClosed: show === 'all' } }, { replace: true })
          }
        />
        {status === 'ready' && (
          <span className={styles.count}>
            {rows.length} {rows.length === 1 ? 'worktree' : 'worktrees'}
          </span>
        )}
        <AppButton
          className={styles.refresh}
          icon={actionIcon('refresh')}
          variant="quiet"
          processingChildren="Refreshing…"
          onClick={() => refresh.mutateAsync()}
        >
          Refresh
        </AppButton>
      </div>
      {terminal}
      {rows.length > 0 && (
        <table className={styles.table}>
          <thead className={styles.columns}>
            <tr>
              <th>Worktree</th>
              <th>Branch</th>
              <th>Dirty</th>
              <th>Local</th>
              <th>Remote</th>
              <th>PR</th>
              <th>Links</th>
              <th>Agents</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ worktree, agents }) => (
              <Row key={worktree.id} worktree={worktree} agents={agents.length} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** One worktree: what it holds, and what can be done to it. */
function Row({ worktree, agents }: { worktree: Worktree; agents: number }) {
  const op = useUnitOperation({ worktreeId: worktree.id });
  const { idPrefix } = useOwnHost();
  return (
    <tr data-worktree-id={worktree.id} data-closed={worktree.isClosed} data-operation={op?.state}>
      <td>
        <WorktreeChip name={worktree.nato} host={worktreeHost(worktree, idPrefix)} />
        {/* In the first cell, so the narrow layout's reorder of the cells holds. */}
        {op && (
          <span className={styles.operation} data-ended={endedBadly(op) || undefined}>
            <StepMeter op={op} />
            <span>{unitWords(op)}</span>
          </span>
        )}
      </td>
      <td className={styles.branch}>
        {/* A closed worktree carries no branch, and neither does a detached one. */}
        {worktree.branch ? (
          <BranchRef branch={worktree.branch} />
        ) : (
          <span className={styles.faint}>(detached)</span>
        )}
      </td>
      <td data-label="dirty">{worktree.dirtyFiles || ''}</td>
      <td data-label="local">{worktree.localCommits || ''}</td>
      <td data-label="remote">{remoteCell(worktree)}</td>
      <td>
        <PrChip pr={worktreePr(worktree)} />
      </td>
      <td>
        {/* The PR has its own column, which the narrow layout puts by the name. */}
        <span className={styles.links}>
          <WorktreeLinks worktree={worktree} pr={null} />
        </span>
      </td>
      <td data-label="agents">{agents || ''}</td>
      <td className={styles.actionsCell}>
        {/* A div inside the cell: a flex cell breaks the row's lines. */}
        <div className={`${styles.actions} nowrap`}>
          <CommandSet disabled={op?.state === 'running'}>
            <WorktreeCommands worktree={worktree} />
          </CommandSet>
        </div>
      </td>
    </tr>
  );
}

/**
 * The commits waiting on the remote.
 *
 * `prCommits` once a pull request is open, `pushedCommits` before one is —
 * which is what "remote branch commits" means for a branch waiting on a new
 * PR. `cli.pr_display` reads the same two, so the table and the terminal give
 * one reading of one branch.
 */
function remoteCell(worktree: Worktree): string {
  const commits = worktree.prNumber ? worktree.prCommits : worktree.pushedCommits;
  return commits ? String(commits) : '';
}
