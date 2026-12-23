"""The task commands as a thin client: ``mael task`` against a real orchestrator.

Each case serves a real :func:`~mael_orchestrator.routes.build_app` on loopback,
over an in-memory task table, and points ``orchestrator_url`` at it through a
real ``config.yaml`` in the notebook root. The CLI runs on the test's thread and the
server on its own, as two processes would. So the wire is proven, not a fake.
"""

import asyncio
import json
from unittest.mock import patch

import pytest
from click.testing import CliRunner
from domain_fixtures import make_passkey
from git_helpers import create_commit, run_git
from served_orchestrator import (
    NOW,
    OTHER_PROJECT,
    PROJECT,
    mael_task,
    point_config_at,
    point_parent_at,
    seed,
)

from mael_cli import agent_cli, github_cli, task_cli
from mael_cli.cli import cli
from mael_cli.orchestrator_client import OrchestratorClient
from mael_domain import task as model
from mael_domain.agent_store import InMemoryMilestoneStore
from mael_domain.github_model import PushedPr
from mael_domain.secrets import Kdf, SecretVault
from mael_domain.task_table import InMemoryTaskTable
from mael_orchestrator.sources import InMemoryWorktreeSource
from mael_orchestrator.world_build import project_entity, worktree_entity

pytestmark = pytest.mark.binds_socket


def test_show_prints_the_task_the_server_holds(table, start_server):
    seed(
        table,
        title="Add order export",
        id="NORT-7",
        mode="auto",
        priority="high",
        branch="feat/orders",
        content="Write the CSV.",
    )
    start_server()

    result = mael_task("show", "NORT-7", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    assert result.output == (
        "id:      NORT-7\n"
        "title:   Add order export\n"
        "status:  todo\n"
        "project: northwind\n"
        "command: \n"
        "mode:    auto\n"
        "priority: high\n"
        "branch:  feat/orders\n"
        "created: 2026-09-01T00:00:00Z\n"
        "updated: 2026-09-01T00:00:00Z\n"
        "actionable: yes\n"
        "\n## Content\n\n"
        "Write the CSV.\n"
    )


def test_show_prints_the_fields_only_some_tasks_have(table, start_server):
    seed(table, title="Ship it", id="NORT-1", branch="feat/orders")
    seed(
        table,
        title="Nightly sweep",
        id="NORT-2",
        status=model.STATUS_TEMPLATE,
        mode="auto",
        priority="low",
        branch="feat/orders",
        parent="NORT-1",
        follows=["NORT-1"],
        model="opus",
        execute_model="sonnet",
        comms=["c3"],
        schedule="0 3 * * *",
        trigger="build:main",
        last_run="2026-08-31T03:00:00Z",
    )
    start_server()

    result = mael_task("show", "NORT-2", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    assert result.output == (
        "id:      NORT-2\n"
        "title:   Nightly sweep\n"
        "status:  template\n"
        "project: northwind\n"
        "command: \n"
        "mode:    auto\n"
        "model:   opus\n"
        "execute-model: sonnet\n"
        "priority: low\n"
        "branch:  feat/orders\n"
        "parent:  NORT-1\n"
        "follows: NORT-1\n"
        "schedule: 0 3 * * *\n"
        "trigger: build:main\n"
        "comms: c3\n"
        "last-run: 2026-08-31T03:00:00Z\n"
        "created: 2026-09-01T00:00:00Z\n"
        "updated: 2026-09-01T00:00:00Z\n"
        "actionable: no\n"
    )


def test_read_prints_the_markdown_the_notebook_renders(table, start_server):
    """The same text ``Task.to_markdown`` gives the notebook's own row."""
    seed(table, title="Before it", id="NORT-1", branch="feat/orders")
    seed(
        table,
        title="Add order export",
        id="NORT-7",
        mode="auto",
        branch="feat/orders",
        follows=["NORT-1"],
        schedule="0 3 * * *",
        trigger="build:main",
        last_run="2026-08-31T03:00:00Z",
        pre_action="bin/setup",
        post_action="bin/notify",
        model="opus",
        execute_model="sonnet",
        comms=["c3"],
        content="Write the CSV.",
    )
    asyncio.run(model.register_pr(table, PROJECT, "NORT-7", 118, "https://pr/118"))
    for line in ("Started.", "Half done."):
        asyncio.run(model.append_log(table, PROJECT, "NORT-7", line, now=NOW))
    local = asyncio.run(model.load(table, PROJECT, "NORT-7")).to_markdown()
    start_server()

    result = mael_task("read", "NORT-7", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    assert result.output == local
    assert "pre-action: bin/setup" in local
    assert "follows: [NORT-1]" in local
    assert f"- {NOW} Half done." in local


def listed(result) -> list[list[str]]:
    """The table's rows as cells split on whitespace, with the header first.

    The rule under the header is left out.
    """
    assert result.exit_code == 0, result.output
    lines = result.output.splitlines()
    return [line.split() for line in lines if line.strip().strip("-")]


def seed_list(table: InMemoryTaskTable) -> None:
    """One task in each state ``list`` tells apart, and one in another project.

    ``NORT-3`` is created a day after the others, so it sorts last in its
    priority band: the list sorts by ``created`` before id.
    """
    seed(table, title="Low", id="NORT-1", priority="low", branch="b1")
    seed(table, title="High", id="NORT-2", priority="high", branch="b2")
    seed(
        table,
        title="Waits",
        id="NORT-3",
        follows=["NORT-1"],
        branch="b3",
        now="2026-09-02T00:00:00Z",
    )
    seed(table, title="Done", id="NORT-4", status=model.STATUS_MERGED, branch="b4")
    seed(
        table, title="Dropped", id="NORT-5", status=model.STATUS_CANCELLED, branch="b5"
    )
    in_progress = model.STATUS_IN_PROGRESS
    seed(
        table,
        title="Runs",
        id="NORT-6",
        follows=["NORT-4"],
        status=in_progress,
        branch="b6",
    )
    seed(
        table,
        title="Stuck",
        id="NORT-7",
        follows=["NORT-1"],
        status=in_progress,
        branch="b7",
    )
    seed(table, title="Nightly", id="NORT-9", status=model.STATUS_TEMPLATE, branch="b9")
    asyncio.run(
        model.create(
            table, project=OTHER_PROJECT, title="Theirs", id="ACME-1", branch="a1"
        )
    )


def test_list_shows_the_project_s_actionable_tasks_in_pick_order(table, start_server):
    """A task waiting on another, parked, a template or finished is not shown."""
    seed_list(table)
    start_server()

    rows = listed(mael_task("list", "--project", PROJECT))

    assert rows == [
        ["ID", "STATUS", "PRIORITY", "BRANCH", "TITLE"],
        ["NORT-2", "todo", "high", "b2", "High"],
        ["NORT-6", "in-progress", "medium", "b6", "Runs"],
        ["NORT-1", "todo", "low", "b1", "Low"],
    ]


def test_list_all_todo_adds_what_cannot_start_and_the_actionable_column(
    table, start_server
):
    seed_list(table)
    start_server()

    rows = listed(mael_task("list", "--project", PROJECT, "--all-todo"))

    assert [row[:4] for row in rows] == [
        ["ID", "STATUS", "PRIORITY", "ACTIONABLE"],
        ["NORT-2", "todo", "high", "yes"],
        ["NORT-6", "in-progress", "medium", "yes"],
        ["NORT-7", "in-progress", "medium", "no"],
        ["NORT-9", "template", "medium", "no"],
        ["NORT-3", "todo", "medium", "no"],
        ["NORT-1", "todo", "low", "yes"],
    ]


def test_list_all_adds_the_finished_tasks(table, start_server):
    seed_list(table)
    start_server()

    rows = listed(mael_task("list", "--project", PROJECT, "--all"))

    assert [row[:4] for row in rows] == [
        ["ID", "STATUS", "PRIORITY", "ACTIONABLE"],
        ["NORT-2", "todo", "high", "yes"],
        ["NORT-4", "merged", "medium", "no"],
        ["NORT-5", "cancelled", "medium", "no"],
        ["NORT-6", "in-progress", "medium", "yes"],
        ["NORT-7", "in-progress", "medium", "no"],
        ["NORT-9", "template", "medium", "no"],
        ["NORT-3", "todo", "medium", "no"],
        ["NORT-1", "todo", "low", "yes"],
    ]


def test_list_with_no_tasks_says_so(start_server):
    start_server()

    result = mael_task("list", "--project", PROJECT)

    assert result.output == "No tasks.\n"


def test_list_filters_by_status_and_parent(table, start_server):
    seed_list(table)
    seed(table, title="Child", id="NORT-10", parent="NORT-2", branch="b10")
    start_server()

    by_status = listed(
        mael_task("list", "--project", PROJECT, "--all", "--status", "merged")
    )
    by_parent = listed(mael_task("list", "--project", PROJECT, "--parent", "NORT-2"))

    assert [row[0] for row in by_status[1:]] == ["NORT-4"]
    assert [row[0] for row in by_parent[1:]] == ["NORT-10"]


def test_list_status_template_shows_the_schedule(table, start_server):
    seed(
        table,
        title="Nightly",
        id="NORT-9",
        status=model.STATUS_TEMPLATE,
        schedule="0 3 * * *",
        branch="b9",
    )
    start_server()

    rows = listed(mael_task("list", "--project", PROJECT, "--status", "template"))

    assert rows[0] == [
        "ID",
        "STATUS",
        "PRIORITY",
        "SCHEDULE",
        "NEXT-FIRE",
        "BRANCH",
        "TITLE",
    ]
    assert rows[1][:3] == ["NORT-9", "template", "medium"]
    assert rows[1][3:8] == ["0", "3", "*", "*", "*"]


# --- run and rm ---


def serve_project(start_server):
    """Start the server, with the project in its world: a launch names one."""
    return start_server(
        InMemoryWorktreeSource(projects=[project_entity({"name": PROJECT})])
    )


def operations(url: str) -> list[dict]:
    return OrchestratorClient(url).get("/api/operations")["operations"]


def test_run_starts_the_task_on_the_server(table, start_server):
    seed(table, title="Go", id="NORT-1", branch="feat/go")
    served = serve_project(start_server)

    result = mael_task("run", "NORT-1", "--project", PROJECT, "--daemon")

    assert result.exit_code == 0, result.output
    [operation] = operations(served.url)
    assert (operation["kind"], operation["taskId"]) == ("launch", f"{PROJECT}/NORT-1")
    assert result.output == (
        "NORT-1 started in a separate claude session "
        f"— do *not* work on it yourself. (operation {operation['id']})\n"
    )


def test_run_new_session_reaches_the_launch(table, start_server):
    """A done task reopens on a new session only; a plain run is refused."""
    seed(table, title="Go", id="NORT-1", branch="feat/go", status=model.STATUS_MERGED)
    serve_project(start_server)

    plain = mael_task("run", "NORT-1", "--project", PROJECT, "--daemon")
    fresh = mael_task(
        "run", "NORT-1", "--project", PROJECT, "--daemon", "--new-session"
    )

    assert plain.exit_code == 1
    assert f"Task {PROJECT}/NORT-1 is not actionable" in plain.output
    assert fresh.exit_code == 0, fresh.output


def test_run_with_a_parent_launches_on_this_host(table, start_server):
    """The launch names this host, and the parent here has no such remote host."""
    seed(table, title="Go", id="NORT-1", branch="feat/go")
    served = serve_project(start_server)
    point_parent_at(served.url)

    result = mael_task("run", "NORT-1", "--project", PROJECT)

    assert result.exit_code == 1
    assert "No remote host cobalt" in result.output


def test_rm_deletes_the_task_on_the_server(table, start_server):
    seed(table, title="Gone", id="NORT-1", branch="b")
    start_server()

    result = mael_task("rm", "NORT-1", "--project", PROJECT)

    assert result.output == "Deleted NORT-1.\n"
    assert asyncio.run(table.load(PROJECT, "NORT-1")) is None


def test_rm_of_an_unknown_task_says_so(start_server):
    start_server()

    result = CliRunner().invoke(cli, ["task", "rm", "NORT-9", "--project", PROJECT])

    assert result.exit_code == 1
    assert "Task not found: NORT-9" in result.output


def test_rm_shows_the_refusal_of_a_task_with_a_running_agent(table, start_server):
    task = seed(table, title="Busy", id="NORT-1", branch="feat/busy")
    task.sessions = [model.TaskSession(id="sess-1", harness="claude")]
    asyncio.run(table.save(task))
    start_server(agents=[{"id": "ag1", "state": "idle", "session": "sess-1"}])

    result = CliRunner().invoke(cli, ["task", "rm", "NORT-1", "--project", PROJECT])

    assert result.exit_code == 1
    assert f"ag1 is running on {PROJECT}/NORT-1" in result.output
    assert asyncio.run(table.load(PROJECT, "NORT-1")) is not None


# --- gh link-pr, withdraw-pr, create-pr ---


@pytest.fixture
def gh_cwd(monkeypatch):
    """The cwd's project and repo, as a real worktree of the project gives them."""

    async def _repo_url(_path):
        return "https://github.com/o/r"

    monkeypatch.setattr(task_cli, "resolve_project", lambda project: project or PROJECT)
    monkeypatch.setattr(github_cli, "project_repo_url", _repo_url)


def prs_of(table: InMemoryTaskTable, id: str) -> list[tuple[int, str]]:
    task = asyncio.run(model.load(table, PROJECT, id))
    return [(pr.number, pr.url) for pr in task.prs]


@pytest.mark.usefixtures("gh_cwd")
def test_link_pr_registers_on_the_running_task(table, start_server, monkeypatch):
    seed(table, title="t", id="NORT-1", branch="b")
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = mael("gh", "link-pr", "#118")

    assert result.output == "Registered PR #118 on NORT-1\n"
    assert prs_of(table, "NORT-1") == [(118, "https://github.com/o/r/pull/118")]


@pytest.mark.usefixtures("gh_cwd")
def test_link_pr_task_overrides_the_running_task(table, start_server, monkeypatch):
    seed(table, title="t", id="NORT-1", branch="b")
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "elsewhere")

    result = mael("gh", "link-pr", "5", "--task", "NORT-1")

    assert result.exit_code == 0, result.output
    assert prs_of(table, "NORT-1") == [(5, "https://github.com/o/r/pull/5")]


def with_prs(table: InMemoryTaskTable, id: str, *numbers: int) -> None:
    seed(table, title="t", id=id, branch="b")
    for n in numbers:
        asyncio.run(model.register_pr(table, PROJECT, id, n, f"https://x/pull/{n}"))


@pytest.mark.usefixtures("gh_cwd")
def test_withdraw_pr_unlinks_the_running_tasks_newest_pr(
    table, start_server, monkeypatch
):
    with_prs(table, "NORT-1", 12, 118)
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = mael("gh", "withdraw-pr")

    assert result.output == "Withdrew PR #118 from NORT-1\n"
    assert prs_of(table, "NORT-1") == [(12, "https://x/pull/12")]


@pytest.mark.usefixtures("gh_cwd")
def test_withdraw_pr_number_names_the_pr(table, start_server):
    with_prs(table, "NORT-1", 12, 118)
    start_server()

    result = mael("gh", "withdraw-pr", "12", "--task", "NORT-1")

    assert result.output == "Withdrew PR #12 from NORT-1\n"
    assert prs_of(table, "NORT-1") == [(118, "https://x/pull/118")]


@pytest.mark.usefixtures("gh_cwd")
def test_withdraw_pr_of_a_task_with_no_pr_says_so(table, start_server):
    with_prs(table, "NORT-1")
    start_server()

    result = mael("gh", "withdraw-pr", "--task", "NORT-1")

    assert result.exit_code == 1
    assert "no registered PR" in result.output


def push(pushed: PushedPr):
    """``mael gh create-pr``, with the push itself stubbed: it reaches GitHub."""
    with (
        patch("mael_cli.github_cli.resolve_context") as ctx,
        patch("mael_cli.github_cli.create_pr", return_value=pushed),
    ):
        ctx.return_value.worktree_path = None
        ctx.return_value.project = PROJECT
        return mael("gh", "create-pr")


@pytest.mark.usefixtures("gh_cwd")
def test_create_pr_registers_the_pr_on_the_running_task(
    table, start_server, monkeypatch
):
    seed(table, title="t", id="NORT-1", branch="b")
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = push(PushedPr("https://github.com/o/r/pull/9", 9, False))

    assert result.exit_code == 0, result.output
    assert prs_of(table, "NORT-1") == [(9, "https://github.com/o/r/pull/9")]


@pytest.mark.usefixtures("gh_cwd")
def test_create_pr_with_no_running_task_registers_nothing(table, start_server):
    seed(table, title="t", id="NORT-1", branch="b")
    start_server()

    result = push(PushedPr("https://github.com/o/r/pull/9", 9, True))

    assert result.exit_code == 0, result.output
    assert prs_of(table, "NORT-1") == []


@pytest.mark.usefixtures("gh_cwd")
def test_create_pr_on_an_unknown_task_warns_and_the_push_still_succeeds(
    start_server, monkeypatch
):
    """The PR is on GitHub: a failure here must not read as a failed push."""
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "nope")

    result = push(PushedPr("https://github.com/o/r/pull/9", 9, True))

    assert result.exit_code == 0, result.output
    assert "Task not found: nope" in result.output


def status_of(table: InMemoryTaskTable, id: str) -> str:
    return asyncio.run(model.load(table, PROJECT, id)).status


def test_status_done_moves_the_row_and_names_the_next_follower(table, start_server):
    seed(table, title="First", id="NORT-1", branch="b")
    seed(table, title="Second", id="NORT-2", follows=["NORT-1"], branch="b")
    start_server()

    result = mael_task("status", "done", "NORT-1", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    assert result.output == (
        "NORT-1 -> merged\n"
        "\n"
        "mael task next --run will run the following task in a new session:\n"
        "  NORT-2 - Second\n"
    )
    assert status_of(table, "NORT-1") == model.STATUS_MERGED


def test_status_done_names_a_parked_follower_that_can_resume(table, start_server):
    """An in-progress follower with no live agent waits on the user now."""
    seed(table, title="First", id="NORT-1", branch="b")
    seed(
        table,
        title="Second",
        id="NORT-2",
        follows=["NORT-1"],
        status=model.STATUS_IN_PROGRESS,
        branch="b",
    )
    start_server()

    result = mael_task("status", "done", "NORT-1", "--project", PROJECT)

    assert result.output == (
        "NORT-1 -> merged\n"
        "\n"
        "The following task can resume now, with mael task run:\n"
        "  NORT-2 - Second\n"
    )


def test_status_done_names_a_parked_follower_that_still_waits(table, start_server):
    seed(table, title="First", id="NORT-1", branch="b")
    seed(table, title="Other", id="NORT-3", branch="c")
    seed(
        table,
        title="Second",
        id="NORT-2",
        follows=["NORT-1", "NORT-3"],
        status=model.STATUS_IN_PROGRESS,
        branch="b",
    )
    start_server()

    result = mael_task("status", "done", "NORT-1", "--project", PROJECT)

    assert result.output == (
        "NORT-1 -> merged\n"
        "\n"
        "The following task is parked, and still waits on other work:\n"
        "  NORT-2 - Second\n"
    )


@pytest.mark.parametrize(
    ("verb", "status"),
    [
        ("todo", model.STATUS_TODO),
        ("start", model.STATUS_IN_PROGRESS),
        ("built", model.STATUS_BUILT),
        ("merged", model.STATUS_MERGED),
        ("published", model.STATUS_PUBLISHED),
        # ``done`` resolves: with no post-merge work, to merged.
        ("done", model.STATUS_MERGED),
        ("cancel", model.STATUS_CANCELLED),
        ("template", model.STATUS_TEMPLATE),
    ],
)
def test_each_status_verb_moves_the_row_and_says_only_that(
    table, start_server, verb, status
):
    """Only a build-ended status names a follower, and here none has one."""
    seed(table, title="First", id="NORT-1", branch="b")
    seed(table, title="Second", id="NORT-2", follows=["NORT-1"], branch="b")
    seed(table, title="Alone", id="NORT-3", status=model.STATUS_IN_PROGRESS, branch="c")
    start_server()
    ended = verb in ("built", "done", "merged", "published")
    moved = "NORT-3" if ended else "NORT-1"

    result = mael_task("status", verb, moved, "--project", PROJECT)

    assert result.output == f"{moved} -> {status}\n"
    assert status_of(table, moved) == status


def test_status_start_takes_the_session_s_task(table, start_server, monkeypatch):
    seed(table, title="First", id="NORT-1", branch="b")
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = mael_task("status", "start", "--project", PROJECT)

    assert result.output == "NORT-1 -> in-progress\n"
    assert status_of(table, "NORT-1") == model.STATUS_IN_PROGRESS


def follows_of(table: InMemoryTaskTable, id: str) -> list[str]:
    return asyncio.run(model.load(table, PROJECT, id)).follows


def test_follow_parks_the_current_task_on_many_ids(table, start_server, monkeypatch):
    """The task keeps its status: follows alone make it wait."""
    seed(table, title="Working", id="NORT-1", status=model.STATUS_IN_PROGRESS)
    seed(table, title="Schema", id="NORT-2")
    seed(table, title="Fixtures", id="NORT-3")
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = mael_task("follow", "NORT-2", "NORT-3", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    assert result.output == (
        "NORT-1 follows: NORT-2, NORT-3\nThe task now waits on unfinished work.\n"
    )
    assert follows_of(table, "NORT-1") == ["NORT-2", "NORT-3"]
    assert status_of(table, "NORT-1") == model.STATUS_IN_PROGRESS


def test_follow_takes_a_task_in_another_project(table, start_server, monkeypatch):
    """A Qualified id posts unchanged; the reply shows it qualified."""
    seed(table, title="Working", id="NORT-1", status=model.STATUS_IN_PROGRESS)
    asyncio.run(model.create(table, project=OTHER_PROJECT, title="API", id="ACME-4"))
    start_server(
        InMemoryWorktreeSource(
            projects=[
                project_entity({"name": PROJECT}),
                project_entity({"name": OTHER_PROJECT}),
            ]
        )
    )
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = mael_task("follow", f"{OTHER_PROJECT}/ACME-4", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    assert result.output == (
        "NORT-1 follows: acme/ACME-4\nThe task now waits on unfinished work.\n"
    )
    assert follows_of(table, "NORT-1") == ["acme/ACME-4"]


def seed_follower(table: InMemoryTaskTable) -> None:
    """NORT-3 follows the done NORT-1; NORT-2 is open."""
    seed(table, title="Done", id="NORT-1", status=model.STATUS_MERGED)
    seed(table, title="Open", id="NORT-2")
    seed(table, title="Other", id="NORT-3", follows=["NORT-1"])


def test_follow_changes_the_task_named_by_task(table, start_server, monkeypatch):
    """An id already followed changes nothing; the current task is left alone."""
    seed_follower(table)
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-2")

    again = mael_task("follow", "NORT-1", "--task", "NORT-3", "--project", PROJECT)
    added = mael_task("follow", "NORT-2", "--task", "NORT-3", "--project", PROJECT)

    assert (again.exit_code, again.output) == (0, "NORT-3 follows: NORT-1\n")
    assert (added.exit_code, added.output) == (
        0,
        "NORT-3 follows: NORT-1, NORT-2\nThe task now waits on unfinished work.\n",
    )
    assert follows_of(table, "NORT-3") == ["NORT-1", "NORT-2"]
    assert follows_of(table, "NORT-2") == []


def test_unfollow_drops_the_ids_and_ignores_one_not_followed(table, start_server):
    seed_follower(table)
    seed(table, title="Waits", id="NORT-4", follows=["NORT-1", "NORT-2"])
    start_server()

    result = mael_task(
        "unfollow", "NORT-2", "NORT-9", "--task", "NORT-4", "--project", PROJECT
    )

    assert (result.exit_code, result.output) == (0, "NORT-4 follows: NORT-1\n")
    assert follows_of(table, "NORT-4") == ["NORT-1"]


def test_follow_with_no_current_task_is_refused(start_server, monkeypatch):
    start_server()
    monkeypatch.delenv("MAEL_TASK_ID", raising=False)

    result = mael_task("follow", "NORT-2", "--project", PROJECT)

    assert result.exit_code == 1
    assert result.output == "Error: no current task: pass --task\n"


def test_follow_shows_the_server_s_refusal(table, start_server):
    """The server checks follows: here, a cycle."""
    seed(table, title="First", id="NORT-1")
    seed(table, title="Second", id="NORT-2", follows=["NORT-1"])
    start_server()

    result = mael_task("follow", "NORT-2", "--task", "NORT-1", "--project", PROJECT)

    assert result.exit_code == 1
    assert result.output == "Error: That would make a cycle\n"
    assert follows_of(table, "NORT-1") == []


@pytest.mark.parametrize(
    "command",
    [["show"], ["read"], ["status", "done"], ["update", "--branch", "x"]],
)
def test_an_unknown_task_is_refused(start_server, command):
    start_server()

    result = mael_task(*command, "NORT-404", "--project", PROJECT)

    assert result.exit_code == 1
    assert result.output == "Error: Task not found: NORT-404\n"


# --- task update ---


def test_update_writes_the_fields_on_the_server(table, start_server, tmp_path):
    seed(table, title="Old", id="NORT-1", branch="feat/old")
    start_server()
    prose = tmp_path / "prose.md"
    prose.write_text("New prose.")

    result = mael_task(
        "update", "NORT-1", "New title",
        "--project", PROJECT,
        "--branch", "feat/new",
        "--pre-action", "linear.in-progress",
        "--schedule", "0 9 * * 1",
        "--trigger", "gh-action/nightly.yml",
        "--content-file", str(prose),
        "--sensitive",
    )  # fmt: skip

    assert result.output == "Updated NORT-1.\n"
    task = asyncio.run(model.load(table, PROJECT, "NORT-1"))
    assert (task.title, task.branch, task.content.strip()) == (
        "New title",
        "feat/new",
        "New prose.",
    )
    assert (task.pre_action, task.schedule, task.trigger) == (
        "linear.in-progress",
        "0 9 * * 1",
        "gh-action/nightly.yml",
    )
    assert task.sensitive is True


def test_update_id_writes_the_fields_then_renames(table, start_server):
    seed(table, title="Old", id="NORT-1", branch="b")
    start_server()

    result = mael_task(
        "update", "NORT-1", "--id", "NORT-9", "--branch", "x", "--project", PROJECT
    )

    assert result.output == "Updated NORT-1.\nRenamed NORT-1 -> NORT-9.\n"
    assert asyncio.run(table.load(PROJECT, "NORT-1")) is None
    assert asyncio.run(model.load(table, PROJECT, "NORT-9")).branch == "x"


def test_update_id_alone_renames_with_one_call(table, start_server):
    seed(table, title="Old", id="NORT-1", branch="b")
    start_server()

    result = mael_task("update", "NORT-1", "--id", "NORT-9", "--project", PROJECT)

    assert result.exit_code == 0
    assert result.output == "Renamed NORT-1 -> NORT-9.\n"
    assert asyncio.run(model.load(table, PROJECT, "NORT-9")).title == "Old"


def test_update_id_of_the_same_id_does_not_rename(table, start_server):
    seed(table, title="Old", id="NORT-1", branch="b")
    start_server()

    result = mael_task(
        "update", "NORT-1", "--id", "NORT-1", "--branch", "x", "--project", PROJECT
    )

    assert result.output == "Updated NORT-1.\n"
    assert asyncio.run(model.load(table, PROJECT, "NORT-1")).branch == "x"


def test_update_sends_an_empty_value_as_a_clear(table, start_server):
    """``--comm ''`` clears the comms, ``--schedule ''`` the schedule."""
    task = seed(table, title="Old", id="NORT-1", schedule="0 9 * * 1", sensitive=True)
    task.comms = ["c1"]
    asyncio.run(table.save(task))
    start_server()

    result = mael_task(
        "update", "NORT-1", "--comm", "", "--schedule", "", "--no-sensitive",
        "--project", PROJECT,
    )  # fmt: skip

    assert result.output == "Updated NORT-1.\n"
    task = asyncio.run(model.load(table, PROJECT, "NORT-1"))
    assert (task.comms, task.schedule, task.sensitive) == ([], "", False)


def test_update_with_no_field_is_refused(table, start_server):
    seed(table, title="Old", id="NORT-1", branch="b")
    start_server()

    result = mael_task("update", "NORT-1", "--project", PROJECT)

    assert result.exit_code == 1
    assert result.output == "Error: Nothing to change\n"


def test_update_of_an_unknown_comm_names_the_comm(table, start_server):
    seed(table, title="Old", id="NORT-1", branch="b")
    start_server()

    result = mael_task(
        "update", "NORT-1", "--comm", "c9", "--id", "NORT-9", "--project", PROJECT
    )

    assert result.exit_code == 1
    assert result.output == "Error: No comm c9\n"
    assert asyncio.run(table.load(PROJECT, "NORT-1")) is not None


def test_update_with_a_parent_writes_on_the_parent(table, start_server):
    seed(table, title="Old", id="NORT-1", branch="b")
    served = start_server()
    point_parent_at(served.url)

    result = mael_task("update", "NORT-1", "--branch", "x", "--project", PROJECT)

    assert result.output == "Updated NORT-1.\n"
    assert asyncio.run(model.load(table, PROJECT, "NORT-1")).branch == "x"


def test_an_id_that_is_not_one_names_no_other_task(table, start_server):
    """Unquoted, ``NORT-1?x`` would ask for ``NORT-1`` with a query string."""
    seed(table, title="First", id="NORT-1", branch="b")
    start_server()

    result = mael_task("show", "NORT-1?x", "--project", PROJECT)

    assert result.exit_code == 1
    assert result.output == "Error: Task not found: NORT-1?x\n"


def test_status_reports_the_line_its_action_wrote(table, start_server, monkeypatch):
    """The server runs the action; the line it reports still reaches the user."""
    from mael_domain.integrations import linear

    calls = []

    def set_issue_status(issue_id, status):
        calls.append((issue_id, status))
        return f"{issue_id}: Todo -> {status}"

    monkeypatch.setattr(linear, "set_issue_status", set_issue_status)
    seed(
        table,
        title="E",
        id="NORT-1",
        branch="b",
        parent="linear.NORT-12",
        post_action="linear.done",
    )
    start_server()

    result = mael_task("status", "done", "NORT-1", "--project", PROJECT)

    assert calls == [("NORT-12", "done")]
    assert result.stdout == "NORT-1 -> merged\n"
    assert "NORT-12: Todo -> done" in result.stderr


def test_a_task_written_to_the_notebook_is_seen_at_once(table, start_server):
    """``mael task add`` still writes the notebook itself. The server's next
    task read must not wait for its poll, or ``add`` then ``status start``
    finds no task."""
    start_server()
    seed(table, title="Just added", id="NORT-1", branch="b")

    shown = mael_task("show", "NORT-1", "--project", PROJECT)
    listed_rows = listed(mael_task("list", "--project", PROJECT))
    seed(table, title="Added next", id="NORT-2", branch="b")
    started = mael_task("status", "start", "NORT-2", "--project", PROJECT)

    assert shown.exit_code == 0, shown.output
    assert [row[0] for row in listed_rows[1:]] == ["NORT-1"]
    assert started.output == "NORT-2 -> in-progress\n"


def test_read_keeps_a_hand_wrapped_log_entry_and_an_unset_branch(table, start_server):
    """What the wire task cannot carry: the log as written, and no branch."""
    task = seed(table, title="Wrapped", id="NORT-7", branch="feat/x")
    task.log = f"- {NOW} A long entry\n  wrapped by hand."
    task.branch = ""
    asyncio.run(table.save(task))
    local = asyncio.run(model.load(table, PROJECT, "NORT-7")).to_markdown()
    start_server()

    result = mael_task("read", "NORT-7", "--project", PROJECT)

    assert result.output == local
    assert "  wrapped by hand." in local


# --- mael list and mael list-all ---------------------------------------------


def a_world() -> InMemoryWorktreeSource:
    """A project with an open worktree whose PR state is stale and a closed
    one, and another project with one open worktree."""
    project = project_entity({"name": PROJECT})
    other = project_entity({"name": OTHER_PROJECT})
    alpha = worktree_entity(
        PROJECT,
        {
            "name": "alpha",
            "path": f"/p/{PROJECT}/{PROJECT}-alpha",
            "branch": "feat/orders",
            "dirty_files": 2,
            "local_commits": 1,
            "pr_number": 7,
            "pr_commits": 3,
            "pr_state": "ready",
            "pr_stale": True,
            "app_url": "https://dev.example:3010",
            "app_running": True,
            "session_count": 1,
        },
    )
    bravo = worktree_entity(
        PROJECT,
        {"name": "bravo", "path": f"/p/{PROJECT}/{PROJECT}-bravo", "is_closed": True},
    )
    acme = worktree_entity(
        OTHER_PROJECT,
        {"name": "alpha", "path": f"/p/{OTHER_PROJECT}/{OTHER_PROJECT}-alpha"},
    )
    return InMemoryWorktreeSource(
        projects=[project, other], worktrees=[alpha, bravo, acme]
    )


def mael(*args: str):
    return CliRunner().invoke(cli, list(args), catch_exceptions=False)


def test_list_all_draws_the_servers_worktrees(start_server):
    start_server(a_world())

    result = mael("list-all")

    assert result.exit_code == 0, result.output
    header, _rule, row, other = [
        line.split() for line in result.output.splitlines()[:4]
    ]
    assert header[0] == "PROJECT"
    assert row == [
        PROJECT,
        f"{PROJECT}-alpha",
        "feat/orders",
        "2",
        "1",
        "#7",
        "(3)",
        "(stale)",
        "https://dev.example:3010",
        "1",
    ]
    assert other == [OTHER_PROJECT, f"{OTHER_PROJECT}-alpha", "(detached)"]
    assert result.output.endswith(f"Closed environments:\n - {PROJECT}: bravo\n")


def test_list_all_json_prints_the_wire_entities_by_project(start_server):
    world = a_world()
    start_server(world)

    result = mael("--json", "list-all")

    assert result.exit_code == 0, result.output
    assert json.loads(result.output) == {
        "projects": [
            {**world.projects[0], "worktrees": world.worktrees[:2]},
            {**world.projects[1], "worktrees": world.worktrees[2:]},
        ]
    }


def test_list_prints_one_projects_open_rows_then_the_closed_names(start_server):
    start_server(a_world())

    result = mael("list", PROJECT)

    assert result.exit_code == 0, result.output
    assert [line.split() for line in result.output.splitlines()] == [
        ["WORKTREE", "BRANCH", "DIRTY", "FILES", "LOCAL", "COMMITS"]
        + ["PR", "(COMMITS)", "APP", "SESSION"],
        [result.output.splitlines()[1].strip()],
        ["alpha", "feat/orders", "2", "1", "#7", "(3)", "(stale)"]
        + ["https://dev.example:3010", "1"],
        [],
        ["Closed", "environments:", "bravo"],
    ]


def test_list_of_a_project_the_server_does_not_know_says_so(start_server):
    start_server(a_world())

    result = CliRunner().invoke(cli, ["list", "globex"])

    assert result.exit_code == 1
    assert "The orchestrator knows no project 'globex'" in result.output


def test_list_all_with_no_server_says_so(home):
    point_config_at("http://127.0.0.1:9")

    result = CliRunner().invoke(cli, ["list-all"])

    assert result.exit_code == 1
    assert "No orchestrator answered at http://127.0.0.1:9" in result.output


def test_auth_admits_lists_and_revokes_a_passkey(start_server):
    """``mael auth`` carries the host key the server wrote into the notebook root."""
    served = start_server()
    pending = make_passkey()
    asyncio.run(served.auth.save_passkey(pending))
    runner = CliRunner()

    listed = runner.invoke(cli, ["auth", "list"])
    verified = runner.invoke(cli, ["auth", "verify", "K7QF-2M9D"])
    again = runner.invoke(cli, ["auth", "verify", "K7QF-2M9D"])
    state = asyncio.run(served.auth.read_passkey("cred1"))
    revoked = runner.invoke(cli, ["auth", "revoke", "cred1"])

    assert listed.exit_code == 0, listed.output
    assert "cred1" in listed.output and "K7QF-2M9D" in listed.output
    assert verified.output == "Verified Laptop (cred1).\n"
    assert state is not None and state.state == "verified"
    assert again.exit_code == 1
    assert "No pending passkey has code K7QF-2M9D" in again.output
    assert revoked.output == "Revoked cred1.\n"
    assert asyncio.run(served.auth.list_passkeys()) == []


def test_auth_verify_with_secrets_sends_the_passphrase_and_list_shows_the_grant(
    start_server, tmp_path
):
    vault = SecretVault(tmp_path / "secrets", kdf=Kdf(n=2, r=1, p=1))
    vault.unlock("correct horse battery", create=True)
    served = start_server(vault=vault)
    asyncio.run(served.auth.save_passkey(make_passkey()))
    runner = CliRunner()

    verified = runner.invoke(
        cli,
        ["auth", "verify", "K7QF-2M9D", "--secrets"],
        input="correct horse battery\n",
    )
    listed = runner.invoke(cli, ["auth", "list"])

    assert verified.exit_code == 0, verified.output
    assert "unlock the Secret store after one touch" in verified.output
    header, _, row = listed.output.splitlines()
    assert row[header.index("SECRETS") :].startswith("granted")


def test_auth_grant_sends_the_passphrase_and_shows_a_wrong_one(start_server, tmp_path):
    vault = SecretVault(tmp_path / "secrets", kdf=Kdf(n=2, r=1, p=1))
    vault.unlock("correct horse battery", create=True)
    served = start_server(vault=vault)
    asyncio.run(
        served.auth.save_passkey(make_passkey(state="verified", verify_code=""))
    )
    runner = CliRunner()

    wrong = runner.invoke(cli, ["auth", "grant", "cred1"], input="wrong\n")
    granted = runner.invoke(
        cli, ["auth", "grant", "cred1"], input="correct horse battery\n"
    )

    assert wrong.exit_code == 1
    assert "passphrase" in wrong.output
    assert granted.exit_code == 0, granted.output
    assert "unlock the Secret store after one touch" in granted.output


# --- mael task log, next, get-status, current and prompt ----------------------


def test_log_appends_a_line_on_the_server(table, start_server):
    seed(table, title="Go", id="NORT-1", branch="b")
    start_server()

    result = mael_task("log", "NORT-1", "Found the cause", "--project", PROJECT)

    assert result.output == "Logged to NORT-1.\n"
    assert asyncio.run(model.load(table, PROJECT, "NORT-1")).log.endswith(
        " Found the cause"
    )


def test_log_with_a_parent_writes_on_the_parent(table, start_server):
    """``task log`` was refused with a parent while it opened the local database."""
    seed(table, title="Go", id="NORT-1", branch="b")
    served = start_server()
    point_parent_at(served.url)

    result = mael_task("log", "NORT-1", "From the remote host", "--project", PROJECT)

    assert result.output == "Logged to NORT-1.\n"
    assert (
        "From the remote host" in asyncio.run(model.load(table, PROJECT, "NORT-1")).log
    )


@pytest.fixture
def outside_git(tmp_path, monkeypatch):
    """A working directory with no branch, so ``task next`` prefers none."""
    monkeypatch.chdir(tmp_path)


@pytest.mark.usefixtures("outside_git")
def test_next_prints_the_task_the_server_chooses(table, start_server):
    seed(table, title="First", id="NORT-1", branch="a", now="2026-06-08T12:00:00+00:00")
    seed(
        table, title="Second", id="NORT-2", branch="b", now="2026-06-09T12:00:00+00:00"
    )
    start_server()

    result = mael_task("next", "--project", PROJECT)

    assert result.output == "NORT-1\n"


def test_next_prefers_a_task_on_the_branch_of_the_working_directory(
    table, start_server, tmp_path, monkeypatch
):
    seed(table, title="First", id="NORT-1", branch="a", now="2026-06-08T12:00:00+00:00")
    seed(
        table,
        title="Mine",
        id="NORT-2",
        branch="feat/mine",
        now="2026-06-09T12:00:00+00:00",
    )
    start_server()
    run_git(tmp_path, "init", "-b", "feat/mine")
    run_git(tmp_path, "config", "user.email", "test@test.com")
    run_git(tmp_path, "config", "user.name", "Test")
    # A branch with no commit has no name that git can read.
    create_commit(tmp_path, "a.txt", "a", "first")
    monkeypatch.chdir(tmp_path)

    result = mael_task("next", "--project", PROJECT)

    assert result.output == "NORT-2\n"


@pytest.mark.usefixtures("outside_git")
def test_next_parent_takes_a_child_of_that_parent(table, start_server):
    seed(table, title="Other", id="NORT-1", branch="a", now="2026-06-08T12:00:00+00:00")
    seed(table, title="Parent", id="NORT-2", branch="b", status="in-progress")
    seed(table, title="Child", id="NORT-2.1", branch="b", parent="NORT-2")
    start_server()

    result = mael_task("next", "--project", PROJECT, "--parent", "NORT-2")

    assert result.output == "NORT-2.1\n"


@pytest.mark.usefixtures("outside_git")
def test_next_branch_takes_no_task_of_another_branch(table, start_server):
    seed(table, title="First", id="NORT-1", branch="a")
    start_server()

    result = mael_task("next", "--project", PROJECT, "--branch", "other")

    assert result.exit_code == 1
    assert result.output == "Error: No actionable task.\n"


@pytest.mark.usefixtures("outside_git")
def test_next_run_starts_the_chosen_task_on_the_server(table, start_server):
    seed(table, title="Go", id="NORT-1", branch="feat/go")
    served = serve_project(start_server)

    result = mael_task("next", "--run", "--daemon", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    [operation] = operations(served.url)
    assert (operation["kind"], operation["taskId"]) == ("launch", f"{PROJECT}/NORT-1")
    assert result.output.startswith("NORT-1 started in a separate claude session")


def test_get_status_prints_the_bare_status(table, start_server, monkeypatch):
    seed(table, title="Go", id="NORT-1", branch="b", status=model.STATUS_IN_PROGRESS)
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    named = mael_task("get-status", "NORT-1", "--project", PROJECT)
    from_env = mael_task("get-status", "--project", PROJECT)

    assert named.output == from_env.output == "in-progress\n"


def test_current_prints_the_session_s_task_and_status(table, start_server, monkeypatch):
    seed(table, title="Go", id="NORT-1", branch="b", status=model.STATUS_IN_PROGRESS)
    start_server()
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = mael_task("current", "--project", PROJECT)

    assert result.output == "NORT-1:in-progress\n"


def test_current_with_no_server_prints_nothing_and_succeeds(home, monkeypatch):
    """A prompt line runs it, so a server that is down must not show an error."""
    point_config_at("http://127.0.0.1:9")
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")

    result = mael_task("current", "--project", PROJECT)

    assert (result.exit_code, result.output) == (0, "\n")


def test_prompt_prints_the_first_prompt_the_server_builds(table, start_server):
    seed(
        table,
        title="Plan it",
        id="NORT-1",
        branch="b",
        command="plan-task",
        content="do the thing",
    )
    start_server()

    result = mael_task("prompt", "NORT-1", "--project", PROJECT)

    assert result.output == "/plan-task Plan it\n\ndo the thing"


@pytest.mark.parametrize(
    "command",
    [
        ["log", "NORT-404", "a line"],
        ["get-status", "NORT-404"],
        ["prompt", "NORT-404"],
        ["edit", "NORT-404"],
    ],
)
def test_a_moved_command_refuses_an_unknown_task(start_server, command):
    start_server()

    result = mael_task(*command, "--project", PROJECT)

    assert result.exit_code == 1
    assert result.output == "Error: Task not found: NORT-404\n"


# --- mael task edit -----------------------------------------------------------


@pytest.fixture
def editor(monkeypatch):
    """Stand in for ``$EDITOR``: ``edits(change)`` makes it apply ``change`` to the text."""

    def edits(change) -> None:
        monkeypatch.setattr(task_cli, "edit_text", change)

    return edits


def test_edit_saves_the_edited_text_on_the_server(table, start_server, editor):
    seed(table, title="Old", id="NORT-1", branch="b")
    start_server()
    editor(lambda text: text.replace("title: Old", "title: New"))

    result = mael_task("edit", "NORT-1", "--project", PROJECT)

    assert result.output == "Updated NORT-1.\n"
    assert asyncio.run(model.load(table, PROJECT, "NORT-1")).title == "New"


def test_edit_with_no_change_writes_nothing(table, start_server, editor):
    seed(table, title="Old", id="NORT-1", branch="b")
    start_server()
    editor(lambda text: text)

    result = mael_task("edit", "NORT-1", "--project", PROJECT)

    assert result.output == "No changes to NORT-1.\n"
    assert asyncio.run(model.load(table, PROJECT, "NORT-1")).updated == NOW


def test_edit_over_a_later_change_is_refused_and_keeps_the_text(
    table, start_server, editor
):
    seed(table, title="Old", id="NORT-1", branch="b")
    served = start_server()

    def edit_while_another_writes(text: str) -> str:
        OrchestratorClient(served.url).patch(
            f"/api/tasks/{PROJECT}/NORT-1", {"title": "Theirs"}
        )
        return text.replace("title: Old", "title: Mine")

    editor(edit_while_another_writes)

    result = mael_task("edit", "NORT-1", "--project", PROJECT)

    assert result.exit_code == 1
    assert "Task NORT-1 changed after the edit began" in result.output
    kept = result.output.strip().rpartition("Your text is in ")[2].removesuffix(".")
    assert "title: Mine" in open(kept).read()
    assert asyncio.run(model.load(table, PROJECT, "NORT-1")).title == "Theirs"


def test_add_edit_opens_the_new_task_in_the_editor(table, start_server, editor):
    serve_project(start_server)
    editor(lambda text: text.replace("## Content\n", "## Content\nFrom the editor\n"))

    result = mael_task("add", "A title", "--edit", "--project", PROJECT)

    assert result.exit_code == 0, result.output
    task_id = result.output.strip()
    assert "From the editor" in asyncio.run(model.load(table, PROJECT, task_id)).content


# --- mael agent cost ----------------------------------------------------------


def snapshot(
    name: str,
    own: int,
    sub: int,
    cost: float,
    agent_id: str = "a1",
    recognised: bool = True,
) -> dict:
    """One milestone, as the server writes it.

    ``recognised`` is stated rather than looked up in the flow's stage names:
    a test that recomputes the answer from the constant is asserting the
    configuration back at itself.
    """
    return {
        "agent_id": agent_id,
        "name": name,
        "at": "2026-09-21T10:00:00Z",
        "recognised": recognised,
        "own_tokens": own,
        "subagent_tokens": sub,
        "cost_usd": cost,
    }


@pytest.fixture
def ledger(start_server):
    """Serve an orchestrator whose milestone ledger holds the given snapshots."""

    def serve(*snapshots: dict) -> None:
        store = InMemoryMilestoneStore()
        for one in snapshots:
            asyncio.run(store.record(one))
        start_server(milestones=store)

    return serve


def test_cost_reports_each_stage_and_names_the_dollars_parent_only(ledger):
    """The whole point: which stage was expensive, and what the $ covers."""
    ledger(snapshot("planned", 10_000, 0, 0.5), snapshot("built", 75_000, 30_000, 2.6))

    result = mael("agent", "cost")

    assert result.exit_code == 0, result.output
    lines = result.output.splitlines()
    assert "105,000 tokens (75,000 own + 30,000 subagent)" in lines[0]
    # Named every time the figure is printed: it is not the tree's.
    assert "own requests only" in lines[0]
    assert lines[1].split() == agent_cli.COST_COLUMNS
    # Each stage's own spend, beside the total by then.
    assert [line.split()[0] for line in lines[3:5]] == ["planned", "built"]
    assert lines[3].split()[1:] == ["10,000", "10,000", "0", "10,000", "0.5000"]
    assert lines[4].split()[1:] == ["95,000", "65,000", "30,000", "105,000", "2.1000"]


def test_cost_of_one_agent_leaves_out_the_others(ledger):
    ledger(
        snapshot("built", 40_000, 0, 1.0),
        snapshot("built", 7_000, 0, 0.2, agent_id="a2"),
    )

    result = mael("agent", "cost", "a2")

    assert result.exit_code == 0, result.output
    assert result.output.startswith("a2: 7,000 tokens")
    assert "a1" not in result.output


def test_cost_flags_a_stage_name_the_flow_does_not_declare(ledger):
    ledger(snapshot("deployed", 5_000, 0, 0.1, recognised=False))

    result = mael("agent", "cost")

    assert result.exit_code == 0, result.output
    assert "deployed (?)" in result.output


def test_cost_says_so_when_nothing_is_recorded(ledger):
    ledger()

    result = mael("agent", "cost")

    assert result.exit_code == 0, result.output
    assert "No milestones recorded." in result.output


def test_cost_json_is_the_server_s_reply(ledger):
    ledger(snapshot("planned", 10_000, 0, 0.5), snapshot("built", 75_000, 30_000, 2.6))

    result = mael("agent", "cost", "--json")

    [agent] = json.loads(result.output)
    assert [s["name"] for s in agent["stages"]] == ["planned", "built"]
