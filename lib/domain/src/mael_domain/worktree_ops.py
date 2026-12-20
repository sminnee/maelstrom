"""The worktree operations that are not a teardown: sync, and the environment.

``worktree_close.py`` holds close and remove. These two are the rest of what
the orchestrator offers over a worktree, and they are sequences for the same
reason: a step declares the scope it needs, so an operation cannot reach a
checkout another operation is already rewriting.

Both are one step. A sync is one git algorithm, whole — see
``docs/dev/worktree-steps.md``. A restart is two, because it is stop then start
rather than a third code path.

They live here rather than as closures in ``mael_orchestrator.cli`` so they can
be driven directly: the mode dispatch and the restart ordering are decisions,
and a decision no test can reach is a decision nothing holds.
"""

from collections.abc import Callable
from concurrent.futures import Executor
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from .env import check_secrets, start_env, stop_env
from .env_store import JsonEnvStore
from .secrets import SecretResolver
from .worktree import (
    SyncResult,
    merged_sync,
    rebase_in_progress,
    short_head,
    sync_worktree,
)
from .worktree_steps import (
    Scope,
    SequenceResult,
    Step,
    StepHook,
    StepOutcome,
    run_sequence,
)

#: The sync setting that autosquashes; the other is ``plain``. Mirrored by
#: ``validate.SYNC_MODES``.
SQUASH = "squash"

#: What an environment can be asked to do. Mirrored by ``validate.ENV_ACTIONS``.
START = "start"
STOP = "stop"
RESTART = "restart"


# No pre-push check: the sync runs in a locked step, and a long check would
# hold the worktree lock and hide its output from the UI.
def _sync(worktree_path: Path, squash: bool, token: str | None) -> SyncResult:
    return sync_worktree(
        worktree_path,
        squash=squash,
        abort_on_conflict=False,
        pre_push=False,
        token=token,
    )


def _start(
    project: str,
    worktree: str,
    worktree_path: Path,
    services: list[str] | None,
    *,
    install: bool | None,
    secrets: SecretResolver | None,
) -> list[str]:
    state = start_env(
        JsonEnvStore(),
        project,
        worktree,
        worktree_path,
        services=services,
        skip_install=None if install is None else not install,
        secrets=secrets,
    )
    return [
        f"{service.name}: started"
        for service in state.services
        if services is None or service.name in services
    ]


def _stop(
    project: str, worktree: str, worktree_path: Path, services: list[str] | None
) -> list[str]:
    return stop_env(
        JsonEnvStore(),
        project,
        worktree,
        services=services,
        worktree_path=worktree_path,
    )


def _check(
    worktree_path: Path,
    project: str,
    services: list[str] | None,
    secrets: SecretResolver | None,
) -> None:
    check_secrets(JsonEnvStore(), worktree_path, project, services, secrets)


@dataclass(frozen=True)
class SyncReport:
    """Where a sync left the worktree, for the agent the server tells.

    ``conflict`` is git's message when the rebase stopped on a conflict and
    stays in progress; ``None`` when the rebase is done. ``head`` is the
    short SHA of ``HEAD`` after the sync.
    """

    branch: str
    head: str
    conflict: str | None = None


@dataclass
class SyncRun(SequenceResult):
    """A sync's sequence result, with its report when the rebase ran."""

    report: SyncReport | None = None


@dataclass
class SyncSteps:
    """The collaborators the sync drives. Swapped whole in tests."""

    sync: Callable[[Path, bool, str | None], SyncResult] = _sync
    merged: Callable[[Path, str], SyncResult] = merged_sync
    head: Callable[[Path], str] = short_head
    in_progress: Callable[[Path], bool] = rebase_in_progress


class StartStep(Protocol):
    """The start step: a test double must take the same keywords."""

    def __call__(
        self,
        project: str,
        worktree: str,
        worktree_path: Path,
        services: list[str] | None,
        *,
        install: bool | None,
        secrets: SecretResolver | None,
    ) -> list[str]: ...


@dataclass
class EnvSteps:
    """The collaborators the environment operation drives."""

    start: StartStep = _start
    stop: Callable[[str, str, Path, list[str] | None], list[str]] = _stop
    check: Callable[[Path, str, list[str] | None, SecretResolver | None], None] = _check


def _report(
    result: SyncResult, worktree_path: Path, steps: SyncSteps
) -> SyncReport | None:
    """The report of a rebase that ran, or ``None`` when it did not start."""
    if result.success:
        return SyncReport(result.branch, steps.head(worktree_path))
    # ``had_conflicts`` is any non-zero rebase exit: only a rebase left in
    # progress is a conflict for an agent.
    if result.had_conflicts and steps.in_progress(worktree_path):
        return SyncReport(result.branch, steps.head(worktree_path), result.message)
    return None


async def _run_rebase(
    rebase: Callable[[], SyncResult],
    worktree_path: Path,
    project_path: Path,
    steps: SyncSteps,
    *,
    announce: Callable[[str], None],
    executor: Executor | None,
    hook: StepHook | None,
) -> SyncRun:
    """Run ``rebase`` as the one step of a sync, and keep its report.

    A conflict is a result, not a refusal: the step is done, and the report
    names the conflict. A rebase that did not start, or a refused push,
    blocks the step.
    """
    reports: list[SyncReport] = []

    def step() -> StepOutcome:
        result = rebase()
        report = _report(result, worktree_path, steps)
        if report is not None:
            reports.append(report)
        if not result.success and report is None:
            return StepOutcome(blocked=result.message)
        if not result.success:
            return StepOutcome(
                messages=[f"Rebase stopped on a conflict: {result.message}"]
            )
        if result.push_failed:
            return StepOutcome(blocked=f"{result.message}. {result.push_message}")
        pushed = [result.push_message] if result.push_message else []
        return StepOutcome(messages=[result.message, *pushed])

    ran = await run_sequence(
        [Step(name="rebase", run=step, scopes=(Scope.WORKTREE,))],
        announce=announce,
        repo=project_path,
        worktree=worktree_path,
        executor=executor,
        hook=hook,
    )
    return SyncRun(
        messages=ran.messages,
        blocked=ran.blocked,
        blocked_step=ran.blocked_step,
        report=reports[0] if reports else None,
    )


async def run_sync(
    project: str,
    worktree: str,
    worktree_path: Path,
    project_path: Path,
    mode: str,
    *,
    token: str | None = None,
    steps: SyncSteps | None = None,
    announce: Callable[[str], None] = lambda line: None,
    executor: Executor | None = None,
    hook: StepHook | None = None,
) -> SyncRun:
    """Rebase ``worktree`` onto ``origin/main``, then push it.

    ``mode`` is ``plain`` or ``squash``. A conflict stays in progress, and
    ``result.report`` names it: an agent resolves it, so nothing is pushed.

    The worktree scope, not the repo scope: the sync's own fetch takes the repo
    scope where it belongs, and declaring it here as well would deadlock — see
    ``worktree_steps``.

    ``token`` is the GitHub token the push uses; see :func:`sync_worktree`.
    A refused push blocks the step: the rebase stands,
    but the branch on GitHub is not the one the UI would report.

    Never raises for a refusal: read ``result.ok``.
    """
    steps = steps or SyncSteps()
    return await _run_rebase(
        lambda: steps.sync(worktree_path, mode == SQUASH, token),
        worktree_path,
        project_path,
        steps,
        announce=announce,
        executor=executor,
        hook=hook,
    )


async def run_merged_sync(
    worktree_path: Path,
    project_path: Path,
    merged_head: str,
    *,
    steps: SyncSteps | None = None,
    executor: Executor | None = None,
    hook: StepHook | None = None,
) -> SyncRun:
    """The **Merged sync** of one worktree, as a step under the worktree scope.

    See :func:`mael_domain.worktree.merged_sync`. Never pushes.
    """
    steps = steps or SyncSteps()
    return await _run_rebase(
        lambda: steps.merged(worktree_path, merged_head),
        worktree_path,
        project_path,
        steps,
        announce=lambda line: None,
        executor=executor,
        hook=hook,
    )


async def run_env(
    project: str,
    worktree: str,
    worktree_path: Path,
    project_path: Path,
    action: str,
    *,
    service: str | None = None,
    install: bool | None = None,
    secrets: SecretResolver | None = None,
    steps: EnvSteps | None = None,
    announce: Callable[[str], None] = lambda line: None,
    executor: Executor | None = None,
    hook: StepHook | None = None,
) -> SequenceResult:
    """Start, stop or restart the environment in ``worktree``.

    ``restart`` is the other two in order. A stop that fails stops the
    sequence, so a half-restart never happens: starting over a process that
    would not die hides the fault behind a running service.

    ``service`` names the one service to act on; omit it for the whole
    environment. ``install`` forces the install step on or off; ``None``
    leaves it to the start. ``secrets`` resolves the Declared secrets. A
    restart checks them before its stop, so a missing secret leaves the
    environment up.

    Never raises for a failure: read ``result.ok``.
    """
    steps = steps or EnvSteps()
    services = [service] if service else None

    def stop() -> StepOutcome:
        if action not in (STOP, RESTART):
            return StepOutcome()
        if action == RESTART:
            try:
                steps.check(worktree_path, project, services, secrets)
            except Exception as exc:  # noqa: BLE001 — the caller reads the refusal
                return StepOutcome(blocked=f"Could not restart the environment: {exc}")
        try:
            return StepOutcome(
                messages=list(steps.stop(project, worktree, worktree_path, services))
            )
        except Exception as exc:  # noqa: BLE001 — the caller reads the refusal
            return StepOutcome(blocked=f"Could not stop the environment: {exc}")

    def start() -> StepOutcome:
        if action not in (START, RESTART):
            return StepOutcome()
        try:
            return StepOutcome(
                messages=list(
                    steps.start(
                        project,
                        worktree,
                        worktree_path,
                        services,
                        install=install,
                        secrets=secrets,
                    )
                )
            )
        except Exception as exc:  # noqa: BLE001 — the caller reads the refusal
            return StepOutcome(blocked=f"Could not start the environment: {exc}")

    return await run_sequence(
        [
            Step(name="stop_env", run=stop, scopes=(Scope.WORKTREE,)),
            Step(name="start_env", run=start, scopes=(Scope.WORKTREE,)),
        ],
        announce=announce,
        repo=project_path,
        worktree=worktree_path,
        executor=executor,
        hook=hook,
    )
