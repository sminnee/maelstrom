import { useEffect, useMemo, useState } from 'react';
import { withoutRef, type Attachment } from '../api/attachments';
import { AttachField } from '../ui/AttachField';
import { useStartAgent } from '../api/agents';
import { useProject, useProjects, useTaskSkills } from '../api/projects';
import { useCreateLinearTask } from '../api/linear';
import { useComms } from '../api/comms';
import { useCreateTask, useInferTask, useUpdateTask } from '../api/tasks';
import { followsAfterConnect } from '../selectors/follows';
import type { TaskId } from '../protocol/ids';
import { useWorld } from '../api/useWorld';
import type { PermissionMode } from '../protocol/modes';
import { MODES } from '../protocol/modes';
import { DEFAULT_MODEL, UNSET_MODEL } from '../protocol/models';
import type { PlanningFields } from '../protocol/planningLevel';
import { fieldsForLevel } from '../protocol/planningLevel';
import { projectsInView } from '../selectors/projectsInView';
import type { TaskDraft } from '../tasklist/TaskFields';
import {
  ExecuteModelSelect,
  ModeSelect,
  ModelSelect,
  TaskAdvancedFields,
  TaskSensitiveField,
  TaskTitleField,
} from '../tasklist/TaskFields';
import type { TaskSkill } from '../protocol/entities';
import { useWorktrees } from '../api/worktrees';
import { useAppStore } from '../store/store';
import { useLoc } from '../nav/useNav';
import { useNewWork } from '../nav/useOverlays';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { ComboBox } from '../ui/ComboBox';
import { Dialog, DialogFooter, DialogHeader } from '../ui/Dialog';
import { LinearFields } from './LinearFields';
import { PlanningLevelField } from '../tasklist/PlanningLevelField';
import { ProjectField } from './ProjectField';
import { Spinner } from '../ui/Spinner';
import { SplitButton } from '../ui/SplitButton';
import { hostOptions, START, useHostChoices } from '../session/useLaunchOptions';
import { retainedKey } from '../ui/retained';
import { TextArea } from '../ui/TextArea';
import { useRetained } from '../ui/useRetained';
import { Field } from '../ui/Field';
import { SegmentedControl } from '../ui/SegmentedControl';
import fields from '../tasklist/TaskFields.module.css';
import styles from './NewWork.module.css';

/**
 * What the user is starting: a task in the notebook, an agent tied to none, an
 * investigation, or a Linear issue to plan.
 *
 * `investigate` is a free agent told not to change code -- see `CONTEXT.md`.
 *
 * `linear` is offered only for a project that names a Linear team, and is the
 * one kind whose work is defined elsewhere. It is expected to go once the
 * notebook covers the same ground -- see `docs/dev/orchestrator-ui.md`.
 */
type Kind = 'task' | 'agent' | 'investigate' | 'linear';

/**
 * Where the planning radios start: `regular`, which runs the task itself under
 * plan mode. The middle of the three, so the agent proposes before it edits
 * without a planning session being asked for.
 */
const DEFAULT_LEVEL_FIELDS = fieldsForLevel('regular');

/**
 * Where a Linear issue's planning radios start: `high`, which is what
 * `mael linear plan` writes with no flags.
 */
const LINEAR_LEVEL_FIELDS = fieldsForLevel('high');

/**
 * Everything the dialog captures, and the whole of what it holds.
 *
 * One value rather than a key per field, because the prose, its attachments and
 * their bucket only make sense together — see `useRetained`.
 *
 * The task's own fields are held as well: a typed title lost on a close is the
 * same loss the prose case guards against.
 */
interface Captured {
  project: string;
  kind: Kind;
  issue: string;
  draft: string;
  branch: string;
  mode: PermissionMode;
  model: string;
  executeModel: string;
  attached: Attachment[];
  /**
   * Groups this dialog's images in the task repo. Minted once and then held: a
   * re-minted bucket would send the next image to another directory, and would
   * stop `withoutRef` matching the refs already in the prose.
   */
  bucket: string;
  /** The task's own fields, as the one surface now shows them. */
  title: string;
  command: string;
  priority: string;
  taskMode: PermissionMode;
  taskModel: string;
  taskExecuteModel: string;
  sensitive: boolean;
  /** The comms a task is linked to as it is written: set by a comm's New task. */
  comms: string[];
  /** The tasks the new task follows: set by a task node's (+), or picked in Advanced. */
  follows: TaskId[];
  /**
   * The tasks that will follow the new task. A field of the dialog only: once the task is
   * written, each of these gets the new task's id added to its own `follows`.
   */
  followedBy: TaskId[];
  /**
   * A Linear issue's planning level. Apart from the task's, because the two
   * kinds start at different levels.
   */
  linearCommand: string;
  linearMode: PermissionMode;
  /** The prose the last comm seed wrote, so the next seed can tell it from the user's own. */
  seededDraft: string;
}

/**
 * A dialog with nothing in it yet.
 *
 * A free agent's own mode and model default here. A task starts at the `regular`
 * planning level and leaves its model unset: `docs/guide/planning.md` asks for
 * that on execute drafts, and Advanced is where one is chosen.
 */
const initialCaptured: Captured = {
  project: '',
  kind: 'task',
  issue: '',
  draft: '',
  branch: '',
  mode: MODES[0],
  model: DEFAULT_MODEL,
  executeModel: UNSET_MODEL,
  attached: [],
  bucket: '',
  title: '',
  command: DEFAULT_LEVEL_FIELDS.command,
  priority: 'medium',
  taskMode: DEFAULT_LEVEL_FIELDS.mode,
  taskModel: UNSET_MODEL,
  taskExecuteModel: UNSET_MODEL,
  sensitive: false,
  comms: [],
  follows: [],
  followedBy: [],
  linearCommand: LINEAR_LEVEL_FIELDS.command,
  linearMode: LINEAR_LEVEL_FIELDS.mode,
  seededDraft: '',
};

/** The modes an investigation offers -- see `CONTEXT.md`, "Investigation". */
const INVESTIGATE_MODES: readonly PermissionMode[] = ['auto', 'normal'];

/** A bucket for a dialog that has none held yet. */
const mintBucket = () => `draft-${Math.random().toString(36).slice(2, 10)}`;

/**
 * One form for every kind of new work — see `Kind`.
 *
 * One step: the prose and the task's own fields on the one surface, with a
 * Suggest button that fills the named fields from inference rather than a step
 * that gates on it. See `docs/dev/orchestrator-ui.md`.
 */
export function NewWork() {
  const { close } = useNewWork();
  const projects = useProjects();
  const worktrees = useWorktrees();
  const infer = useInferTask();
  const create = useCreateTask();
  const update = useUpdateTask();
  const start = useStartAgent();
  const plan = useCreateLinearTask();
  // The canvas view, read the way every other view reads it, so the project
  // radios follow the filter bar.
  const { world } = useWorld();
  const { filters } = useLoc();
  const inView = useMemo(() => projectsInView(world, filters), [world, filters]);

  const names = projects.data?.projects.map((p) => p.name) ?? [];
  // Everything the dialog captures, held as one value -- see `ui/useRetained.ts`.
  // The prose, its attachments and their bucket cannot be held separately: an
  // image's ref lives in the prose, and `withoutRef` matches on a ref that
  // embeds the bucket, so a re-minted bucket would make removing a thumbnail a
  // silent no-op and send the agent a link to an image it never got.
  const [captured, setCaptured, release] = useRetained(retainedKey.newWork(), initialCaptured);
  // A Followed by update the server refused, after the task itself was written.
  const [linkFailure, setLinkFailure] = useState<Error | null>(null);
  // What a surface opened the form on, laid over the held value and then
  // dropped. The rest of the draft stays: the prose typed earlier is still the
  // user's, whichever worktree the form was opened from.
  const seed = useAppStore((s) => s.ui.newWorkSeed);
  const clearSeed = useAppStore((s) => s.clearNewWorkSeed);
  // A comm's seed keeps prose the user typed; prose another comm seeded, untouched, goes. A comm
  // with no project keeps the held project. A filter seed sets only where the work goes. A new
  // project drops a held branch the seed does not name: it was another project's branch. A link
  // seed makes a task, and replaces both link lists: the prose stays.
  useEffect(() => {
    if (!seed) return;
    setCaptured((was) => {
      if (seed.kind === 'agent') return { ...was, ...seed };
      if (seed.kind === 'link')
        return {
          ...was,
          kind: 'task',
          project: seed.project,
          branch: seed.project !== was.project ? '' : was.branch,
          follows: seed.follows,
          followedBy: seed.followedBy,
        };
      if (seed.kind === 'filters')
        return {
          ...was,
          project: seed.project || was.project,
          branch: seed.branch || (seed.project && seed.project !== was.project ? '' : was.branch),
          comms: [...was.comms, ...seed.comms.filter((id) => !was.comms.includes(id))],
        };
      const own = was.draft.trim() !== '' && was.draft !== was.seededDraft;
      return {
        ...was,
        ...seed,
        project: seed.project || was.project,
        draft: own ? was.draft : seed.draft,
        seededDraft: own ? was.seededDraft : seed.draft,
      };
    });
    clearSeed();
  }, [seed, setCaptured, clearSeed]);
  const { kind, issue, draft, branch, mode, model, executeModel, attached } = captured;
  const { title, command, priority, taskMode, taskModel, taskExecuteModel } = captured;
  // One bucket for the dialog's whole life. State with a
  // lazy initialiser, so it is settled once on mount: an expression like
  // `held || mintBucket()` in the render yields a new directory every pass until
  // one is committed, and the server refuses an upload with no bucket at all.
  // `useRetained` reads storage in its own initialiser, so a held bucket is
  // already here to be reused rather than replaced.
  const [bucket] = useState(() => captured.bucket || mintBucket());
  const patch = (fields: Partial<Captured>) => setCaptured((was) => ({ ...was, ...fields }));
  // A held project the world no longer has is dropped rather than carried: the
  // fallback below picks the *first* project, so a stale name would silently
  // write the work against a different one.
  const project = captured.project && names.includes(captured.project) ? captured.project : '';
  // Nothing chosen falls to the one project in view, else the first the world
  // has -- so the radios open on something legal rather than on none.
  const offered = inView.length > 0 ? inView : names;
  const chosen = project || offered[0] || '';
  // Only a project that names a Linear team can plan a Linear issue.
  const hasLinear = useProject(chosen)?.hasLinear ?? false;
  const skills = useTaskSkills(chosen);
  // A project change can take the chosen kind off the board, so the form falls
  // back to the one every project has rather than sitting on a dead kind.
  const showing: Kind = kind === 'linear' && !hasLinear ? 'task' : kind;
  const setDraft = (next: string | ((was: string) => string)) => {
    setLinkFailure(null);
    setCaptured((was) => ({
      ...was,
      draft: typeof next === 'function' ? next(was.draft) : next,
    }));
  };

  /**
   * The task as the fields hold it. The prose is the content: it is what the
   * notebook stores and what `build_prompt` sends.
   */
  const task: TaskDraft = {
    title,
    content: draft,
    // New work has no status to choose: a created task always starts in
    // `todo`, and Advanced offers no control that would change it here.
    status: 'todo',
    branch,
    command,
    mode: taskMode,
    priority,
    model: taskModel,
    executeModel: taskExecuteModel,
    follows: captured.follows,
    sensitive: captured.sensitive,
  };
  const patchTask = (fields: Partial<TaskDraft>) =>
    setCaptured((was) => ({
      ...was,
      ...(fields.title !== undefined ? { title: fields.title } : {}),
      ...(fields.content !== undefined ? { draft: fields.content } : {}),
      ...(fields.branch !== undefined ? { branch: fields.branch } : {}),
      ...(fields.command !== undefined ? { command: fields.command } : {}),
      ...(fields.mode !== undefined ? { taskMode: fields.mode } : {}),
      ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
      ...(fields.model !== undefined ? { taskModel: fields.model } : {}),
      ...(fields.executeModel !== undefined ? { taskExecuteModel: fields.executeModel } : {}),
      ...(fields.follows !== undefined ? { follows: fields.follows } : {}),
      ...(fields.sensitive !== undefined ? { sensitive: fields.sensitive } : {}),
    }));

  // The branches on offer are those with a worktree already open in the
  // chosen project. Anything else typed is kept: a branch with no worktree
  // gets one provisioned on the way.
  const branches = useMemo(
    () =>
      (worktrees.data?.worktrees ?? [])
        .filter((w) => w.project === chosen && !w.isClosed && w.branch)
        .map((w) => w.branch),
    [worktrees.data, chosen],
  );

  const mainBranch =
    worktrees.data?.worktrees.find((w) => w.project === chosen && w.nato === '_main')?.branch ||
    'main';
  const investigateMode: PermissionMode = mode === 'plan' ? 'auto' : mode;

  // The submits, not Suggest: Suggest is an `AppButton` and shows its own wait.
  // A submit waits only for the server to take the work: the naming and the
  // launch run on as an operation, which the board and the console show.
  const busy = create.isPending || update.isPending || start.isPending || plan.isPending;
  // The error of the kind that is showing. React Query holds a mutation's
  // error until that same mutation runs again, so a fixed precedence would
  // let a refused start outlive the surface that raised it. Suggest's
  // inference is not here: the Suggest button says so on itself.
  const failure =
    showing === 'agent' || showing === 'investigate'
      ? start.error
      : showing === 'linear'
        ? plan.error
        : (create.error ?? linkFailure);

  /**
   * Name the work from its prose: a task's title and branch, or a free agent's
   * branch. The planning level and mode stay the user's pick.
   *
   * A button rather than a gate: the server names what a submit left empty,
   * so Suggest is for seeing the names first. The fields it fills stay
   * editable after it, as every other field is.
   */
  const suggest = async () => {
    const inferred = await infer.mutateAsync({ project: chosen, draft });
    // The kind as it is when the reply lands: the user can switch kind while
    // inference runs.
    setCaptured((was) => ({
      ...was,
      branch: inferred.branch,
      ...(was.kind === 'agent' ? {} : { title: inferred.title }),
    }));
  };

  // Each submit closes the dialog once the server has taken the work. An
  // empty name is sent empty: the server's operation names it, and the node
  // draws hatched in its cell while it does.
  const startFreeAgent = async () => {
    await start.mutateAsync({
      project: chosen,
      branch: branch.trim(),
      prompt: draft,
      mode,
      model,
      executeModel,
    });
    // Submitted, so the held copy is spent. Before the close, which unmounts the
    // dialog and would otherwise flush what is still in the field.
    release();
    close();
  };

  const startInvestigation = async () => {
    await start.mutateAsync({
      project: chosen,
      branch: branch.trim() || mainBranch,
      prompt: draft,
      mode: investigateMode,
      model,
      investigate: true,
    });
    release();
    close();
  };

  const hosts = useHostChoices();

  const planIssue = async (launch: boolean, host?: string) => {
    await plan.mutateAsync({
      project: chosen,
      issueId: issue,
      command: captured.linearCommand,
      mode: captured.linearMode,
      ...(launch ? { launch } : {}),
      ...(host ? { host } : {}),
    });
    release();
    close();
  };

  const writeTask = async (launch: boolean, host?: string) => {
    setLinkFailure(null);
    const created = await create.mutateAsync({
      project: chosen,
      title: task.title.trim(),
      branch: task.branch.trim(),
      content: task.content,
      command: task.command,
      mode: task.mode,
      priority: task.priority,
      model: task.model,
      executeModel: task.executeModel,
      ...(task.follows.length > 0 ? { follows: task.follows } : {}),
      ...(captured.comms.length > 0 ? { comms: captured.comms } : {}),
      ...(task.sensitive ? { sensitive: true } : {}),
      ...(launch ? { launch } : {}),
      ...(host ? { host } : {}),
    });
    // The task exists from here, so a refused link must not leave the draft for a second Save
    // to write again.
    // The updates run in order and are not rolled back, so the message names the links made.
    const linked: TaskId[] = [];
    for (const id of captured.followedBy) {
      try {
        await update.mutateAsync({
          taskId: id,
          fields: { follows: followsAfterConnect(world.tasks[id]?.follows ?? [], created.taskId) },
        });
      } catch (e) {
        release();
        const made = linked.length > 0 ? ` It now comes before ${linked.join(', ')}.` : '';
        const why = e instanceof Error ? e.message : String(e);
        setLinkFailure(
          new Error(`Created ${created.taskId}, but ${id} could not follow it: ${why}.${made}`),
        );
        return;
      }
      linked.push(id);
    }
    release();
    close();
  };

  return (
    <Dialog label="New work" onClose={() => close()}>
      <DialogHeader title="New work" onClose={() => close()} />

      <Capture
        names={names}
        inView={inView}
        project={chosen}
        setProject={(name) =>
          // The issue belongs to the project it was picked under, so it does
          // not survive a move to another one.
          patch({ project: name, issue: '' })
        }
        kind={showing}
        setKind={(next) => patch({ kind: next })}
        hasLinear={hasLinear}
        skills={skills}
        issue={issue}
        setIssue={(next) => patch({ issue: next })}
        linearCommand={captured.linearCommand}
        linearMode={captured.linearMode}
        setLinearLevel={(fields) =>
          patch({ linearCommand: fields.command, linearMode: fields.mode })
        }
        draft={draft}
        setDraft={setDraft}
        branch={branch}
        setBranch={(next) => patch({ branch: next })}
        branches={branches}
        model={model}
        setModel={(next) => patch({ model: next })}
        executeModel={executeModel}
        setExecuteModel={(next) => patch({ executeModel: next })}
        mode={showing === 'investigate' ? investigateMode : mode}
        setMode={(next) => patch({ mode: next })}
        mainBranch={mainBranch}
        bucket={bucket}
        attached={attached}
        onAttached={(a, at) =>
          // The bucket the image was actually uploaded under, so a first
          // attach keeps the one its ref embeds.
          setCaptured((was) => ({ ...was, bucket: at, attached: [...was.attached, a] }))
        }
        onRemoved={(image) =>
          setCaptured((was) => ({
            ...was,
            attached: was.attached.filter((w) => w.url !== image.url),
            draft: withoutRef(was.draft, image),
          }))
        }
        task={task}
        patchTask={patchTask}
        followedBy={captured.followedBy}
        setFollowedBy={(next) => patch({ followedBy: next })}
        onSuggest={suggest}
        busy={busy}
        comms={captured.comms}
        setComms={(next) => patch({ comms: next })}
      />

      {failure && (
        <p className={styles.error} role="alert" data-testid="new-work-error">
          {failure.message}
        </p>
      )}
      <DialogFooter
        aside={
          <>
            {/* An ordinary affordance of the field, not a remedy for a restore, so
                it is never conditional on one having happened. The corner close
                holds what was typed -- this is the explicit discard. */}
            <AppButton variant="quiet" icon={actionIcon('dismiss')} onClick={() => release()}>
              Clear
            </AppButton>
          </>
        }
      >
        {busy && <Spinner />}
        {showing === 'agent' || showing === 'investigate' ? (
          <AppButton
            variant="ink"
            icon={actionIcon('start')}
            disabled={busy || !chosen || !draft.trim()}
            onClick={() => (showing === 'agent' ? startFreeAgent() : startInvestigation())}
          >
            Start
          </AppButton>
        ) : showing === 'linear' ? (
          <>
            <AppButton
              disabled={busy || !issue.trim()}
              icon={actionIcon('save')}
              onClick={() => planIssue(false)}
            >
              Save
            </AppButton>
            <SplitButton
              variant="ink"
              menuLabel="Start on another host"
              disabled={busy || !issue.trim()}
              options={hostOptions(START, hosts, (host) => planIssue(true, host))}
            />
          </>
        ) : (
          // The prose is the only field a task needs: inference no longer gates
          // the submit, so both buttons sit on the one surface.
          <>
            <AppButton
              disabled={busy || !chosen || !draft.trim()}
              icon={actionIcon('save')}
              onClick={() => writeTask(false)}
            >
              Save
            </AppButton>
            <SplitButton
              variant="ink"
              menuLabel="Start on another host"
              disabled={busy || !chosen || !draft.trim()}
              options={hostOptions(START, hosts, (host) => writeTask(true, host))}
            />
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
}

/** The one surface: what the work is, where it runs, and the task's own fields. */
function Capture({
  names,
  inView,
  project,
  setProject,
  kind,
  setKind,
  hasLinear,
  skills,
  issue,
  setIssue,
  linearCommand,
  linearMode,
  setLinearLevel,
  draft,
  setDraft,
  branch,
  setBranch,
  branches,
  model,
  setModel,
  executeModel,
  setExecuteModel,
  mode,
  setMode,
  mainBranch,
  bucket,
  attached,
  onAttached,
  onRemoved,
  task,
  patchTask,
  followedBy,
  setFollowedBy,
  onSuggest,
  busy,
  comms,
  setComms,
}: {
  names: string[];
  /** The projects the canvas is drawing, which the radios offer. */
  inView: string[];
  project: string;
  setProject: (name: string) => void;
  kind: Kind;
  setKind: (kind: Kind) => void;
  hasLinear: boolean;
  /** The chosen project's task skills, which the Planning field offers. */
  skills: readonly TaskSkill[];
  issue: string;
  setIssue: (issue: string) => void;
  linearCommand: string;
  linearMode: PermissionMode;
  setLinearLevel: (fields: PlanningFields) => void;
  draft: string;
  setDraft: (draft: string) => void;
  branch: string;
  setBranch: (branch: string) => void;
  branches: string[];
  model: string;
  setModel: (model: string) => void;
  executeModel: string;
  setExecuteModel: (model: string) => void;
  mode: PermissionMode;
  setMode: (mode: PermissionMode) => void;
  /** The branch an investigation runs on when the field is empty. */
  mainBranch: string;
  bucket: string;
  attached: Attachment[];
  /** The image, and the bucket it was stored under, which the dialog then keeps. */
  onAttached: (attachment: Attachment, bucket: string) => void;
  onRemoved: (image: Attachment) => void;
  /** The task the fields below write, for the `task` kind. */
  task: TaskDraft;
  patchTask: (fields: Partial<TaskDraft>) => void;
  followedBy: TaskId[];
  setFollowedBy: (followedBy: TaskId[]) => void;
  /** Returns its promise, so the button it sits on can show the wait. */
  onSuggest: () => Promise<void>;
  busy: boolean;
  comms: string[];
  setComms: (comms: string[]) => void;
}) {
  // Document-global, so nothing else on the page may share them.
  const branchOptions = useMemo(() => branches.map((value) => ({ value })), [branches]);
  return (
    <>
      <ProjectField names={names} inView={inView} project={project} setProject={setProject} />

      <div className={styles.kind}>
        <SegmentedControl
          label="Kind"
          items={[
            { id: 'task', label: 'Task' },
            { id: 'agent', label: 'Free agent' },
            { id: 'investigate', label: 'Investigation' },
            // Only where a Linear team is configured. Everything else about
            // this kind is walled off in `LinearFields`.
            ...(hasLinear ? [{ id: 'linear' as const, label: 'Linear' }] : []),
          ]}
          pressed={kind}
          onPress={setKind}
        />
      </div>

      {kind === 'linear' && (
        <>
          <LinearFields project={project} issue={issue} setIssue={setIssue} />
          <PlanningLevelField
            command={linearCommand}
            mode={linearMode}
            skills={skills}
            onChange={setLinearLevel}
          />
        </>
      )}

      {/* Title first, matching the task editor's order — see
          `tasklist/TaskFields.tsx`. */}
      {kind === 'task' && <TaskTitleField draft={task} onChange={patchTask} />}
      {kind === 'task' && comms.length > 0 && <LinkedComms comms={comms} setComms={setComms} />}

      {kind !== 'linear' && (
        <Field label="What needs doing?">
          {(draftId) => (
            <AttachField
              project={project}
              bucket={bucket}
              attached={attached}
              onAttach={(a) => {
                onAttached(a, bucket);
                setDraft(draft ? `${draft}\n\n${a.markdown}` : a.markdown);
              }}
              onRemove={onRemoved}
            >
              <TextArea
                grow
                id={draftId}
                className={styles.draft}
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </AttachField>
          )}
        </Field>
      )}

      {/* A free agent has no task to derive a branch from, so it names one
          itself. A task's branch is its own field below. */}
      {kind === 'agent' && (
        <>
          <div className={styles.branchRow}>
            <Field label="Branch">
              {(id) => (
                <ComboBox id={id} value={branch} options={branchOptions} onChange={setBranch} />
              )}
            </Field>
            <AppButton
              icon={actionIcon('suggest')}
              disabled={busy || !draft.trim()}
              onClick={onSuggest}
            >
              Suggest
            </AppButton>
          </div>
          <Field label="Mode">
            {(id) => <ModeSelect id={id} mode={mode} onChange={setMode} />}
          </Field>
          <div className={fields.row}>
            <Field label="Model">
              {(id) => <ModelSelect id={id} model={model} onChange={setModel} />}
            </Field>
            <Field label="Execute Model">
              {(id) => (
                <ExecuteModelSelect id={id} model={executeModel} onChange={setExecuteModel} />
              )}
            </Field>
          </div>
        </>
      )}

      {/* No Suggest: the branch is not new work. */}
      {kind === 'investigate' && (
        <>
          <Field label="Branch">
            {(id) => (
              <ComboBox
                id={id}
                value={branch}
                options={branchOptions}
                onChange={setBranch}
                placeholder={mainBranch}
              />
            )}
          </Field>
          <div className={fields.row}>
            <Field label="Mode">
              {(id) => (
                <ModeSelect id={id} mode={mode} onChange={setMode} modes={INVESTIGATE_MODES} />
              )}
            </Field>
            <Field label="Model">
              {(id) => <ModelSelect id={id} model={model} onChange={setModel} />}
            </Field>
          </div>
        </>
      )}

      {/* The task's own fields, on the same surface as the prose. Composed from
          the editor's own parts, so the two cannot drift on what a task's
          fields are -- see `tasklist/TaskFields.tsx`. */}
      {kind === 'task' && (
        <>
          <TaskSensitiveField draft={task} onChange={patchTask} />
          <div className={styles.branchRow}>
            <Field label="Branch">
              {(id) => (
                <input
                  id={id}
                  value={task.branch}
                  onChange={(e) => patchTask({ branch: e.target.value })}
                />
              )}
            </Field>
            {/* Inference is slow and optional, so it is a button beside the
                field it fills rather than a step in the way. An `AppButton`,
                which owns the life of its click: the returned promise is what
                puts the wait on the control that started it. */}
            <AppButton
              icon={actionIcon('suggest')}
              disabled={busy || !draft.trim()}
              onClick={onSuggest}
            >
              Suggest
            </AppButton>
          </div>
          <PlanningLevelField
            command={task.command}
            mode={task.mode}
            skills={skills}
            onChange={(fields) => patchTask(fields)}
          />
          <TaskAdvancedFields
            draft={task}
            onChange={patchTask}
            project={project}
            skills={skills}
            followedBy={{ value: followedBy, onChange: setFollowedBy }}
          />
        </>
      )}
    </>
  );
}

/** The comms the task will be linked to, each with a way to drop the link before it is written. */
function LinkedComms({
  comms,
  setComms,
}: {
  comms: string[];
  setComms: (comms: string[]) => void;
}) {
  const titles = new Map((useComms().data?.comms ?? []).map((c) => [c.id, c.title]));
  return (
    <ul className={styles.comms} data-testid="new-work-comms">
      {comms.map((id) => (
        <li key={id}>
          Links to {id}
          {titles.has(id) && ` · ${titles.get(id)}`}
          <button
            type="button"
            className={styles.unlink}
            aria-label={`Do not link ${id}`}
            onClick={() => setComms(comms.filter((c) => c !== id))}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}
