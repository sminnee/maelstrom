import { Markdown } from '../markdown/Markdown';
import type { Task } from '../protocol/entities';
import { BranchRef } from '../ui/meta/BranchRef';
import { TaskId } from '../ui/meta/TaskId';
import styles from './TaskView.module.css';

/**
 * The open task, read: its fields as a list of facts, then its content. Edit swaps it for the
 * form in the same place.
 */
export function TaskView({ task, content }: { task: Task; content: string }) {
  return (
    <>
      <dl className={styles.fields}>
        <dt>Branch</dt>
        <dd>{task.branch ? <BranchRef branch={task.branch} /> : '—'}</dd>
        <dt>Follows</dt>
        <dd className={styles.ids}>
          {task.follows.length > 0 ? task.follows.map((id) => <TaskId key={id} id={id} />) : '—'}
        </dd>
        {task.command && (
          <>
            <dt>Command</dt>
            <dd className={styles.mono}>{task.command}</dd>
          </>
        )}
        <dt>Mode</dt>
        <dd>{task.mode}</dd>
        {task.model && (
          <>
            <dt>Model</dt>
            <dd>
              {task.model}
              {task.executeModel && `, then ${task.executeModel} once the plan is approved`}
            </dd>
          </>
        )}
        <dt>Priority</dt>
        <dd>{task.priority}</dd>
        {task.schedule && (
          <>
            <dt>Schedule</dt>
            <dd data-testid="task-schedule">
              {task.schedule} — {task.scheduleZone}
              {task.trigger && `, and on ${task.trigger}`}
            </dd>
          </>
        )}
        <dt>Created</dt>
        <dd>{task.created.slice(0, 10)}</dd>
      </dl>
      {content ? (
        <Markdown source={content} className={styles.content} />
      ) : (
        <p className={`${styles.content} ${styles.none}`}>No content.</p>
      )}
    </>
  );
}
