import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { TaskId } from '../ui/meta/TaskId';
import {
  useComm,
  useComms,
  useCreateComm,
  useUpdateComm,
  useUpdateCommUpdate,
  type CommEdit,
} from '../api/comms';
import { useUpdateTask } from '../api/tasks';
import type { TaskRow } from '../api/types';
import { useWorld } from '../api/useWorld';
import type { Comm, CommUpdate } from '../protocol/entities';
import { clockTime } from '../protocol/time';
import { useLoc } from '../nav/useNav';
import { useNewWork } from '../nav/useOverlays';
import { categories, defaultProject, landingStrip } from '../selectors/comms';
import { onlyProject } from '../selectors/filters';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { ComboBox } from '../ui/ComboBox';
import { OpenItem, OpenItemBody, OpenItemHead, type OpenItemPlace } from '../shell/OpenItem';
import { DialogFooter, DialogHeader } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { Tag } from '../ui/Tag';
import { useRecent } from '../ui/recent';
import { TextArea } from '../ui/TextArea';
import { useNow } from '../ui/useNow';
import { holdOpenGuard } from '../nav/openGuard';
import styles from './CommEditor.module.css';

interface Draft {
  title: string;
  content: string;
  recipients: string[];
  category: string;
  project: string;
  codename: string;
}

/**
 * Edits one comm, or writes a new one when `commId` is `null`. A new comm
 * links to no task, so once it is written the editor opens on it, where the
 * links are. It is an open item: `place` says where it draws.
 */
export function CommEditor({
  commId,
  place,
  onCreated,
  onClose,
}: {
  commId: string | null;
  place: OpenItemPlace;
  onCreated?: (id: string) => void;
  onClose: () => void;
}) {
  const comm = useComm(commId);
  // Opening a comm is what makes it recent: a task's comm picker offers it first.
  const { touch } = useRecent('comm');
  useEffect(() => {
    if (commId !== null) touch(commId);
  }, [commId, touch]);
  const form = { place, onCreated, onClose };
  if (commId === null) return <CommForm comm={null} {...form} />;
  if (comm.data) return <CommForm comm={comm.data} {...form} />;
  return (
    <OpenItem place={place} label={commId} onClose={onClose} testId="comm-editor-wait">
      <OpenItemHead>
        <DialogHeader title={commId} onClose={onClose} />
      </OpenItemHead>
      <OpenItemBody>
        <p className={styles.wait} role={comm.isError ? 'alert' : undefined}>
          {comm.isError ? `Could not load ${commId}: ${comm.error.message}` : 'Loading…'}
        </p>
      </OpenItemBody>
    </OpenItem>
  );
}

function CommForm({
  comm,
  place,
  onCreated,
  onClose,
}: {
  comm: Comm | null;
  place: OpenItemPlace;
  onCreated?: (id: string) => void;
  onClose: () => void;
}) {
  const create = useCreateComm();
  const update = useUpdateComm();
  const comms = useComms().data?.comms;
  const { world } = useWorld();
  const { filters } = useLoc();
  // Frozen, as the task editor's is: the comm moves as the server publishes,
  // and a diff against a moved copy would send a field the user never touched.
  const [opened] = useState<Draft>(() =>
    comm
      ? {
          title: comm.title,
          content: comm.content,
          recipients: comm.recipients,
          category: comm.category,
          project: comm.project,
          codename: comm.codename,
        }
      : {
          title: '',
          content: '',
          recipients: [],
          category: '',
          project: onlyProject(filters) ?? '',
          codename: '',
        },
  );
  const [draft, setDraft] = useState(opened);
  // A new comm's project follows its category until the user picks one.
  const [projectPicked, setProjectPicked] = useState(comm !== null);
  const categoryOptions = useMemo(
    () => categories(comms ?? []).map((value) => ({ value })),
    [comms],
  );
  const projectNames = Object.keys(world.projects).sort();
  const setCategory = (category: string) =>
    setDraft((d) => ({
      ...d,
      category,
      project: projectPicked
        ? d.project
        : defaultProject(comms ?? [], category.trim()) || (onlyProject(filters) ?? ''),
    }));
  // What the recipient field holds but has not added yet. Save adds it too.
  const [recipient, setRecipient] = useState('');
  const [confirming, setConfirming] = useState(false);
  // A move from outside, such as a row click, that waits on the discard.
  const [pendingMove, setPendingMove] = useState<(() => void) | null>(null);

  const withPending = (d: Draft): Draft => {
    const extra = recipient.trim();
    return extra && !d.recipients.includes(extra)
      ? { ...d, recipients: [...d.recipients, extra] }
      : d;
  };
  const dirty = Object.keys(changed(opened, withPending(draft))).length > 0;

  // Saved work is not lost work: a save lets the guard go before it moves on.
  const release = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!dirty) return;
    release.current = holdOpenGuard((proceed) => setPendingMove(() => proceed));
    return release.current;
  }, [dirty]);

  const leave = () => {
    if (dirty) setConfirming(true);
    else onClose();
  };

  const addRecipient = () => {
    setDraft(withPending);
    setRecipient('');
  };

  const save = async () => {
    const final = withPending(draft);
    if (!comm) {
      const { id } = await create.mutateAsync({
        title: final.title,
        content: final.content,
        recipients: final.recipients,
        category: final.category,
        project: final.project,
      });
      release.current?.();
      onCreated?.(id);
      return;
    }
    const fields = changed(opened, final);
    if (Object.keys(fields).length > 0) {
      await update.mutateAsync({ commId: comm.id, fields });
    }
    onClose();
  };

  return (
    <OpenItem
      place={place}
      label={comm ? comm.title : 'New comm'}
      onClose={leave}
      testId="comm-editor"
    >
      <OpenItemHead>
        <DialogHeader title={comm ? comm.id : 'New comm'} onClose={leave}>
          {comm?.codename && <span className={styles.codename}>{comm.codename}</span>}
        </DialogHeader>
      </OpenItemHead>
      <OpenItemBody>
        <div className={styles.form}>
          <Field label="Title">
            {(id) => (
              <input
                id={id}
                value={draft.title}
                onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              />
            )}
          </Field>
          <Field label="Content">
            {(id) => (
              <TextArea
                grow
                id={id}
                rows={2}
                value={draft.content}
                onChange={(e) => setDraft((d) => ({ ...d, content: e.target.value }))}
              />
            )}
          </Field>
          {comm && (
            <Field label="Codename">
              {(id) => (
                <input
                  id={id}
                  value={draft.codename}
                  placeholder={`One or two words; blank shows ${comm.id}`}
                  onChange={(e) => setDraft((d) => ({ ...d, codename: e.target.value }))}
                />
              )}
            </Field>
          )}
          <div className={styles.pair}>
            <Field label="Category">
              {(id) => (
                <ComboBox
                  id={id}
                  value={draft.category}
                  options={categoryOptions}
                  onChange={setCategory}
                  placeholder="Pick one or type a new one"
                />
              )}
            </Field>
            <Field label="Project">
              {(id) => (
                <select
                  id={id}
                  value={draft.project}
                  onChange={(e) => {
                    setProjectPicked(true);
                    setDraft((d) => ({ ...d, project: e.target.value }));
                  }}
                >
                  <option value="">None</option>
                  {projectNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <Field label="Recipients">
            {(id) => (
              <div className={styles.recipients}>
                {draft.recipients.length > 0 && (
                  <ul className={styles.chips} aria-label="Recipients">
                    {draft.recipients.map((r) => (
                      <li key={r}>
                        <Tag>
                          {r}
                          <IconButton
                            label={`Remove ${r}`}
                            icon="close"
                            className={styles.remove}
                            onClick={() =>
                              setDraft((d) => ({
                                ...d,
                                recipients: d.recipients.filter((x) => x !== r),
                              }))
                            }
                          />
                        </Tag>
                      </li>
                    ))}
                  </ul>
                )}
                <input
                  id={id}
                  value={recipient}
                  placeholder="A channel, an address or a note; Enter adds it"
                  onChange={(e) => setRecipient(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    addRecipient();
                  }}
                />
              </div>
            )}
          </Field>
          {comm && comm.updates.length > 0 && <Updates comm={comm} />}
          {comm && <LinkedTasks comm={comm} />}
        </div>
      </OpenItemBody>
      {(confirming || pendingMove !== null) && (
        <p className={styles.confirm} role="alert">
          <span>Throw away your changes?</span>
          <AppButton
            variant="quiet"
            onClick={() => {
              setConfirming(false);
              setPendingMove(null);
            }}
          >
            Keep editing
          </AppButton>
          <AppButton variant="quiet" onClick={pendingMove ?? onClose}>
            Discard
          </AppButton>
        </p>
      )}
      <DialogFooter
        aside={comm && <OpenCloseButton comm={comm} dirty={dirty} onClosed={onClose} />}
      >
        <AppButton
          variant="ink"
          icon={actionIcon(comm ? 'save' : 'new')}
          disabled={!draft.title.trim() || (comm !== null && !dirty)}
          onClick={save}
        >
          {comm ? 'Save' : 'Create'}
        </AppButton>
      </DialogFooter>
    </OpenItem>
  );
}

/**
 * Close a comm once everyone is told; it leaves the open list. Reopen brings it back. Closing
 * also closes the editor, so it waits while the form holds unsaved edits.
 */
function OpenCloseButton({
  comm,
  dirty,
  onClosed,
}: {
  comm: Comm;
  dirty: boolean;
  onClosed: () => void;
}) {
  const update = useUpdateComm();
  if (comm.closedAt) {
    return (
      <AppButton
        variant="quiet"
        icon={actionIcon('reopen')}
        onClick={() => update.mutateAsync({ commId: comm.id, fields: { closed: false } })}
      >
        Reopen comm
      </AppButton>
    );
  }
  return (
    <AppButton
      variant="quiet"
      icon={actionIcon('resolve')}
      disabled={dirty}
      title={dirty ? 'Save or cancel your changes first' : undefined}
      onClick={async () => {
        await update.mutateAsync({ commId: comm.id, fields: { closed: true } });
        onClosed();
      }}
    >
      Close comm
    </AppButton>
  );
}

/** The comm's updates, newest first. See docs/specs/tasks/CONTEXT.md, "Comm update". */
function Updates({ comm }: { comm: Comm }) {
  const now = useNow();
  return (
    <section className={styles.updates} aria-label="Updates">
      <h3 className={styles.heading}>Updates</h3>
      <ul className={styles.updateList}>
        {[...comm.updates].reverse().map((update) => (
          <li key={update.id} className={styles.update} data-update-id={update.id}>
            {update.state === 'draft' ? (
              <DraftUpdate update={update} />
            ) : (
              <>
                <span className={styles.updateMeta}>
                  {update.id} · sent {clockTime(update.sentAt, now)}
                </span>
                <p className={`${styles.sent} wrap`}>{update.content}</p>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function DraftUpdate({ update }: { update: CommUpdate }) {
  const write = useUpdateCommUpdate();
  const [content, setContent] = useState(update.content);
  const textId = useId();
  const dirty = content !== update.content;
  const save = (sent?: true) =>
    write.mutateAsync({
      commId: update.commId,
      updateId: update.id,
      fields: { ...(dirty ? { content } : {}), ...(sent ? { sent } : {}) },
    });
  return (
    <>
      <label className={styles.updateMeta} htmlFor={textId}>
        {update.id}
      </label>
      <TextArea
        grow
        id={textId}
        rows={2}
        value={content}
        onChange={(e) => setContent(e.target.value)}
      />
      <div className={styles.linkRow}>
        <AppButton icon={actionIcon('save')} disabled={!dirty} onClick={() => save()}>
          Save update
        </AppButton>
        <AppButton icon={actionIcon('send')} onClick={() => save(true)}>
          Mark sent
        </AppButton>
      </div>
    </>
  );
}

/**
 * The tasks whose work the comm reports, each with how far it has landed, and
 * the picker that links another. A link is the task's own `comms` field, so
 * both controls write the task.
 */
function LinkedTasks({ comm }: { comm: Comm }) {
  const { world } = useWorld();
  const newWork = useNewWork();
  const recent = useRecent('task');
  const updateTask = useUpdateTask();
  const [picked, setPicked] = useState('');
  const linked = comm.taskIds
    .map((id) => world.tasks[id])
    .filter((t): t is TaskRow => t !== undefined);
  const options = useMemo(
    () =>
      Object.values(world.tasks)
        .filter((t) => !t.comms.includes(comm.id) && t.status !== 'cancelled')
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((t) => ({ value: t.id, label: t.title })),
    [world.tasks, comm.id],
  );
  const target = options.some((o) => o.value === picked.trim())
    ? world.tasks[picked.trim()]
    : undefined;

  const setComms = (task: TaskRow, comms: string[]) =>
    updateTask.mutateAsync({ taskId: task.id, fields: { comms } });

  return (
    <section className={styles.tasks} aria-label="Linked tasks">
      <h3 className={styles.heading}>Tasks</h3>
      {linked.length === 0 ? (
        <p className={styles.none}>No task is linked yet.</p>
      ) : (
        <ul className={styles.taskList}>
          {linked.map((task) => (
            <li key={task.id} className={styles.task} data-task-id={task.id}>
              <TaskId id={task.id} />
              <span className={`${styles.taskTitle} wrap`}>{task.title}</span>
              <LandingStrip task={task} />
              <AppButton
                variant="quiet"
                icon={actionIcon('unlink')}
                aria-label={`Unlink ${task.id}`}
                onClick={() =>
                  setComms(
                    task,
                    task.comms.filter((id) => id !== comm.id),
                  )
                }
              >
                Unlink
              </AppButton>
            </li>
          ))}
        </ul>
      )}
      <Field label="Link a task">
        {(id) => (
          <ComboBox
            id={id}
            value={picked}
            options={options}
            recent={recent.ids}
            onChange={setPicked}
            placeholder="A task id or title"
          />
        )}
      </Field>
      <div className={styles.linkRow}>
        <AppButton
          icon={actionIcon('link')}
          disabled={!target}
          onClick={async () => {
            if (!target) return;
            await setComms(target, [...target.comms, comm.id]);
            recent.touch(target.id);
            setPicked('');
          }}
        >
          Link
        </AppButton>
        <AppButton
          icon={actionIcon('new')}
          onClick={() =>
            newWork.open({
              kind: 'task',
              project: comm.project,
              title: comm.title,
              draft: comm.content,
              comms: [comm.id],
            })
          }
        >
          New task
        </AppButton>
      </div>
    </section>
  );
}

/** `merged · UAT ✓ · live ○`: the step reached, then each deploy env's mark. */
function LandingStrip({ task }: { task: TaskRow }) {
  const parts = landingStrip(task);
  return (
    <span className={styles.strip} data-testid="landing-strip">
      {parts.map((part, i) => (
        <span key={part.label} title={part.words} data-mark={part.mark || undefined}>
          {i > 0 && ' · '}
          {part.label}
          {part.mark && ` ${part.mark}`}
        </span>
      ))}
    </span>
  );
}

/** Only what the user moved. */
function changed(before: Draft, after: Draft): CommEdit {
  const fields: CommEdit = {};
  if (after.title !== before.title) fields.title = after.title;
  if (after.content !== before.content) fields.content = after.content;
  if (after.category.trim() !== before.category) fields.category = after.category.trim();
  if (after.project !== before.project) fields.project = after.project;
  if (after.codename.trim() !== before.codename) fields.codename = after.codename.trim();
  if (after.recipients.join('\n') !== before.recipients.join('\n')) {
    fields.recipients = after.recipients;
  }
  return fields;
}
