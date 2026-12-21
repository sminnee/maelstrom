"""A task's landing: its steps past the build, and the sync that records each one.

See ``CONTEXT.md``, "Landing". :func:`status_of` derives the status;
:func:`sync` refreshes the cached pull requests and records each new step.
"""

import logging
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path

import yaml

from .config import DEPLOY_STEPS, MaelstromConfig, load_config_or_default
from .landing_store import (
    STEPS,
    EnvLanding,
    InMemoryPullRequestStore,
    InMemoryTaskStepStore,
    PullRequest,
    PullRequestStore,
    StepEvent,
    TaskStepStore,
)
from .merge_request import task_key
from .merge_request_store import MergeRequestStore
from .protocol import EnvLandingState, TaskLanding, TextTable
from .task import (
    BUILD_ENDED_STATUSES,
    STATUS_BUILT,
    STATUS_MERGED,
    STATUS_PUBLISHED,
    Task,
)
from .task_actions import move_with_actions
from .task_table import TaskTable

log = logging.getLogger(__name__)

LANDED = "landed"
NOT_YET = "not_yet"
UNKNOWN = "unknown"


@dataclass(frozen=True)
class TrackedTask:
    """A task whose landing is followed: one with a Registered PR or a merged Merge request."""

    project: str
    task_id: str
    status: str
    #: The task's Registered PRs, oldest first.
    pr_numbers: tuple[int, ...]
    #: When the Build queue merged the task's Merge request, or ``""``.
    merged_at: str = ""


@dataclass(frozen=True)
class Merge:
    """What GitHub says about one pull request. ``merged_at`` is empty until it merges.

    ``state`` is GitHub's: ``OPEN``, ``CLOSED`` or ``MERGED``.
    """

    url: str
    title: str
    merged_at: str
    merge_sha: str
    state: str = ""


@dataclass(frozen=True)
class Deploy:
    """The newest successful deploy to one environment.

    ``created_at`` is when the deploy started. ``succeeded_at`` is the time of
    its ``success`` status.
    """

    sha: str
    created_at: str
    succeeded_at: str


class LandingSignals(ABC):
    """The reads that say how far a pull request has landed.

    A read that fails answers "unknown" — a missing entry or ``None`` — and
    never "not yet".
    """

    @abstractmethod
    async def merges(self, project: str, numbers: list[int]) -> dict[int, Merge]:
        """Each of ``numbers`` that GitHub answered for.

        Raises:
            RateLimited: If the GraphQL budget is spent.
        """

    @abstractmethod
    async def deploy(self, project: str, environment: str) -> Deploy | None:
        """The newest successful deploy to ``environment``, or ``None``."""


class NoLandingSignals(LandingSignals):
    """Signals for a server with no GitHub: every read is unknown."""

    async def merges(self, project: str, numbers: list[int]) -> dict[int, Merge]:
        return {}

    async def deploy(self, project: str, environment: str) -> Deploy | None:
        return None


def status_of(
    task: TrackedTask, prs: Sequence[PullRequest | None], config: MaelstromConfig
) -> str | None:
    """The highest step ``task`` has reached, or ``None`` before it is built."""
    reached = _reached(task, prs, config)
    return reached[-1] if reached else None


def can_move(
    status: str, tracked: bool, post_merge: str, config: MaelstromConfig
) -> bool:
    """Whether the landing sync can still move a task at ``status``.

    ``tracked`` is whether the task is a :class:`TrackedTask`. A ``built``
    task can reach ``merged``. A ``merged`` task can reach ``published`` only
    when its project deploys to ``live`` and it has no Post-merge work.
    """
    if not tracked:
        return False
    if status == STATUS_BUILT:
        return True
    return (
        status == STATUS_MERGED
        and "live" in config.deploy_environments
        and not post_merge.strip()
    )


def _reached(
    task: TrackedTask, prs: Sequence[PullRequest | None], config: MaelstromConfig
) -> list[str]:
    """Each step ``task`` has reached, in order. ``prs`` is one entry per PR number.

    A step is reached only after the one before it. The first step is reached
    when the task is built. ``merged`` needs every PR merged, and a deploy step
    needs every PR landed there. A deploy step the project does not deploy to
    is passed over, so a project with no ``deploy:`` block stops at
    ``merged``. An ``unknown`` environment is not reached. A task with no PR
    but a merged Merge request has one entry in ``prs``: see :func:`_local_merge`.
    """
    if task.status not in BUILD_ENDED_STATUSES:
        return []
    reached = ["done"]
    merged = [pr for pr in prs if pr is not None and pr.merged_at]
    if not prs or len(merged) < len(prs):
        return reached
    reached.append("merged")
    for step in _deploy_steps(config):
        if not all(
            (env := pr.envs.get(step)) is not None and env.state == LANDED
            for pr in merged
        ):
            break
        reached.append(step)
    return reached


async def sync(
    prs: PullRequestStore,
    steps: TaskStepStore,
    signals: LandingSignals,
    tracked: Iterable[TrackedTask],
    config_for: Callable[[str], MaelstromConfig],
    now: str,
    tasks: TaskTable | None = None,
) -> list[StepEvent]:
    """Refresh each tracked task's pull request, then record the steps it reached.

    Recording is state-based: each step a task has reached and has no row for
    is written. So a server that was down catches up on its next tick, and no
    step is written twice. Returns the steps written.

    With ``tasks``, a ``built`` task whose landing has reached ``merged`` also
    moves to Status ``merged``. A ``built`` or ``merged`` task whose landing
    has reached ``live`` moves to Status ``published``, unless it has
    Post-merge work.

    Raises:
        RateLimited: If the GraphQL budget is spent.
    """
    tracked = list(tracked)
    deploys = _DeployReads(signals)
    configs: dict[str, MaelstromConfig] = {}
    numbers: dict[str, set[int]] = {}
    for task in tracked:
        if task.project not in configs:
            configs[task.project] = config_for(task.project)
        numbers.setdefault(task.project, set()).update(task.pr_numbers)
    for project, project_numbers in numbers.items():
        if not project_numbers:
            continue
        await _refresh(
            prs, deploys, project, sorted(project_numbers), configs[project], now
        )

    written: list[StepEvent] = []
    for task in tracked:
        config = configs[task.project]
        task_prs = await _read_all(prs, steps, task)
        local = task_prs[0] if not task.pr_numbers and task_prs else None
        if local is not None and task.status in BUILD_ENDED_STATUSES:
            task_prs = [await _judge_local(deploys, task, local, config)]
        have = {e.step for e in await steps.for_task(task.project, task.task_id)}
        reached = _reached(task, task_prs, config)
        for step in reached:
            if step in have:
                continue
            event = StepEvent(
                project=task.project,
                task_id=task.task_id,
                step=step,
                pr_number=task.pr_numbers[-1] if task.pr_numbers else 0,
                at=_step_at(step, task, task_prs, now),
                recorded_at=now,
            )
            await steps.add(event)
            written.append(event)
        if tasks is None:
            continue
        if "live" in reached and task.status in (STATUS_BUILT, STATUS_MERGED):
            await _move(tasks, task, (STATUS_BUILT, STATUS_MERGED), STATUS_PUBLISHED)
        elif "merged" in reached and task.status == STATUS_BUILT:
            await _move(tasks, task, (STATUS_BUILT,), STATUS_MERGED)
    return written


async def _move(
    tasks: TaskTable, task: TrackedTask, from_statuses: tuple[str, ...], to: str
) -> None:
    """Move ``task`` to Status ``to``, and log a failure.

    The tracked status was read before the GitHub calls. A user can move the
    task in that time, so the move reads the row again and keeps a task that is
    no longer at one of ``from_statuses``. A task with Post-merge work moves no
    further than ``merged``: its agent does that work first.
    """
    try:
        current = await tasks.load(task.project, task.task_id)
        if current is None or current.status not in from_statuses:
            return
        if to == STATUS_PUBLISHED and current.post_merge.strip():
            if current.status == STATUS_BUILT:
                to = STATUS_MERGED
            else:
                return
        await move_with_actions(tasks, task.project, task.task_id, to, warn=log.warning)
    except Exception:
        log.exception("cannot move %s/%s to %s", task.project, task.task_id, to)


async def _read_all(
    prs: PullRequestStore, steps: TaskStepStore, task: TrackedTask
) -> list[PullRequest | None]:
    """The stored pull request of each of ``task``'s PR numbers, in order.

    A task with no PR but a merged Merge request has one entry: its
    :func:`_local_merge`.
    """
    found: list[PullRequest | None] = []
    if task.pr_numbers:
        found = [await prs.read(task.project, n) for n in task.pr_numbers]
    elif task.merged_at:
        found.append(await _local_merge(steps, task))
    return found


async def _local_merge(steps: TaskStepStore, task: TrackedTask) -> PullRequest:
    """``task``'s merged Merge request, as a pull request that is never stored.

    Its deploy steps come from the task's recorded steps. A step recorded
    before this merge belongs to an earlier merge of the task, and does not
    count. A step with no record is ``not_yet``.
    """
    landed = {
        e.step: e.at
        for e in await steps.for_task(task.project, task.task_id)
        if e.step in DEPLOY_STEPS and _later(e.at, task.merged_at)
    }
    return PullRequest(
        project=task.project,
        number=0,
        merged_at=task.merged_at,
        state="MERGED",
        envs={
            step: EnvLanding(LANDED, first_seen_at=landed[step])
            if step in landed
            else EnvLanding(NOT_YET)
            for step in DEPLOY_STEPS
        },
    )


async def _judge_local(
    deploys: "_DeployReads",
    task: TrackedTask,
    merge: PullRequest,
    config: MaelstromConfig,
) -> PullRequest:
    """``merge`` with each deploy step it has not landed in judged again."""
    envs = dict(merge.envs)
    for step in _deploy_steps(config):
        if envs[step].state == LANDED:
            continue
        deploy = await deploys.read(task.project, config.deploy_environments[step])
        after = _previous_at(merge.merged_at, envs, step, config)
        envs[step] = _judge(None, deploy, after)
    return replace(merge, envs=envs)


def _step_at(
    step: str, task: TrackedTask, prs: Sequence[PullRequest | None], now: str
) -> str:
    """When ``step`` happened: the newest of GitHub's times, or the Merge's, else ``now``."""
    known = [pr for pr in prs if pr is not None]
    if step == "merged" and known and all(pr.merged_at for pr in known):
        return max(pr.merged_at for pr in known)
    if step == "merged" and task.merged_at:
        return task.merged_at
    seen = [
        pr.envs[step].first_seen_at
        for pr in known
        if step in pr.envs and pr.envs[step].first_seen_at
    ]
    return max(seen) if seen else now


def _merged(pr: PullRequest | None) -> bool:
    """Whether ``pr`` merged with a merge commit. Until then the merge is re-read."""
    return pr is not None and bool(pr.merged_at) and bool(pr.merge_sha)


def _settled(pr: PullRequest | None, config: MaelstromConfig) -> bool:
    """Whether nothing about ``pr`` can move: closed unmerged, or landed everywhere."""
    if pr is not None and pr.state == "CLOSED":
        return True
    return (
        pr is not None
        and _merged(pr)
        and all(
            pr.envs.get(step, EnvLanding(UNKNOWN)).state == LANDED
            for step in config.deploy_environments
        )
    )


async def _refresh(
    prs: PullRequestStore,
    deploys: "_DeployReads",
    project: str,
    numbers: list[int],
    config: MaelstromConfig,
    now: str,
) -> None:
    """Re-read the unsettled pull requests among ``numbers``, and store them.

    See ``docs/dev/orchestrator-server.md``, "What a landing read costs".
    """
    stored = {n: await prs.read(project, n) for n in numbers}
    unsettled = {n: pr for n, pr in stored.items() if not _settled(pr, config)}
    if not unsettled:
        return

    unmerged = [n for n, pr in unsettled.items() if not _merged(pr)]
    if unmerged:
        merges = await deploys.signals.merges(project, unmerged)
        for number in unmerged:
            if (merge := merges.get(number)) is None:
                continue
            base = unsettled[number] or PullRequest(project=project, number=number)
            unsettled[number] = replace(
                base,
                url=merge.url,
                title=merge.title,
                merged_at=merge.merged_at,
                merge_sha=merge.merge_sha,
                state=merge.state,
            )

    refreshed = {n: pr for n, pr in unsettled.items() if pr is not None}
    for step in _deploy_steps(config):
        waiting = [
            n
            for n, pr in refreshed.items()
            if _merged(pr) and pr.envs.get(step, EnvLanding(UNKNOWN)).state != LANDED
        ]
        if not waiting:
            continue
        deploy = await deploys.read(project, config.deploy_environments[step])
        for number in waiting:
            pr = refreshed[number]
            after = _previous_at(pr.merged_at, pr.envs, step, config)
            env = _judge(pr.envs.get(step), deploy, after)
            refreshed[number] = replace(pr, envs={**pr.envs, step: env})

    for pr in refreshed.values():
        await prs.write(replace(pr, fetched_at=now))


class _DeployReads:
    """One sync's reads: each environment's deploy is read once per project."""

    def __init__(self, signals: LandingSignals) -> None:
        self.signals = signals
        self._read: dict[tuple[str, str], Deploy | None] = {}

    async def read(self, project: str, environment: str) -> Deploy | None:
        key = (project, environment)
        if key not in self._read:
            self._read[key] = await self.signals.deploy(project, environment)
        return self._read[key]


def _deploy_steps(config: MaelstromConfig) -> list[str]:
    """The deploy steps ``config`` deploys to, in step order."""
    return [step for step in STEPS[2:] if step in config.deploy_environments]


def _previous_at(
    merged_at: str, envs: dict[str, EnvLanding], step: str, config: MaelstromConfig
) -> str:
    """When the step before ``step`` ended, or ``""`` when it has not.

    The step before the first deploy step is the merge. A deploy step ends when
    its landing deploy succeeds.
    """
    at = merged_at
    for each in _deploy_steps(config):
        if each == step:
            return at
        env = envs.get(each)
        at = env.first_seen_at if env is not None and env.state == LANDED else ""
    return at


def _judge(before: EnvLanding | None, deploy: Deploy | None, after: str) -> EnvLanding:
    """Whether ``deploy`` holds the merge: whether it was created after ``after``.

    ``after`` is when the step before ended. See ``CONTEXT.md``, "Landing".
    """
    if deploy is None:
        return EnvLanding(UNKNOWN, before.deploy_sha if before else "")
    if not after:
        return EnvLanding(NOT_YET, deploy.sha)
    later = _later(deploy.created_at, after)
    if later is None:
        return EnvLanding(UNKNOWN, deploy.sha)
    if later:
        return EnvLanding(LANDED, deploy.sha, deploy.succeeded_at)
    return EnvLanding(NOT_YET, deploy.sha)


def _later(a: str, b: str) -> bool | None:
    """Whether time ``a`` is after time ``b``, or ``None`` when one is not a time."""
    try:
        return datetime.fromisoformat(a) > datetime.fromisoformat(b)
    except (ValueError, TypeError):
        return None


async def merged_times(merges: MergeRequestStore | None) -> dict[str, str]:
    """When each task's Merge request merged, by ``<project>/<task id>``.

    A task merged more than once keeps its newest time.
    """
    if merges is None:
        return {}
    found: dict[str, str] = {}
    for mr in await merges.all():
        if mr.state == "merged" and mr.merged > found.get(mr.task, ""):
            found[mr.task] = mr.merged
    return found


async def tracked_tasks(
    table: TaskTable,
    projects: Iterable[str],
    merges: MergeRequestStore | None = None,
) -> list[TrackedTask]:
    """Every task in ``projects`` that has a **Registered PR** or a merged Merge request."""
    merged = await merged_times(merges)
    tracked: list[TrackedTask] = []
    for project in projects:
        for task in await table.list(project):
            merged_at = merged.get(task_key(project, task.id), "")
            if task.prs or merged_at:
                tracked.append(_tracked(task, merged_at))
    return tracked


def _tracked(task: Task, merged_at: str) -> TrackedTask:
    """``task`` as the sync follows it."""
    return TrackedTask(
        task.project,
        task.id,
        task.status,
        tuple(pr.number for pr in task.prs),
        merged_at,
    )


def project_config(projects_dir: Path, project: str) -> MaelstromConfig:
    """``project``'s config from its ``_main``, or the default when it cannot be read.

    One broken ``.maelstrom.yaml`` must not stop the landing of every project.
    """
    try:
        return load_config_or_default(projects_dir / project / "_main")
    except (ValueError, yaml.YAMLError, OSError) as exc:
        log.warning("cannot read %s's config: %s", project, exc)
        return MaelstromConfig()


@dataclass(frozen=True)
class LandingRow:
    """One tracked task, its pull request, and the status they give."""

    task: TrackedTask
    #: The stored pull request of each of the task's PR numbers, in order.
    prs: list[PullRequest | None]
    status: str | None


async def _nothing_tracked() -> list[TrackedTask]:
    return []


@dataclass
class Landings:
    """Everything one sync needs: the stores, the reads, and what to follow.

    The defaults hold nothing and read nothing, for a test or a server with no
    state database.
    """

    prs: PullRequestStore = field(default_factory=InMemoryPullRequestStore)
    steps: TaskStepStore = field(default_factory=InMemoryTaskStepStore)
    signals: LandingSignals = field(default_factory=NoLandingSignals)
    tracked: Callable[[], Awaitable[list[TrackedTask]]] = _nothing_tracked
    config_for: Callable[[str], MaelstromConfig] = lambda project: MaelstromConfig()
    #: The Merge requests, for the ``merged`` step of a ``merge: local`` task.
    merges: MergeRequestStore | None = None
    #: The Task tracker, to move a task to ``merged`` or ``published``. ``None`` only reads.
    tasks: TaskTable | None = None

    async def sync(self, now: str) -> list[StepEvent]:
        """One :func:`sync` over the tasks followed now.

        Raises:
            RateLimited: If the GraphQL budget is spent.
        """
        return await sync(
            self.prs,
            self.steps,
            self.signals,
            await self.tracked(),
            self.config_for,
            now,
            self.tasks,
        )

    async def landing_of(self, task: Task) -> TaskLanding | None:
        """``task``'s landing as the wire carries it, or ``None`` until built. Reads nothing from GitHub."""
        if task.status not in BUILD_ENDED_STATUSES:
            return None
        config = self.config_for(task.project)
        tracked = _tracked(task, await self._merged_at(task))
        prs = await _read_all(self.prs, self.steps, tracked)
        envs: dict[str, EnvLandingState] = {}
        if prs:
            for step in DEPLOY_STEPS:
                if step in config.deploy_environments:
                    envs[step] = env_state(prs, step)
        return {"status": status_of(tracked, prs, config) or "done", "envs": envs}

    async def _merged_at(self, task: Task) -> str:
        """When the task's newest merged Merge request merged, or ``""``."""
        if self.merges is None:
            return ""
        found = await self.merges.for_task(task_key(task.project, task.id))
        return max((mr.merged for mr in found if mr.state == "merged"), default="")

    async def report(self) -> list[LandingRow]:
        """Each followed task, as the last sync left it. Reads nothing from GitHub."""
        configs: dict[str, MaelstromConfig] = {}
        rows: list[LandingRow] = []
        for task in await self.tracked():
            if task.project not in configs:
                configs[task.project] = self.config_for(task.project)
            prs = await _read_all(self.prs, self.steps, task)
            rows.append(
                LandingRow(task, prs, status_of(task, prs, configs[task.project]))
            )
        return rows


async def landing_table(landings: Landings, since: str | None = None) -> TextTable:
    """What ``mael comms landings`` prints: each followed task, or the steps after ``since``.

    ``since`` is a UTC ISO time, as the step store records one.
    """
    if since is not None:
        return {
            "columns": ["RECORDED", "PROJECT", "TASK", "PR", "STEP", "AT"],
            "rows": [
                {
                    "RECORDED": e.recorded_at,
                    "PROJECT": e.project,
                    "TASK": e.task_id,
                    "PR": f"#{e.pr_number}" if e.pr_number else "-",
                    "STEP": e.step,
                    "AT": e.at,
                }
                for e in await landings.steps.list(since)
            ],
        }
    rows: list[dict[str, str]] = []
    for row in await landings.report():
        known = bool(row.prs and row.status)
        rows.append(
            {
                "PROJECT": row.task.project,
                "TASK": row.task.task_id,
                "PR": " ".join(f"#{n}" for n in row.task.pr_numbers) or "-",
                "STATUS": row.status or "-",
                **{
                    step.upper(): env_state(row.prs, step) if known else "-"
                    for step in DEPLOY_STEPS
                },
            }
        )
    return {
        "columns": [
            "PROJECT",
            "TASK",
            "PR",
            "STATUS",
            *(s.upper() for s in DEPLOY_STEPS),
        ],
        "rows": rows,
    }


def env_state(prs: list[PullRequest | None], step: str) -> EnvLandingState:
    """How far ``prs`` have landed in ``step``: the least landed PR decides.

    A PR not yet merged is ``not_yet``. Otherwise an ``unknown`` PR makes the
    whole ``unknown``, and a ``not_yet`` PR makes it ``not_yet``.
    """
    states = []
    for pr in prs:
        if pr is None or not pr.merged_at:
            return NOT_YET
        states.append(pr.envs.get(step, EnvLanding(UNKNOWN)).state)
    for state in (UNKNOWN, NOT_YET):
        if state in states:
            return state  # type: ignore[return-value]
    return LANDED
