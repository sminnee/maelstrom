"""``mael comms`` as a thin client: the CLI against a real orchestrator on loopback.

The comms an agent changes, and each tracked task's landing.
"""

import asyncio
from unittest.mock import patch

import pytest
from click.testing import CliRunner
from served_orchestrator import OTHER_PROJECT, PROJECT, point_config_at, point_parent_at

from mael_cli.cli import cli
from mael_cli.orchestrator_client import OrchestratorClient
from mael_domain import task as model
from mael_domain.auth.model import DELEGATE, ApiKey, hash_secret
from mael_domain.comm_store import Comm, InMemoryCommStore
from mael_domain.config import MaelstromConfig
from mael_domain.context import GlobalConfig
from mael_domain.landing import Landings, tracked_tasks
from mael_domain.landing_store import (
    EnvLanding,
    InMemoryPullRequestStore,
    InMemoryTaskStepStore,
    PullRequest,
    StepEvent,
)
from mael_orchestrator.sources import InMemoryWorktreeSource
from mael_orchestrator.world_build import project_entity

pytestmark = pytest.mark.binds_socket

ONE = "2026-10-07T01:00:00+00:00"
TWO = "2026-10-07T02:00:00+00:00"


async def _seed(table, prs, steps) -> None:
    # t1 and t2 have a Registered PR; t3 has none, so it is not tracked.
    for task_id, status, pr in [
        ("t1", "built", 7),
        ("t2", "todo", 8),
        ("t3", "built", 0),
    ]:
        await model.create(
            table, project=PROJECT, title=task_id, id=task_id, status=status
        )
        if pr:
            await model.register_pr(table, PROJECT, task_id, pr, f"u/{pr}")
    await prs.write(
        PullRequest(
            project=PROJECT,
            number=7,
            merged_at="T0",
            merge_sha="m7",
            envs={
                "uat": EnvLanding("landed", "d1", "T3"),
                "live": EnvLanding("unknown"),
            },
            fetched_at="T1",
        )
    )
    await steps.add(StepEvent(PROJECT, "t1", "done", 7, at="T0", recorded_at=ONE))
    await steps.add(StepEvent(PROJECT, "t1", "merged", 7, at="T0", recorded_at=TWO))


@pytest.fixture
def comms() -> InMemoryCommStore:
    """The comms the served orchestrator holds."""
    return InMemoryCommStore()


@pytest.fixture
def served(table, start_server, comms, tmp_path, monkeypatch):
    # Outside every project, so no comm takes its project from the cwd.
    monkeypatch.chdir(tmp_path)
    prs, steps = InMemoryPullRequestStore(), InMemoryTaskStepStore()
    asyncio.run(_seed(table, prs, steps))
    landings = Landings(
        prs=prs,
        steps=steps,
        tracked=lambda: tracked_tasks(table, [PROJECT]),
        config_for=lambda project: MaelstromConfig(
            deploy_environments={"uat": "uat", "live": "production"}
        ),
    )
    projects = [project_entity({"name": name}) for name in (PROJECT, OTHER_PROJECT)]
    return start_server(
        InMemoryWorktreeSource(projects=projects), comms=comms, landings=landings
    )


@pytest.fixture
def invoke(served):
    def run(*args: str):
        return CliRunner().invoke(cli, ["comms", *args])

    return run


def _rows(output: str) -> list[list[str]]:
    """The table's cells, less its rule."""
    return [line.split() for line in output.strip().splitlines() if line.strip("-")]


def test_landings_prints_each_tracked_task_s_status_and_envs(invoke):
    result = invoke("landings")
    assert result.exit_code == 0, result.output
    assert _rows(result.output) == [
        ["PROJECT", "TASK", "PR", "STATUS", "UAT", "LIVE"],
        [PROJECT, "t1", "#7", "uat", "landed", "unknown"],
        [PROJECT, "t2", "#8", "-", "-", "-"],
    ]


def test_since_lists_the_steps_recorded_after_it(invoke):
    """``Z`` and ``+00:00`` name the same instant, so the step at ONE is not after it."""
    result = invoke("landings", "--since", "2026-10-07T01:00:00Z")
    assert result.exit_code == 0, result.output
    assert _rows(result.output) == [
        ["RECORDED", "PROJECT", "TASK", "PR", "STEP", "AT"],
        [TWO, PROJECT, "t1", "#7", "merged", "T0"],
    ]


def test_a_since_that_is_not_a_time_is_refused(invoke):
    result = invoke("landings", "--since", "yesterday")
    assert result.exit_code == 2
    assert "not an ISO time" in result.output


# --- the comm verbs ---


@pytest.fixture
def comm(comms):
    def read(comm_id: str) -> Comm:
        found = asyncio.run(comms.read(comm_id))
        assert found is not None
        return found

    return read


@pytest.fixture
def task_comms(table):
    def read(task_id: str) -> list[str]:
        return asyncio.run(model.load(table, PROJECT, task_id)).comms

    return read


class _Names:
    """A naming model that answers ``Lantern``."""

    def complete(self, prompt: str, system: str) -> str:
        return "Lantern"


def test_new_prints_the_id_and_codename_and_list_shows_the_open_comm(
    invoke, monkeypatch
):
    from mael_domain import task_metadata_generator

    monkeypatch.setattr(task_metadata_generator, "default_generator", _Names)
    made = invoke("new", "Invoice export", "--to", "#cs", "--to", "jo@acme.test")
    assert made.exit_code == 0, made.output
    assert made.output.strip() == "c1 Lantern"
    invoke("link", "c1", "t1", "t2", "--project", PROJECT)
    result = invoke("list")
    assert result.exit_code == 0, result.output
    assert _rows(result.output) == [
        ["ID", "CODENAME", "TITLE", "CATEGORY", "PROJECT", "RECIPIENTS", "TASKS"],
        ["c1", "Lantern", "Invoice", "export", "#cs,", "jo@acme.test", "2"],
    ]


def test_new_with_no_naming_model_prints_the_id_alone(invoke):
    assert invoke("new", "Invoice export").output.strip() == "c1"


def test_list_filters_by_category(invoke):
    invoke("new", "Ship", "--category", "release", "--project", PROJECT)
    invoke("new", "Help", "--category", "support")
    assert [r[0] for r in _rows(invoke("list", "--category", "release").output)] == [
        "ID",
        "c1",
    ]
    assert invoke("list", "--category", "other").output.strip() == "No open comms."


def test_close_hides_a_comm_unless_all_is_asked(invoke):
    invoke("new", "One")
    invoke("new", "Two")
    assert invoke("close", "c1").exit_code == 0
    assert [r[0] for r in _rows(invoke("list").output)] == ["ID", "c2"]
    assert [r[0] for r in _rows(invoke("list", "--all").output)] == ["ID", "c1", "c2"]
    invoke("close", "c2")
    assert invoke("list").output.strip() == "No open comms."


def test_close_of_an_unknown_comm_says_so(invoke):
    result = invoke("close", "c9")
    assert result.exit_code != 0
    assert "Comm not found: c9" in result.output


def test_link_and_unlink_edit_the_task_comms(invoke, task_comms):
    invoke("new", "One")
    result = invoke("link", "c1", "t1", "--project", PROJECT)
    assert result.exit_code == 0, result.output
    assert task_comms("t1") == ["c1"]
    invoke("link", "c1", "t1", "--unlink", "--project", PROJECT)
    assert task_comms("t1") == []


def test_link_refuses_an_unknown_comm_or_task(invoke, task_comms):
    invoke("new", "One")
    unknown = invoke("link", "c9", "t1", "--project", PROJECT)
    assert unknown.exit_code != 0
    assert "Comm not found: c9" in unknown.output
    bad = invoke("link", "c1", "t1", "nope", "--project", PROJECT)
    assert bad.exit_code != 0
    assert "Task not found: " in bad.output
    assert task_comms("t1") == []


def test_new_in_a_category_defaults_to_the_category_s_usual_project(invoke, comm):
    invoke("new", "A", "--category", "release", "--project", PROJECT)
    invoke("new", "B", "--category", "release")
    assert (comm("c2").category, comm("c2").project) == ("release", PROJECT)
    invoke("new", "C", "--category", "release", "--project", "")
    assert comm("c3").project == ""


def test_new_and_edit_refuse_an_unknown_project(invoke, comm):
    made = invoke("new", "A", "--project", "nope")
    assert made.exit_code != 0
    assert "Unknown project: nope" in made.output
    invoke("new", "A")
    edited = invoke("edit", "c1", "--project", "nope")
    assert edited.exit_code != 0
    assert "Unknown project: nope" in edited.output
    assert comm("c1").project == ""


def test_new_with_no_default_project_takes_the_cwd_s_project(
    invoke, comm, tmp_path, monkeypatch
):
    main = tmp_path / "projects" / PROJECT / "_main"
    main.mkdir(parents=True)
    (main.parent / ".mael").touch()
    monkeypatch.chdir(main)
    with patch(
        "mael_domain.context.load_global_config",
        return_value=GlobalConfig(projects_dir=tmp_path / "projects"),
    ):
        invoke("new", "A", "--category", "release")
    assert comm("c1").project == PROJECT


def test_new_refuses_a_blank_title(invoke):
    result = invoke("new", " ")
    assert result.exit_code != 0
    assert "A title is required" in result.output


def test_edit_sets_each_given_field(invoke, comm):
    invoke("new", "Old", "--to", "#cs")
    invoke("edit", "c1", "--title", "New", "--content", "Body", "--to", "#ops")
    assert comm("c1") == Comm(
        id="c1",
        title="New",
        content="Body",
        recipients=["#ops"],
        created_at=comm("c1").created_at,
    )
    invoke("edit", "c1", "--clear-to")
    assert comm("c1").recipients == []
    invoke("edit", "c1", "--category", "release", "--project", PROJECT)
    assert (comm("c1").category, comm("c1").project) == ("release", PROJECT)
    invoke("edit", "c1", "--category", "", "--project", "")
    assert (comm("c1").category, comm("c1").project) == ("", "")
    invoke("edit", "c1", "--codename", "Night Owl")
    assert comm("c1").codename == "Night Owl"


def test_edit_refuses_a_codename_another_comm_uses(invoke, comm):
    invoke("new", "One")
    invoke("new", "Two")
    invoke("edit", "c1", "--codename", "Lantern")
    refused = invoke("edit", "c2", "--codename", "lantern")
    assert refused.exit_code != 0
    assert "in use" in refused.output
    assert comm("c2").codename == ""


def test_edit_with_no_option_saves_what_the_editor_returns(invoke, comm):
    invoke("new", "T", "--content", "before")
    seen = []

    def fake_edit(text):
        seen.append(text)
        return "after"

    with patch("mael_cli.comms_cli.edit_text", side_effect=fake_edit):
        result = invoke("edit", "c1")
    assert result.exit_code == 0, result.output
    assert seen == ["before"]
    assert comm("c1").content == "after"


def test_an_editor_closed_without_saving_changes_nothing(invoke, comm):
    invoke("new", "T", "--content", "before")
    with patch("mael_cli.comms_cli.edit_text", side_effect=lambda text: text):
        result = invoke("edit", "c1")
    assert result.exit_code == 0, result.output
    assert comm("c1").content == "before"


def test_an_edit_over_a_later_change_is_refused_and_keeps_the_text(invoke, comm):
    invoke("new", "T", "--content", "before")

    def edit_while_another_writes(text):
        # Not through the CLI: its loop is the one this editor runs in.
        OrchestratorClient.from_config().patch("/api/comms/c1", {"content": "theirs"})
        return "mine"

    with patch("mael_cli.comms_cli.edit_text", side_effect=edit_while_another_writes):
        result = invoke("edit", "c1")

    assert result.exit_code != 0
    assert "Comm c1 changed after the edit began" in result.output
    kept = result.output.strip().rpartition("Your text is in ")[2].removesuffix(".")
    assert open(kept).read() == "mine"
    assert comm("c1").content == "theirs"


def test_with_a_parent_the_comm_is_made_on_the_parent(invoke, served, comm):
    point_parent_at(served.url)

    result = invoke("new", "On the parent")

    assert result.output.strip() == "c1"
    assert comm("c1").title == "On the parent"


def test_a_delegated_agent_s_comms_commands_reach_its_parent(
    invoke, served, comm, monkeypatch
):
    """On a **Remote host** the comms are on the parent, and a Delegate key opens them."""
    # The host's own server: nothing answers there.
    point_config_at("http://127.0.0.1:1")
    monkeypatch.setenv("MAEL_PARENT_URL", served.url)
    # The key a delegated launch of t1 gets.
    asyncio.run(
        served.auth.save_api_key(
            ApiKey(
                hash_secret("mael_launch"),
                DELEGATE,
                "",
                f"{PROJECT}/t1",
                "cobalt",
                "cobalt:a1",
            )
        )
    )
    monkeypatch.setenv("MAEL_PARENT_KEY", "mael_launch")

    made = invoke("new", "From the remote host")
    linked = invoke("link", "c1", "t1", "--project", PROJECT)

    assert made.output.strip() == "c1"
    assert linked.exit_code == 0, linked.output
    assert comm("c1").title == "From the remote host"
