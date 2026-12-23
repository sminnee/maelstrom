"""The wire types the orchestrator server serves the web UI, and their reducer.

The entity shapes are ``orchestrator-ui/src/protocol/`` — ``entities.ts``, ``transcript.ts``,
``attention.ts``, ``documents.ts`` — as ``TypedDict``s, in the wire's own
camelCase. Pure: no I/O, no clock. :func:`apply_event` is how the server's
world changes; the normaliser and ``agent_view`` reduce with it too.
``docs/dev/orchestrator-server.md`` documents what the routes serve.
"""

from collections.abc import Iterable
from typing import Any, Literal, NotRequired, TypedDict, cast

Phase = Literal["shaping", "planning", "executing", "finalising"]
TaskStatus = Literal[
    "todo", "in-progress", "built", "merged", "published", "cancelled", "template"
]
AgentStateName = Literal[
    "idle",
    "processing",
    "delegating",
    "background",
    "awaiting-permission",
    "awaiting-question",
    "awaiting-plan-review",
    "exited",
]


class TaskSkill(TypedDict):
    """A **Task skill**: one ``task_skills:`` entry of ``.maelstrom.yaml``."""

    label: str
    command: str
    mode: str


class ProjectLinkEntry(TypedDict):
    """One **Project link**."""

    label: str
    url: str


class Project(TypedDict):
    id: str
    name: str
    #: Whether ``linear.team_id`` is set in the project's ``.maelstrom.yaml``.
    hasLinear: bool
    #: The **Project warning** list. See ``CONTEXT.md``.
    warnings: list[str]
    #: The project's task skills, in config order.
    taskSkills: list[TaskSkill]
    #: The web URL of the project's repo, from ``remote.origin.url``.
    repoUrl: str | None
    #: The **Project link** list, from ``links:``, in config order.
    links: list[ProjectLinkEntry]


class ProjectDoc(TypedDict):
    """One doc of a **Doc section**: a repo-relative path and the title the tree shows."""

    path: str
    title: str


class DocSectionEntry(TypedDict):
    """One **Doc section** as the Docs tab reads it."""

    label: str
    layout: Literal["tree", "flat"]
    docs: list[ProjectDoc]


class ProjectDocs(TypedDict):
    """``GET /api/projects/{id}/docs``: the project's docs on ``_main`` at HEAD."""

    sections: list[DocSectionEntry]


#: The **Env state** in ``CONTEXT.md``.
EnvStateName = Literal["running", "partial", "stopped"]
PrMatch = Literal["", "match", "differ"]


class WorktreeServiceRow(TypedDict):
    """One per-worktree service. ``url`` is ``""`` unless it is web-facing."""

    name: str
    optional: bool
    running: bool
    url: str


class DeclaredSecretRow(TypedDict):
    """One **Declared secret** of a worktree: see ``DeclaredSecret`` in ``env.py``."""

    name: str
    services: list[str]
    optional: bool


class WorktreeEnv(TypedDict):
    """The worktree's env state, its services, and its Declared secrets.

    ``services`` is the declared ones in config order, or for a Procfile project
    its tracked services and a synthetic ``app``.
    """

    state: EnvStateName
    services: list[WorktreeServiceRow]
    #: Absent from a Remote host on an older release.
    secrets: NotRequired[list[DeclaredSecretRow]]
    #: The name of each **Shared service**, in config order. Absent from a Remote
    #: host on an older release.
    sharedServices: NotRequired[list[str]]


class LiveFeedbackParam(TypedDict):
    """One **Live feedback param**: the client's declaration, and its value.

    ``type`` is ``"boolean"``, the one type the server takes.
    """

    label: str
    type: str
    description: str
    value: bool


class LiveFeedbackService(TypedDict):
    """One dev server of the worktree with a **Live feedback** client connected.

    ``params`` is what the client last exposed, by param name. The
    orchestrator server writes it; ``list-all`` does not.
    """

    service: str
    params: dict[str, LiveFeedbackParam]


#: An unfinished **Gate job**'s state. ``stopping``: a cancel is stopping it.
#: ``orphaned``: the job process is gone, but commands it ran are not.
GateJobState = Literal["queued", "running", "stopping", "orphaned"]


class WorktreeGate(TypedDict):
    """The one **Gate job** a worktree shows."""

    jobId: str
    state: GateJobState
    #: The name of the gate that runs now, or ``None`` with none running.
    gate: str | None
    #: The place in tangier's queue, from 1; ``None`` once the job runs.
    queuePosition: int | None


class WorktreeMergeRequest(TypedDict):
    """The branch's current **Merge request**, as its worktree node shows it."""

    id: str
    #: ``<project>/<task id>``: the task the Merge request belongs to.
    task: str
    #: :data:`mael_domain.merge_request.Status`.
    status: str
    sha: str
    #: The submitted ``.drafts/pr.md`` text, which the Merge confirm shows.
    description: str
    #: The linked Build's detail: the failed gates and log, or the failed step.
    detail: str
    #: The running Build's **Gate job**, from its Build worktree; ``None``
    #: while no Build runs.
    gate: WorktreeGate | None


class Worktree(TypedDict):
    """One row of ``mael --json list-all``."""

    id: str
    project: str
    nato: str
    path: str
    branch: str
    isClosed: bool
    dirtyFiles: int
    localCommits: int
    prNumber: int | None
    #: Commits on the open pull request, or ``None`` with no PR.
    prCommits: int | None
    #: Commits pushed with no open pull request — what "remote branch commits"
    #: means for a branch waiting on a new one. ``cli.pr_display`` reads both,
    #: so the table and the chip agree on one reading.
    pushedCommits: int | None
    prUrl: str
    #: A :data:`mael_domain.github_model.PrState`, or ``""`` with no PR.
    prState: str
    prDraft: bool
    #: When the PR merged, ISO 8601; ``""`` with no PR or one still open.
    prMergedAt: str
    #: The **PR match**: ``"match"`` when the local ``HEAD`` is the PR head,
    #: ``"differ"`` when not, ``""`` with no open PR or an unknown head.
    prMatch: PrMatch
    #: **Stale PR state**: the last PR read failed, timed out or stood off,
    #: so the ``pr*`` fields are the last known state, not the current one.
    prStale: bool
    #: **Auto-merge** is on: GitHub merges the PR when it is ``ready``.
    prAutoMerge: bool
    #: The repository lets a PR turn **Auto-merge** on.
    prAutoMergeAllowed: bool
    #: The worktree's first web-facing port as a URL, or ``""`` with none.
    appUrl: str
    #: Whether something listens on ``appUrl``'s port. A port probe, not the
    #: tracked pid ``env`` reports, so it sees an app started by hand too.
    appRunning: bool
    env: WorktreeEnv
    sessionCount: int
    #: The ``cmux://`` link to the pane of the worktree's first terminal, or ``""`` with none.
    shellUrl: str
    #: The **SSH target** ``user@host:/path`` of the worktree, or ``""`` when
    #: the server has no ``dev_host``.
    sshTarget: str
    liveFeedback: list[LiveFeedbackService]
    #: The worktree's live **Gate job**, or ``None`` with none. The server
    #: overlays it from ``gateJobs``; see ``worktree_gates``.
    gate: WorktreeGate | None
    #: The branch's current **Merge request** in a ``merge: local`` project,
    #: or ``None``. The server overlays it from the Build queue.
    mergeRequest: WorktreeMergeRequest | None


class ChangedFile(TypedDict):
    """One **Dirty file**: its path and ``git status``'s letter, ``?`` when untracked."""

    path: str
    status: str


class BranchCommit(TypedDict):
    """One commit on a worktree's branch that ``main`` does not have."""

    sha: str
    shortSha: str
    subject: str
    #: The message after its subject line; ``""`` when there is none.
    body: str
    author: str
    #: ISO 8601, the author date.
    date: str
    filesChanged: int


class WorktreeChanges(TypedDict):
    """``GET /api/worktrees/{id}/changes``: what the Changes tab can show."""

    dirtyFiles: list[ChangedFile]
    #: Oldest first.
    commits: list[BranchCommit]


DiffLineKind = Literal["context", "add", "remove"]
FileDiffStatus = Literal["added", "modified", "deleted", "renamed"]


class DiffLine(TypedDict):
    kind: DiffLineKind
    text: str
    #: ``None`` on an added line.
    oldLine: int | None
    #: ``None`` on a removed line.
    newLine: int | None


class LineRange(TypedDict):
    """New-side lines ``start`` to ``end``, 1-based and inclusive.

    A range that holds no lines ends one before it starts: the hunk of a
    deleted file is ``{start: 1, end: 0}``.
    """

    start: int
    end: int


class LineSpan(TypedDict):
    """Consecutive lines of one file. Every line is context when it is not from a diff."""

    range: LineRange
    lines: list[DiffLine]


class DiffHunk(LineSpan):
    #: The ``@@ -a,b +c,d @@`` line as git wrote it.
    header: str


class FileDiff(TypedDict):
    """One file of ``GET /api/worktrees/{id}/diff``."""

    path: str
    #: The path before a rename, else ``None``.
    oldPath: str | None
    status: FileDiffStatus
    binary: bool
    additions: int
    deletions: int
    #: The file passed the line cap, so ``hunks`` holds its first lines only.
    truncated: bool
    #: The file's ``#!`` line, read only for a name with no extension, else ``None``.
    shebang: str | None
    #: A **Language server** reads the file, so a name in it can be followed.
    navigable: bool
    hunks: list[DiffHunk]


class FileGroup(TypedDict):
    """One **Diff group** of ``GET /api/worktrees/{id}/diff``, with its files."""

    name: str
    collapsed: bool
    #: The group's file paths, in diff order.
    paths: list[str]


class FileExcerpt(TypedDict):
    """``GET /api/worktrees/{id}/excerpt``: lines of one file on the new side of a rev."""

    rev: str
    path: str
    #: A **Language server** reads the file, so a name in it can be followed.
    navigable: bool
    #: The file's line count.
    total: int
    #: The range passed the line cap, so ``span`` holds its first lines only.
    truncated: bool
    #: Every line ``context``, with ``oldLine`` equal to ``newLine``.
    span: LineSpan


class CodeTarget(TypedDict):
    """One place a name is defined or used."""

    #: Relative to the worktree; absolute for a file outside it, such as typeshed.
    path: str
    #: The lines to pin: the **Fragment** that holds the name, else a window
    #: around it. Outside the rev, the name's own lines.
    range: LineRange
    #: The rev holds ``path``. A file outside the worktree, or one the rev does
    #: not track, such as one in ``.venv``, is in no rev.
    inRev: bool
    #: The 1-based line of the name. Absent: ``range.start``.
    anchor: NotRequired[int]
    #: The dotted name of the function, method or class that holds the name,
    #: such as ``Order.total``. Absent at module level.
    symbol: NotRequired[str]


DefinitionReason = Literal["ok", "no_server", "no_definition", "no_references"]


class Definition(TypedDict):
    """``GET /api/worktrees/{id}/definition``: where a name is defined, and its uses when the click is on the definition."""

    rev: str
    targets: list[CodeTarget]
    #: Each use of the name in the rev, when the click is on its definition.
    #: ``None`` when the click is on a use.
    references: list[CodeTarget] | None
    #: The references past the cap, which ``references`` leaves out.
    moreReferences: NotRequired[int]
    #: ``no_server``: no **Language server** reads the file. ``no_definition``:
    #: the server found none. ``no_references``: the click is on the
    #: definition, and the rev holds no use of it.
    reason: DefinitionReason


class FileList(TypedDict):
    """``GET /api/worktrees/{id}/tree``: every file path on the new side of a rev."""

    rev: str
    paths: list[str]


class FileVersions(TypedDict):
    """``GET /api/worktrees/{id}/file``: one file on each side of a rev."""

    rev: str
    path: str
    #: ``None`` when the file is added, binary, or past the size cap.
    old: str | None
    #: ``None`` when the file is deleted, binary, or past the size cap.
    new: str | None
    #: A side passed the size cap, so its text was dropped.
    truncated: bool


class ChangeComment(TypedDict):
    """One comment of ``POST /api/worktrees/{id}/comments``. See CONTEXT.md."""

    #: Made by the client, which keys its own list on it.
    id: str
    #: ``uncommitted``, ``branch`` or a commit sha, as the diff route names it.
    rev: str
    path: str
    #: ``old`` only when no selected row has a new line number.
    side: Literal["new", "old"]
    startLine: int
    endLine: int
    #: The selected rows, each with its sign, as the user saw them.
    lines: list[str]
    body: str


class TaskLogEntry(TypedDict):
    ts: str
    text: str


#: How far a merge has reached one deploy environment.
EnvLandingState = Literal["landed", "not_yet", "unknown"]


class TaskLanding(TypedDict):
    """A done task's **Landing**: the highest step it reached, and each env's state.

    ``envs`` names each deploy step the project deploys to. It is empty for a
    task with no Registered PR, which has nothing to land.
    """

    status: str
    envs: dict[str, EnvLandingState]


class TaskSession(TypedDict):
    """One of a task's agent sessions: the harness's own id, and the harness."""

    id: str
    harness: str


class LinkedPr(TypedDict):
    """One Registered PR of a task. ``url`` is ``""`` when none was given."""

    number: int
    url: str


class Task(TypedDict):
    """A task file's frontmatter plus the fields the server derives.

    ``id`` is the wire id, ``<project>/<notebook id>``; ``notebookId`` is the
    bare id the notebook itself uses.
    """

    id: str
    notebookId: str
    project: str
    title: str
    status: str
    command: str
    mode: str
    branch: str
    parent: str
    follows: list[str]
    priority: str
    model: str
    executeModel: str
    #: The Registered PRs, oldest first. See docs/specs/tasks/CONTEXT.md, "Registered PR".
    prs: list[LinkedPr]
    #: The work after the merge; ``""`` for none. See docs/specs/tasks/CONTEXT.md, "Post-merge work".
    postMerge: str
    #: See docs/specs/tasks/CONTEXT.md, "Sensitive task".
    sensitive: bool
    #: Whether the status is one the task counts as done. See docs/specs/tasks/CONTEXT.md, "Done".
    done: bool
    content: str
    log: list[TaskLogEntry]
    created: str
    updated: str
    actionable: bool
    #: When the task's first agent started, ISO 8601; ``""`` when none has.
    #: Unlike an agent's, it outlives the agent.
    startedAt: str
    #: ``None`` until the task is built.
    landing: TaskLanding | None
    #: The ids of the comms the task feeds, such as ``c3``. Global, so bare.
    comms: list[str]
    #: A template's cron schedule, and what else fires it. See docs/specs/tasks/CONTEXT.md, "Trigger".
    schedule: str
    trigger: str
    #: When a template last fired, ISO 8601; ``""`` when it never has.
    lastRun: str
    #: The schedule zone the cron is read in, as a label, such as
    #: ``Pacific/Auckland``. ``""`` for a task with no ``schedule``.
    scheduleZone: str
    #: The task's sessions, oldest first. See docs/specs/tasks/CONTEXT.md, "Task session id".
    sessions: list[TaskSession]


class TaskRow(TypedDict):
    """A task as the task list carries it: every field but ``content`` and ``log``.

    The list holds every task in every project, so the two fields that hold
    prose stay behind ``GET /api/tasks/{project}/{id}``.
    """

    id: str
    notebookId: str
    project: str
    title: str
    status: str
    command: str
    mode: str
    branch: str
    parent: str
    follows: list[str]
    priority: str
    model: str
    executeModel: str
    prs: list[LinkedPr]
    postMerge: str
    sensitive: bool
    done: bool
    created: str
    updated: str
    actionable: bool
    startedAt: str
    landing: TaskLanding | None
    comms: list[str]
    schedule: str
    trigger: str
    lastRun: str
    scheduleZone: str
    sessions: list[TaskSession]


#: Where a follower of a task just done stands. ``running``: an agent is live
#: on it. ``resume``: it is ``in-progress`` with no live agent, and the build
#: of every task it follows has ended, so the user resumes it. ``waiting``: as
#: ``resume``, but it still follows a task whose build has not ended. ``next``: a ``todo`` task that
#: ``mael task next --run`` would start.
FollowerState = Literal["running", "resume", "waiting", "next"]


class TaskFollower(TypedDict):
    """A task that follows a task just done, and where it stands."""

    id: str
    title: str
    state: FollowerState


class StatusMoved(TypedDict, total=False):
    """The reply to a status move. Each key is absent when it has nothing to say.

    ``status`` is the status the task moved to: the ``done`` verb resolves to
    one. ``actionLines`` are what the status actions reported, such as a Linear
    move. ``follower`` is set only for a move to a done status.
    """

    status: str
    actionLines: list[str]
    follower: TaskFollower


class CostStage(TypedDict):
    """One milestone: what the agent had spent, and what the stage cost."""

    name: str
    at: str
    #: Whether the name is one the flow declares. A name outside it is reported
    #: as the agent wrote it, so a typo is visible rather than silently lost.
    recognised: bool
    #: Own and subagent tokens by this stage, summed.
    total_tokens: int
    #: What this stage alone consumed, own and subagent.
    delta_tokens: int
    own_delta: int
    subagent_delta: int
    cost_delta: float


class AgentCost(TypedDict):
    """One agent's spend, and the stages it passed through."""

    agent_id: str
    own_tokens: int
    subagent_tokens: int
    #: The tree's total: the two figures above, summed. They are disjoint.
    total_tokens: int
    cost_usd: float
    #: Always ``True``: the dollar figure covers the agent's own requests and
    #: not its subagents'. A ``--json`` reader reads it rather than assuming.
    cost_is_parent_only: bool
    stages: list[CostStage]


class TaskMarkdown(TypedDict):
    """A task as the Task tracker renders it: ``GET /api/tasks/{project}/{id}/markdown``.

    ``updated`` is the task's updated time. ``mael task edit`` sends it back
    with the edited text, so the server can refuse a save over a later change.
    """

    markdown: str
    updated: str


class MarkdownSaved(TypedDict):
    """The reply to a whole-text save. ``changed`` is false when the text was the same."""

    changed: bool


class NextTask(TypedDict):
    """The reply to ``GET /api/tasks/next``: the wire id, or ``None`` when no task can start."""

    taskId: str | None


class WikiPageRow(TypedDict):
    """One page of the Wiki in ``GET /api/wiki``."""

    path: str
    description: str


class TextTable(TypedDict):
    """A table the server made for a terminal: ``GET /api/comms/landings``.

    Each row maps a column to its cell.
    """

    columns: list[str]
    rows: list[dict[str, str]]


class TaskDetail(Task):
    """A task as ``GET /api/tasks/{project}/{id}`` carries it.

    ``displayContent`` is ``content`` with each attachment ref made a URL the
    browser can fetch. ``content`` stays raw, because an edit saves it back.
    """

    displayContent: str


#: The ``Task`` fields a ``TaskRow`` leaves out.
TASK_DETAIL_FIELDS = ("content", "log")


def task_row(task: Task) -> TaskRow:
    return cast(TaskRow, {k: v for k, v in task.items() if k not in TASK_DETAIL_FIELDS})


class CommItem(TypedDict):
    """One step a **Comm update** reports: the wire task, and the step it reached."""

    taskId: str
    step: str


class CommUpdate(TypedDict):
    """One **Comm update** on the wire. See ``docs/specs/tasks/CONTEXT.md``, "Comm update".

    ``state`` is ``draft`` or ``sent``; ``sentAt`` is ``""`` while a draft.
    """

    id: str
    commId: str
    createdAt: str
    items: list[CommItem]
    content: str
    state: Literal["draft", "sent"]
    sentAt: str


class Comm(TypedDict):
    """One **Comm** on the wire. See ``docs/specs/tasks/CONTEXT.md``, "Comm".

    ``taskIds`` are the wire ids of the tasks that name it in their ``comms``.
    ``closedAt`` is ``""`` while the comm is open. ``category`` is free text;
    ``project`` is the project a task made from the comm goes to, or ``""``.
    ``codename`` is the **Comm codename**, or ``""`` before one is made.
    ``queued`` are the steps of those tasks no update holds yet, and
    ``updates`` are its updates, oldest first.
    """

    id: str
    title: str
    content: str
    recipients: list[str]
    createdAt: str
    closedAt: str
    category: str
    project: str
    codename: str
    taskIds: list[str]
    queued: list[CommItem]
    updates: list[CommUpdate]


class OperationStep(TypedDict):
    """One **Step** of an **Operation**, as the wire carries it.

    ``state`` is ``pending``, ``running``, ``done``, ``refused`` or ``failed``.
    ``words`` is the refusal or the error, and ``""`` otherwise. The step's log
    lines are a separate read: ``GET /api/operations/{id}/log``.
    """

    name: str
    words: str
    state: str
    startedAt: str | None
    endedAt: str | None


class Operation(TypedDict):
    """One **Operation** on the wire. See ``CONTEXT.md``, "Operation".

    ``kind`` names what runs: ``close``, ``shelve``, ``trash``, ``delete``,
    ``sync``, ``merge``, ``env``, ``dismiss``, ``terminate``, ``resume``,
    ``launch``, ``start``, ``create`` or ``plan``. ``state`` is ``running``,
    ``done``, ``refused`` or ``failed``. ``words`` is what a person reads: the
    work while it runs, and the refusal or the error once it ended badly.
    ``seen`` is ``False`` while an operation that ended badly is **Unseen**.

    ``project`` gives an **Opening node** its lane before any task, agent or
    worktree exists. ``worktreeId``, ``taskId`` and ``agentId`` are ``None``
    until the operation knows them: a launch learns its worktree when it opens.
    """

    id: str
    kind: str
    project: str
    worktreeId: str | None
    taskId: str | None
    agentId: str | None
    words: str
    state: str
    startedAt: str
    endedAt: str | None
    seen: bool
    steps: list[OperationStep]


class BackgroundShell(TypedDict):
    """One background shell an agent runs: the task id and its ``Bash`` description."""

    id: str
    description: str


class Agent(TypedDict):
    """``build_agent_row`` plus what links the agent to the rest of the world.

    ``parent`` is ``""`` for a top-level agent and the parent's id for a
    subagent, whose ``id`` is dotted (``X.1``). ``description`` is what the
    parent asked a subagent to do; a top-level agent has none.
    """

    id: str
    parent: str
    description: str
    state: str
    session: str
    cwd: str
    model: str
    permissionMode: str
    waitingOn: str
    lastMessage: str
    lastMessageAt: str
    #: What the agent said it is doing, from the ``<note>`` it wrote. Empty for
    #: a subagent, which writes none, and for an agent that has written none.
    lastNote: str
    #: When the agent wrote that note, ISO 8601; ``""`` until it writes one.
    lastNoteAt: str
    #: When the orchestrator started the agent, or first saw one it did not
    #: start, ISO 8601; ``""`` with no Agent record. A resume keeps it.
    startedAt: str
    costUsd: float
    #: Tokens the session has consumed, summed over its turns: how much work it
    #: has done. Not how full its context is — a turn re-reads its prompt from
    #: cache each request, so this counts the same context again and again and
    #: runs past any window. :attr:`contextTokens` is the figure for that.
    totalTokens: int
    #: What this agent's subagents have consumed, summed. Disjoint from
    #: :attr:`totalTokens`, which is the agent's own; their sum is the tree's.
    #: Carried here rather than summed from the subagent entities, because an
    #: evicted subagent leaves the host's ``list`` and its tokens were spent.
    subagentTokens: int
    #: What the agent's prompt last held, off the newest ``assistant`` event: a
    #: level, not a total, so it falls when the agent compacts. This is what a
    #: reader deciding whether to compact wants.
    contextTokens: int
    #: When the agent's newest model request was made, ISO 8601, off its
    #: newest ``assistant`` event; ``""`` before the first. The prompt cache
    #: lives an hour from it. A resume keeps it until the next request.
    lastRequestAt: str
    taskId: str
    project: str
    worktreeId: str
    exitCode: int | None
    pendingRequestIds: list[str]
    #: The child's pid while it is alive, so the UI can name the process.
    pid: int | None
    #: The background shells running now, oldest first. Empty for a subagent.
    backgroundShells: list[BackgroundShell]
    #: The harness that runs the agent: ``claude`` or ``codex``.
    harness: str
    #: The host whose **Id prefix** the agent's id carries; ``""`` for a bare id.
    host: str
    #: The **Parent server** of a **Delegated agent**: the orchestrator that holds its
    #: task. ``""`` when the agent's task is on the server that runs it.
    parentUrl: str
    #: Whether the agent is the **Foreman**.
    foreman: bool


class LoginFact(TypedDict):
    """One row of a **Login prompt**: what the approval covers."""

    label: str
    value: str


class LoginDetail(TypedDict):
    """What a ``login`` **Attention item** shows: see "Login prompt" in CONTEXT.md."""

    kind: Literal["login"]
    title: str
    #: Who to log in as; ``""`` when the project config gives no text.
    loginAs: str
    facts: list[LoginFact]
    #: The page to open; ``https`` only.
    url: str
    code: str
    #: When the code expires, and the server clears the item.
    expiresAt: str


class UnlockStart(TypedDict):
    """One environment start that waits on an **Unlock prompt**."""

    worktreeId: str
    project: str
    nato: str
    #: ``start`` or ``restart``.
    action: str
    #: ``None`` for the whole environment.
    service: str | None


class UnlockDetail(TypedDict):
    """What a ``secret_unlock`` item shows: see "Unlock prompt" in CONTEXT.md."""

    kind: Literal["secret_unlock"]
    #: Each start the locked store refused, oldest first.
    starts: list[UnlockStart]


class Attention(TypedDict):
    id: str
    kind: str
    agentId: str | None
    taskId: str | None
    documentId: str | None
    requestId: str | None
    summary: str
    raisedAt: str
    clearedAt: str | None
    #: A **Server prompt**'s detail, tagged by its kind. Only a Server prompt has it.
    prompt: NotRequired[LoginDetail | UnlockDetail]


class WaitingAttention(Attention):
    """An open **Attention item**, with the names a reader needs to act on it."""

    #: The project of the item's task, else of its agent; ``""`` for neither.
    project: str
    #: ``""`` for an item of a free agent.
    taskTitle: str
    #: ``""`` for an item that names no document.
    documentTitle: str


class UnansweredAgent(TypedDict):
    """An **Unanswered agent**, and the message it left."""

    agentId: str
    taskId: str
    project: str
    taskTitle: str
    lastMessage: str
    lastMessageAt: str


class AwaitingMergeTask(TypedDict):
    """A task that is **Awaiting merge**, and its Registered PRs."""

    taskId: str
    project: str
    title: str
    prs: list[LinkedPr]


class WaitingReport(TypedDict):
    """``GET /api/waiting``: everything that waits on the user, in every project."""

    attention: list[WaitingAttention]
    unanswered: list[UnansweredAgent]
    awaitingMerge: list[AwaitingMergeTask]


class DocumentGroup(TypedDict):
    """The review group a document is a member of — see ``docs/specs/tasks/CONTEXT.md``, "Review group".

    ``position`` is the member's place in the tag: a task set's chain order.
    """

    id: str
    title: str
    position: int


class DocumentLink(TypedDict):
    """A task that links a document, or one fragment of it (``""``: the whole)."""

    taskId: str
    fragment: str


class Document(TypedDict):
    """A presented document. A task's document is its stored Task document.

    ``archived`` and ``links`` come from the store; a free agent's document is
    never archived and never linked.
    """

    id: str
    agentId: str
    taskId: str
    kind: str
    title: str
    markdown: str
    version: int
    status: str
    source: dict[str, Any]
    group: DocumentGroup
    archived: bool
    links: list[DocumentLink]


class DocumentRow(TypedDict):
    """A document as the list carries it: everything but the ``markdown``."""

    id: str
    agentId: str
    taskId: str
    kind: str
    title: str
    version: int
    status: str
    source: dict[str, Any]
    group: DocumentGroup
    archived: bool
    links: list[DocumentLink]


#: The ``Document`` fields a ``DocumentRow`` leaves out.
DOCUMENT_DETAIL_FIELDS = ("markdown",)


def group_members(documents: Iterable[Document], group_id: str) -> list[Document]:
    """The current members of review group ``group_id``, in tag order.

    A superseded member was dropped when the agent presented the tag again, so
    no verdict reaches it.
    """
    return sorted(
        (
            d
            for d in documents
            if d["group"]["id"] == group_id and d["status"] != "superseded"
        ),
        key=lambda d: d["group"]["position"],
    )


def document_row(doc: Document) -> DocumentRow:
    return cast(
        DocumentRow, {k: v for k, v in doc.items() if k not in DOCUMENT_DETAIL_FIELDS}
    )


#: A render-ready transcript item. The variants are in ``transcript.ts``; the
#: server treats them as dicts keyed by ``type``.
#: An assistant ``message`` may carry ``partial``; ``transcript.ts`` says what it means.
TranscriptItem = dict[str, Any]


class Anchor(TypedDict):
    """Where a comment sits: a W3C TextQuoteSelector plus cached offsets."""

    quote: str
    prefix: str
    suffix: str
    start: int
    end: int


class Comment(TypedDict):
    id: str
    documentId: str
    version: int
    #: ``"user"`` or an agent id.
    author: str
    anchor: Anchor
    body: str
    resolved: bool
    createdAt: str


class DeskEntry(TypedDict):
    """One task on the desk: its wire id, and when the user put it there."""

    id: str
    addedAt: str


#: The one host entity's id. There is one agent host per server.
HOST_ID = "agent-host"


class UsageWindow(TypedDict):
    """One rolling budget the account spends against.

    ``utilization`` is quantised to whole percent by the source, so a reader
    renders what it was given and never a finer figure.
    """

    utilization: float
    #: When the window rolls over, unix seconds.
    resetsAt: int


class HostUsage(TypedDict):
    """The account's budget, as the host last heard it.

    A window nobody has reported is ``None``: nothing to say is said as
    nothing, never as zero. ``at`` is when the reading was taken — a reading
    only arrives while an agent takes a turn, so one taken long ago is stale
    and a reader needs the time to know whether to trust it.
    """

    fiveHour: UsageWindow | None
    sevenDay: UsageWindow | None
    at: str


class Host(TypedDict):
    """Whether the agent host answers, and since when it has not.

    The server never exits an agent because the host stopped answering — a
    daemon restart would otherwise flash every agent exited — so this is how a
    client learns that the agents it shows are the last known ones.

    It also carries the account's budget, which is one figure for the machine
    rather than one per agent: every agent spends the same account.
    """

    id: str
    #: The name a user reads for this server: see ``GlobalConfig.server_name``.
    name: str
    #: This server's **Id prefix**: ``host_name``, or ``""`` for bare ids.
    idPrefix: str
    reachable: bool
    #: When ``reachable`` last changed.
    since: str
    #: The socket the server reaches the host on.
    socket: str
    #: The account's budget, or ``None`` until a reading arrives.
    usage: HostUsage | None
    #: The Codex account's budget, or ``None`` until a Codex turn reports one.
    codexUsage: HostUsage | None
    #: Each **Remote host** in ``hosts:``, and whether its link is up.
    remoteHosts: list["RemoteHostState"]
    #: Whether a cmux app answers on this machine, as of the last worktree
    #: read. ``None`` before the first read.
    cmux: bool | None
    #: Whether this server's worktrees have an **SSH target**: ``dev_host:``
    #: is set.
    ssh: bool


class RemoteHostState(TypedDict):
    """One **Remote host**, as the parent's link to it last saw it."""

    name: str
    online: bool
    #: When ``online`` last changed; ``""`` before the first change.
    since: str
    #: Why the last try failed, while offline. ``""`` while online, and
    #: before the first try.
    reason: str
    #: The host's own ``Host.cmux``. ``None`` until the first read; an
    #: offline host keeps the last value.
    cmux: bool | None
    #: The host's own ``Host.ssh``. ``None`` until the first read; an
    #: offline host keeps the last value.
    ssh: bool | None


class GateState(TypedDict):
    """One gate inside a gate job, as tangier reports it."""

    name: str
    #: ``pending`` or ``running``, or a finished state: ``passed``, ``failed``,
    #: ``not-needed``, ``verified``, ``unrecorded``, ``error``, ``cancelled``
    #: or ``died``.
    state: str


class GateUsage(TypedDict):
    """What one gate job uses: one ``ps`` sample of its process group."""

    #: Above 100 when the job uses more than one core.
    cpuPercent: float
    rssBytes: int
    processes: int


class GateJob(TypedDict):
    """One gate job on the machine, queued or running. See CONTEXT.md, "Gate job".

    Tangier's own job list, so it covers every project, not only this server's.
    """

    #: Tangier's job number, as a string.
    id: str
    state: GateJobState
    #: The place in tangier's queue, from 1; ``None`` once the job runs.
    queuePosition: int | None
    #: The worktree whose path the job runs in, or ``None`` when the server
    #: knows no such worktree.
    worktree: str | None
    path: str
    head: str
    dirty: bool
    #: When the job was asked for, ISO 8601.
    started: str
    #: ``None`` when tangier's last sample found no live process, or ``ps`` failed.
    usage: GateUsage | None
    gates: list[GateState]


class GateMetrics(TypedDict):
    """One running gate job's usage, as a metrics sample keeps it."""

    jobId: str
    #: As ``GateJob.worktree``.
    worktree: str | None
    path: str
    usage: GateUsage


class MetricsSample(TypedDict):
    """One reading of the machine. See CONTEXT.md, "Machine metrics"."""

    #: ISO 8601.
    at: str
    #: 0-100, the whole machine, the mean over the period.
    cpuPercent: float
    cpuCount: int
    #: Total less available.
    memoryUsedBytes: int
    memoryTotalBytes: int
    #: ``None`` when the host gives no CPU sensor.
    cpuTemperatureC: float | None
    #: The running gate jobs with a usage.
    gates: list[GateMetrics]


class World(TypedDict):
    projects: dict[str, Project]
    worktrees: dict[str, Worktree]
    tasks: dict[str, Task]
    agents: dict[str, Agent]
    documents: dict[str, Document]
    comments: dict[str, Comment]
    attention: dict[str, Attention]
    desk: dict[str, DeskEntry]
    host: dict[str, Host]
    comms: dict[str, Comm]
    operations: dict[str, Operation]
    gateJobs: dict[str, GateJob]


class ClientState(TypedDict):
    """The world, and nothing per-agent: transcripts live in their own logs."""

    world: World


#: A server event: ``upsert``, ``remove``, ``transcript.append``,
#: ``transcript.update``, ``transcript.partial`` or ``transcript.truncated``,
#: as a plain dict.
ServerEvent = dict[str, Any]


ENTITY_KINDS = (
    "project",
    "worktree",
    "task",
    "agent",
    "document",
    "comment",
    "attention",
    "desk",
    "host",
    "comm",
    "operation",
    "gateJob",
)

#: Which ``World`` key each entity kind lives under.
WORLD_KEY = {
    "project": "projects",
    "worktree": "worktrees",
    "task": "tasks",
    "agent": "agents",
    "document": "documents",
    "comment": "comments",
    "attention": "attention",
    "desk": "desk",
    "host": "host",
    "comm": "comms",
    "operation": "operations",
    "gateJob": "gateJobs",
}


def empty_world() -> World:
    return {
        "projects": {},
        "worktrees": {},
        "tasks": {},
        "agents": {},
        "documents": {},
        "comments": {},
        "attention": {},
        "desk": {},
        "host": {},
        "comms": {},
        "operations": {},
        "gateJobs": {},
    }


def initial_client_state() -> ClientState:
    return {"world": empty_world()}


def state_with(world: World) -> ClientState:
    return {"world": world}


def apply_event(state: ClientState, event: ServerEvent) -> ClientState:
    """The state after one event.

    Never mutates ``state``: every changed table is copied, so a caller may
    hold an earlier state by reference. A malformed event raises: it is a
    protocol bug, not a runtime condition.
    """
    kind = event.get("type")
    if kind == "upsert":
        key = _world_key(event["kind"])
        entity = event["entity"]
        table = {**state["world"][key], entity["id"]: entity}
        return _with_world(state, cast(World, {**state["world"], key: table}))
    if kind == "remove":
        key = _world_key(event["kind"])
        table = dict(state["world"][key])
        table.pop(event["id"], None)
        return _with_world(state, cast(World, {**state["world"], key: table}))
    if kind in (
        "transcript.append",
        "transcript.update",
        "transcript.partial",
        "transcript.truncated",
    ):
        # Not the world's business: each agent's TranscriptLog keeps these.
        return state
    raise ValueError(f"Unknown server event: {event!r}")


def _with_world(state: ClientState, world: World) -> ClientState:
    return {**state, "world": world}


def _world_key(kind: str) -> str:
    if kind not in ENTITY_KINDS:
        raise ValueError(f"Unknown entity kind: {kind}")
    return WORLD_KEY[kind]
