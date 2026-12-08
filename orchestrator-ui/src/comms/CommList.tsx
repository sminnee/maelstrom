import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useComms, useDraftUpdates } from '../api/comms';
import { useWorld } from '../api/useWorld';
import { useHrefFor } from '../nav/useNav';
import { hasDraft, highestLanding, listComms, queueSize } from '../selectors/comms';
import { noFilters } from '../selectors/filters';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { KnobSwitch } from '../ui/KnobSwitch';
import { Tag } from '../ui/Tag';
import { useCommDetail } from '../nav/useOverlays';
import { OpenItemSplit } from '../shell/OpenItem';
import { CommChip } from './CommChip';
import { CommEditor } from './CommEditor';
import { guarded } from '../nav/openGuard';
import styles from './CommList.module.css';

const SHOW_OPTIONS = [
  { id: 'open', label: 'Open' },
  { id: 'all', label: 'All' },
] as const;

/**
 * Every open comm, with how far its work has landed. The comm open on this pane draws beside
 * the list (`slot`), or over it on the narrow layout (`centre`).
 */
export function CommList({ place }: { place: 'slot' | 'centre' }) {
  const comms = useComms();
  const { world } = useWorld();
  const [show, setShow] = useState<'open' | 'all'>('open');
  const showClosed = show === 'all';
  // A new comm's form is the list's own; a comm's editor is the location's. The form holds
  // the comm that was open when it started, so a row click that opens another ends it.
  const detail = useCommDetail();
  const [creatingOver, setCreatingOver] = useState<string | null | false>(false);
  const creating = creatingOver !== false && creatingOver === detail.commId;
  const rows = useMemo(
    () => listComms(comms.data?.comms ?? [], showClosed),
    [comms.data, showClosed],
  );
  const draftUpdates = useDraftUpdates();
  const queued = queueSize(comms.data?.comms ?? []);

  const editor = creating ? (
    <CommEditor
      key="new"
      commId={null}
      place={place}
      onCreated={(id) => {
        setCreatingOver(false);
        detail.open(id);
      }}
      onClose={() => setCreatingOver(false)}
    />
  ) : detail.commId ? (
    <CommEditor key={detail.commId} commId={detail.commId} place={place} onClose={detail.close} />
  ) : null;

  const list = (
    <div className={styles.view} data-testid="comm-list">
      <div className={styles.head}>
        <KnobSwitch label="Show" options={SHOW_OPTIONS} value={show} onChange={setShow} />
        <span className={styles.count}>
          {rows.length} {show === 'open' ? 'open ' : ''}
          {rows.length === 1 ? 'comm' : 'comms'}
        </span>
        <div className={styles.actions}>
          <AppButton
            variant="quiet"
            icon={actionIcon('edit')}
            disabled={queued === 0}
            title={queued === 0 ? 'No comm has news yet' : undefined}
            onClick={() => draftUpdates.mutateAsync()}
          >
            {queued === 0 ? 'Draft updates' : `Draft updates (${queued})`}
          </AppButton>
          <AppButton
            variant="ink"
            icon={actionIcon('new')}
            onClick={() => guarded(() => setCreatingOver(detail.commId))}
          >
            New comm
          </AppButton>
        </div>
      </div>
      <table className={styles.table}>
        <thead className={styles.columns}>
          <tr>
            <th>Title</th>
            <th>Recipients</th>
            <th>Tasks</th>
            <th>Landing</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((comm) => {
            const landing = highestLanding(comm.taskIds.map((id) => world.tasks[id]));
            const open = () => detail.open(comm.id);
            return (
              <tr
                key={comm.id}
                data-comm-id={comm.id}
                data-closed={comm.closedAt !== ''}
                data-open={comm.id === detail.commId || undefined}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest('button, a')) open();
                }}
              >
                <td>
                  <CommChip comm={comm} className={styles.chip} />
                  {/* A real button: a row reaches no keyboard. */}
                  <button type="button" className={`${styles.title} wrap`} onClick={open}>
                    {comm.title}
                  </button>
                  {comm.closedAt && <span className={styles.closed}> closed</span>}
                  {hasDraft(comm) && (
                    <>
                      {' '}
                      <Tag>draft</Tag>
                    </>
                  )}
                </td>
                <td className="wrap">{comm.recipients.join(', ')}</td>
                <td className="nowrap">
                  <TasksLink comm={comm.id} count={comm.taskIds.length} />
                </td>
                <td data-testid="comm-landing" className={landing ? undefined : styles.faint}>
                  {landing ?? 'not done'}
                </td>
              </tr>
            );
          })}
          {comms.isPending && (
            <tr>
              <td colSpan={4} className={styles.faint}>
                Loading…
              </td>
            </tr>
          )}
          {comms.isError && (
            <tr>
              <td colSpan={4} className={styles.faint} role="alert">
                Could not load the comms: {comms.error.message}{' '}
                <AppButton icon={actionIcon('retry')} onClick={() => comms.refetch()}>
                  Retry
                </AppButton>
              </td>
            </tr>
          )}
          {comms.isSuccess && rows.length === 0 && (
            <tr>
              <td colSpan={4} className={styles.faint}>
                {comms.data.comms.length === 0 ? 'No comms yet.' : 'No open comms.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
  if (!editor) return list;
  if (place === 'centre')
    return (
      <>
        {list}
        {editor}
      </>
    );
  return (
    <OpenItemSplit>
      {list}
      {editor}
    </OpenItemSplit>
  );
}

/**
 * The comm's task count, as a link to Tasks filtered to them alone: the other filters clear, so
 * the list holds every task the count names. Every status: they are mostly done.
 */
function TasksLink({ comm, count }: { comm: string; count: number }) {
  const to = useHrefFor({
    view: 'list',
    card: null,
    filters: { ...noFilters(), comm },
    listFilters: { statuses: [] },
  });
  return <Link to={to}>{count === 1 ? '1 task' : `${count} tasks`}</Link>;
}
