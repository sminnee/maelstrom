"""The creating task commands as a thin client: ``add``, ``promote``, ``load-many``.

Each case runs the command against a real orchestrator on loopback, as
``test_cli_over_api.py`` does. The server writes every task, so each one joins
the desk, and the canvas shows a chain an agent creates at once.
"""

import asyncio

import pytest
from click.testing import CliRunner
from served_orchestrator import (
    PROJECT,
    mael_task,
    point_config_at,
    point_parent_at,
    seed,
)

from mael_cli.orchestrator_client import OrchestratorClient
from mael_cli.task_cli import task
from mael_domain import task as model
from mael_orchestrator.sources import InMemoryWorktreeSource
from mael_orchestrator.world_build import project_entity

pytestmark = pytest.mark.binds_socket


def serve(start_server):
    """Start the server, with the project in its world: a create names one."""
    project = project_entity({"name": PROJECT})
    return start_server(InMemoryWorktreeSource(projects=[project]))


def stored(table, task_id: str) -> model.Task:
    return asyncio.run(model.load(table, PROJECT, task_id))


def desk_ids(url: str) -> list[str]:
    return [e["id"] for e in OrchestratorClient(url).get("/api/desk")["desk"]]


def on_desk(*task_ids: str) -> list[str]:
    return [f"task:{PROJECT}/{task_id}" for task_id in task_ids]


# --- add ---


def test_add_prints_the_id_and_puts_the_task_on_the_desk(start_server, tmp_path):
    served = serve(start_server)
    brief = tmp_path / "brief.md"
    brief.write_text("Probe the desk.")
    comm = OrchestratorClient(served.url).post("/api/comms", {"title": "Weekly"})

    result = mael_task(
        "add",
        "Desk probe",
        "-p",
        PROJECT,
        "-b",
        "feat/probe",
        "--priority",
        "high",
        "--execute-model",
        "sonnet",
        "--content-file",
        str(brief),
        "--comm",
        comm["id"],
    )

    assert result.exit_code == 0, result.output
    task_id = result.output.strip()
    new = stored(served.table, task_id)
    assert (new.title, new.branch, new.priority) == ("Desk probe", "feat/probe", "high")
    assert (new.execute_model, new.content) == ("sonnet", "Probe the desk.")
    assert new.comms == [comm["id"]]
    assert desk_ids(served.url) == on_desk(task_id)


def test_add_in_a_session_chains_under_its_parent_after_the_last_sibling(
    table, start_server, monkeypatch
):
    seed(table, title="Plan", id="NORT-1", branch="feat/orders")
    seed(table, title="First", id="NORT-1.1", parent="NORT-1", branch="feat/orders")
    served = serve(start_server)
    monkeypatch.setenv("MAEL_TASK_PROJECT", PROJECT)
    monkeypatch.setenv("MAEL_TASK_PARENT", "NORT-1")

    result = mael_task(
        "add",
        "Second",
        "-p",
        PROJECT,
        "--follow-end",
        "*",
        "--pre-action",
        "linear.in-progress",
    )

    assert result.exit_code == 0, result.output
    assert result.output == "NORT-1.2\n"
    new = stored(served.table, "NORT-1.2")
    assert (new.parent, new.branch, new.follows, new.pre_action) == (
        "NORT-1",
        "feat/orders",
        ["NORT-1.1"],
        "linear.in-progress",
    )


def test_add_for_another_project_takes_no_parent_from_the_session(
    table, start_server, monkeypatch
):
    # The session's ids are bare. In this project, NORT-1 is an unrelated chain.
    seed(table, title="Plan", id="NORT-1", branch="feat/orders")
    served = serve(start_server)
    monkeypatch.setenv("MAEL_TASK_PROJECT", "other")
    monkeypatch.setenv("MAEL_TASK_PARENT", "NORT-1")

    result = mael_task("add", "Cross", "-p", PROJECT)

    assert result.exit_code == 0, result.output
    new = stored(served.table, result.output.strip())
    assert (new.parent, new.follows) == ("", [])


def test_add_from_names_the_task_to_copy(table, start_server):
    seed(table, title="Sweep", id="NORT-7", command="plan-task", branch="feat/sweep")
    served = serve(start_server)

    result = mael_task("add", "-p", PROJECT, "--from", "NORT-7")

    assert result.exit_code == 0, result.output
    assert stored(served.table, result.output.strip()).command == "plan-task"


def test_add_template_parks_the_task_with_its_schedule(start_server):
    served = serve(start_server)

    result = mael_task(
        "add",
        "Nightly",
        "-p",
        PROJECT,
        "-b",
        "feat/nightly",
        "--template",
        "--schedule",
        "0 3 * * *",
    )

    assert result.exit_code == 0, result.output
    new = stored(served.table, result.output.strip())
    assert (new.status, new.schedule) == (model.STATUS_TEMPLATE, "0 3 * * *")


def test_add_with_a_comm_that_is_not_there_writes_nothing(start_server):
    served = serve(start_server)

    result = mael_task("add", "Feeds none", "-p", PROJECT, "--comm", "nope")

    assert result.exit_code == 1
    assert "No comm nope" in result.output
    assert asyncio.run(model.list_tasks(served.table, project=PROJECT)) == []


def test_add_with_an_empty_comm_opts_out_of_the_parent_comms(table, start_server):
    served = serve(start_server)
    comm = OrchestratorClient(served.url).post("/api/comms", {"title": "Weekly"})
    seed(table, title="Plan", id="NORT-1", branch="feat/orders", comms=[comm["id"]])

    inherits = mael_task("add", "Inherits", "-p", PROJECT, "-P", "NORT-1")
    opts_out = mael_task("add", "Opts out", "-p", PROJECT, "-P", "NORT-1", "--comm", "")

    assert opts_out.exit_code == 0, opts_out.output
    assert stored(served.table, inherits.output.strip()).comms == [comm["id"]]
    assert stored(served.table, opts_out.output.strip()).comms == []


def test_add_in_a_session_inherits_the_session_task_comms(
    table, start_server, monkeypatch, tmp_path
):
    served = serve(start_server)
    client = OrchestratorClient(served.url)
    weekly, launch = (client.post("/api/comms", {"title": t}) for t in ("A", "B"))
    seed(table, title="Plan", id="NORT-1", branch="feat/orders", comms=[weekly["id"]])
    seed(table, title="Me", id="NORT-2", branch="feat/me", comms=[launch["id"]])
    monkeypatch.setenv("MAEL_TASK_PROJECT", PROJECT)
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-2")

    made = mael_task("add", "Made by me", "-p", PROJECT, "-P", "NORT-1")
    plan = tmp_path / "plan.md"
    plan.write_text("---CREATE TASK l---\ntitle: L\n---\n")
    loaded = mael_task("load-many", str(plan), "--project", PROJECT)

    assert made.exit_code == 0, made.output
    assert stored(served.table, made.output.strip()).comms == [
        weekly["id"],
        launch["id"],
    ]
    assert loaded.exit_code == 0, loaded.output
    [loaded_id, _] = loaded.output.strip().split("\t")
    assert stored(served.table, loaded_id).comms == [launch["id"]]


def test_add_run_starts_the_task_on_the_server(start_server):
    served = serve(start_server)

    result = mael_task("add", "Run me", "-p", PROJECT, "-b", "feat/run", "--run")

    assert result.exit_code == 0, result.output
    task_id, started = result.output.splitlines()
    assert started.startswith(f"{task_id} started in a separate claude session")
    [operation] = OrchestratorClient(served.url).get("/api/operations")["operations"]
    assert operation["id"] in started
    assert (operation["kind"], operation["taskId"]) == (
        "create",
        f"{PROJECT}/{task_id}",
    )
    assert "start_agent" in [step["name"] for step in operation["steps"]]


def test_add_run_with_a_parent_launches_on_this_host(table, start_server):
    """The launch names this host. The parent here has no such remote host."""
    served = serve(start_server)
    point_parent_at(served.url)

    result = mael_task("add", "Run me", "-p", PROJECT, "-b", "feat/run", "--run")

    assert result.exit_code == 1
    assert "No remote host cobalt" in result.output
    assert asyncio.run(table.list(PROJECT)) == []


def test_add_run_with_a_parent_and_no_host_name_is_refused_first(table, start_server):
    served = serve(start_server)
    point_parent_at(served.url, host_name="")

    result = mael_task("add", "Run me", "-p", PROJECT, "--run")

    assert result.exit_code == 1
    assert "Set `host_name:`" in result.output
    assert asyncio.run(table.list(PROJECT)) == []


def test_add_with_no_server_says_so(home):
    point_config_at("http://127.0.0.1:9")

    result = CliRunner().invoke(task, ["add", "Lost", "-p", PROJECT])

    assert result.exit_code == 1
    assert "No orchestrator answered at http://127.0.0.1:9" in result.output


# --- promote ---


def write_drafts(tmp_path, *titles: str):
    paths = []
    for i, title in enumerate(titles, 1):
        path = tmp_path / f"{i}.md"
        path.write_text(model.draft_markdown(title=title))
        paths.append(path)
    return paths


def test_promote_splices_the_drafts_in_after_the_session_task(
    table, start_server, monkeypatch, tmp_path
):
    seed(table, title="Plan", id="NORT-1", branch="feat/orders")
    seed(table, title="Ship", id="NORT-2", branch="feat/orders", follows=["NORT-1"])
    served = serve(start_server)
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")
    monkeypatch.setenv("MAEL_TASK_PARENT", "NORT-1")
    paths = write_drafts(tmp_path, "First", "Second")

    result = mael_task("promote", *map(str, paths), "-p", PROJECT, "--mode", "auto")

    assert result.exit_code == 0, result.output
    assert result.output == "NORT-1.1\nNORT-1.2\n"
    first, second, ship = (
        stored(served.table, t) for t in ("NORT-1.1", "NORT-1.2", "NORT-2")
    )
    assert (first.title, first.mode, first.branch) == ("First", "auto", "feat/orders")
    assert (first.follows, second.follows, ship.follows) == (
        ["NORT-1"],
        ["NORT-1.1"],
        ["NORT-1.2"],
    )
    assert desk_ids(served.url) == on_desk("NORT-1.1", "NORT-1.2")
    # A promoted draft left on disk would be promoted twice.
    assert not any(path.exists() for path in paths)


def test_promote_for_another_project_neither_parents_nor_splices(
    table, start_server, monkeypatch, tmp_path
):
    seed(table, title="Plan", id="NORT-1", branch="feat/orders")
    seed(table, title="Ship", id="NORT-2", branch="feat/orders", follows=["NORT-1"])
    served = serve(start_server)
    monkeypatch.setenv("MAEL_TASK_PROJECT", "other")
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")
    monkeypatch.setenv("MAEL_TASK_PARENT", "NORT-1")
    (path,) = write_drafts(tmp_path, "Cross")

    result = mael_task("promote", str(path), "-p", PROJECT)

    assert result.exit_code == 0, result.output
    new = stored(served.table, result.output.strip())
    assert (new.parent, new.follows) == ("", [])
    assert stored(served.table, "NORT-2").follows == ["NORT-1"]


def test_promote_with_a_follow_end_wires_the_first_draft_and_moves_nothing(
    table, start_server, monkeypatch, tmp_path
):
    seed(table, title="Plan", id="NORT-1", branch="feat/orders")
    seed(table, title="Old", id="NORT-1.1", parent="NORT-1", branch="feat/orders")
    seed(table, title="Ship", id="NORT-2", branch="feat/orders", follows=["NORT-1"])
    served = serve(start_server)
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-1")
    monkeypatch.setenv("MAEL_TASK_PARENT", "NORT-1")
    [path] = write_drafts(tmp_path, "New")

    result = mael_task("promote", str(path), "-p", PROJECT, "--follow-end", "*")

    assert result.exit_code == 0, result.output
    assert stored(served.table, "NORT-1.2").follows == ["NORT-1.1"]
    assert stored(served.table, "NORT-2").follows == ["NORT-1"]


def test_promote_of_a_draft_that_will_not_parse_leaves_every_file(
    start_server, tmp_path
):
    served = serve(start_server)
    good, bad = write_drafts(tmp_path, "Good", "Bad")
    bad.write_text('---\ntitle: "unclosed\n---\n')

    result = mael_task("promote", str(good), str(bad), "-p", PROJECT)

    assert result.exit_code == 1
    assert "2.md" in result.output
    assert good.exists() and bad.exists()
    assert asyncio.run(model.list_tasks(served.table, project=PROJECT)) == []


def test_promote_of_a_file_that_is_not_there_names_it(start_server, tmp_path):
    serve(start_server)

    result = mael_task("promote", str(tmp_path / "absent.md"), "-p", PROJECT)

    assert result.exit_code == 1
    assert "absent.md" in result.output


# --- load-many ---


PLAN = """Preamble the parser ignores.

---CREATE TASK head---
title: Head
branch: feat/plan
follow-end: "\\*"
---
Do the first part.

---CREATE TASK tail---
title: Tail
follow: head
---
Do the rest.
"""


def test_load_many_creates_the_chain_warns_and_files_each_task(
    start_server, tmp_path, monkeypatch
):
    served = serve(start_server)
    monkeypatch.setenv("MAEL_TASK_PARENT", "linear.NORT-9")
    plan = tmp_path / "plan.md"
    plan.write_text(PLAN)

    result = mael_task("load-many", str(plan), "--project", PROJECT)

    assert result.exit_code == 0, result.output
    assert "warning: normalised invalid escape" in result.stderr
    head, tail = (line.split("\t") for line in result.stdout.splitlines())
    assert (head[1], tail[1]) == ("Head", "Tail")
    tail_task = stored(served.table, tail[0])
    assert (tail_task.parent, tail_task.follows) == ("linear.NORT-9", [head[0]])
    assert desk_ids(served.url) == on_desk(head[0], tail[0])


def test_load_many_run_starts_the_tasks_that_wait_on_nothing(start_server, tmp_path):
    served = serve(start_server)
    plan = tmp_path / "plan.md"
    plan.write_text(PLAN)

    result = mael_task("load-many", str(plan), "--project", PROJECT, "--run")

    assert result.exit_code == 0, result.output
    head_id = result.stdout.splitlines()[0].split("\t")[0]
    assert f"{head_id} started in a separate claude session" in result.output
    [operation] = OrchestratorClient(served.url).get("/api/operations")["operations"]
    assert (operation["kind"], operation["taskId"]) == (
        "launch",
        f"{PROJECT}/{head_id}",
    )
