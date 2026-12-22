"""Wire entities from the notebook, ``list-all`` rows and agent-host rows.

Pure builders and one differ. Each ``*_entity`` function takes what the source
already produces — a :class:`~mael_domain.task.Task`, a ``list-all`` worktree
row, a ``build_agent_row`` dict — and returns the entity the wire carries.
:func:`diff_kind` turns two readings of one table into the upserts and removes
that take a client from the first to the second.
"""

import re
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal, TypedDict, cast

from mael_agent.harness_model import HARNESS_CLAUDE
from mael_agent.host_ids import IdSpace, owner_of
from mael_domain import comms as comms_model
from mael_domain import task as model
from mael_domain.attachments import attachment_urls
from mael_domain.comm_store import Comm as DomainComm
from mael_domain.comm_store import CommUpdate as DomainCommUpdate
from mael_domain.document_tags import DRAFT_KIND, as_plan
from mael_domain.landing_store import StepEvent
from mael_domain.merge_request import Current
from mael_domain.normalise import background_shells_of_row
from mael_domain.protocol import (
    Agent,
    Comm,
    CommItem,
    CommUpdate,
    Document,
    GateJob,
    GateJobState,
    GateUsage,
    HostUsage,
    PrMatch,
    Project,
    ServerEvent,
    Task,
    TaskLanding,
    TaskLogEntry,
    UsageWindow,
    Worktree,
    WorktreeGate,
    WorktreeMergeRequest,
)
from mael_domain.shared_dir import foreman_dir
from mael_domain.task_attachments import Link, TaskAttachment, Version
from mael_domain.worktree_model import get_worktree_folder_name

_LOG_RE = re.compile(r"^\s*[-*]\s+(\S+)\s+(.*)$")


def parse_log(text: str) -> list[TaskLogEntry]:
    """The ``## Log`` lines ``append_log`` writes: ``- <timestamp> <text>``.

    A line without a timestamp continues the entry before it, so a hand-wrapped
    entry stays one entry. Before any entry, it is an entry with no timestamp.
    """
    entries: list[TaskLogEntry] = []
    for line in text.splitlines():
        if not line.strip():
            continue
        match = _LOG_RE.match(line)
        if match:
            entries.append({"ts": match.group(1), "text": match.group(2).strip()})
        elif entries:
            entries[-1]["text"] += " " + line.strip()
        else:
            entries.append({"ts": "", "text": line.strip()})
    return entries


def task_key(project: str, notebook_id: str) -> str:
    """The wire id for a task: its project, then its notebook id.

    A notebook id is unique inside its project but not across projects, so the
    wire qualifies it. ``is_safe_id`` forbids ``/`` in either half, which makes
    the split exact.
    """
    return f"{project}/{notebook_id}"


def split_task_key(key: str) -> tuple[str, str]:
    """The project and notebook id a wire task id holds.

    Raises:
        ValueError: If ``key`` carries no project.
    """
    project, sep, notebook_id = key.partition("/")
    if not sep:
        raise ValueError(f"Not a qualified task id: {key!r}")
    return project, notebook_id


def task_entity(
    task: model.Task,
    *,
    actionable: bool,
    started_at: str = "",
    landing: TaskLanding | None = None,
    schedule_zone: str = "",
) -> Task:
    """The wire task for a notebook task. ``actionable`` comes from the notebook's own rule.

    ``started_at`` comes from the Agent records and ``landing`` from the
    landing tables; the notebook knows neither. ``schedule_zone`` is the
    schedule zone's label from the config, set only on a task with a
    ``schedule``.

    ``follows`` is all wire ids: a bare notebook ref takes the task's own
    project, and a Qualified id names another project's task. ``parent`` is left bare, because
    it is often virtual and names no real task.
    """
    return {
        "id": task_key(task.project, task.id),
        "notebookId": task.id,
        "project": task.project,
        "title": task.title,
        "status": task.status,
        "command": task.command,
        "mode": task.mode,
        "branch": task.branch or model.default_branch(task.id, task.parent),
        "parent": task.parent,
        "follows": [
            task_key(*model.split_follow_ref(task.project, f)) for f in task.follows
        ],
        "priority": task.priority,
        "model": task.model,
        "executeModel": task.execute_model,
        "prs": [{"number": pr.number, "url": pr.url} for pr in task.prs],
        "postMerge": task.post_merge,
        "sensitive": task.sensitive,
        "done": model.is_done(task),
        "content": task.content.strip(),
        "log": parse_log(task.log),
        "created": task.created,
        "updated": task.updated,
        "actionable": actionable,
        "startedAt": started_at,
        "landing": landing,
        "comms": list(task.comms),
        "schedule": task.schedule,
        "trigger": task.trigger,
        "lastRun": task.last_run,
        "scheduleZone": schedule_zone if task.schedule else "",
        "sessions": [{"id": s.id, "harness": s.harness} for s in task.sessions],
    }


def comm_task_ids(tasks: dict[str, Task], comm_id: str) -> list[str]:
    """The wire ids of the tasks that feed ``comm_id``, sorted."""
    return sorted(t["id"] for t in tasks.values() if comm_id in t["comms"])


def linked_tasks(tasks: dict[str, Task]) -> list[comms_model.LinkedTask]:
    """The tasks that feed any comm, as the comm update functions read them."""
    return [
        comms_model.LinkedTask(
            t["project"], t["notebookId"], t["title"], tuple(t["comms"])
        )
        for t in tasks.values()
        if t["comms"]
    ]


def _comm_item(project: str, task_id: str, step: str) -> CommItem:
    return {"taskId": task_key(project, task_id), "step": step}


def comm_update_entity(update: DomainCommUpdate) -> CommUpdate:
    """The wire comm update."""
    return {
        "id": update.id,
        "commId": update.comm_id,
        "createdAt": update.created_at,
        "items": [_comm_item(i.project, i.task_id, i.step) for i in update.items],
        "content": update.content,
        "state": cast(Literal["draft", "sent"], update.state),
        "sentAt": update.sent_at,
    }


def comm_entity(
    comm: DomainComm,
    tasks: dict[str, Task],
    steps: list[StepEvent],
    updates: list[DomainCommUpdate],
) -> Comm:
    """The wire comm. Its task links, queue and updates are derived here.

    Each task names its comms, so ``taskIds`` and ``queued`` come from
    ``tasks``. ``updates`` may hold every comm's updates.
    """
    own = [u for u in updates if u.comm_id == comm.id]
    queued = comms_model.queue(comm, linked_tasks(tasks), steps, own)
    return {
        "id": comm.id,
        "title": comm.title,
        "content": comm.content,
        "recipients": list(comm.recipients),
        "createdAt": comm.created_at,
        "closedAt": comm.closed_at,
        "category": comm.category,
        "project": comm.project,
        "codename": comm.codename,
        "taskIds": comm_task_ids(tasks, comm.id),
        "queued": [_comm_item(e.project, e.task_id, e.step) for e in queued],
        "updates": [comm_update_entity(u) for u in own],
    }


def _pr_match(row: dict[str, Any]) -> PrMatch:
    """``match`` when the local ``HEAD`` is the PR head, ``differ`` when not.

    ``""`` with no open PR, or when either sha is unknown. A merged PR is no
    merge target, so it gets no verdict.
    """
    pr_head = row.get("pr_head_oid")
    head = row.get("head_oid")
    open_pr = row.get("pr_number") is not None and row.get("pr_state") != "merged"
    if not open_pr or not pr_head or not head:
        return ""
    return "match" if head == pr_head else "differ"


def worktree_entity(
    project: str, row: dict[str, Any], *, shell_url: str = "", ssh_target: str = ""
) -> Worktree:
    """The wire worktree for one ``list-all`` row. Nulls become empty strings.

    ``shell_url`` is not in the row: cmux knows it, not ``list-all``. Nor is
    ``ssh_target``: the server's config knows it.
    """
    nato = row["name"]
    return {
        "id": get_worktree_folder_name(project, nato),
        "project": project,
        "nato": nato,
        "path": row["path"],
        "branch": row.get("branch") or "",
        "isClosed": bool(row.get("is_closed")),
        "dirtyFiles": int(row.get("dirty_files") or 0),
        "localCommits": int(row.get("local_commits") or 0),
        "prNumber": row.get("pr_number"),
        "prCommits": row.get("pr_commits"),
        "pushedCommits": row.get("pushed_commits"),
        "prUrl": row.get("pr_url") or "",
        "prState": row.get("pr_state") or "",
        "prDraft": bool(row.get("pr_draft")),
        "prMergedAt": row.get("pr_merged_at") or "",
        "prMatch": _pr_match(row),
        "prStale": bool(row.get("pr_stale")),
        "prAutoMerge": bool(row.get("pr_auto_merge")),
        "prAutoMergeAllowed": bool(row.get("pr_auto_merge_allowed")),
        "appUrl": row.get("app_url") or "",
        "appRunning": bool(row.get("app_running")),
        "env": row.get("env") or {"state": "stopped", "services": []},
        "sessionCount": int(row.get("session_count") or 0),
        "shellUrl": shell_url,
        "sshTarget": ssh_target,
        # The server overlays the live state; see ``LiveFeedbackHub``.
        "liveFeedback": [],
        # The server overlays the live job; see ``worktree_gates``.
        "gate": None,
        # The server overlays it from the Build queue; see ``with_merge_requests``.
        "mergeRequest": None,
    }


def project_entity(data: dict[str, Any]) -> Project:
    """The wire project for one ``list-all`` project."""
    return {
        "id": data["name"],
        "name": data["name"],
        "hasLinear": bool(data.get("has_linear")),
        "warnings": list(data.get("warnings") or []),
        "taskSkills": list(data.get("task_skills") or []),
        "repoUrl": data.get("repo_url"),
        "links": list(data.get("links") or []),
    }


_EXITED_RE = re.compile(r"^exited\((-?\d+)\)$")


def parse_agent_state(raw: str) -> tuple[str, int | None]:
    """``build_agent_row`` renders an exit as ``exited(N)``; split it back out."""
    match = _EXITED_RE.match(raw)
    if match:
        return "exited", int(match.group(1))
    return raw, None


def agent_entity(
    row: dict[str, Any],
    *,
    task_id: str,
    project: str,
    worktree_id: str,
    pending_request_ids: list[str] | None = None,
) -> Agent:
    """The wire agent for one agent-host row plus its links into the world.

    The row is what ``mael agent list --json`` prints. ``pendingRequestIds`` is
    not in it — the request ids come from the event stream — so a caller that
    knows them passes them in, and a fresh row starts with none. An agent can
    be blocked on several at once; see
    ``docs/dev/agent-daemon.md``, "A subagent's permission ask".
    """
    state, exit_code = parse_agent_state(row.get("state", ""))
    return {
        "id": row["id"],
        "parent": row.get("parent") or "",
        "description": row.get("description") or "",
        "state": state,
        "session": row.get("session") or "",
        "cwd": row.get("cwd") or "",
        "model": row.get("model") or "",
        "permissionMode": row.get("mode") or "",
        "waitingOn": row.get("waiting_on") or "",
        "lastMessage": row.get("last_message") or "",
        "lastMessageAt": row.get("last_message_at") or "",
        "lastNote": row.get("last_note") or "",
        "lastNoteAt": row.get("last_note_at") or "",
        "startedAt": row.get("started_at") or "",
        "lastRequestAt": row.get("last_request_at") or "",
        **row_totals(row),
        "taskId": task_id,
        "project": project,
        "worktreeId": worktree_id,
        "exitCode": exit_code,
        "pendingRequestIds": list(pending_request_ids or []),
        "pid": _pid(row.get("pid")),
        "backgroundShells": background_shells_of_row(row.get("background")),
        # A row from the Claude daemon, read without the router, names none.
        "harness": row.get("harness") or HARNESS_CLAUDE,
        "host": owner_of(str(row["id"])),
        "parentUrl": row.get("parentUrl") or "",
        "foreman": is_foreman_row(row),
    }


def is_foreman_row(row: dict[str, Any]) -> bool:
    """Whether a host row is the **Foreman**'s: top-level, in the foreman directory.

    A subagent shares its parent's cwd, so it is never the foreman.
    """
    return not row.get("parent") and row.get("cwd") == str(foreman_dir())


class RowTotals(TypedDict):
    """The numbers a host row reports about an agent's spend and size."""

    costUsd: float
    totalTokens: int
    subagentTokens: int
    contextTokens: int


def row_totals(row: dict[str, Any]) -> RowTotals:
    """What ``row`` says the session has spent, summed, and currently holds.

    Split out of :func:`agent_entity` because the poll re-reads these three on
    every pass, where the rest of the entity is settled at adoption. One reader,
    so the two paths cannot disagree about how a row's numbers are coerced.
    """
    return {
        "costUsd": float(row.get("cost") or 0),
        "totalTokens": _tokens(row.get("tokens")),
        "subagentTokens": _subagent_tokens(row),
        "contextTokens": _tokens(row.get("context_tokens")),
    }


def _subagent_tokens(row: dict[str, Any]) -> int:
    """What ``row`` says its subagents consumed. 0 from a host that predates it."""
    figure = row.get("subagent_tokens")
    return _tokens(figure.get("total")) if isinstance(figure, dict) else 0


def _pid(value: Any) -> int | None:
    """A pid off the row, or ``None`` for anything that is not one."""
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _tokens(value: Any) -> int:
    """A token total off the row, or 0. A row from an older host carries none."""
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


@dataclass(frozen=True)
class AgentLink:
    """What ties an agent to the rest of the world."""

    task_id: str
    project: str
    worktree_id: str
    #: True when the task was found by a session the agent left at a
    #: ``/clear``: the task does not hold the agent's session yet.
    session_due: bool = False


def link_agent(
    row: dict[str, Any], *, worktrees: dict[str, Worktree], tasks: dict[str, Task]
) -> AgentLink:
    """Link an agent row to its worktree, project and task.

    The worktree is the one whose path is the agent's ``cwd``, and the project
    follows from it. The task is the one that stores the session the agent
    reports: a launch gives the agent the task's stored session id, so the
    reverse lookup is exact. No match leaves the ids empty.

    A ``/clear`` moves the agent to a session no task stores yet. The row
    names the sessions the agent left, and the task that stores the newest of
    those is the agent's task. ``session_due`` says the link was made this
    way, so the caller appends the session to the task.

    A **Delegated agent**'s task is on its **Parent server**, so no task here matches
    its session: its row names the task, and the project comes from the task id.
    """
    cwd = row.get("cwd") or ""
    session = row.get("session") or ""
    worktree = next((w for w in worktrees.values() if w["path"] == cwd), None)
    project = worktree["project"] if worktree else ""
    if row.get("parentUrl"):
        task_id = str(row.get("task_id") or "")
        return AgentLink(
            task_id=task_id,
            project=project or (split_task_key(task_id)[0] if task_id else ""),
            worktree_id=worktree["id"] if worktree else "",
        )
    task = _task_with_session(tasks, session)
    session_due = False
    if task is None and session:
        for earlier in reversed(row.get("earlier_sessions") or []):
            task = _task_with_session(tasks, earlier)
            if task is not None:
                session_due = True
                break
    if task is not None:
        project = project or task["project"]
    return AgentLink(
        task_id=task["id"] if task else "",
        project=project,
        worktree_id=worktree["id"] if worktree else "",
        session_due=session_due,
    )


def _task_with_session(tasks: dict[str, Task], session: str) -> Task | None:
    """The task that stores ``session``, or ``None``."""
    if not session:
        return None
    return next(
        (
            t
            for t in tasks.values()
            if any(entry["id"] == session for entry in t["sessions"])
        ),
        None,
    )


def host_usage(raw: Any) -> HostUsage | None:
    """The account's budget off a host listing, in the wire's own words.

    The daemon speaks the model's ``resets_at``; the wire speaks ``resetsAt``.
    A listing with no reading, or one whose windows are unreadable, gives
    ``None`` — the caller leaves the last good reading standing rather than
    publishing a budget nobody reported.
    """
    if not isinstance(raw, dict):
        return None
    five_hour = _usage_window(raw.get("five_hour"))
    seven_day = _usage_window(raw.get("seven_day"))
    if five_hour is None and seven_day is None:
        return None
    return {
        "fiveHour": five_hour,
        "sevenDay": seven_day,
        "at": str(raw.get("at") or ""),
    }


def _usage_window(raw: Any) -> UsageWindow | None:
    """One window, or ``None`` when it carries no utilisation to draw."""
    if not isinstance(raw, dict) or raw.get("utilization") is None:
        return None
    try:
        return {
            "utilization": float(raw["utilization"]),
            "resetsAt": int(raw.get("resets_at") or 0),
        }
    except (TypeError, ValueError):
        return None


def _gate_usage(raw: Any) -> GateUsage | None:
    """A job's usage, or ``None`` unless each figure is there and a number."""
    if not isinstance(raw, dict):
        return None
    try:
        return {
            "cpuPercent": float(raw["cpu_percent"]),
            "rssBytes": int(raw["rss_bytes"]),
            "processes": int(raw["processes"]),
        }
    except (KeyError, TypeError, ValueError):
        return None


def gate_job_entity(
    raw: dict[str, Any], worktree_ids: dict[str, str], ids: IdSpace = IdSpace()
) -> GateJob:
    """One job off ``tangier gate status --json``, as a ``GateJob``.

    ``worktree_ids`` maps each worktree's real path to its id. A job in a
    worktree the server does not know keeps its path, so the reader can still
    name it. The job id takes the server's **Id prefix**.
    """
    path = str(raw.get("worktree") or "")
    worktree = worktree_ids.get(path)
    return {
        "id": ids.own(str(raw["id"])),
        # The gate table holds unfinished jobs only.
        "state": cast(GateJobState, str(raw.get("state") or "")),
        "queuePosition": raw.get("queue_position"),
        "worktree": worktree,
        "path": path,
        "head": str(raw.get("head") or ""),
        "dirty": bool(raw.get("dirty")),
        "started": str(raw.get("started") or ""),
        "usage": _gate_usage(raw.get("usage")),
        "gates": [
            {"name": str(gate.get("name") or ""), "state": str(gate.get("state") or "")}
            for gate in raw.get("gates") or []
            if isinstance(gate, dict)
        ],
    }


def worktree_gates(jobs: Iterable[GateJob]) -> dict[str, WorktreeGate]:
    """Each worktree's **Gate job**: a job out of the queue first, then the oldest.

    A job with no worktree is skipped.
    """
    gates: dict[str, WorktreeGate] = {}
    for job in _ranked(jobs):
        worktree = job["worktree"]
        if worktree is None or worktree in gates:
            continue
        gates[worktree] = _lozenge(job)
    return gates


def _ranked(jobs: Iterable[GateJob]) -> list[GateJob]:
    """A job out of the queue first, then the oldest."""
    return sorted(jobs, key=lambda job: (job["state"] == "queued", job["started"]))


def _lozenge(job: GateJob) -> WorktreeGate:
    running = next((g["name"] for g in job["gates"] if g["state"] == "running"), None)
    return {
        "jobId": job["id"],
        "state": job["state"],
        "gate": running,
        "queuePosition": job["queuePosition"],
    }


def merge_request_entity(
    current: Current, jobs: dict[str, GateJob], build_path: str | None
) -> WorktreeMergeRequest:
    """A branch's current Merge request, as its worktree node shows it.

    ``build_path`` is the real path of the Build worktree its running Build
    is in, or ``None``; the gate job there is the lozenge.
    """
    gate = None
    if build_path is not None:
        here = [job for job in jobs.values() if job["path"] == build_path]
        gate = _lozenge(_ranked(here)[0]) if here else None
    build = current.build
    return {
        "id": current.request.id,
        "task": current.request.task,
        "status": current.status,
        "sha": current.request.sha,
        "description": current.request.description,
        "detail": build.detail if build is not None else "",
        "gate": gate,
    }


def with_merge_requests(
    worktrees: dict[str, Any],
    overlay: dict[tuple[str, str], WorktreeMergeRequest],
) -> dict[str, Any]:
    """``worktrees``, each with the Merge request of its project and branch."""
    return {
        worktree_id: {
            **worktree,
            "mergeRequest": overlay.get((worktree["project"], worktree["branch"])),
        }
        for worktree_id, worktree in worktrees.items()
    }


def with_gates(worktrees: dict[str, Any], jobs: dict[str, GateJob]) -> dict[str, Any]:
    """``worktrees``, each with its live gate job from ``jobs``."""
    gates = worktree_gates(jobs.values())
    return {
        worktree_id: {**worktree, "gate": gates.get(worktree_id)}
        for worktree_id, worktree in worktrees.items()
    }


def diff_kind(
    kind: str,
    old: dict[str, Any],
    new: dict[str, Any],
    *,
    owner: str | None = None,
) -> list[ServerEvent]:
    """The upserts and removes that take a table from ``old`` to ``new``.

    Upserts come first, in ``new``'s order, then removes in ``old``'s order.
    An unchanged entity yields nothing, so a poll that finds no change is silent.

    ``owner`` limits the removes to the ids that host owns (``""`` for bare
    ids), so a reading of this server's own rows leaves a merged row alone.
    """
    events: list[ServerEvent] = []
    for entity_id, entity in new.items():
        if old.get(entity_id) != entity:
            events.append({"type": "upsert", "kind": kind, "entity": entity})
    for entity_id in old:
        if owner is not None and owner_of(entity_id) != owner:
            continue
        if entity_id not in new:
            events.append({"type": "remove", "kind": kind, "id": entity_id})
    return events


def document_entity(
    row: TaskAttachment, version: Version, links: Iterable[Link]
) -> Document | None:
    """A task's world document, as the store holds it at ``version``.

    The id is the store id, the one the normaliser gives the task agent's
    document, so a later present is this document's next version. A SARIF
    document is not a world document yet: ``None``.

    The source is ``stored``: it names the document, not a file.
    """
    if row.kind != "markdown":
        return None
    project, _ = split_task_key(row.task_key)
    body = attachment_urls(version.body, project)
    return {
        "id": row.id,
        "agentId": version.agent_id,
        "taskId": row.task_key,
        "kind": row.role,
        "title": version.title,
        "markdown": as_plan(body) if row.role == DRAFT_KIND else body,
        "version": version.version,
        "status": version.review_status,
        "source": {"type": "stored", "name": row.name},
        "group": {
            "id": version.group_id or row.id,
            "title": version.group_title or version.title,
            "position": version.group_position,
        },
        "archived": row.archived,
        "links": [
            {"taskId": task_key(link.project, link.task_id), "fragment": link.fragment}
            for link in sorted(links, key=lambda x: (x.project, x.task_id, x.fragment))
        ],
    }
