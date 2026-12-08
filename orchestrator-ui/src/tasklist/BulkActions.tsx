import { usePutOnDesk, useTakeOffDesk } from '../api/desk';
import { statusWords } from '../selectors/status';
import { useSetStatus } from '../api/tasks';
import { deskIdForTask } from '../protocol/deskId';
import { TASK_STATUSES } from '../protocol/entities';
import type { TaskId } from '../protocol/ids';
import type { ListRow } from '../selectors/taskList';
import { OffDeskIcon } from '../shell/OffDeskIcon';
import { OnDeskIcon } from '../shell/OnDeskIcon';
import { AppButton } from '../ui/AppButton';
import { Dock } from '../ui/Dock';
import { Menu } from '../ui/Menu';
import { useBulkRun } from '../ui/useBulkRun';
import styles from './BulkActions.module.css';

/**
 * One change applied to every ticked row of the task list: a dock with the
 * count on the left, and the status menu, On desk, Off desk and Clear on the right.
 */
export function BulkActions({
  rows,
  failure,
  onDone,
  onClear,
}: {
  rows: ListRow[];
  /** Why the last run failed, kept by the list because a tick outdates it. */
  failure: string | null;
  /** Called after a run with the tasks now in the target state, and why the rest are not. */
  onDone: (done: TaskId[], failure: string | null) => void;
  onClear: () => void;
}) {
  const putOnDesk = usePutOnDesk();
  const takeOffDesk = useTakeOffDesk();
  const setStatus = useSetStatus();
  const bulk = useBulkRun();
  const { busy } = bulk;

  const run = async (targets: ListRow[], send: (row: ListRow) => Promise<unknown>) => {
    const { failed, failure } = await bulk.run(targets, send);
    // A row the run skips is already in the target state, so it is done too.
    const refused = new Set(failed.map((r) => r.task.id));
    onDone(
      rows.map((r) => r.task.id).filter((id) => !refused.has(id)),
      failure,
    );
  };

  return (
    <section className={styles.bulk} aria-label="Bulk actions">
      <Dock
        note={
          <>
            <b>{rows.length} selected</b>
            {failure && (
              <span className={styles.failure} role="alert">
                {failure}
              </span>
            )}
          </>
        }
      >
        <Menu
          label="Set status"
          text="Set status"
          groups={[
            {
              heading: 'Move to',
              items: TASK_STATUSES.map((status) => ({
                label: statusWords(status),
                disabled: busy,
                onSelect: () =>
                  run(
                    rows.filter((r) => r.task.status !== status),
                    (r) => setStatus.mutateAsync({ taskId: r.task.id, status }),
                  ),
              })),
            },
          ]}
        />
        <AppButton
          variant="quiet"
          disabled={busy}
          icon={<OnDeskIcon />}
          onClick={() =>
            run(
              rows.filter((r) => !r.onDesk),
              (r) => putOnDesk.mutateAsync({ id: deskIdForTask(r.task.id) }),
            )
          }
        >
          On desk
        </AppButton>
        {/* Only the rows on the desk: a DELETE for one that is not is a 404. */}
        <AppButton
          variant="quiet"
          disabled={busy}
          icon={<OffDeskIcon />}
          onClick={() =>
            run(
              rows.filter((r) => r.onDesk),
              (r) => takeOffDesk.mutateAsync({ id: deskIdForTask(r.task.id) }),
            )
          }
        >
          Off desk
        </AppButton>
        <AppButton variant="quiet" disabled={busy} onClick={onClear}>
          Clear
        </AppButton>
      </Dock>
    </section>
  );
}
