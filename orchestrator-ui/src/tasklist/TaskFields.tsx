import { Fragment, useState, type ReactNode } from 'react';
import { actionIcon } from '../ui/actionIcons';
import { statusWords } from '../selectors/status';
import { useTaskSkills } from '../api/projects';
import type { TaskEdit } from '../api/types';
import { useWorld } from '../api/useWorld';
import { isTerminal, TASK_STATUSES, type TaskSkill, type TaskStatus } from '../protocol/entities';
import type { TaskId } from '../protocol/ids';
import type { PermissionMode } from '../protocol/modes';
import { MODES } from '../protocol/modes';
import { UNSET_MODEL, MODELS, EXECUTE_MODELS } from '../protocol/models';
import { KNOWN_COMMANDS } from '../protocol/phase';
import { hasAttachmentRef, withoutRef, type Attachment } from '../api/attachments';
import { followsAfterConnect, followsAfterDisconnect } from '../selectors/follows';
import { AttachField } from '../ui/AttachField';
import { ComboBox, type ComboOption } from '../ui/ComboBox';
import { Field } from '../ui/Field';
import { MultiComboBox } from '../ui/MultiComboBox';
import { TextArea } from '../ui/TextArea';
import { Toggle } from '../ui/Toggle';
import { PlanningLevelField } from './PlanningLevelField';
import styles from './TaskFields.module.css';

/** From `task.PRIORITIES`, highest first. */
const PRIORITIES = ['critical', 'high', 'medium', 'low'];

/** A new task's priority, as the notebook writes it. */
const DEFAULT_PRIORITY = 'medium';

/** Every editable field of a task, as a form holds them. */
export type TaskDraft = Required<TaskEdit>;

/**
 * The known commands, plus the empty one that means "run the task itself",
 * then the project's task skills under their labels.
 */
function commandOptions(skills: readonly TaskSkill[]): ComboOption[] {
  const known: readonly string[] = KNOWN_COMMANDS;
  return [
    // A bare `{ value: '' }` renders as a blank row with no accessible name, so
    // the empty command says what choosing it means.
    { value: '', label: 'Run the task itself' },
    ...KNOWN_COMMANDS.map((value) => ({ value })),
    // Each command is offered once: a known command under its own name, and a
    // command two skills share under the first skill's label. ComboBox keys
    // its rows on the value.
    ...skills
      .filter(
        (skill, i) =>
          !known.includes(skill.command) &&
          skills.findIndex((s) => s.command === skill.command) === i,
      )
      .map((skill) => ({ value: skill.command, label: skill.label })),
  ];
}

/**
 * A task's fields: Title, Content and Branch, with the rest folded into
 * Advanced. Both surfaces that write a task render this same component — the
 * editor over an existing task, the new-work form over an inferred one — so
 * the two cannot drift apart on what a task's fields are or how they read.
 *
 * The three parts are exported separately as well, because new work interleaves
 * its own controls between them: a Suggest button beside Branch, and the
 * planning-level radios above Advanced. Composing the parts is what keeps one
 * definition of a task's fields for both surfaces — see
 * `docs/dev/orchestrator-ui.md`, "Starting new work".
 */
export function TaskFields({
  draft,
  onChange,
  project,
  taskId,
  bucket,
}: {
  draft: TaskDraft;
  onChange: (patch: Partial<TaskDraft>) => void;
  project: string;
  /** The task being edited, excluded from its own follows list. */
  taskId: TaskId;
  /** Groups this task's images in the task repo. */
  bucket: string;
}) {
  const skills = useTaskSkills(project);
  return (
    <>
      <TaskTitleField draft={draft} onChange={onChange} />
      <Field label="Status">
        {(id) => (
          <select
            id={id}
            value={draft.status}
            onChange={(e) => onChange({ status: e.target.value as TaskStatus })}
          >
            {TASK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusWords(s)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <TaskContentField draft={draft} onChange={onChange} project={project} bucket={bucket} />
      <TaskSensitiveField draft={draft} onChange={onChange} />
      <Field label="Branch">
        {(id) => (
          <input
            id={id}
            value={draft.branch}
            onChange={(e) => onChange({ branch: e.target.value })}
          />
        )}
      </Field>
      <PlanningLevelField
        command={draft.command}
        mode={draft.mode}
        skills={skills}
        onChange={(fields) => onChange(fields)}
      />
      <TaskAdvancedFields
        draft={draft}
        onChange={onChange}
        project={project}
        skills={skills}
        taskId={taskId}
      />
    </>
  );
}

/**
 * The task's title.
 *
 * Its own part, because new work shows a title without a content field: its
 * prose field is the content, so rendering both would ask for the same text
 * twice.
 */
export function TaskTitleField({
  draft,
  onChange,
}: {
  draft: TaskDraft;
  onChange: (patch: Partial<TaskDraft>) => void;
}) {
  return (
    <Field label="Title">
      {(id) => (
        <input id={id} value={draft.title} onChange={(e) => onChange({ title: e.target.value })} />
      )}
    </Field>
  );
}

/** The task's content, with its own attach control. */
export function TaskContentField({
  draft,
  onChange,
  project,
  bucket,
}: {
  draft: TaskDraft;
  onChange: (patch: Partial<TaskDraft>) => void;
  project: string;
  /** Groups this task's images in the task repo. */
  bucket: string;
}) {
  const [attached, setAttached] = useState<Attachment[]>([]);

  return (
    <Field label="Content">
      {(id) => (
        <AttachField
          project={project}
          bucket={bucket}
          attached={attached}
          onAttach={(a) => {
            setAttached((was) => [...was, a]);
            // Appended to the content, not held beside it: the content is what
            // the task stores and what `build_prompt` sends, so a ref outside
            // it would never reach the agent. It also keeps `changed()`'s
            // shallow diff comparing strings.
            onChange({
              content: draft.content ? `${draft.content}\n\n${a.markdown}` : a.markdown,
            });
          }}
          onRemove={(image) => {
            setAttached((was) => was.filter((w) => w.url !== image.url));
            onChange({ content: withoutRef(draft.content, image) });
          }}
        >
          <TextArea
            grow
            id={id}
            rows={1}
            value={draft.content}
            onChange={(e) => onChange({ content: e.target.value })}
          />
        </AttachField>
      )}
    </Field>
  );
}

/**
 * Whether the task is sensitive: the switch under the content that holds its attachments.
 *
 * It shows only when the content holds an attachment ref, or when the task is already
 * sensitive, so the user can turn the flag off. Removing the last attachment does not reset it.
 */
export function TaskSensitiveField({
  draft,
  onChange,
}: {
  draft: TaskDraft;
  onChange: (patch: Partial<TaskDraft>) => void;
}) {
  if (!draft.sensitive && !hasAttachmentRef(draft.content)) return null;
  return (
    <div className={styles.sensitive}>
      <Toggle
        label="Sensitive attachments"
        on={draft.sensitive}
        onChange={(sensitive) => onChange({ sensitive })}
      />
      <p className={styles.help}>
        Deletes attachments and agent transcripts for good, once the task is done or cancelled.
      </p>
    </div>
  );
}

/**
 * The fields folded into Advanced: command, mode, priority, model, follows and, for New work,
 * followed by.
 *
 * New work renders this below its planning-level radios, which read the same command and mode
 * two ways, so editing either here re-derives the level. New work passes no `taskId`, so no
 * task is left out of the follows options. Only New work passes `followedBy`.
 *
 * A field that is not a new task's default shows while Advanced is folded: see "Advanced,
 * folded" in `docs/dev/orchestrator-ui.md`.
 */
export function TaskAdvancedFields({
  draft,
  onChange,
  project,
  skills,
  taskId,
  followedBy,
}: {
  draft: TaskDraft;
  onChange: (patch: Partial<TaskDraft>) => void;
  project?: string;
  /** The task skills of the task's project, which Command offers too. */
  skills: readonly TaskSkill[];
  taskId?: TaskId;
  /** The tasks that will follow the new task. Only New work passes it. */
  followedBy?: { value: TaskId[]; onChange: (followedBy: TaskId[]) => void };
}) {
  const [open, setOpen] = useState(false);
  // `row`: the field shares one row with the other `row` fields while Advanced is open.
  const fields: { key: string; showsFolded: boolean; row?: true; node: ReactNode }[] = [
    {
      key: 'command',
      showsFolded: false,
      // Free-form in the notebook, so this offers the known ones and keeps
      // anything else typed. Empty runs the task itself.
      node: (
        <Field label="Command">
          {(id) => (
            <ComboBox
              id={id}
              value={draft.command}
              options={commandOptions(skills)}
              onChange={(command) => onChange({ command })}
            />
          )}
        </Field>
      ),
    },
    {
      key: 'mode',
      showsFolded: false,
      node: (
        <Field label="Mode">
          {(id) => <ModeSelect id={id} mode={draft.mode} onChange={(mode) => onChange({ mode })} />}
        </Field>
      ),
    },
    {
      key: 'priority',
      showsFolded: draft.priority !== DEFAULT_PRIORITY,
      node: (
        <Field label="Priority">
          {(id) => (
            <select
              id={id}
              value={draft.priority}
              onChange={(e) => onChange({ priority: e.target.value })}
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </Field>
      ),
    },
    {
      key: 'model',
      showsFolded: draft.model !== UNSET_MODEL,
      row: true,
      node: (
        <Field label="Model">
          {(id) => (
            <ModelSelect id={id} model={draft.model} onChange={(model) => onChange({ model })} />
          )}
        </Field>
      ),
    },
    {
      key: 'executeModel',
      showsFolded: draft.executeModel !== UNSET_MODEL,
      row: true,
      node: (
        <Field label="Execute Model">
          {(id) => (
            <ExecuteModelSelect
              id={id}
              model={draft.executeModel}
              onChange={(executeModel) => onChange({ executeModel })}
            />
          )}
        </Field>
      ),
    },
    {
      key: 'follows',
      showsFolded: draft.follows.length > 0,
      node: (
        <TaskFollowsField
          follows={draft.follows}
          onChange={(follows) => onChange({ follows })}
          project={project ?? ''}
          taskId={taskId}
          exclude={followedBy?.value}
        />
      ),
    },
    ...(followedBy
      ? [
          {
            key: 'followedBy',
            showsFolded: followedBy.value.length > 0,
            node: (
              <TaskFollowsField
                label="Followed by"
                follows={followedBy.value}
                onChange={followedBy.onChange}
                project={project ?? ''}
                exclude={draft.follows}
              />
            ),
          },
        ]
      : []),
  ];
  const plain = (f: (typeof fields)[number]) => <Fragment key={f.key}>{f.node}</Fragment>;
  const rowed = fields.filter((f) => f.row);
  return (
    <>
      <details
        className={styles.advanced}
        open={open}
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary>
          {actionIcon('disclose', styles.chevron)}
          Advanced
        </summary>
        {open &&
          fields.map((f) =>
            !f.row ? (
              plain(f)
            ) : f === rowed[0] ? (
              <div key="row" className={styles.row}>
                {rowed.map(plain)}
              </div>
            ) : null,
          )}
      </details>
      {!open && fields.filter((f) => f.showsFolded).map(plain)}
    </>
  );
}

/**
 * Every task a task list may name, as a multi-select: the tasks of its own project first, then
 * the open tasks of every other project, by project. A task already named stays listed, so its
 * chip keeps its label. Excludes `taskId`, when given, as a task cannot follow itself, and each
 * id in `exclude`: a task in both of New work's lists would make a cycle.
 *
 * Follows and New work's Followed by both use it. Its writes are `followsAfterConnect` and
 * `followsAfterDisconnect`.
 */
export function TaskFollowsField({
  follows,
  onChange,
  project,
  taskId,
  exclude = [],
  label = 'Follows',
}: {
  follows: TaskId[];
  onChange: (follows: TaskId[]) => void;
  project: string;
  /** The task being edited, left out of the options. New work has none. */
  taskId?: TaskId;
  /** Ids the other list of New work names. */
  exclude?: TaskId[];
  label?: string;
}) {
  const { world } = useWorld();
  const all = Object.values(world.tasks).filter((t) => t.id !== taskId && !exclude.includes(t.id));
  const siblings = all.filter((t) => t.project === project);
  const elsewhere = all
    .filter((t) => t.project !== project && (!isTerminal(t) || follows.includes(t.id)))
    .sort((a, b) => a.project.localeCompare(b.project));
  const options: ComboOption[] = [...siblings, ...elsewhere].map((t) => ({
    value: t.id,
    label: t.title,
  }));

  // Diffed against the current list and routed through the same
  // connect/disconnect helpers the canvas wire uses, rather than writing
  // `next` straight through — see the docstring above for why the two paths
  // must agree on what a change means.
  const change = (next: string[]) => {
    let result = follows;
    for (const id of follows) if (!next.includes(id)) result = followsAfterDisconnect(result, id);
    for (const id of next) if (!follows.includes(id)) result = followsAfterConnect(result, id);
    onChange(result);
  };

  return (
    // `Field` ties the label by id: the chips sit between the label and the
    // field, so a wrapping label would fold their text into its name.
    <Field label={label}>
      {(id) => <MultiComboBox id={id} value={follows} options={options} onChange={change} />}
    </Field>
  );
}

/** The permission mode a session launches under. */
export function ModeSelect({
  id,
  mode,
  onChange,
  modes = MODES,
}: {
  id?: string;
  mode: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  /** The modes on offer, for work that cannot run under all of them. */
  modes?: readonly PermissionMode[];
}) {
  return (
    <select id={id} value={mode} onChange={(e) => onChange(e.target.value as PermissionMode)}>
      {modes.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
    </select>
  );
}

/** The model a session runs under. A stored model outside `MODELS` is offered too. */
export function ModelSelect({
  id,
  model,
  onChange,
}: {
  id?: string;
  model: string;
  onChange: (model: string) => void;
}) {
  const offered: readonly string[] = [UNSET_MODEL, ...MODELS];
  return (
    <select id={id} value={model} onChange={(e) => onChange(e.target.value)}>
      {(offered.includes(model) ? offered : [...offered, model]).map((m) => (
        <option key={m} value={m}>
          {m === UNSET_MODEL ? 'not set' : m}
        </option>
      ))}
    </select>
  );
}

/**
 * The model an execute session switches to on plan approval. Unset means no
 * switch — the session keeps the plan's model. A stored model outside
 * `EXECUTE_MODELS` is offered too.
 */
export function ExecuteModelSelect({
  id,
  model,
  onChange,
}: {
  id?: string;
  model: string;
  onChange: (model: string) => void;
}) {
  const offered: readonly string[] = [UNSET_MODEL, ...EXECUTE_MODELS];
  return (
    <select id={id} value={model} onChange={(e) => onChange(e.target.value)}>
      {(offered.includes(model) ? offered : [...offered, model]).map((m) => (
        <option key={m} value={m}>
          {m === UNSET_MODEL ? '(Same as plan)' : m}
        </option>
      ))}
    </select>
  );
}
