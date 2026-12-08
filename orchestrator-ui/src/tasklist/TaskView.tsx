import { dateTime } from '../protocol/time';
import { Markdown } from '../markdown/Markdown';
import type { Task } from '../protocol/entities';
import { BranchRef } from '../ui/meta/BranchRef';
import { TaskId } from '../ui/meta/TaskId';
import styles from './TaskView.module.css';

/** A task id of the task's own project drops the project: `askastro/9lhb.1` reads `9lhb.1`. */
const ownId = (id: string, project: string) =>
  id.startsWith(`${project}/`) ? id.slice(project.length + 1) : id;

/** A wire value as words: `auto` reads "Auto". */
const capitalised = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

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
          {task.follows.length > 0
            ? task.follows.map((id) => <TaskId key={id} id={ownId(id, task.project)} />)
            : '—'}
        </dd>
        {task.command && (
          <>
            <dt>Command</dt>
            <dd className={styles.mono}>{task.command}</dd>
          </>
        )}
        <dt>Mode</dt>
        <dd>{capitalised(task.mode)}</dd>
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
        <dd>{capitalised(task.priority)}</dd>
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
        <dd>{dateTime(task.created) || '—'}</dd>
      </dl>
      {content ? (
        <Markdown source={content} className={styles.content} />
      ) : (
        <p className={`${styles.content} ${styles.none}`}>No content.</p>
      )}
    </>
  );
}
