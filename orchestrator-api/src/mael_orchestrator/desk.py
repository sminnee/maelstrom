"""The desk: what the canvas draws, as tasks and free agents.

Pure table maths over the desk table :mod:`mael_domain.desk_store` keeps. Every
function returns a new table and never changes the one it is given, so the
server decides when a change is published and saved.
"""

from collections.abc import Container, Iterable, Mapping
from typing import Any, Literal, cast

from mael_domain.protocol import DeskEntry

from .world_build import split_task_key

#: The desk as the world holds it, keyed by desk id.
DeskTable = dict[str, DeskEntry]

#: What a desk id can name.
DeskKind = Literal["task", "agent"]

_KINDS: tuple[str, ...] = ("task", "agent")


def desk_id_for_task(task_id: str) -> str:
    """The desk id for a notebook task."""
    return f"task:{task_id}"


def desk_id_for_agent(agent_id: str) -> str:
    """The desk id for a free agent — one with no task."""
    return f"agent:{agent_id}"


def split_desk_id(desk_id: str) -> tuple[DeskKind, str]:
    """What a desk id names: its kind, then the entity's own id.

    Raises:
        ValueError: If ``desk_id`` carries no kind, or a kind the desk has no
            entity for.
    """
    kind, sep, entity_id = desk_id.partition(":")
    if not sep or kind not in _KINDS:
        raise ValueError(f"Not a desk id: {desk_id!r}")
    return cast(DeskKind, kind), entity_id


def add(table: DeskTable, desk_id: str, now: str) -> DeskTable:
    """The table with ``desk_id`` on the desk.

    Adding an entry that is on the desk already keeps the time it first
    arrived, so a second add changes nothing.
    """
    if desk_id in table:
        return dict(table)
    return {**table, desk_id: {"id": desk_id, "addedAt": now}}


def remove(table: DeskTable, desk_id: str) -> DeskTable:
    """The table with ``desk_id`` off the desk.

    Raises:
        KeyError: If ``desk_id`` is not on the desk.
    """
    if desk_id not in table:
        raise KeyError(desk_id)
    return {k: v for k, v in table.items() if k != desk_id}


def rekey(table: DeskTable, old_desk_id: str, new_desk_id: str) -> DeskTable:
    """The table with the entry at ``old_desk_id`` moved to ``new_desk_id``.

    The entry keeps its ``addedAt``, so a renamed task keeps its place. The
    table is unchanged when ``old_desk_id`` is not on the desk.
    """
    entry = table.get(old_desk_id)
    if entry is None:
        return dict(table)
    rest = {k: v for k, v in table.items() if k != old_desk_id}
    return {**rest, new_desk_id: {**entry, "id": new_desk_id}}


def prune(
    table: DeskTable, task_ids: Container[str], projects: Iterable[str]
) -> DeskTable:
    """The table with every entry whose task the notebook no longer has dropped.

    Only ``task:`` entries are pruned, and only against ``projects``. A
    project missing from the reading said nothing about its tasks, so its
    entries are kept: project discovery is a filesystem scan, and a project
    that is briefly absent must not cost the user the desk they built for it.

    An ``agent:`` entry is never pruned. An agent stays in the world once
    seen, so the entry always has an entity to draw. See
    :func:`drop_unknown_agents` for the rule that applies to a stored desk.
    """
    covered = set(projects)
    return {
        k: v
        for k, v in table.items()
        if _task_of(k) in task_ids or _project_of(k) not in covered
    }


def drop_unknown_agents(table: DeskTable, agent_ids: Container[str]) -> DeskTable:
    """The table with every ``agent:`` entry naming an unknown agent dropped.

    Only for a desk read from storage. The world's agents do not persist, so a
    stored entry can name an agent that no longer exists; it would draw
    nothing and could never be dismissed. Within one run the opposite rule
    applies — see :func:`prune`.
    """
    return {k: v for k, v in table.items() if _keeps_agent(k, agent_ids)}


def active_branches(
    table: DeskTable,
    *,
    agents: Mapping[str, Any],
    worktrees: Mapping[str, Any],
    tasks: Mapping[str, Any],
) -> set[str]:
    """The branches worth asking GitHub about: those with someone at them.

    A branch is active when the desk has an entry at it. A task names its
    branch in the notebook; an agent reaches its branch through ``worktreeId``.
    The desk is kept by the task and agent polls, neither of which reads
    GitHub, so this never depends on the answer it narrows.

    ``worktreeId`` is set by matching an agent's ``cwd`` against the worktrees
    the world holds, and the agent poll relinks it. Between a worktree
    appearing and that relink the id is empty, so ``cwd`` answers instead.

    A task is asked about under **both** the branch it names and the branch its
    agent is really on. A task that recorded none is given a generated name, so
    the notebook's answer is a guess; the node draws the worktree its agent
    runs in. Where the two differ, asking only about the guess leaves the row
    drawing a branch nobody looked up, and its pull request never appears.
    """
    branches: set[str] = set()
    by_task = _agents_by_task(agents)
    by_path = _by_path(worktrees)

    def _branch_of(agent: Mapping[str, Any] | None) -> str:
        """The branch the worktree ``agent`` runs in is on, if any."""
        worktree = _worktree_of(agent, worktrees, by_path)
        return (worktree or {}).get("branch") or ""

    for desk_id in table:
        if task_id := _task_of(desk_id):
            if branch := (tasks.get(task_id) or {}).get("branch"):
                branches.add(branch)
            # The agent's own worktree, for the case the notebook guessed.
            if branch := _branch_of(by_task.get(task_id)):
                branches.add(branch)
            continue
        agent_id = _agent_of(desk_id)
        if agent_id is None:
            continue
        if branch := _branch_of(agents.get(agent_id)):
            branches.add(branch)
    return branches


def live_cards(
    table: DeskTable,
    *,
    agents: Mapping[str, Any],
    worktrees: Mapping[str, Any],
    tasks: Mapping[str, Any],
    last: Mapping[str, frozenset[str]] | None = None,
) -> dict[str, frozenset[str]]:
    """The desk ids of the **Live cards** of each worktree that has one.

    A task is placed as ``worktreeHolders`` places it in the UI: in the open
    worktree its agent runs in, else in the open worktree on its branch.

    ``last`` is the previous answer. A card that nothing places for a moment
    keeps its last worktree: see ``docs/dev/orchestrator-server.md``, "The
    desk stop".
    """
    by_task = _agents_by_task(agents)
    by_path = _by_path(worktrees)
    by_branch: dict[tuple[str, str], Mapping[str, Any]] = {}
    for worktree in worktrees.values():
        if worktree["branch"] and not worktree["isClosed"]:
            by_branch.setdefault((worktree["project"], worktree["branch"]), worktree)

    def _kept(desk_id: str, task: Mapping[str, Any] | None) -> str | None:
        """The last worktree of a card that nothing places now, if it keeps it."""
        for worktree_id, cards in (last or {}).items():
            worktree = worktrees.get(worktree_id)
            if desk_id not in cards or worktree is None or worktree["isClosed"]:
                continue
            if task is None or not worktree["branch"]:
                return worktree_id
        return None

    cards: dict[str, set[str]] = {}
    for desk_id in table:
        if task_id := _task_of(desk_id):
            task = tasks.get(task_id)
            if task is not None and (task["done"] or task["status"] == "cancelled"):
                continue
            worktree = _worktree_of(by_task.get(task_id), worktrees, by_path)
            if worktree is None or worktree["isClosed"]:
                key = (task["project"], task["branch"]) if task else ("", "")
                worktree = by_branch.get(key)
            worktree_id = worktree["id"] if worktree else _kept(desk_id, task)
        else:
            agent = agents.get(_agent_of(desk_id) or "")
            worktree = _worktree_of(agent, worktrees, by_path)
            worktree_id = (
                worktree["id"] if worktree and not worktree["isClosed"] else None
            )
        if worktree_id is not None:
            cards.setdefault(worktree_id, set()).add(desk_id)
    return {worktree_id: frozenset(ids) for worktree_id, ids in cards.items()}


def task_ids(table: DeskTable) -> list[str]:
    """The task ids the desk names, in desk order."""
    return [task_id for desk_id in table if (task_id := _task_of(desk_id))]


def _agents_by_task(agents: Mapping[str, Any]) -> dict[str, Any]:
    """The one agent that speaks for each task.

    A subagent is skipped: it carries its parent's task and would displace the
    parent. A live agent wins over one that exited, as ``agentsByTask`` decides
    it in the UI: a relaunched task carries both.
    """
    by_task: dict[str, Any] = {}
    for agent in agents.values():
        task_id = agent.get("taskId")
        if not task_id or agent.get("parent"):
            continue
        seen = by_task.get(task_id)
        if seen is None or (
            seen.get("state") == "exited" and agent.get("state") != "exited"
        ):
            by_task[task_id] = agent
    return by_task


def _by_path(worktrees: Mapping[str, Any]) -> dict[str, Any]:
    return {wt.get("path") or "": wt for wt in worktrees.values()}


def _worktree_of(
    agent: Mapping[str, Any] | None,
    worktrees: Mapping[str, Any],
    by_path: Mapping[str, Any],
) -> Mapping[str, Any] | None:
    """The worktree ``agent`` runs in: by its ``worktreeId``, else by its ``cwd``."""
    if agent is None:
        return None
    return worktrees.get(agent.get("worktreeId") or "") or by_path.get(
        agent.get("cwd") or ""
    )


def _keeps_agent(desk_id: str, agent_ids: Container[str]) -> bool:
    """Whether an entry survives the load: any non-agent, or a known agent."""
    agent_id = _agent_of(desk_id)
    return agent_id is None or agent_id in agent_ids


def _agent_of(desk_id: str) -> str | None:
    """The agent a desk id names, or ``None`` when it names no agent."""
    try:
        kind, entity_id = split_desk_id(desk_id)
    except ValueError:
        return None
    return entity_id if kind == "agent" else None


def _task_of(desk_id: str) -> str:
    """The task a desk id names, or ``""`` when it names no task.

    ``""`` is never a task id, so an entry that names no task matches no
    reading and falls to the project rule below, which keeps it.
    """
    try:
        kind, entity_id = split_desk_id(desk_id)
    except ValueError:
        return ""
    return entity_id if kind == "task" else ""


def _project_of(desk_id: str) -> str:
    """The project a desk id's task is in, or ``""`` when it names no task."""
    task_id = _task_of(desk_id)
    if not task_id:
        return ""
    try:
        return split_task_key(task_id)[0]
    except ValueError:
        return ""
