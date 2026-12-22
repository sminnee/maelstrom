"""Building wire entities from the notebook, ``list-all`` rows and agent rows."""

import json

import pytest
from agent_fixtures import FIXTURES

from mael_daemon.agent_model import (
    AgentState,
    apply_event,
    build_agent_row,
    mark_exited,
)
from mael_domain import task as model
from mael_domain.merge_request import Build, Current, MergeRequest
from mael_orchestrator.world_build import (
    agent_entity,
    diff_kind,
    link_agent,
    merge_request_entity,
    parse_agent_state,
    project_entity,
    row_totals,
    split_task_key,
    task_entity,
    task_key,
    worktree_entity,
    worktree_gates,
)

TASK_MD = """---
id: NORT-7.2
title: Add order export
project: northwind
command: plan-task
mode: auto
branch: feat/orders
parent: NORT-7
follows: [NORT-7.1, contoso/CONT-1]
created: "2026-09-01T00:00:00"
updated: "2026-09-02T00:00:00"
priority: high
model: claude-opus-5
---

## Content

Do the export.

## Log

- 2026-09-01T10:00:00 started
- 2026-09-01T11:00:00 blocked on CI
"""


def test_task_entity_mirrors_the_frontmatter_and_derives_actionable():
    task = model.Task.from_markdown(TASK_MD, status="in-progress")
    entity = task_entity(task, actionable=False)
    assert entity["id"] == "northwind/NORT-7.2"
    assert entity["notebookId"] == "NORT-7.2"
    assert entity["project"] == "northwind"
    assert entity["status"] == "in-progress"
    assert entity["command"] == "plan-task"
    assert entity["actionable"] is False
    # A bare ref takes the task's own project; a Qualified id passes through.
    assert entity["follows"] == ["northwind/NORT-7.1", "contoso/CONT-1"]
    assert entity["parent"] == "NORT-7"
    assert entity["priority"] == "high"
    assert entity["model"] == "claude-opus-5"
    assert entity["content"] == "Do the export."
    assert entity["log"] == [
        {"ts": "2026-09-01T10:00:00", "text": "started"},
        {"ts": "2026-09-01T11:00:00", "text": "blocked on CI"},
    ]
    assert entity["created"] == "2026-09-01T00:00:00"
    assert entity["updated"] == "2026-09-02T00:00:00"


def test_a_wrapped_log_line_continues_its_entry():
    from mael_orchestrator.world_build import parse_log

    assert parse_log(
        "- 2026-09-01T10:00:00 started the\n  long job\n- 2026-09-01T11:00:00 done"
    ) == [
        {"ts": "2026-09-01T10:00:00", "text": "started the long job"},
        {"ts": "2026-09-01T11:00:00", "text": "done"},
    ]
    assert parse_log("no timestamp here") == [{"ts": "", "text": "no timestamp here"}]


def test_task_entity_defaults_a_missing_branch_to_the_default_branch():
    task = model.Task(id="NORT-9", title="x", project="northwind")
    assert task_entity(task, actionable=True)["branch"] == model.default_branch(
        "NORT-9", ""
    )


def test_task_entity_names_the_schedule_zone_for_a_scheduled_task_only():
    zone = "Pacific/Auckland"
    plain = model.Task(id="NORT-9", title="x", project="northwind")
    scheduled = model.Task(
        id="maint", title="x", project="northwind", schedule="0 8 * * 1,5"
    )
    assert task_entity(plain, actionable=True, schedule_zone=zone)["scheduleZone"] == ""
    assert (
        task_entity(scheduled, actionable=False, schedule_zone=zone)["scheduleZone"]
        == zone
    )


LIST_ALL_ROW = {
    "name": "alpha",
    "folder": "northwind-alpha",
    "path": "/Users/dev/Projects/northwind/northwind-alpha",
    "branch": "feat/orders",
    "is_closed": False,
    "dirty_files": 2,
    "local_commits": 1,
    "pr_number": 42,
    "pr_commits": 5,
    "pushed_commits": None,
    "app_url": "http://localhost:3070",
    "app_running": True,
    "env": {
        "state": "running",
        "services": [
            {
                "name": "web",
                "optional": False,
                "running": True,
                "url": "http://localhost:3070",
            },
            {"name": "ladle", "optional": True, "running": False, "url": ""},
        ],
    },
    "session_count": 1,
    "pr_url": "https://github.com/acme/northwind/pull/42",
    "pr_state": "ready",
    "pr_draft": False,
    "pr_merged_at": "2026-09-01T10:00:00Z",
    "pr_head_oid": "a1b2c3d",
    "pr_stale": True,
    "pr_auto_merge": True,
    "pr_auto_merge_allowed": True,
    "head_oid": "a1b2c3d",
}


def test_worktree_entity_mirrors_a_list_all_row():
    entity = worktree_entity("northwind", LIST_ALL_ROW)
    assert entity == {
        "id": "northwind-alpha",
        "project": "northwind",
        "nato": "alpha",
        "path": "/Users/dev/Projects/northwind/northwind-alpha",
        "branch": "feat/orders",
        "isClosed": False,
        "dirtyFiles": 2,
        "localCommits": 1,
        "prNumber": 42,
        "prCommits": 5,
        "pushedCommits": None,
        "prUrl": "https://github.com/acme/northwind/pull/42",
        "prState": "ready",
        "prDraft": False,
        "prMergedAt": "2026-09-01T10:00:00Z",
        "prMatch": "match",
        "prStale": True,
        "prAutoMerge": True,
        "prAutoMergeAllowed": True,
        "appUrl": "http://localhost:3070",
        "appRunning": True,
        "env": {
            "state": "running",
            "services": [
                {
                    "name": "web",
                    "optional": False,
                    "running": True,
                    "url": "http://localhost:3070",
                },
                {"name": "ladle", "optional": True, "running": False, "url": ""},
            ],
        },
        "sessionCount": 1,
        "shellUrl": "",
        "sshTarget": "",
        "liveFeedback": [],
        "gate": None,
        "mergeRequest": None,
    }


def _job(job_id, state, worktree, started, gates=(), queue_position=None):
    return {
        "id": job_id,
        "state": state,
        "queuePosition": queue_position,
        "worktree": worktree,
        "path": "/p",
        "head": "abc",
        "dirty": False,
        "started": started,
        "usage": None,
        "gates": [{"name": name, "state": st} for name, st in gates],
    }


RUNNING = _job(
    "43",
    "running",
    "northwind-alpha",
    "2026-10-23T10:00:05Z",
    gates=[("lint", "passed"), ("test", "running"), ("web", "pending")],
)
QUEUED = _job(
    "44", "queued", "northwind-alpha", "2026-10-23T10:00:00Z", queue_position=2
)


@pytest.mark.parametrize("jobs", [[RUNNING, QUEUED], [QUEUED, RUNNING]])
def test_worktree_gates_a_running_job_beats_a_queued_one(jobs):
    assert worktree_gates(jobs) == {
        "northwind-alpha": {
            "jobId": "43",
            "state": "running",
            "gate": "test",
            "queuePosition": None,
        }
    }


def test_worktree_gates_a_queued_job_carries_its_place():
    assert worktree_gates([QUEUED]) == {
        "northwind-alpha": {
            "jobId": "44",
            "state": "queued",
            "gate": None,
            "queuePosition": 2,
        }
    }


def test_worktree_gates_the_oldest_running_job_wins():
    newer = _job("45", "running", "northwind-alpha", "2026-10-23T11:00:00Z")
    gates = worktree_gates([newer, RUNNING])
    assert gates["northwind-alpha"]["jobId"] == "43"


def test_worktree_gates_an_orphaned_job_beats_a_queued_one():
    """An orphaned job's commands still run, so it is out of the queue."""
    orphaned = {**RUNNING, "state": "orphaned", "started": "2026-10-23T11:00:00Z"}
    assert worktree_gates([QUEUED, orphaned])["northwind-alpha"]["state"] == "orphaned"


def test_worktree_gates_skips_a_job_with_no_worktree():
    stray = _job("46", "running", None, "2026-10-23T10:00:00Z")
    assert worktree_gates([stray]) == {}


def test_worktree_entity_blanks_the_nulls_of_a_closed_row():
    row = {
        **LIST_ALL_ROW,
        "branch": None,
        "is_closed": True,
        "env": None,
    }
    entity = worktree_entity("northwind", row)
    assert entity["branch"] == ""
    assert entity["isClosed"] is True
    assert entity["env"] == {"state": "stopped", "services": []}


def test_worktree_entity_carries_the_pr_url():
    """The card links the PR from this, so no reader joins two fields."""
    entity = worktree_entity(
        "northwind",
        {
            "name": "alpha",
            "path": "/p/northwind-alpha",
            "pr_number": 118,
            "pr_url": "https://github.com/acme/northwind/pull/118",
        },
    )
    assert entity["prUrl"] == "https://github.com/acme/northwind/pull/118"


def test_worktree_entity_carries_the_prs_state():
    """The state is decided in Python, so the card reads it rather than
    re-deriving it from raw GitHub fields."""
    entity = worktree_entity(
        "northwind",
        {
            "name": "alpha",
            "path": "/p",
            "pr_number": 118,
            "pr_state": "ci-running",
            "pr_draft": True,
        },
    )
    assert (entity["prState"], entity["prDraft"]) == ("ci-running", True)


def test_worktree_entity_without_a_pr_carries_no_state():
    """A row with no PR carries no state, so the card draws no chip at all."""
    entity = worktree_entity("northwind", {"name": "alpha", "path": "/p"})
    assert (entity["prState"], entity["prDraft"], entity["prMergedAt"]) == (
        "",
        False,
        "",
    )


@pytest.mark.parametrize(
    "pr_number,pr_state,pr_head_oid,head_oid,expected",
    [
        (42, "ready", "a1b2c3d", "a1b2c3d", "match"),
        (42, "ready", "a1b2c3d", "e4f5a6b", "differ"),
        (None, None, None, "a1b2c3d", ""),
        (42, "ready", "", "a1b2c3d", ""),
        (42, "ready", "a1b2c3d", None, ""),
        # The branch needs a new PR; the merged one is no merge target.
        (42, "merged", "a1b2c3d", "e4f5a6b", ""),
    ],
)
def test_worktree_entity_compares_the_local_head_with_the_pr_head(
    pr_number, pr_state, pr_head_oid, head_oid, expected
):
    """The shas stay off the wire; only the verdict travels."""
    row = {
        **LIST_ALL_ROW,
        "pr_number": pr_number,
        "pr_state": pr_state,
        "pr_head_oid": pr_head_oid,
        "head_oid": head_oid,
    }
    assert worktree_entity("northwind", row)["prMatch"] == expected


def test_worktree_entity_without_a_pr_url_carries_an_empty_string():
    entity = worktree_entity("northwind", {"name": "alpha", "path": "/p"})
    assert entity["prUrl"] == ""


def test_project_entity_carries_linear_its_warnings_skills_repo_and_links():
    skill = {"label": "Provision", "command": "provision-project", "mode": "normal"}
    link = {"label": "Live", "url": "https://northwind.example"}
    entity = project_entity(
        {
            "name": "northwind",
            "path": "/p",
            "repo_url": "https://github.com/acme/northwind",
            "has_linear": True,
            "warnings": ["main is 3 commits behind origin/main"],
            "task_skills": [skill],
            "links": [link],
        }
    )
    assert entity == {
        "id": "northwind",
        "name": "northwind",
        "hasLinear": True,
        "warnings": ["main is 3 commits behind origin/main"],
        "taskSkills": [skill],
        "repoUrl": "https://github.com/acme/northwind",
        "links": [link],
    }


def test_project_entity_without_a_config_read_says_so():
    # The UI offers the Linear kind on this flag alone, so a project that never
    # read a config must read as False and no skills, rather than absent.
    entity = project_entity({"name": "northwind", "path": "/p"})
    assert (
        entity["hasLinear"],
        entity["taskSkills"],
        entity["repoUrl"],
        entity["links"],
    ) == (False, [], None, [])


def replay(name: str) -> AgentState:
    state = AgentState(
        agent_id="a1", cwd="/Users/dev/Projects/northwind/northwind-alpha"
    )
    for line in (FIXTURES / name).read_text().splitlines():
        if line.strip():
            state = apply_event(state, json.loads(line))
    return state


def test_agent_entity_from_a_live_row():
    row = build_agent_row(replay("normal-turn.jsonl"))
    entity = agent_entity(
        row,
        task_id="NORT-7",
        project="northwind",
        worktree_id="northwind-alpha",
    )
    assert entity["id"] == "a1"
    assert entity["state"] == "idle"
    assert entity["session"] == "029ed263-b318-4d4e-a661-32f9c9f23f19"
    assert entity["cwd"] == "/Users/dev/Projects/northwind/northwind-alpha"
    assert entity["lastMessage"] == "Hello there, friend"
    assert entity["costUsd"] == pytest.approx(0.1496)
    assert entity["totalTokens"] == 24561
    assert entity["exitCode"] is None
    assert entity["pendingRequestIds"] == []
    assert entity["taskId"] == "NORT-7"
    assert entity["pid"] is None


def test_agent_entity_of_a_row_without_tokens_reports_none_spent():
    """An older agent host sends no ``tokens``; the field must still be a number."""
    row = build_agent_row(replay("normal-turn.jsonl"))
    row.pop("tokens")
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["totalTokens"] == 0


def test_agent_entity_carries_the_childs_pid_when_the_row_has_one():
    """So the UI can name the process an agent is, and a mismatch is visible."""
    row = {**build_agent_row(replay("normal-turn.jsonl")), "pid": 4242}
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["pid"] == 4242
    assert (
        agent_entity({**row, "pid": "x"}, task_id="", project="", worktree_id="")["pid"]
        is None
    )


def test_agent_entity_carries_the_rows_background_shells():
    shell = {"id": "b1", "description": "Run the tests"}
    row = {**build_agent_row(replay("normal-turn.jsonl")), "background": [shell]}
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["backgroundShells"] == [shell]
    # A row with no list — `server._started_row`, or an older host — still
    # gives one.
    row.pop("background")
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["backgroundShells"] == []


def test_agent_entity_carries_the_rows_start_time():
    started = "2026-09-21T10:00:00+00:00"
    row = {**build_agent_row(replay("normal-turn.jsonl")), "started_at": started}
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["startedAt"] == started
    row.pop("started_at")
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["startedAt"] == ""


def test_agent_entity_parses_the_exit_code_out_of_the_row_state():
    row = build_agent_row(mark_exited(replay("normal-turn.jsonl"), 3))
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["state"] == "exited"
    assert entity["exitCode"] == 3


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("idle", ("idle", None)),
        ("exited(0)", ("exited", 0)),
        ("exited", ("exited", None)),
    ],
)
def test_parse_agent_state(raw, expected):
    assert parse_agent_state(raw) == expected


def test_link_agent_finds_the_worktree_by_cwd_and_the_task_by_session():
    """Any of the task's sessions links it: here, its later Codex thread."""
    worktrees = {"northwind-alpha": worktree_entity("northwind", LIST_ALL_ROW)}
    task = task_entity(
        model.Task(
            id="NORT-7",
            title="x",
            project="northwind",
            command="plan-task",
            sessions=[
                model.TaskSession(id="session-1", harness="claude"),
                model.TaskSession(id="thread-1", harness="codex"),
            ],
        ),
        actionable=True,
    )
    link = link_agent(
        {"cwd": LIST_ALL_ROW["path"], "session": "thread-1"},
        worktrees=worktrees,
        tasks={"northwind/NORT-7": task},
    )
    assert link.task_id == "northwind/NORT-7"
    assert link.project == "northwind"
    assert link.worktree_id == "northwind-alpha"


def test_an_agent_after_a_clear_links_its_task_by_the_session_it_left():
    """A `/clear` moves the agent to a session no task stores yet.

    The link must not blank in that gap: the session the agent left names
    the task, and the link says the append is due.
    """
    task = task_entity(
        model.Task(
            id="NORT-7",
            title="x",
            project="northwind",
            command="plan-task",
            sessions=[model.TaskSession(id="session-1", harness="claude")],
        ),
        actionable=True,
    )
    tasks = {"northwind/NORT-7": task}
    row = {"cwd": "/elsewhere", "session": "session-2"}

    assert link_agent(row, worktrees={}, tasks=tasks).task_id == ""
    link = link_agent(
        {**row, "earlier_sessions": ["session-1"]}, worktrees={}, tasks=tasks
    )
    assert (link.task_id, link.session_due) == ("northwind/NORT-7", True)

    # Once the task stores the session, the link is direct and nothing is due.
    appended = link_agent(
        {"cwd": "/elsewhere", "session": "session-1", "earlier_sessions": ["s0"]},
        worktrees={},
        tasks=tasks,
    )
    assert (appended.task_id, appended.session_due) == ("northwind/NORT-7", False)


def test_a_delegated_agent_links_the_task_its_record_names():
    """Its task is on its parent, so no task here holds its session."""
    link = link_agent(
        {
            "id": "cobalt:r1",
            "cwd": "/elsewhere",
            "session": "session-NORT-7",
            "task_id": "northwind/NORT-7",
            "parentUrl": "https://monolith:2772",
        },
        worktrees={},
        tasks={},
    )
    assert (link.task_id, link.project, link.worktree_id) == (
        "northwind/NORT-7",
        "northwind",
        "",
    )


def test_link_agent_with_no_match_is_unlinked():
    link = link_agent(
        {"cwd": "/private/tmp", "session": "nope"}, worktrees={}, tasks={}
    )
    assert (link.task_id, link.project, link.worktree_id) == ("", "", "")


def test_diff_kind_upserts_new_and_changed_and_removes_gone():
    old = {"a": {"id": "a", "v": 1}, "b": {"id": "b", "v": 1}, "c": {"id": "c", "v": 1}}
    new = {"a": {"id": "a", "v": 1}, "b": {"id": "b", "v": 2}, "d": {"id": "d", "v": 1}}
    events = diff_kind("task", old, new)
    assert events == [
        {"type": "upsert", "kind": "task", "entity": {"id": "b", "v": 2}},
        {"type": "upsert", "kind": "task", "entity": {"id": "d", "v": 1}},
        {"type": "remove", "kind": "task", "id": "c"},
    ]


def test_task_key_round_trips_a_project_and_a_notebook_id():
    key = task_key("northwind", "NORT-7.2")
    assert key == "northwind/NORT-7.2"
    assert split_task_key(key) == ("northwind", "NORT-7.2")


def test_split_task_key_rejects_a_bare_id():
    with pytest.raises(ValueError):
        split_task_key("NORT-7.2")


def test_agent_entity_of_a_top_level_row_has_no_parent():
    row = build_agent_row(replay("normal-turn.jsonl"))
    entity = agent_entity(row, task_id="", project="", worktree_id="")
    assert entity["parent"] == ""
    assert entity["description"] == ""


def test_agent_entity_of_a_subagent_row_names_its_parent_and_description():
    from mael_daemon.agent_model import build_subagent_rows

    [row] = build_subagent_rows(replay("subagent-turn.jsonl"))
    entity = agent_entity(row, task_id="NORT-7", project="northwind", worktree_id="w")
    keys = ("id", "parent", "description", "state", "exitCode", "taskId")
    assert {k: entity[k] for k in keys} == {
        "id": "a1.1",
        "parent": "a1",
        "description": "List and summarise docs/dev",
        "state": "exited",
        "exitCode": 0,
        "taskId": "NORT-7",
    }


# --- what a row says its subagents spent -------------------------------------


@pytest.mark.parametrize(
    "row, expected",
    [
        ({"subagent_tokens": {"total": 15_000}}, 15_000),
        # A host that predates the field. The whole point of the branch is that
        # this reads 0 rather than raising — but a reader must know it is 0
        # because nothing was reported, not because nothing was spent.
        ({}, 0),
        # Shapes a host could send that are not a figure.
        ({"subagent_tokens": None}, 0),
        ({"subagent_tokens": 15_000}, 0),
        ({"subagent_tokens": {}}, 0),
        ({"subagent_tokens": {"total": "15000"}}, 0),
        ({"subagent_tokens": {"total": True}}, 0),
    ],
)
def test_row_totals_reads_what_a_row_says_its_subagents_spent(row, expected):
    """A malformed figure reads 0, never raises: no host row is worth a crash.

    Reading 0 here would make the milestone ledger record 0 for every stage —
    the exact under-count the branch exists to fix — so the shapes that reach
    this path are worth pinning.
    """
    assert row_totals(row)["subagentTokens"] == expected


MR = MergeRequest(
    "mr1", "northwind/NORT-7", "northwind", "NORT-7", "feat/orders", "a" * 40,
    "c" * 40, "open", "b2", "t0", "t1",
)  # fmt: skip
IN_BUILD1 = {**RUNNING, "id": "45", "worktree": None, "path": "/p/northwind/_build1"}


def _current(state: str, detail: str = "") -> Current:
    build = Build("b2", "mr1", "northwind", "a" * 40, "c" * 40, state, "t0",
                  slot="_build1", detail=detail)  # fmt: skip
    status = {"running": "building"}.get(state, state)
    return Current(MR, build, status)  # type: ignore[arg-type]


def test_a_running_build_shows_the_gate_job_in_its_build_worktree():
    jobs = {"43": RUNNING, "45": IN_BUILD1}
    entity = merge_request_entity(_current("running"), jobs, "/p/northwind/_build1")
    assert entity == {
        "id": "mr1",
        "task": "northwind/NORT-7",
        "status": "building",
        "sha": "a" * 40,
        "description": "",
        "detail": "",
        "gate": {
            "jobId": "45",
            "state": "running",
            "gate": "test",
            "queuePosition": None,
        },
    }


def test_an_ended_build_shows_its_detail_and_no_gate():
    jobs = {"45": IN_BUILD1}
    entity = merge_request_entity(_current("failed", "- test: failed"), jobs, None)
    assert (entity["status"], entity["detail"], entity["gate"]) == (
        "failed",
        "- test: failed",
        None,
    )
