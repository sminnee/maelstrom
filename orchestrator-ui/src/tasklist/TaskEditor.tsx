import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { projectLaneColour, projectOrder } from '../selectors/laneColour';
import { FactsRow } from '../ui/meta/FactsRow';
import { ProjectRef } from '../ui/meta/ProjectRef';
import { statusWords } from '../selectors/status';
import { TaskComms } from '../comms/TaskComms';
import { ApiError, describeError } from '../api/http';
import { useDeleteTask, useSetStatus, useTask, useUpdateTask } from '../api/tasks';
import type { TaskEdit } from '../api/types';
import { useWorld } from '../api/useWorld';
import { deskIdForTask } from '../protocol/deskId';
import { TASK_STATUSES, type Task } from '../protocol/entities';
import type { TaskId as TaskIdValue } from '../protocol/ids';
import { agentsByTask, isLive } from '../selectors/graph';
import { listTasks } from '../selectors/taskList';
import { useLoc } from '../nav/useNav';
import { useAppStore } from '../store/store';
import { useEditor } from '../nav/useOverlays';
import { START, useLaunchOptions } from '../session/useLaunchOptions';
import { OpenItem, OpenItemBody, OpenItemHead, type OpenItemPlace } from '../shell/OpenItem';
import { AppButton } from '../ui/AppButton';
import { useRecent } from '../ui/recent';
import { DialogFooter, DialogHeader } from '../ui/Dialog';
import { IconButton } from '../ui/IconButton';
import { Menu } from '../ui/Menu';
import { SplitButton } from '../ui/SplitButton';
import { Tag } from '../ui/Tag';
import { TaskId } from '../ui/meta/TaskId';
import type { TaskDraft } from './TaskFields';
import { TaskFields } from './TaskFields';
import { TaskView } from './TaskView';
import { DeskToggle } from './DeskToggle';
import { actionIcon } from '../ui/actionIcons';
import { holdOpenGuard } from '../nav/openGuard';
import styles from './TaskEditor.module.css';

/**
 * The open task, in the place the shell gives it: read first, then edited on Edit. The list
 * holds slim rows, so it fetches the task's prose itself and draws it once it has it.
 */
export function TaskEditor({ taskId, place }: { taskId: TaskIdValue; place: OpenItemPlace }) {
  const task = useTask(taskId);
  if (task.data)
    return (
      <OpenTask
        key={task.data.id}
        task={task.data}
        content={task.data.displayContent}
        place={place}
      />
    );
  return (
    <WaitShell
      taskId={taskId}
      place={place}
      error={task.isError ? task.error.message : null}
      retry={() => void task.refetch()}
    />
  );
}

/** The open task before it has arrived: the close, and a Retry on failure. */
function WaitShell({
  taskId,
  place,
  error,
  retry,
}: {
  taskId: TaskIdValue;
  place: OpenItemPlace;
  error: string | null;
  retry: () => void;
}) {
  const { close } = useEditor();
  const leave = useCallback(() => close(), [close]);
  return (
    <OpenItem place={place} label={taskId} onClose={leave} testId="task-editor-wait">
      <OpenItemHead>
        <DialogHeader title={taskId} onClose={leave} />
      </OpenItemHead>
      <OpenItemBody>
        <p className={styles.wait} role={error ? 'alert' : undefined}>
          {error ? `Could not load ${taskId}: ${error}` : 'Loading…'}
        </p>
      </OpenItemBody>
      {error && (
        <DialogFooter>
          <AppButton icon={actionIcon('retry')} onClick={retry}>
            Retry
          </AppButton>
        </DialogFooter>
      )}
    </OpenItem>
  );
}

function OpenTask({ task, content, place }: { task: Task; content: string; place: OpenItemPlace }) {
  const editor = useEditor();
  // To another task, or shut. A step replaces the location; see `useEditor`.
  const close = (id: TaskIdValue | null) => (id ? editor.step(id) : editor.close());
  const update = useUpdateTask();
  const setStatus = useSetStatus();
  const remove = useDeleteTask();
  const [draft, setDraft] = useState(() => seed(task));
  const [confirming, setConfirming] = useState(false);
  const [pendingNav, setPendingNav] = useState<TaskIdValue | null>(null);
  // A move from outside, such as a row click, that waits on the discard.
  const [pendingMove, setPendingMove] = useState<(() => void) | null>(null);
  // The store holds the mode, so a step to the next task opens in the mode this one is in.
  const [editing, setEditing] = useState(() => useAppStore.getState().ui.editorEditing);
  const setEditorEditing = useAppStore((s) => s.setEditorEditing);
  const startEditing = () => {
    // Seed again: the task moves while it is read, such as by the status tag's menu.
    const fresh = seed(task);
    opened.current = fresh;
    setDraft(fresh);
    setEditing(true);
    setEditorEditing(true);
  };
  // Frozen: the store's copy moves as the server publishes, and diffing
  // against a moved copy would send a field the user never touched.
  const opened = useRef(draft);
  // Opening a task is what makes it recent: a comm's task picker offers it first.
  const { touch } = useRecent('task');
  useEffect(() => touch(task.id), [task.id, touch]);

  const { world } = useWorld();
  const { filters, listFilters } = useLoc();
  // The pager walks the list order, the order the user sees.
  const { index, count, prevId, nextId } = useMemo(() => {
    const rows = listTasks(world, filters, listFilters);
    const at = rows.findIndex((r) => r.task.id === task.id);
    return {
      index: at,
      count: rows.length,
      prevId: at > 0 ? rows.at(at - 1)?.task.id : undefined,
      nextId: at >= 0 && at < rows.length - 1 ? rows.at(at + 1)?.task.id : undefined,
    };
  }, [world, filters, listFilters, task.id]);
  const onDesk = deskIdForTask(task.id) in world.desk;
  // The row, not the fetched task: the world is what moves when the agent starts.
  const row = world.tasks[task.id];
  const agent = useMemo(() => agentsByTask(world).get(task.id), [world, task.id]);
  const startable = row?.status === 'todo' && row.actionable && !isLive(agent);
  const start = useLaunchOptions(startable ? row : undefined, { words: START });

  // A function, not a render-time value: `opened` is a ref, and reading it
  // during render (rather than from an event handler) is unsafe even though
  // this one is frozen after mount.
  const dirty = useCallback(
    () => editing && Object.keys(changed(opened.current, draft)).length > 0,
    [editing, draft],
  );

  // Leaving with unsaved edits asks first: the content field holds the task's
  // whole body, and a stray Escape would otherwise lose it. The read view has
  // nothing to lose, so it always closes at once.
  const leave = useCallback(() => {
    if (!dirty()) close(null);
    else setConfirming(true);
  }, [close, dirty]);

  // The pager goes through the same guard as the close and Escape: a dirty
  // draft asks before it is dropped, whichever adjacent id it is dropped for.
  const go = useCallback(
    (id: TaskIdValue | undefined) => {
      if (id === undefined) return;
      if (!dirty()) close(id);
      else setPendingNav(id);
    },
    [close, dirty],
  );

  useEffect(() => {
    if (!dirty()) return;
    return holdOpenGuard((proceed) => setPendingMove(() => proceed));
  }, [dirty]);

  const set = (patch: Partial<TaskDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const save = async () => {
    const { status, ...fields } = changed(opened.current, draft);
    const writes: Promise<unknown>[] = [];
    if (Object.keys(fields).length > 0)
      writes.push(update.mutateAsync({ taskId: task.id, fields }));
    if (status !== undefined) writes.push(setStatus.mutateAsync({ taskId: task.id, status }));
    // Nothing moved: the same close as Cancel, rather than a refused command.
    if (writes.length === 0) return close(null);
    await Promise.all(writes);
    close(null);
  };

  // A refused delete leaves the task open and says why: the server names what
  // holds the task, and that is what the user has to act on.
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const destroy = async () => {
    setDeleteError(null);
    try {
      await remove.mutateAsync({ taskId: task.id });
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : describeError(err));
      return;
    }
    // The location may have moved on while the delete ran.
    editor.closeIf(task.id);
  };

  const pager = (
    <span className={styles.pager}>
      <IconButton
        label="Previous task"
        icon="back"
        disabled={prevId === undefined}
        onClick={() => go(prevId)}
      />
      {index >= 0 && (
        <span>
          {index + 1} of {count}
        </span>
      )}
      <IconButton
        label="Next task"
        icon="chevron"
        disabled={nextId === undefined}
        onClick={() => go(nextId)}
      />
    </span>
  );
  const more = (
    <Menu
      label="More task actions"
      groups={[
        {
          items: [
            {
              label: 'Delete',
              confirm: { question: 'Delete this task?', confirm: 'Delete it' },
              processing: 'Deleting',
              onSelect: destroy,
            },
          ],
        },
      ]}
    />
  );

  return (
    <OpenItem place={place} label={task.title} onClose={leave} testId="open-task">
      <OpenItemHead>
        {/* A phone's head is the screen head's: Back first, then the id, the pager and More. */}
        {place === 'centre' ? (
          <>
            <div className={styles.screenHead}>
              <IconButton icon="back" label="Back" onClick={leave} />
              <TaskId id={task.notebookId} />
              {pager}
              {more}
            </div>
            <h2 className={styles.title}>{task.title}</h2>
          </>
        ) : (
          <>
            <DialogHeader title={task.title} onClose={leave} />
            <FactsRow>
              <TaskId id={task.notebookId} />
              <ProjectRef
                className="truncate"
                name={task.project}
                lane={projectLaneColour(projectOrder(world), task.project)}
              />
              {editing ? (
                <Tag>{statusWords(task.status)}</Tag>
              ) : (
                // Plain in edit mode: a Save would overwrite a menu pick with the form's older status.
                <Menu
                  label="Set status"
                  text={<Tag>{statusWords(task.status)}</Tag>}
                  groups={[
                    {
                      heading: 'Move to',
                      items: TASK_STATUSES.map((status) => ({
                        label: statusWords(status),
                        disabled: status === task.status,
                        onSelect: () => setStatus.mutateAsync({ taskId: task.id, status }),
                      })),
                    },
                  ]}
                />
              )}
              {pager}
              {more}
            </FactsRow>
          </>
        )}
      </OpenItemHead>
      <OpenItemBody>
        {editing ? (
          <div className={styles.form}>
            <TaskFields
              draft={draft}
              onChange={set}
              project={task.project}
              taskId={task.id}
              bucket={task.notebookId}
            />
          </div>
        ) : (
          <TaskView task={task} content={content} />
        )}
        <div className={styles.comms}>
          <TaskComms taskId={task.id} held={task.comms} />
        </div>
      </OpenItemBody>
      {(confirming || pendingNav !== null || pendingMove !== null) && (
        <p className={styles.confirm} role="alert">
          <span>Throw away your changes?</span>
          <AppButton
            variant="quiet"
            onClick={() => {
              setConfirming(false);
              setPendingNav(null);
              setPendingMove(null);
            }}
          >
            Keep editing
          </AppButton>
          <AppButton onClick={() => (pendingMove ? pendingMove() : close(pendingNav))}>
            Discard
          </AppButton>
        </p>
      )}
      {deleteError && (
        <p className={styles.confirm} role="alert">
          {deleteError}
        </p>
      )}
      {editing ? (
        <DialogFooter
          aside={
            <AppButton variant="quiet" onClick={leave}>
              Cancel
            </AppButton>
          }
        >
          <AppButton variant="ink" icon={actionIcon('save')} onClick={save}>
            Save
          </AppButton>
        </DialogFooter>
      ) : (
        <DialogFooter aside={<DeskToggle taskId={task.id} onDesk={onDesk} />}>
          <AppButton
            variant="quiet"
            icon={actionIcon('edit')}
            // A status write in flight keeps the tag's menu, which shows it if it fails.
            disabled={setStatus.isPending}
            onClick={startEditing}
          >
            Edit
          </AppButton>
          {start.length > 0 && (
            <SplitButton variant="ink" menuLabel="Start on another host" options={start} />
          )}
        </DialogFooter>
      )}
    </OpenItem>
  );
}

/** Every editable field of the task, as the form holds them. */
function seed(task: Task): TaskDraft {
  return {
    title: task.title,
    content: task.content,
    status: task.status,
    branch: task.branch,
    command: task.command,
    mode: task.mode,
    priority: task.priority,
    model: task.model,
    executeModel: task.executeModel,
    follows: task.follows,
    sensitive: task.sensitive,
  };
}

/** Only what the user moved. `follows` is an array, so `!==` always differs. */
function changed(before: TaskDraft, after: TaskDraft): TaskEdit {
  const fields: TaskEdit = {};
  for (const key of Object.keys(before) as (keyof TaskDraft)[]) {
    if (key === 'follows') {
      if (!sameIds(before.follows, after.follows)) fields.follows = after.follows;
      continue;
    }
    if (after[key] !== before[key]) Object.assign(fields, { [key]: after[key] });
  }
  return fields;
}

/** Whether two id lists hold the same ids, order aside. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((id, i) => id === sortedB[i]);
}
