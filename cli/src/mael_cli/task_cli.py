"""Thin CLI for the task notebook: ``mael task ...``.

Each command parses arguments, asks the orchestrator server or a model function
from :mod:`mael_domain.task`, and prints the result. ``docs/dev/cli-over-api.md``
says which commands call the server.
"""

import json
import os
import subprocess
from dataclasses import dataclass
from datetime import datetime, tzinfo
from pathlib import Path
from urllib.parse import quote

import click

from mael_agent.harness_model import (
    HARNESS_CLAUDE,
    TRANSPORT_CLI,
    TRANSPORT_DAEMON,
    resolve_execute_model,
    resolve_model_reference,
    resolve_transport,
)
from mael_common.claude_paths import has_claude_transcript
from mael_common.cli_async import AsyncGroup
from mael_common.shell import exec_cmd
from mael_common.util import read_content_file
from mael_domain import session_discovery, task_actions
from mael_domain import task as model  # noqa: F401  (module, used as `model.*`)

# Second binding of the same module, for the few functions that take a `model`
# *parameter* (the `--model` flag / task field) and would otherwise shadow the
# alias above. Same module object — not a re-export.
from mael_domain import task as task_model
from mael_domain.build_runs import BuildRuns, parse_trigger
from mael_domain.build_runs_github import GhBuildRuns
from mael_domain.comm_store import CommStore, SqliteCommStore
from mael_domain.context import load_global_config, resolve_context, resolve_project
from mael_domain.protocol import StatusMoved, TaskDetail, TaskFollower, TaskRow
from mael_domain.shared_dir import core_plugin_dir
from mael_domain.state_db.db import StateDb
from mael_domain.state_db.migrate import open_state_db
from mael_domain.state_db.paths import get_state_db_path
from mael_domain.state_db.types import StateDbError
from mael_domain.task_launch import (
    LaunchBlocked,
    check_not_live,
    check_synced,
    conflict_first_prompt,
    open_conflict_event,
    prepare_launch,
)
from mael_domain.task_table import SqliteTaskTable
from mael_domain.worktree import (
    get_current_branch,
    list_worktrees,
    setup_worktree_for_branch,
)
from mael_domain.worktree_model import WorktreeError

from .env_cli import refresh_worktree_env
from .orchestrator_client import (
    OrchestratorClient,
    OrchestratorRefused,
    calling_session,
    launch_host,
    parent_url,
    refuse_with_parent,
    wait_for_operation,
)
from .table_cli import draw_table
from .worktree_launcher import (
    NO_TERMINAL_REFUSAL,
    build_task_launch_line,
    has_terminal,
    launch_agent_in_worktree,
    start_install_async,
)


def resolve_harness_or_fail(cli: bool = False, daemon: bool = False) -> str:
    """Resolve transport flags and render their errors as Click errors."""
    try:
        return resolve_transport(cli=cli, daemon=daemon)
    except ValueError as e:
        raise click.ClickException(str(e))


def _harness_options(default: str = TRANSPORT_CLI):
    """Add mutually-exclusive CLI and daemon transport flags.

    ``default`` only marks which flag's help says "(default)"; the command
    resolves the flags itself.
    """

    def help_for(text: str, transport: str) -> str:
        return f"{text} (default)." if transport == default else f"{text}."

    def decorator(f):
        def removed_because(hint: str):
            def removed(
                _ctx: click.Context,
                param: click.Parameter,
                value: str | bool | None,
            ):
                if value is not None and value is not False:
                    raise click.UsageError(f"{param.opts[0]} was removed; {hint}.")
                return value

            return removed

        removed = removed_because("use --cli or --daemon")
        f = click.option(
            "--here",
            is_flag=True,
            hidden=True,
            expose_value=False,
            callback=removed_because("--cli runs in this shell"),
        )(f)
        f = click.option(
            "--harness", hidden=True, expose_value=False, callback=removed
        )(f)
        f = click.option(
            "--claude", is_flag=True, hidden=True, expose_value=False, callback=removed
        )(f)
        f = click.option(
            "--codex", is_flag=True, hidden=True, expose_value=False, callback=removed
        )(f)
        f = click.option(
            "--daemon",
            is_flag=True,
            help=help_for("Launch through the agent daemon", TRANSPORT_DAEMON),
        )(f)
        return click.option(
            "--cli",
            is_flag=True,
            help=help_for("Run the model CLI in this shell", TRANSPORT_CLI),
        )(f)

    return decorator


def _current_branch_or_none() -> str | None:
    """Detect the current git branch, or ``None`` when there's no preference.

    Returns ``None`` outside a git repo (any failure), and treats ``main`` or
    an empty result as "no branch preference" so the command degrades to global
    next-task behavior.
    """
    try:
        branch = get_current_branch(Path.cwd())
    except (subprocess.CalledProcessError, OSError):
        return None
    if not branch or branch == "main":
        return None
    return branch


#: The open state database, and the table over it, for this invocation.
#: ``AsyncGroup`` opens one loop around the whole command, so one connection
#: serves every call under it and is closed when the process ends.
_DB: StateDb | None = None


def open_task_table() -> SqliteTaskTable:
    """The task table, opened once per ``mael`` invocation.

    Public so the other CLIs that read tasks — ``mael session list``, the agent
    daemon's listing — reach the same table rather than opening a second
    connection to it.

    The database is *checked*, not migrated: only the install script
    upgrades it. A database behind this build refuses here and names the
    upgrade.
    """
    global _DB
    if _DB is None:
        # The directory may not exist on a machine that has never run a mael
        # command. sqlite3 raises OperationalError rather than creating it,
        # which would surface as a traceback rather than an empty notebook.
        path = get_state_db_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        _DB = open_state_db(path)
    return SqliteTaskTable(_DB)


async def _table() -> SqliteTaskTable:
    """The task table, with the schema gate checked on first use.

    Async because :meth:`StateDb.check` is, and because every caller is already
    a coroutine — the loop is open at the top of the invocation.
    """
    table = open_task_table()
    global _CHECKED
    if not _CHECKED:
        try:
            await _DB.check()  # type: ignore[union-attr]  # set by open_task_table
        except StateDbError as exc:
            raise click.ClickException(str(exc)) from exc
        _CHECKED = True
    return table


async def _comm_store() -> CommStore:
    """The comm store, in the same database as the task table.

    ``_table`` opens and checks that database, and ``open_task_table`` keeps it.
    """
    await _table()
    assert _DB is not None
    return SqliteCommStore(_DB)


async def _checked_comms(comms: tuple[str, ...]) -> list[str]:
    """The ``--comm`` values, each checked to name a comm. ``''`` gives ``[]``.

    The CLI checks and the model does not, so a typo shows at once rather than
    as a task linked to nothing.
    """
    ids = [c for c in comms if c]
    store = await _comm_store()
    for id in ids:
        if await store.read(id) is None:
            raise click.ClickException(f"Comm not found: {id}")
    return list(dict.fromkeys(ids))


#: Whether this invocation has already checked the schema. One check per
#: process: the schema cannot move under a running command.
_CHECKED = False


def _read_content_file(content_file: str | None) -> str:
    """Read the ``--content-file`` argument, converting a missing path to a CLI error.

    The reading itself lives in :func:`mael_common.util.read_content_file`, shared
    with ``mael wiki update``; this wrapper is the CLI-layer error conversion.
    """
    try:
        return read_content_file(content_file)
    except FileNotFoundError:
        raise click.ClickException(f"Content file not found: {content_file}")


def _check_trigger(
    ctx: click.Context, param: click.Parameter, value: str | None
) -> str | None:
    """Refuse a ``--trigger`` that does not parse, so a typo does not park silently."""
    if value and parse_trigger(value) is None:
        raise click.BadParameter(
            f"{value!r} is not 'gh-action/<workflow>[@<branch>] [<conclusion>,...]'."
        )
    return value


def echo_open_conflict(message: str, *, agent: bool = True) -> None:
    """Say that the open left a conflict, and who resolves it.

    ``agent=False`` is a launch that starts no agent, so the advice is the
    user's own.
    """
    click.echo(message, err=True)
    if agent:
        advice = "The agent resolves it with /resolve-rebase-conflicts."
    else:
        advice = (
            "Resolve it with /resolve-rebase-conflicts in an agent, or run "
            "mael sync --abort to restore the worktree."
        )
    click.echo(f"The rebase is still in progress. {advice}", err=True)


async def _run_task(
    table: SqliteTaskTable,
    project: str,
    task: "model.Task",
    *,
    fresh: bool = False,
    new_session: bool = False,
    harness: str = TRANSPORT_CLI,
) -> None:
    """Prepare the task's worktree, mark the task in-progress, and launch it.

    ``harness`` picks the launch. The daemon starts a driven agent and prints
    its attach command; if the start fails the task goes back to TODO, so it
    never lingers in-progress without a session and the next run retries.
    ``--cli`` runs the harness in this shell, in the worktree, via
    ``exec_cmd`` — an ``execvp`` that never returns — so every write MUST
    complete before it. A process with no terminal (``has_terminal``) is
    refused.

    ``fresh=True`` marks a just-created task (load-many head, ``add --run``, a
    scheduled run): it has no prior conversation, so it always launches with
    ``--session-id`` and never ``--resume``. The relaunch callers (``task run`` /
    ``task next``) leave it ``False`` so they still resume a stopped session.

    ``new_session=True`` starts a **New session** on a task that ran before: a
    new session id in place of the current one, and a prompt that names the
    earlier sessions.
    """
    if harness == TRANSPORT_CLI and not has_terminal():
        raise click.ClickException(NO_TERMINAL_REFUSAL)
    # One sweep answers both questions below: is this task already running, and
    # is anything running in the worktree the open is about to rebase.
    # Swept here, on the loop: the lazy property falls back to a thread when a
    # loop is running, and the state database is bound to the loop's thread.
    live = await session_discovery.LiveSessionSet().sweep()
    if new_session:
        # The plan's new id runs nowhere yet, so the check below cannot see
        # a live agent of this task. Each earlier session is checked here.
        try:
            for session in task.sessions:
                check_not_live(task.id, session.id, live)
        except LaunchBlocked as e:
            raise click.ClickException(str(e))
    # The plan settles the session id, env, permission mode and branch once,
    # the same way the orchestrator server does. Codex makes its own thread id,
    # so a --cli Codex launch pins, resumes and guards nothing.
    try:
        plan = await prepare_launch(table, project, task, new_session=new_session)
    except LaunchBlocked as e:
        raise click.ClickException(str(e))
    added = plan.session_id if new_session else ""
    try:
        ref = resolve_model_reference(plan.model, task.mode)
        if harness == TRANSPORT_DAEMON and ref.harness != HARNESS_CLAUDE:
            raise click.ClickException(
                f"The {ref.harness} daemon is not available; use --cli with a {ref.harness}:* model."
            )
        if plan.execute_model:
            # Refused here rather than at the daemon, where the plan is already
            # approved and the context already cleared.
            try:
                resolve_execute_model(plan.execute_model)
            except ValueError as e:
                raise click.ClickException(str(e))
        has_session_id = ref.harness == HARNESS_CLAUDE
        session_id = plan.session_id if has_session_id else None
        # Refuse a second parallel launch *of this task*. A finished session leaves
        # nothing running, so a finished task stays re-runnable.
        if has_session_id:
            try:
                check_not_live(task.id, plan.session_id, live)
            except LaunchBlocked as e:
                raise click.ClickException(str(e))

        # Skills running inside the session self-reference via these — e.g. to
        # `mael task done $MAEL_TASK_ID` and `--follow-end linear.<parent>`.
        session_env = plan.env
        perm = plan.permission_mode

        ctx = resolve_context(project, require_project=True, arg_is_project=True)
        project_path = ctx.project_path
        if project_path is None or not project_path.exists():
            raise click.ClickException(
                f"Project '{project}' not found at {project_path}"
            )
        branch = plan.branch
        # ``run_install=False``: each launch below starts the installer in the background.
        try:
            result = setup_worktree_for_branch(
                project_path,
                project,
                branch,
                run_install=False,
                live=live,
                announce=click.echo,
            )
        except (ValueError, WorktreeError) as e:
            raise click.ClickException(str(e))
        # Before the in-progress write below, so a refused launch leaves the task TODO.
        try:
            check_synced(task.id, branch, result)
        except LaunchBlocked as e:
            raise click.ClickException(str(e))
        prompt = plan.prompt
        conflict = open_conflict_event(result)
        if result.conflict is not None and conflict is not None:
            echo_open_conflict(result.conflict.message)
            prompt = conflict_first_prompt(conflict, plan.prompt, perm == "plan")
            if perm == "plan":
                perm = "auto"
        # A rejected push is not a failed sync: the rebase landed, so the session may
        # start. Say so anyway — the branch and its remote have diverged, and nobody
        # is watching this run to notice.
        if result.sync is not None and result.sync.push_failed:
            click.echo(result.sync.push_message, err=True)
        if result.rebuilds_env:
            refresh_worktree_env(
                project, result.name, project_path, result.path, fatal=False
            )
    except click.ClickException:
        if added:
            await model.drop_session(table, project, task.id, added)
        raise

    # Resume a previously-started (now-stopped) session rather than re-creating
    # its id: the worktree the session lives in is the one just set up.
    # fresh ⇒ never resume; see docstring. Codex has no id to resume.
    resume = False
    if has_session_id and not fresh:
        assert session_id is not None  # set above on the claude path
        resume = has_claude_transcript(result.path, session_id)
    await task_actions.move_with_actions(
        table, project, task.id, model.STATUS_IN_PROGRESS, warn=_warn
    )  # write BEFORE launch; fires pre_action
    suffix = " (resuming)" if resume else ""
    click.echo(f"Running {task.id} on {branch}{suffix}")
    click.echo(f"  → {project}/{result.name} ({result.action})")

    if harness == TRANSPORT_CLI:
        if plan.execute_model:
            # A CLI session has no daemon, so nothing switches the model when
            # the plan is approved. Said rather than dropped silently.
            click.echo(
                f"Ignoring the execute model {plan.execute_model!r}: a --cli "
                "session has no daemon to switch it when the plan is approved.",
                err=True,
            )
        start_install_async(result.path)
        exec_cmd(
            build_task_launch_line(
                project,
                task.id,
                perm,
                env=session_env,
                session_id=session_id,
                resume=resume,
                model=plan.model,
                harness=ref.harness,
                plugin_dir=core_plugin_dir(),
                prompt=prompt if conflict is not None else None,
            ),
            cwd=result.path,
            env=session_env,
        )
        return

    started = await launch_agent_in_worktree(
        result.path,
        permission_mode=perm,
        env=session_env,
        session_id=session_id,
        resume=resume,
        model=plan.model,
        execute_model=plan.execute_model,
        prompt=prompt,
    )
    if not started:
        # No agent started, so roll the task back to TODO — a task that never
        # launched must never be left in-progress. It stays re-runnable with
        # `mael task run`; the scheduler has moved its watermark and does not
        # retry it. If the store write itself raises, the run aborts loudly
        # (leaving the task in-progress) rather than silently.
        await task_actions.move_with_actions(
            table, project, task.id, model.STATUS_TODO, warn=_warn
        )
        if added:
            await model.drop_session(table, project, task.id, added)
        # The launcher already named the reason.
        click.echo(f"Left {task.id} TODO (mael task run {task.id})", err=True)


def _warn(line: str) -> None:
    """Report a lifecycle action's line on stderr."""
    click.echo(line, err=True)


def _resolve_task_id(id: str | None) -> str:
    """Return the task id from the arg, falling back to ``MAEL_TASK_ID``."""
    task_id = id or os.environ.get("MAEL_TASK_ID")
    if not task_id:
        raise click.ClickException("No task id given and MAEL_TASK_ID is not set.")
    return task_id


def _task_call(
    project: str,
    id: str,
    action: str = "",
    body: dict | None = None,
    *,
    method: str = "",
):
    """Call the task or its ``action`` on the server that holds the task.

    ``method`` defaults to POST with a ``body``, else GET. Each id is quoted,
    so an id with ``/`` or ``?`` in it names no other route. An unknown id is
    "Task not found".
    """
    path = f"/api/tasks/{quote(project, safe='')}/{quote(id, safe='')}"
    if action:
        path = f"{path}/{action}"
    method = method or ("POST" if body is not None else "GET")
    try:
        return OrchestratorClient.for_tasks().request(method, path, body)
    except OrchestratorRefused as exc:
        if exc.code == "unknown_id":
            raise click.ClickException(f"Task not found: {id}") from exc
        raise


def _fetch_rows() -> list[TaskRow]:
    """Every task in every project, as the orchestrator server lists them."""
    return OrchestratorClient.for_tasks().get("/api/tasks")["tasks"]


def _search_rows(text: str) -> list[TaskRow]:
    """The tasks, in every project, whose title or content holds ``text``."""
    try:
        return OrchestratorClient.for_tasks().get(
            f"/api/tasks/search?q={quote(text, safe='')}"
        )["tasks"]
    except OrchestratorRefused as exc:
        raise click.ClickException(exc.message) from exc


def _notebook_id(wire_id: str) -> str:
    """The notebook id of a wire id, ``<project>/<notebook id>``."""
    return wire_id.rpartition("/")[2]


def _follow_label(project: str, wire_id: str) -> str:
    """The label of a followed task: bare in ``project``, else the wire id."""
    return task_model.follow_ref(
        project, *task_model.split_follow_ref(project, wire_id)
    )


def register_pr(
    task_id: str | None, number: int, url: str, project: str | None = None
) -> str:
    """Add a PR to a task's Registered PRs, and return the task's id.

    ``task_id`` falls back to ``MAEL_TASK_ID``, and ``project`` to the cwd's.
    The one CLI path to ``PUT /api/tasks/{project}/{id}/pr``, shared by
    ``mael gh create-pr`` and ``mael gh link-pr``.
    """
    task_id = _resolve_task_id(task_id)
    _task_call(
        _project_or_fail(project),
        task_id,
        "pr",
        {"number": number, "url": url},
        method="PUT",
    )
    return task_id


def withdraw_pr(
    task_id: str | None, number: int | None = None, project: str | None = None
) -> tuple[str, int]:
    """Unlink PR ``number`` from a task (its newest without one); return the task id and PR number.

    ``task_id`` falls back to ``MAEL_TASK_ID``, and ``project`` to the cwd's.
    The server picks the PR when ``number`` is ``None``, and its reply does not
    name it: the PR that left is the one the reply no longer lists.
    """
    task_id = _resolve_task_id(task_id)
    proj = _project_or_fail(project)
    before: TaskDetail | None = None if number else _task_call(proj, task_id)
    after: TaskDetail = _task_call(
        proj, task_id, "pr", {"number": number}, method="DELETE"
    )
    if number:
        return task_id, number
    assert before is not None
    left = {pr["number"] for pr in before["prs"]} - {
        pr["number"] for pr in after["prs"]
    }
    if len(left) != 1:
        raise click.ClickException(
            f"Withdrew a PR from {task_id}, but the task changed meanwhile: "
            "check it with `mael task show`."
        )
    return task_id, left.pop()


def _project_or_fail(project: str | None) -> str:
    """``project``, or the cwd's, as a click refusal when there is none."""
    try:
        return resolve_project(project)
    except ValueError as exc:
        raise click.ClickException(str(exc)) from exc


def _session_var(name: str, project: str) -> str:
    """The launching session's ``name`` variable, when it belongs to ``project``.

    ``MAEL_TASK_ID`` and ``MAEL_TASK_PARENT`` are bare ids. ``MAEL_TASK_PROJECT``
    names their project, so a command aimed at another project with ``-p``
    gets ``''``: the id would name an unrelated task there. A session launched
    before ``MAEL_TASK_PROJECT`` existed has no project, and keeps the value.
    """
    session_project = os.environ.get("MAEL_TASK_PROJECT")
    if session_project and session_project != project:
        return ""
    return os.environ.get(name, "")


def _default_parent(parent: str, project: str) -> str:
    """Default an unset ``--parent`` to the launching session's parent.

    A session launched by ``mael task run`` exports ``MAEL_TASK_PARENT`` — the
    launching task's parent, or the task's own id when it has none — so a
    parentless planning session still chains its children under one
    parent/branch (one PR per chain) instead of each becoming a fresh orphan.
    For a Linear-rooted task this is the ``linear.<ID>`` parent. Chain tasks a
    skill emits nest under it without spelling it out; an explicit ``parent``
    always wins. A task for another project gets no default.
    """
    return parent or _session_var("MAEL_TASK_PARENT", project)


@dataclass(frozen=True)
class _Opt:
    """CLI presentation for a block-settable field. Keyed by TASK_FIELDS key.

    ``help`` is the create-time wording (``task add`` / ``linear plan``);
    ``update_help`` is the edit-time wording for ``task update``, which reads as
    "Set the task's …" and, for the clearable fields, documents ``''``. A field
    with no ``update_help`` is not offered by ``task update`` at all.
    """

    help: str
    short: str | None = None
    choices: tuple[str, ...] | None = None
    update_help: str | None = None


# One row per ``block=True`` field in ``model.TASK_FIELDS`` — except ``title``,
# which is block-settable but never a flag (a positional argument on ``task add``,
# hardcoded on ``linear plan``). A field added to ``TASK_FIELDS`` without a row
# here fails the guard test in cli/tests/test_task_cli.py rather than silently going
# missing from every task-creating command.
_BLOCK_OPTIONS: dict[str, _Opt] = {
    "command": _Opt(
        "Command to launch the session with.",
        short="-c",
        update_help="Set the task's command/skill the session launches with.",
    ),
    "mode": _Opt(
        "Session mode (default: plan; 'auto' for an unattended execute session, "
        "'normal' for a non-planning session).",
        short="-m",
        update_help="Set the task's mode (e.g. normal, plan).",
    ),
    "branch": _Opt(
        "Branch for the task (default: task/<id>).",
        short="-b",
        update_help="Set the task's branch.",
    ),
    # `parent` is create-time only: re-parenting an existing task would move its
    # id and branch, which is `task update --id`'s job, not a field edit.
    "parent": _Opt("Parent task id (creates a child id).", short="-P"),
    "pre-action": _Opt(
        "Lifecycle action fired when the task starts (e.g. linear.in-progress).",
        update_help="Set the start lifecycle action (pass '' to clear).",
    ),
    "post-action": _Opt(
        "Lifecycle action fired when the task finishes (e.g. linear.done).",
        update_help="Set the finish lifecycle action (pass '' to clear).",
    ),
    "priority": _Opt(
        "Task priority (default: medium; affects list ordering and `task next`).",
        choices=model.PRIORITIES,
        update_help="Set the task's priority (affects list ordering and `task next`).",
    ),
    "model": _Opt(
        "LLM model for the session, e.g. 'opus' or a full id "
        f"(default: {task_model.DEFAULT_MODEL}, applied at launch).",
        update_help=(
            "Set the task's LLM model, e.g. 'opus' "
            "(pass '' to unset it, which launches on the default)."
        ),
    ),
    "execute-model": _Opt(
        "LLM model to switch to when the session's plan is approved "
        "(default: none, which keeps the session on --model throughout). "
        "Claude models only.",
        update_help=(
            "Set the model the session switches to on plan approval "
            "(pass '' to clear, which keeps it on --model throughout)."
        ),
    ),
    "post-merge": _Opt(
        "Work the agent does after the merge, such as a deploy check. With it "
        "set, the task is done only once published.",
        update_help="Set the task's post-merge work (pass '' to clear).",
    ),
}

# Block-settable fields that are never CLI flags. ``title`` is the task's
# positional argument, not an option. ``comms`` is a list, so it is not a
# string flag: ``task add`` and ``task update`` declare their own repeatable
# ``--comm``, and the other creating commands inherit comms (see ``task.create``).
_NON_OPTION_BLOCK_KEYS = frozenset({"title", "comms"})


def _option_specs():
    """Yield the ``(spec, _Opt)`` pairs that become CLI flags, in field order.

    The one place that walks ``TASK_FIELDS`` and enforces that every
    block-settable field has presentation metadata, so both derivations below
    fail loudly on a new field rather than silently omitting it.
    """
    for spec in model.TASK_FIELDS:
        if not spec.block or spec.key in _NON_OPTION_BLOCK_KEYS:
            continue
        opt = _BLOCK_OPTIONS.get(spec.key)
        if opt is None:
            raise RuntimeError(
                f"Block-settable field {spec.key!r} has no _BLOCK_OPTIONS row; "
                "add one (or list it in _NON_OPTION_BLOCK_KEYS) so every "
                "task-creating command exposes it."
            )
        yield spec, opt


def block_task_options(
    f=None, *, distinguish_unset: bool = False, follows: bool = True
):
    """Apply the click options for every block-settable field, plus
    --follow/--follow-end. Mirrors _BLOCK_KEYS so the CLI vocabulary and the
    load-many block vocabulary cannot drift.

    Derived from ``model.TASK_FIELDS`` (the single field declaration) so a new
    block-settable field appears on every task-creating command at once, with the
    presentation — help text, short flag, choices — coming from ``_BLOCK_OPTIONS``.
    Decorators apply bottom-up, so the list is reversed to keep ``--help`` order
    matching ``TASK_FIELDS`` order.

    ``distinguish_unset=True`` defaults the options to ``None`` instead of ``''``,
    so a command that supplies its own defaults (``mael linear plan``) can tell
    "flag not passed" from an explicit ``--post-action ''`` meaning "clear it".
    Without it an empty value is indistinguishable from unset, and the command's
    default would silently win — see ``cmd_plan``.

    ``follows=False`` drops the --follow/--follow-end addendum for a command
    that has nothing to wire (``task draft``: chain wiring happens at promote
    time, when ids exist).
    """
    unset = None if distinguish_unset else ""

    def wrap(f):
        return _apply_block_options(f, unset, follows=follows)

    return wrap if f is None else wrap(f)


def _apply_block_options(f, unset: str | None, *, follows: bool = True):
    """Attach one click option per block-settable field. See the caller above."""
    decorators = []
    for spec, opt in _option_specs():
        flags = [f"--{spec.key}"]
        if opt.short:
            flags.insert(0, opt.short)
        kwargs: dict = {"help": opt.help}
        if opt.choices is not None:
            # A choice-typed option defaults to None ("unset") rather than "",
            # so click doesn't have to validate an empty default.
            kwargs["type"] = click.Choice(opt.choices)
            kwargs["default"] = None
        else:
            kwargs["default"] = unset
        # Name the dest explicitly: click would derive it from the flag anyway,
        # but stating it keeps kebab→snake mapping visible at this seam.
        decorators.append(click.option(*flags, spec.attr, **kwargs))
    # The follow keys are not task fields (they resolve into `follows` at
    # creation time), so they ride as an explicit addendum — exactly as
    # ``_BLOCK_KEYS`` unions them in.
    if follows:
        decorators.append(
            click.option(
                "--follow",
                "follows",
                multiple=True,
                help="Id this task follows (repeatable).",
            )
        )
        decorators.append(
            click.option(
                "--follow-end",
                "follow_ends",
                multiple=True,
                help="Follow the end leaves of the given id's follows-chain (repeatable).",
            )
        )
    for decorator in reversed(decorators):
        f = decorator(f)
    return f


def block_task_update_options(f):
    """Apply ``task update``'s field options, derived from the same declaration.

    The edit-time sibling of :func:`block_task_options`. Two things differ from
    the create-time flags, which is why this is a separate derivation rather than
    a shared one:

    - **Unset means "leave alone".** Every option defaults to ``None`` so
      :func:`task.update` can distinguish "not passed" from an explicit ``''``
      that clears the field. The create-time flags default to ``''`` because
      there is nothing to preserve.
    - **Fewer fields.** Only those with an ``update_help`` are offered; ``parent``
      is create-time only (re-parenting is ``--id``'s job).

    Short flags are deliberately *not* carried over: ``task update`` has never had
    them, and ``-b``/``-c`` on an edit command are easy to fire by accident.
    """
    decorators = []
    for spec, opt in _option_specs():
        if opt.update_help is None:
            continue
        kwargs: dict = {"help": opt.update_help, "default": None}
        if opt.choices is not None:
            kwargs["type"] = click.Choice(opt.choices)
        decorators.append(click.option(f"--{spec.key}", spec.attr, **kwargs))
    for decorator in reversed(decorators):
        f = decorator(f)
    return f


@click.group("task", cls=AsyncGroup)
def task() -> None:
    """Manage the task notebook."""


@task.command("add")
@click.argument("title", required=False, default=None)
@click.option("-p", "--project", default=None, help="Project name (default: from cwd).")
@block_task_options
@click.option(
    "--content-file",
    default=None,
    help="File whose contents become the task's Content section ('-' reads stdin).",
)
@click.option(
    "--from",
    "from_id",
    default=None,
    help="Seed the new task by duplicating this task's recipe; other flags override.",
)
@click.option(
    "--template",
    "is_template",
    is_flag=True,
    help="Park the new task in 'template' status (a reusable, non-actionable recipe).",
)
@click.option(
    "--schedule",
    default=None,
    help="Cron expression (acted on only for template tasks); e.g. '0 9 * * 1-5'.",
)
@click.option(
    "--trigger",
    default=None,
    callback=_check_trigger,
    help="Fire on a finished build (template tasks only); e.g. "
    "'gh-action/nightly.yml', 'gh-action/<workflow>[@<branch>] [<conclusion>,...]'.",
)
@click.option(
    "--comm",
    "comms",
    multiple=True,
    help="Comm this task feeds (repeatable; default: the comms of the parent, follows and session tasks).",
)
@click.option(
    "--sensitive/--no-sensitive",
    default=None,
    help="Delete the task's attachments and agent transcripts when it is done. "
    "(default: as the parent, copied and session tasks).",
)
@click.option(
    "-e",
    "--edit",
    "edit",
    is_flag=True,
    help="Open the new task in $EDITOR after creating it.",
)
@click.option(
    "-r", "--run", is_flag=True, help="Launch the task as a session immediately."
)
@_harness_options(default=TRANSPORT_DAEMON)
async def task_add(
    title: str | None,
    project: str | None,
    command: str,
    mode: str,
    # NB: shadows the `task as model` module alias for this function's body — it
    # is the --model flag's value here, and the body never needs the module.
    model: str,
    execute_model: str,
    priority: str | None,
    branch: str,
    parent: str,
    pre_action: str,
    post_action: str,
    post_merge: str,
    follows: tuple[str, ...],
    follow_ends: tuple[str, ...],
    content_file: str | None,
    from_id: str | None,
    is_template: bool,
    schedule: str | None,
    trigger: str | None,
    comms: tuple[str, ...],
    sensitive: bool | None,
    edit: bool,
    run: bool,
    cli: bool,
    daemon: bool,
) -> None:
    """Add a new task and print its id."""
    check_run_transport(run, cli, daemon)
    content = _read_content_file(content_file) if content_file is not None else None
    await add_task(
        title=title,
        project=project,
        command=command,
        mode=mode,
        model=model,
        execute_model=execute_model,
        priority=priority,
        branch=branch,
        parent=parent,
        pre_action=pre_action,
        post_action=post_action,
        post_merge=post_merge,
        follows=follows,
        follow_ends=follow_ends,
        content=content,
        from_id=from_id,
        is_template=is_template,
        schedule=schedule,
        trigger=trigger,
        # `--comm ''` opts out of the inherited comms.
        comms=list(dict.fromkeys(c for c in comms if c)) if comms else None,
        sensitive=sensitive,
        edit=edit,
        run=run,
        cli=cli,
    )


async def add_task(
    *,
    title: str | None = None,
    project: str | None,
    command: str = "",
    mode: str = "",
    model: str = "",
    execute_model: str = "",
    priority: str | None = None,
    branch: str = "",
    parent: str = "",
    pre_action: str = "",
    post_action: str = "",
    post_merge: str = "",
    follows: tuple[str, ...] = (),
    follow_ends: tuple[str, ...] = (),
    content: str | None = None,
    from_id: str | None = None,
    is_template: bool = False,
    schedule: str | None = None,
    trigger: str | None = None,
    comms: list[str] | None = None,
    sensitive: bool | None = None,
    edit: bool = False,
    run: bool = False,
    cli: bool = False,
) -> str:
    """Create a task on the orchestrator server (and optionally launch it).

    The one create path for ``mael task add`` and every other command that
    creates a task (``mael linear plan``). The server writes the task and puts
    it on the desk; this resolves the environment and prints the id. An empty
    flag is left out, so the server's default wins, or under ``from_id`` the
    source's value. ``content`` of ``None`` is left out too: pass ``""`` to
    blank a duplicate's content.

    ``run`` launches on the server, on the daemon, unless ``cli`` runs it in
    this shell. ``edit`` opens the new task in ``$EDITOR`` first.
    """
    # Each refusal comes before the project and the create: none needs a
    # project directory, and none leaves a task behind.
    if edit:
        refuse_with_parent("task add --edit")
    if run and cli:
        refuse_with_parent("task add --run --cli")
    proj = resolve_project(project)
    if from_id is None and not (title and title.strip()):
        raise click.ClickException("A title is required (or pass --from <task-id>).")
    host = launch_host() if run else ""
    fields = {
        "title": title,
        "command": command,
        "mode": mode,
        "model": model,
        "executeModel": execute_model,
        "priority": priority,
        "branch": branch,
        "parent": _default_parent(parent, proj),
        "preAction": pre_action,
        "postAction": post_action,
        "postMerge": post_merge,
        "schedule": schedule,
        "trigger": trigger,
    }
    body: dict = {"project": proj, **{k: v for k, v in fields.items() if v}}
    if content is not None:
        body["content"] = content
    if comms is not None:
        body["comms"] = comms
    if sensitive is not None:
        body["sensitive"] = sensitive
    if follows:
        body["follows"] = [_qualified(proj, f) for f in follows]
    if follow_ends:
        body["followEnds"] = [_qualified(proj, f) for f in follow_ends]
    if from_id is not None:
        body["from"] = f"{proj}/{from_id}"
    # The session's own task: the new task inherits its comms.
    if made_by := _session_var("MAEL_TASK_ID", proj):
        body["source"] = f"{proj}/{made_by}"
    if is_template:
        body["status"] = task_model.STATUS_TEMPLATE
    # With --edit or --cli, the launch runs after the create, not in it.
    if run and not cli and not edit:
        body["launch"] = True
        if host:
            body["host"] = host
    client = OrchestratorClient.for_tasks()
    reply = client.post("/api/tasks", body)
    task_id = _notebook_id(reply["taskId"])
    click.echo(task_id)
    operation_id = reply.get("operationId")
    if operation_id and (edit or cli):
        # The operation names the task. A local write before it ends would
        # save the stand-in title and branch over the names.
        wait_for_operation(client, operation_id)
    if edit:
        table = await _table()
        try:
            await task_model.edit_in_editor(table, proj, task_id)
        except KeyError:
            raise click.ClickException(f"Task not found: {task_id}")
        except (RuntimeError, ValueError) as e:
            raise click.ClickException(str(e))
    if run and cli:
        table = await _table()
        new = await task_model.load(table, proj, task_id)
        await _run_task(table, proj, new, fresh=True, harness=TRANSPORT_CLI)
    elif run:
        launched = reply["operationId"] if body.get("launch") else None
        _echo_started(task_id, launched or _launch_on_server(proj, task_id))
    return task_id


def _qualified(project: str, task_id: str) -> str:
    """The wire id of ``task_id`` in ``project``.

    The ``*`` wildcard, and an id that is already qualified, stay as written.
    """
    return task_id if task_id == "*" or "/" in task_id else f"{project}/{task_id}"


def _launch_on_server(project: str, task_id: str, *, new_session: bool = False) -> str:
    """Launch a task on the server, and return the launch operation's id.

    On a host with a parent, the launch names this host: see :func:`launch_host`.
    """
    body: dict = {}
    if host := launch_host():
        body["host"] = host
    if new_session:
        body["newSession"] = True
    return _task_call(project, task_id, "launch", body)["operationId"]


def _echo_started(task_id: str, operation_id: str) -> None:
    click.echo(
        f"{task_id} started in a separate claude session "
        f"— do *not* work on it yourself. (operation {operation_id})"
    )


@task.command("draft")
@click.argument("file")
@click.argument("title", required=False, default=None)
@block_task_options(follows=False)
@click.option(
    "--content-file",
    default=None,
    help="File whose contents become the draft's Content section ('-' reads stdin).",
)
@click.option("--force", is_flag=True, help="Overwrite FILE if it already exists.")
def task_draft(
    file: str,
    title: str | None,
    command: str,
    mode: str,
    model: str,  # the --model flag; shadows the module alias (see add_task)
    execute_model: str,
    priority: str | None,
    branch: str,
    parent: str,
    pre_action: str,
    post_action: str,
    post_merge: str,
    content_file: str | None,
    force: bool,
) -> None:
    """Write a draft task file — a task recipe outside the notebook.

    The draft is inert until ``mael task promote FILE`` loads it into the
    store; edit it freely in the meantime. Chain wiring (--follow/--follow-end)
    and launching happen at promote time.
    """
    if not (title and title.strip()):
        raise click.ClickException("A title is required.")
    path = Path(file)
    if path.exists() and not force:
        raise click.ClickException(f"File exists: {file} (pass --force to overwrite).")
    content = _read_content_file(content_file)
    try:
        text = task_model.draft_markdown(
            title=title,
            command=command,
            mode=mode,
            model=model,
            execute_model=execute_model,
            priority=priority or "",
            branch=branch,
            parent=parent,
            pre_action=pre_action,
            post_action=post_action,
            post_merge=post_merge,
            content=content,
        )
    except ValueError as e:
        raise click.ClickException(str(e))
    # Drafts live in `.drafts/`, which a clean worktree does not have.
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    click.echo(file)


@task.command("promote")
@click.argument("files", nargs=-1, required=True)
@click.option("-p", "--project", default=None, help="Project name (default: from cwd).")
@block_task_options(distinguish_unset=True)
async def task_promote(
    files: tuple[str, ...],
    project: str | None,
    command: str | None,
    mode: str | None,
    model: str | None,  # the --model flag; shadows the module alias (see add_task)
    execute_model: str | None,
    priority: str | None,
    branch: str | None,
    parent: str | None,
    pre_action: str | None,
    post_action: str | None,
    post_merge: str | None,
    follows: tuple[str, ...],
    follow_ends: tuple[str, ...],
) -> None:
    """Create one task per draft file, chained in order, then delete the files.

    The draft's recipe fields seed each task; any flag given here overrides
    every file's value (same semantics as ``add --from``). Each task follows
    the one before it. With no --follow/--follow-end, the set splices in after
    ``$MAEL_TASK_ID``: the first task follows it, and the tasks that followed
    it now follow the last new task. --follow/--follow-end wire the first task
    instead and move nothing. Prints the new ids, one per line. A draft that
    fails to parse leaves every file untouched with no task created.

    The server writes the tasks and puts each on the desk. The files are read
    here and deleted only after the server's reply.
    """
    paths = [Path(file) for file in files]
    proj = resolve_project(project)
    drafts = []
    for path in paths:
        try:
            drafts.append({"name": path.name, "text": path.read_text()})
        except OSError as e:
            raise click.ClickException(f"{path.name}: {e}")
    overrides = {
        "command": command,
        "mode": mode,
        "model": model,
        "executeModel": execute_model,
        "priority": priority,
        "branch": branch,
        "parent": parent,
        "preAction": pre_action,
        "postAction": post_action,
        "postMerge": post_merge,
    }
    body: dict = {
        "project": proj,
        "drafts": drafts,
        "parent": _default_parent("", proj),
        # `None` is a flag not given; `''` clears the file's value.
        "overrides": {k: v for k, v in overrides.items() if v is not None},
    }
    if follows:
        body["follows"] = [_qualified(proj, f) for f in follows]
    if follow_ends:
        body["followEnds"] = [_qualified(proj, f) for f in follow_ends]
    if after := _session_var("MAEL_TASK_ID", proj):
        body["after"] = f"{proj}/{after}"
    reply = OrchestratorClient.for_tasks().post("/api/tasks/promote", body)
    # Committed: a promoted draft left on disk would be promoted twice.
    for path in paths:
        path.unlink(missing_ok=True)
    for task_id in reply["taskIds"]:
        click.echo(_notebook_id(task_id))


@task.command("load-many")
@click.argument("file")
@click.option("--project", default=None, help="Project name (default: from cwd).")
@click.option(
    "--run",
    is_flag=True,
    help=(
        "Launch every unblocked task created (blocked ones wait for "
        "`mael task next --run`)."
    ),
)
@_harness_options(default=TRANSPORT_DAEMON)
async def task_load_many(
    file: str, project: str | None, run: bool, cli: bool, daemon: bool
) -> None:
    """Create one or more tasks from a marked plan file ('-' reads stdin)."""
    _refuse_bulk_cli(run, cli, daemon)
    text = _read_content_file(file)
    proj = resolve_project(project)
    reply = OrchestratorClient.for_tasks().post(
        "/api/tasks/load-many",
        {
            "project": proj,
            "text": text,
            "defaultParent": _default_parent("", proj),
            "launch": run,
            **(
                {"source": f"{proj}/{made_by}"}
                if (made_by := _session_var("MAEL_TASK_ID", proj))
                else {}
            ),
        },
    )
    for w in reply["warnings"]:
        click.echo(f"warning: {w}", err=True)
    created = [(_notebook_id(t["taskId"]), t["title"]) for t in reply["tasks"]]
    for task_id, title in created:
        click.echo(f"{task_id}\t{title}")
    # The server launched each task that waits on nothing.
    for row in reply["tasks"]:
        if "operationId" in row:
            _echo_started(_notebook_id(row["taskId"]), row["operationId"])


def check_run_transport(run: bool, cli: bool, daemon: bool) -> None:
    """Refuse bad ``--cli``/``--daemon`` flags on a command that adds, then runs.

    The command makes the task before it launches, so each refusal must come
    first: a later one leaves a TODO task behind.
    """
    if cli and daemon:
        raise click.UsageError("--cli conflicts with --daemon")
    if (cli or daemon) and not run:
        raise click.UsageError("--cli and --daemon need --run")
    if cli and not has_terminal():
        raise click.UsageError(NO_TERMINAL_REFUSAL)


def _refuse_bulk_cli(run: bool, cli: bool, daemon: bool) -> None:
    """Refuse ``--cli`` on a command whose ``--run`` launches many sessions.

    A ``--cli`` session replaces this process, so it can run only one.
    """
    if cli and daemon:
        raise click.UsageError("--cli conflicts with --daemon")
    if cli and run:
        raise click.UsageError(
            "--run can launch more than one session, and --cli runs one in this "
            "shell. Launch one task with `mael task run <id> --cli`."
        )


def _scheduled_projects(project: str | None, all_projects: bool) -> list[str]:
    """Resolve the project set ``add-scheduled`` should scan.

    ``--all-projects`` enumerates every maelstrom-managed project (the launchd
    entry point); otherwise it's the single ``-p`` project or the cwd's.
    """
    if all_projects:
        from mael_domain.worktree import find_all_projects

        projects = find_all_projects(load_global_config().projects_dir)
        return [p.name for p in projects]
    return [resolve_project(project)]


def _build_runs() -> BuildRuns:
    """Where ``add-scheduled`` reads a trigger's runs. Tests replace it."""
    return GhBuildRuns(load_global_config().projects_dir)


async def _fire_due_templates(
    table: SqliteTaskTable,
    project: str,
    *,
    now: datetime,
    tz: tzinfo,
    build_runs: BuildRuns,
    run: bool,
) -> list["model.Task"]:
    """Fire the due templates in ``project``, and launch each new run with ``run``.

    :func:`mael_domain.schedule.fire_due` makes the runs. This adds the warnings
    on stderr and the launch. Returns the run tasks that were created this call.
    """
    from mael_domain import schedule as sched

    fired = await sched.fire_due(table, project, build_runs, now=now, tz=tz)
    for warning in fired.warnings:
        click.echo(f"warning: {project}/{warning}", err=True)
    created = fired.created
    if run:
        for t in created:
            # One run's refusal (a non-Claude model on the daemon, a live
            # session, an exhausted port range) must not abandon later runs or
            # later projects.
            try:
                await _run_task(table, project, t, fresh=True, harness=TRANSPORT_DAEMON)
            except click.ClickException as e:
                click.echo(f"warning: {t.id} — {e.format_message()}", err=True)
            except RuntimeError as e:
                click.echo(f"warning: {t.id} — {e}", err=True)
    return created


@task.command("add-scheduled")
@click.option("-p", "--project", default=None, help="Project name (default: from cwd).")
@click.option(
    "--all-projects",
    "all_projects",
    is_flag=True,
    help="Scan every maelstrom project (the launchd entry point).",
)
@click.option(
    "--run",
    is_flag=True,
    help="Launch each due run as a daemon-driven agent.",
)
@_harness_options(default=TRANSPORT_DAEMON)
async def task_add_scheduled(
    project: str | None,
    all_projects: bool,
    run: bool,
    cli: bool,
    daemon: bool,
) -> None:
    """Fire every due template: duplicate it into a dated run and advance its watermark.

    The scheduler entry point invoked by the launchd agent. Thin: it computes the
    due templates and reuses the canonical duplicate/launch path — it owns only
    the cron/last-run/catch-up logic, never creation or launch.

    Each run launches on the daemon, whatever ``MAEL_HARNESS_TYPE`` says.
    """
    _refuse_bulk_cli(run, cli, daemon)
    config = load_global_config()
    try:
        tz = config.schedule_zone()
    except ValueError as e:
        # Nothing fires in the wrong zone: schedule.log shows the bad key.
        raise click.ClickException(f"schedule_timezone in config.yaml: {e}")
    now = datetime.now(tz)
    # Stamp every run so schedule.log records when the agent fired, even when
    # nothing is due — the answer to "did the scheduler run?" at diagnosis time.
    click.echo(
        f"[{now.isoformat(timespec='seconds')}] add-scheduled "
        f"({config.schedule_zone_label()})"
    )
    table = await _table()
    build_runs = _build_runs()
    total = 0
    for proj in _scheduled_projects(project, all_projects):
        fired = await _fire_due_templates(
            table,
            proj,
            now=now,
            tz=tz,
            build_runs=build_runs,
            run=run,
        )
        for t in fired:
            click.echo(f"{proj}/{t.id}\t{t.title}")
            total += 1
    if total == 0:
        click.echo("No scheduled tasks due.")


@task.command("list")
@click.option("--project", default=None, help="Project name (default: from cwd).")
@click.option(
    "--status",
    default=None,
    help="Filter by status. done matches each task that is Done.",
)
@click.option("--parent", default=None, help="Filter by parent id.")
@click.option(
    "--all-todo",
    "all_todo",
    is_flag=True,
    help="Also show waiting tasks (incomplete deps) and templates; "
    "still hides done/cancelled.",
)
@click.option(
    "--all",
    "all_",
    is_flag=True,
    help="Show everything, including done and cancelled. Takes precedence over --all-todo.",
)
@click.option(
    "--all-projects",
    "all_projects",
    is_flag=True,
    help="List the tasks of every project, with a PROJECT column.",
)
@click.option(
    "--search",
    default=None,
    help="Keep only the tasks whose title or content holds TEXT, ignoring case.",
)
async def task_list(
    project: str | None,
    status: str | None,
    parent: str | None,
    all_todo: bool,
    all_: bool,
    all_projects: bool,
    search: str | None,
) -> None:
    """List actionable tasks (those that can be started now).

    By default only actionable tasks are shown. ``--all-todo`` also includes
    tasks waiting on incomplete ``follows`` deps and templates;
    ``--all`` additionally includes done and cancelled. ``--status`` filters
    first, so e.g. ``--status cancelled`` without ``--all`` shows nothing.
    ``--status done`` matches each task that is **Done**, whatever its stored
    status.

    ``--all-projects`` and ``--search`` keep the other filters.
    """
    if all_projects and project:
        raise click.UsageError("--all-projects and --project cannot be used together.")
    proj = None if all_projects else resolve_project(project)
    tasks = [
        t
        for t in (_search_rows(search) if search is not None else _fetch_rows())
        if (proj is None or t["project"] == proj)
        and (
            status is None or t["status"] == status or (status == "done" and t["done"])
        )
        and (parent is None or t["parent"] == parent)
    ]
    if not tasks:
        click.echo("No tasks.")
        return

    # An explicit ``--status template`` is a direct window into the template
    # folder: templates are never actionable (so the default view hides them),
    # but asking for the folder by name should list them.
    show_all_in_folder = status == model.STATUS_TEMPLATE

    # The same order ``mael task next`` picks by, within each project.
    tasks.sort(
        key=lambda t: (
            t["project"],
            model.pick_order(t["priority"], t["created"], t["notebookId"]),
        )
    )

    config = load_global_config()
    tz: tzinfo | None = None
    if show_all_in_folder:
        try:
            tz = config.schedule_zone()
        except ValueError:
            pass  # NEXT-FIRE and the footer say the zone is unknown.
    rows = []
    for t in tasks:
        actionable = t["actionable"]
        terminal = t["done"] or t["status"] == model.STATUS_CANCELLED
        waiting = not actionable and not terminal
        if all_ or show_all_in_folder:
            visible = True
        elif all_todo:
            visible = actionable or waiting
        else:
            visible = actionable
        if not visible:
            continue
        row = {"PROJECT": t["project"]} if all_projects else {}
        row |= {"ID": t["notebookId"], "STATUS": t["status"], "PRIORITY": t["priority"]}
        if all_ or all_todo:
            row["ACTIONABLE"] = "yes" if actionable else "no"
        if show_all_in_folder:
            # The trigger fills the column for a template with no cron.
            row["SCHEDULE"] = t.get("schedule", "") or t.get("trigger", "")
            row["NEXT-FIRE"] = _next_fire_display(t.get("schedule", ""), tz)
        row["BRANCH"] = t["branch"]
        row["TITLE"] = t["title"]
        rows.append(row)

    if not rows:
        click.echo("No tasks.")
        return

    if show_all_in_folder:
        columns = [
            "ID",
            "STATUS",
            "PRIORITY",
            "SCHEDULE",
            "NEXT-FIRE",
            "BRANCH",
            "TITLE",
        ]
    elif all_ or all_todo:
        columns = ["ID", "STATUS", "PRIORITY", "ACTIONABLE", "BRANCH", "TITLE"]
    else:
        columns = ["ID", "STATUS", "PRIORITY", "BRANCH", "TITLE"]
    if all_projects:
        columns = ["PROJECT", *columns]
    draw_table(rows, columns)
    if show_all_in_folder:
        click.echo(f"Schedules read in {config.schedule_zone_label()}.")


def _next_fire_display(schedule: str, tz: tzinfo | None) -> str:
    """Render a template's next scheduled fire in ``tz`` for the listing, or ''.

    ``None`` is an unknown schedule zone: the footer names it.
    """
    if not schedule:
        return ""
    if tz is None:
        return "(unknown zone)"
    from mael_domain import schedule as sched

    try:
        nxt = sched.next_fire(schedule, datetime.now(tz), tz=tz)
    except ValueError:
        return "(invalid)"
    return nxt.isoformat(timespec="minutes") if nxt else ""


@task.command("next")
@click.option("--project", default=None, help="Project name (default: from cwd).")
@click.option("--parent", default=None, help="Restrict to children of this id.")
@click.option(
    "--run", is_flag=True, help="Launch the next actionable task as a session."
)
@_harness_options()
@click.option(
    "-b",
    "--branch",
    default=None,
    help="Restrict to this branch (no fallback to other branches).",
)
async def task_next(
    project: str | None,
    parent: str | None,
    run: bool,
    cli: bool,
    daemon: bool,
    branch: str | None,
) -> None:
    """Print the id of the next actionable task.

    By default, prefers a task on the current git branch and falls back to the
    global next task. With ``--branch``, restricts strictly to that branch (no
    fallback).
    """
    refuse_with_parent("task next")
    proj = resolve_project(project)
    table = await _table()
    if branch is not None:
        effective_branch, fallback = branch, False
    else:
        effective_branch, fallback = _current_branch_or_none(), True
    nxt = await model.next_task(
        table,
        proj,
        parent=parent,
        branch=effective_branch,
        fallback=fallback,
    )
    if nxt is None:
        raise click.ClickException("No actionable task.")
    if run:
        await _run_task(table, proj, nxt, harness=resolve_harness_or_fail(cli, daemon))
    else:
        click.echo(nxt.id)


@task.command("run")
@_harness_options()
@click.argument("id")
@click.option("--project", default=None, help="Project name (default: from cwd).")
@click.option(
    "--new-session",
    is_flag=True,
    help="Start a new session, not resume the current one. A done task reopens.",
)
async def task_run(
    id: str,
    project: str | None,
    cli: bool,
    daemon: bool,
    new_session: bool,
) -> None:
    """Launch a task as a Claude session (ensures its worktree first).

    The daemon launch runs on the server, which prepares the worktree. On a
    host with a parent it is the default, as ``--cli`` needs the local table.
    """
    resolved = resolve_harness_or_fail(cli, daemon or (not cli and bool(parent_url())))
    if resolved != TRANSPORT_DAEMON:
        refuse_with_parent("task run --cli")
    proj = resolve_project(project)
    if resolved == TRANSPORT_DAEMON:
        operation_id = _launch_on_server(proj, id, new_session=new_session)
        _echo_started(id, operation_id)
        return
    table = await _table()
    try:
        t = await model.load(table, proj, id)
    except KeyError:
        raise click.ClickException(f"Task not found: {id}")
    if new_session and not await model.can_start_new_session(t, table):
        raise click.ClickException(
            f"Task {id} is {t.status}, or follows a task whose build has not ended: "
            "a new session cannot start on it."
        )
    await _run_task(table, proj, t, new_session=new_session, harness=resolved)


async def _live_sessions_by_task(
    table: SqliteTaskTable, project: str
) -> dict[str, "session_discovery.LiveSession"]:
    """Map ``task_id -> live LiveSession`` for every task in ``project``.

    Correlates live ``claude`` processes to the task notebook by *session-id*: a
    running session carries the ``--session-id`` ``mael`` launched it with
    (:attr:`session_discovery.LiveSession.session_id`), so each task matches only
    a session whose id is in its ``sessions``. This is
    task-precise even when chain siblings share one branch/worktree (one PR per
    parent) — the exact fix the run-guard needed, applied here too, so the two
    stay in lockstep off the same sweep. Tasks with no live session of their own
    are omitted (a sibling's session no longer spuriously attributes to them).
    """
    live = session_discovery.LiveSessionSet()
    if not live.sessions:
        return {}

    mapping: dict[str, session_discovery.LiveSession] = {}
    for task in await model.list_tasks(table, project=project):
        session = next(
            (
                found
                for entry in task.sessions
                if (found := live.for_session_id(entry.id)) is not None
            ),
            None,
        )
        if session is not None:
            mapping[task.id] = session
    return mapping


async def _ran_task_ids(
    table: SqliteTaskTable, project: str, project_path: Path
) -> set[str]:
    """In-progress task ids whose session left an on-disk transcript (it ran).

    A stale in-progress task (no live session) is either *finished* or *never
    ran*; the two look identical to the live sweep. A transcript file at the
    task's worktree for any of its Claude session ids means it ran at some point
    (stopped = finished), so reconcile closes it; no transcript means it never
    launched, so reconcile sends it back to todo. We map each in-progress task to
    the worktree hosting its branch (one PR per parent → several tasks may share a
    worktree) and test :func:`has_claude_transcript` there. Tasks whose branch has
    no live worktree are skipped — there is nowhere for a transcript to live, so
    they are treated as never-run.
    """
    # branch → worktree is 1:1 (git allows one checkout per branch), so this
    # dict never loses a distinct worktree to key collision.
    by_branch = {wt.branch: wt.path for wt in list_worktrees(project_path) if wt.branch}
    ran: set[str] = set()
    for task in await model.list_tasks(
        table, project=project, status=model.STATUS_IN_PROGRESS
    ):
        branch = task.branch or model.default_branch(task.id, task.parent)
        worktree_path = by_branch.get(branch)
        if worktree_path is None:
            continue
        if any(
            has_claude_transcript(worktree_path, entry.id)
            for entry in task.sessions
            if entry.harness == HARNESS_CLAUDE
        ):
            ran.add(task.id)
    return ran


@task.command("reconcile")
@click.option("--project", default=None, help="Project name (default: from cwd).")
@click.option(
    "--fix",
    is_flag=True,
    help="Apply the suggested corrections (default: dry-run table only).",
)
async def task_reconcile(project: str | None, fix: bool) -> None:
    """Reconcile in-progress tasks against live Claude sessions.

    Liveness comes from live ``claude`` processes by cwd (via
    ``session_discovery``), the same source ``mael task run``'s duplicate-launch
    guard uses, so the two always agree. Lists the full picture — healthy (OK)
    rows included — and flags mismatch classes: an ``in-progress`` task with no
    live session that *ran* before (a transcript persists → ``done``) versus one
    that *never ran* (no transcript → ``todo``), plus a live session whose task
    isn't ``in-progress`` (→ ``in-progress``). With ``--fix`` the suggested moves
    are applied; without it, nothing changes and a hint is printed if any fix is
    pending.

    Because correlation keys strictly off tasks that still exist, a live
    session whose task was *deleted* mid-run is no longer surfaced as an orphan;
    every existing task's session is still reconciled.
    """
    refuse_with_parent("task reconcile")
    proj = resolve_project(project)
    table = await _table()
    session_task_ids = await _live_sessions_by_task(table, proj)
    # A stale in-progress task that left a transcript ran (stopped = finished →
    # done); one with no transcript never launched (→ todo). Transcript existence
    # is resolved here (per worktree) and injected so `reconcile` stays pure.
    ctx = resolve_context(proj, require_project=True, arg_is_project=True)
    ran_ids: set[str] = set()
    if ctx.project_path is not None and ctx.project_path.exists():
        ran_ids = await _ran_task_ids(table, proj, ctx.project_path)
    rows = await model.reconcile(
        table,
        proj,
        session_task_ids=session_task_ids,
        ran_ids=ran_ids,
    )

    if not rows:
        click.echo("No in-progress tasks or live task sessions.")
        return

    _STATE_LABEL = {
        model.RECONCILE_OK: "OK",
        model.RECONCILE_FINISHED: "FINISHED",
        model.RECONCILE_NEVER_RAN: "NEVER RAN",
        model.RECONCILE_ORPHAN: "NO TASK",
    }
    _FIX_LABEL = {
        model.STATUS_DONE: "→ done",
        model.STATUS_BUILT: "→ built",
        model.STATUS_TODO: "→ todo",
        model.STATUS_IN_PROGRESS: "→ in-progress",
    }

    table_rows = []
    for r in rows:
        sess = str(r.session.pid) if r.session is not None else ""
        table_rows.append(
            {
                "STATE": _STATE_LABEL.get(r.state, r.state),
                "TASK": f"{r.task_id} ({r.task_status})",
                "SESSION/PID": sess,
                "SUGGESTED FIX": _FIX_LABEL.get(r.fix_status or "", ""),
            }
        )
    draw_table(table_rows, ["STATE", "TASK", "SESSION/PID", "SUGGESTED FIX"])

    fixable = [r for r in rows if r.fix_status is not None]
    if not fix:
        if fixable:
            click.echo(f"\n{len(fixable)} task(s) need correcting — re-run with --fix.")
        return

    if not fixable:
        click.echo("\nNothing to fix.")
        return

    for r in fixable:
        try:
            await task_actions.move_with_actions(
                table, proj, r.task_id, r.fix_status, warn=_warn
            )
        except KeyError:
            click.echo(f"  skipped {r.task_id}: task no longer exists", err=True)
            continue
        click.echo(f"  {r.task_id}: {r.task_status} -> {r.fix_status}")


@task.command("show")
@click.argument("id")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_show(id: str, project: str | None) -> None:
    """Show a summary of a task."""
    t: TaskDetail = _task_call(resolve_project(project), id)
    click.echo(f"id:      {t['notebookId']}")
    click.echo(f"title:   {t['title']}")
    click.echo(f"status:  {t['status']}")
    click.echo(f"project: {t['project']}")
    click.echo(f"command: {t['command']}")
    click.echo(f"mode:    {t['mode']}")
    # Conditional like parent/schedule: empty means "inherit the user's Claude
    # Code default", which is nothing to report.
    if t["model"]:
        click.echo(f"model:   {t['model']}")
    if t["executeModel"]:
        click.echo(f"execute-model: {t['executeModel']}")
    click.echo(f"priority: {t['priority']}")
    click.echo(f"branch:  {t['branch']}")
    if t["parent"]:
        click.echo(f"parent:  {t['parent']}")
    if t["follows"]:
        labels = (_follow_label(t["project"], f) for f in t["follows"])
        click.echo(f"follows: {', '.join(labels)}")
    if t.get("schedule"):
        zone = t.get("scheduleZone", "")
        click.echo(f"schedule: {t['schedule']}" + (f" ({zone})" if zone else ""))
    if t.get("trigger"):
        click.echo(f"trigger: {t.get('trigger', '')}")
    if t["comms"]:
        click.echo(f"comms: {', '.join(t['comms'])}")
    if t["sensitive"]:
        click.echo("sensitive: yes")
    if t.get("lastRun"):
        click.echo(f"last-run: {t.get('lastRun', '')}")
    click.echo(f"created: {t['created']}")
    click.echo(f"updated: {t['updated']}")
    click.echo(f"actionable: {'yes' if t['actionable'] else 'no'}")
    if t["content"]:
        click.echo("\n## Content\n")
        click.echo(t["content"])


@task.command("get-status")
@click.argument("id", required=False)
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_get_status(id: str | None, project: str | None) -> None:
    """Print a task's status and nothing else.

    Sits outside the "task status" group, whose subcommands are the lifecycle
    moves. The output is the bare status word, so a shell prompt or a script
    can embed it without parsing.
    """
    task_id = _resolve_task_id(id)
    proj = resolve_project(project)
    table = await _table()
    try:
        t = await model.load(table, proj, task_id)
    except KeyError:
        raise click.ClickException(f"Task not found: {task_id}")
    click.echo(t.status)


@task.command("current")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_current(project: str | None) -> None:
    """Print the session's task as "ID:STATUS", or nothing.

    Built for a shell prompt or status line, which redraws constantly and has
    nowhere to show an error. So both "no task in this session" and "the task
    has gone away" print an empty line and exit 0, and the caller can use the
    output as-is.
    """
    task_id = os.environ.get("MAEL_TASK_ID")
    status: str | None = None
    if task_id:
        try:
            found = await model.load(await _table(), resolve_project(project), task_id)
            status = found.status
        except Exception:
            # Every lookup failure is the same answer here: nothing to show. The
            # catch is broad on purpose — a cwd outside any project, an unsafe
            # id and a missing task all raise differently, and a prompt must
            # render whatever the caller's context.
            status = None
    click.echo(f"{task_id}:{status}" if status is not None else "")


@task.command("read")
@click.argument("id")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_read(id: str, project: str | None) -> None:
    """Print the task as markdown, rendered from its row by the server.

    The notebook is a table, so this re-renders rather than reading a file —
    the same text ``mael task edit`` opens and the export writes.
    """
    reply = _task_call(resolve_project(project), id, "markdown")
    click.echo(reply["markdown"], nl=False)


@task.command("sessions")
@click.argument("id", required=False)
@click.option("--project", default=None, help="Project name (default: from cwd).")
@click.option("--json", "as_json", is_flag=True, help="Print the list as JSON.")
async def task_sessions(id: str | None, project: str | None, as_json: bool) -> None:
    """List a task's session logs and their paths, oldest first.

    ID defaults to ``$MAEL_TASK_ID``. A session with no log is listed too.
    """
    task_id = _resolve_task_id(id)
    logs = _task_call(resolve_project(project), task_id, "session-logs")["sessionLogs"]
    if as_json:
        click.echo(json.dumps(logs, indent=2))
        return
    if not logs:
        click.echo("No sessions.")
        return
    rows = [
        {
            "SESSION": log["sessionId"],
            "HARNESS": log["harness"],
            "SIZE": _size_label(log["size"]) if log["archived"] else "-",
            "ARCHIVED": log["archivedAt"][:19] if log["archived"] else "no",
            "PATH": log["path"] if log["archived"] else "",
        }
        for log in logs
    ]
    draw_table(rows, ["SESSION", "HARNESS", "SIZE", "ARCHIVED", "PATH"])


def _size_label(size: int) -> str:
    """``size`` bytes as a short label: ``812 B``, ``4.1 KB``, ``7.3 MB``."""
    value = float(size)
    for unit in ("B", "KB", "MB"):
        if value < 1024:
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GB"


@task.command("prompt")
@click.argument("id")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_prompt(id: str, project: str | None) -> None:
    """Print the initial Claude prompt for a task (for ``... | claude``)."""
    proj = resolve_project(project)
    try:
        task = await model.load(await _table(), proj, id)  # raises if not found
    except KeyError:
        raise click.ClickException(f"Task not found: {id}")
    click.echo(model.build_prompt(task), nl=False)


@task.command("log")
@click.argument("id")
@click.argument("msg")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_log(id: str, msg: str, project: str | None) -> None:
    """Append a line to a task's log."""
    refuse_with_parent("task log")
    proj = resolve_project(project)
    table = await _table()
    try:
        await model.append_log(table, proj, id, msg)
    except KeyError:
        raise click.ClickException(f"Task not found: {id}")
    click.echo(f"Logged to {id}.")


def _follow_options(f):
    """The arguments ``task follow`` and ``task unfollow`` share."""
    f = click.option(
        "--project", default=None, help="Project name (default: from cwd)."
    )(f)
    f = click.option(
        "--task",
        "task_id",
        default=None,
        help="The task to change (default: $MAEL_TASK_ID).",
    )(f)
    return click.argument("ids", nargs=-1, required=True)(f)


def _change_follows(
    ids: tuple[str, ...], task_id: str | None, project: str | None, *, add: bool
) -> None:
    """Add ``ids`` to, or remove them from, a task's follows, through the server.

    The server checks the full list: unknown ids, a self-follow and a cycle.
    An id already followed, or not followed, changes nothing.
    """
    task_id = task_id or os.environ.get("MAEL_TASK_ID")
    if not task_id:
        raise click.ClickException("no current task: pass --task")
    proj = resolve_project(project)
    before: list[str] = _task_call(proj, task_id)["follows"]
    given = [_qualified(proj, i) for i in ids]
    if add:
        after = list(dict.fromkeys([*before, *given]))
    else:
        after = [f for f in before if f not in given]
    if after != before:
        path = f"/api/tasks/{quote(proj, safe='')}/{quote(task_id, safe='')}"
        OrchestratorClient.for_tasks().patch(
            path, {"follows": after, **calling_session()}
        )
    t: TaskDetail = _task_call(proj, task_id)
    follows = ", ".join(_follow_label(proj, f) for f in t["follows"]) or "nothing"
    click.echo(f"{task_id} follows: {follows}")
    if not t["actionable"] and not (
        t["done"] or t["status"] == task_model.STATUS_CANCELLED
    ):
        click.echo("The task now waits on unfinished work.")


@task.command("follow")
@_follow_options
async def task_follow(
    ids: tuple[str, ...], task_id: str | None, project: str | None
) -> None:
    """Make a task follow IDS, so it waits until the build of each one ends.

    The task is the current task, or the one --task names.
    """
    _change_follows(ids, task_id, project, add=True)


@task.command("unfollow")
@_follow_options
async def task_unfollow(
    ids: tuple[str, ...], task_id: str | None, project: str | None
) -> None:
    """Make a task stop following IDS.

    The task is the current task, or the one --task names.
    """
    _change_follows(ids, task_id, project, add=False)


@task.command("update")
@click.argument("id")
@click.argument("title", required=False)
@click.option("--project", default=None, help="Project name (default: from cwd).")
@click.option(
    "--id",
    "new_id",
    default=None,
    help="Re-key the task to this id, rewriting follows/parent references.",
)
@block_task_update_options
@click.option(
    "--schedule",
    default=None,
    help="Set the cron schedule (acted on only for template tasks; '' clears).",
)
@click.option(
    "--trigger",
    default=None,
    callback=_check_trigger,
    help="Set the build trigger, e.g. 'gh-action/nightly.yml' "
    "(acted on only for template tasks; '' clears).",
)
@click.option(
    "--comm",
    "comms",
    multiple=True,
    help="Set the comms this task feeds (repeatable; --comm '' clears).",
)
@click.option(
    "--sensitive/--no-sensitive",
    default=None,
    help="Delete the task's attachments and agent transcripts when it is done. "
    "A task that is done already loses them within a minute, for good.",
)
@click.option(
    "--content-file",
    default=None,
    help="File whose contents replace the Content section ('-' reads stdin).",
)
async def task_update(
    id: str,
    title: str | None,
    project: str | None,
    new_id: str | None,
    branch: str | None,
    command: str | None,
    mode: str | None,
    # Shadows the `task as model` module alias for this body, which therefore
    # reaches the model layer via the `task_model` binding (see the imports).
    model: str | None,
    execute_model: str | None,
    priority: str | None,
    pre_action: str | None,
    post_action: str | None,
    post_merge: str | None,
    schedule: str | None,
    trigger: str | None,
    comms: tuple[str, ...],
    sensitive: bool | None,
    content_file: str | None,
) -> None:
    """Update a task's fields (title, branch, command, mode, model, actions, post-merge, schedule, trigger, comms, sensitive, content).

    With ``--id`` the task is re-keyed first (rewriting follows/parent references
    that point at it), then the remaining field updates apply to the new id.
    """
    refuse_with_parent("task update")
    proj = resolve_project(project)
    table = await _table()
    content = _read_content_file(content_file) if content_file is not None else None
    comm_ids = await _checked_comms(comms) if comms else None

    target = id
    renamed = False
    if new_id is not None and new_id != id:
        # Refuse re-keying a running task. Its sessions move with the row, but
        # its worktree and branch are tied to the old id.
        try:
            t = await task_model.load(table, proj, id)
        except KeyError:
            raise click.ClickException(f"Task not found: {id}")
        if t.status == task_model.STATUS_IN_PROGRESS:
            raise click.ClickException(
                f"Cannot change the id of in-progress task {id}; move it back to todo first."
            )
        # Re-keying underneath a live session would orphan it. Asked directly,
        # not via `check_not_live`, whose message advises a relaunch. Swept here,
        # not at the top: only this path asks, and the sweep shells out.
        sweep = session_discovery.LiveSessionSet()
        live = next(
            (
                found
                for entry in t.sessions
                if (found := sweep.for_session_id(entry.id)) is not None
            ),
            None,
        )
        if live is not None:
            raise click.ClickException(
                f"Task {id} has a live Claude session (pid {live.pid}); "
                f"close it before changing its id."
            )
        try:
            await task_model.rename(table, proj, id, new_id)
        except KeyError:
            raise click.ClickException(f"Task not found: {id}")
        except ValueError as e:
            raise click.ClickException(str(e))
        target = new_id
        renamed = True

    try:
        await task_model.update(
            table,
            proj,
            target,
            title=title,
            branch=branch,
            content=content,
            command=command,
            mode=mode,
            model=model,
            execute_model=execute_model,
            priority=priority,
            pre_action=pre_action,
            post_action=post_action,
            post_merge=post_merge,
            schedule=schedule,
            trigger=trigger,
            comms=comm_ids,
            sensitive=sensitive,
        )
    except KeyError:
        raise click.ClickException(f"Task not found: {target}")
    except ValueError as e:
        raise click.ClickException(str(e))
    if renamed:
        click.echo(f"Renamed {id} -> {target}.")
    click.echo(f"Updated {target}.")


@task.command("edit")
@click.argument("id")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_edit(id: str, project: str | None) -> None:
    """Open the task in $EDITOR (vi); write it back if changed."""
    refuse_with_parent("task edit")
    proj = resolve_project(project)
    table = await _table()
    try:
        _task, changed = await model.edit_in_editor(table, proj, id)
    except KeyError:
        raise click.ClickException(f"Task not found: {id}")
    except (RuntimeError, ValueError) as e:
        raise click.ClickException(str(e))
    click.echo(f"Updated {id}." if changed else f"No changes to {id}.")


@task.command("rm")
@click.argument("id")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def task_rm(id: str, project: str | None) -> None:
    """Delete a task and strip it from any dependents' follows lists.

    A task whose agent runs is refused: stop the agent first.
    """
    _task_call(resolve_project(project), id, method="DELETE")
    click.echo(f"Deleted {id}.")


def _echo_follower(follower: TaskFollower) -> None:
    """Name the task that follows the one whose build just ended, and where it stands."""
    title = f" - {follower['title']}" if follower["title"] else ""
    click.echo()
    click.echo(_FOLLOWER_WORDS[follower["state"]])
    click.echo(f"  {_notebook_id(follower['id'])}{title}")


#: The line that introduces a follower, by its state.
_FOLLOWER_WORDS = {
    "running": "The following task is already in-progress:",
    "resume": "The following task can resume now, with mael task run:",
    "waiting": "The following task is parked, and still waits on other work:",
    "next": "mael task next --run will run the following task in a new session:",
}


@task.group("status")
def task_status() -> None:
    """Move a task between lifecycle states."""


def _status_command(name: str, status: str, help_text: str):
    @task_status.command(name, help=help_text)
    @click.argument("id", required=False)
    @click.option("--project", default=None, help="Project name (default: from cwd).")
    async def _cmd(id: str | None, project: str | None) -> None:
        task_id = _resolve_task_id(id)
        proj = resolve_project(project)
        body = {"status": status, **calling_session()}
        reply: StatusMoved = _task_call(proj, task_id, "status", body)
        for line in reply.get("actionLines", []):
            _warn(line)
        click.echo(f"{task_id} -> {reply.get('status', status)}")
        if "follower" in reply:
            _echo_follower(reply["follower"])

    return _cmd


_status_command("todo", model.STATUS_TODO, "Move a task back to todo.")
_status_command("start", model.STATUS_IN_PROGRESS, "Move a task to in-progress.")
_status_command(
    "built",
    model.STATUS_BUILT,
    "Move a task to built: the work is pushed, and waits on its merge.",
)
_status_command("merged", model.STATUS_MERGED, "Move a task to merged.")
_status_command("published", model.STATUS_PUBLISHED, "Move a task to published.")
_status_command(
    "done",
    model.STATUS_DONE,
    "Move a task to its done status: merged, or published when it has post-merge work.",
)
_status_command("cancel", model.STATUS_CANCELLED, "Move a task to cancelled.")
_status_command(
    "template", model.STATUS_TEMPLATE, "Park a task as a reusable template."
)
