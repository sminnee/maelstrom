"""Command validation, ported from ``orchestrator-ui/src/protocol/validate.test.ts``.

The codes mirror the agent host's own refusals, so the server answers a bad
command the same way the fake backend does, before the host is touched.
"""

import pytest
from agent_fixtures import make_agent, make_change_comment, make_document

from mael_domain.protocol import HOST_ID, empty_world
from mael_orchestrator.validate import validate_command


def make_task(**over) -> dict:
    from mael_domain import task as model
    from mael_orchestrator.world_build import task_entity

    # The status goes in through the notebook task, so ``done`` derives from it.
    status = over.pop("status", model.DEFAULT_STATUS)
    task = task_entity(
        model.Task(
            id="NORT-7", title="Add order export", project="northwind", status=status
        ),
        actionable=True,
    )
    task.update(over)
    return task


def world_with(agents=(), tasks=(), documents=(), projects=(), desk=(), worktrees=()):
    world = empty_world()
    for w in worktrees:
        world["worktrees"][w["id"]] = w
    for entry in desk:
        world["desk"][entry] = {"id": entry, "addedAt": "2026-09-04T09:00:00Z"}
    for a in agents:
        world["agents"][a["id"]] = a
    for t in tasks:
        world["tasks"][t["id"]] = t
    for d in documents:
        world["documents"][d["id"]] = d
    for p in projects:
        world["projects"][p["id"]] = p
    return world


WAITING_FOR_PLAN = make_agent(
    id="agent-1", state="awaiting-plan-review", pendingRequestIds=["req-1"]
)


def code(error):
    return error["code"] if error else None


def test_unknown_id_for_an_agent_not_in_the_world():
    world = world_with(agents=[WAITING_FOR_PLAN])
    cmd = {"type": "agent.approve", "agentId": "ghost", "requestId": "req-1"}
    assert code(validate_command(world, cmd)) == "unknown_id"


def test_agent_exited_when_the_agent_has_gone():
    world = world_with(agents=[make_agent(state="exited", exitCode=0)])
    cmd = {"type": "agent.say", "agentId": "agent-1", "text": "hi"}
    assert code(validate_command(world, cmd)) == "agent_exited"


def test_a_set_mode_of_a_running_agent_is_allowed():
    cmd = {"type": "agent.setMode", "agentId": "agent-1", "mode": "auto"}
    assert validate_command(world_with(agents=[make_agent(state="idle")]), cmd) is None


def test_a_set_mode_to_an_unknown_mode_is_refused():
    cmd = {"type": "agent.setMode", "agentId": "agent-1", "mode": "nonsense"}
    assert code(validate_command(world_with(agents=[make_agent()]), cmd)) == "invalid"


def test_a_set_mode_of_an_exited_agent_is_refused():
    world = world_with(agents=[make_agent(state="exited", exitCode=0)])
    cmd = {"type": "agent.setMode", "agentId": "agent-1", "mode": "auto"}
    assert code(validate_command(world, cmd)) == "agent_exited"


def test_an_interrupt_of_a_running_agent_is_allowed():
    cmd = {"type": "agent.interrupt", "agentId": "agent-1"}
    world = world_with(agents=[make_agent(state="processing")])
    assert validate_command(world, cmd) is None


def test_an_interrupt_of_an_idle_agent_is_allowed():
    """The host owns this refusal, not the world — see ``validate.py``."""
    cmd = {"type": "agent.interrupt", "agentId": "agent-1"}
    world = world_with(agents=[make_agent(state="idle")])
    assert validate_command(world, cmd) is None


def test_an_interrupt_of_an_exited_agent_is_refused():
    world = world_with(agents=[make_agent(state="exited", exitCode=0)])
    cmd = {"type": "agent.interrupt", "agentId": "agent-1"}
    assert code(validate_command(world, cmd)) == "agent_exited"


def test_an_interrupt_of_an_unknown_agent_is_unknown_id():
    cmd = {"type": "agent.interrupt", "agentId": "ghost"}
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_a_resume_of_an_exited_agent_is_allowed():
    agent = make_agent(state="exited", exitCode=1)
    cmd = {"type": "agent.resume", "agentId": "agent-1"}
    assert validate_command(world_with(agents=[agent]), cmd) is None


def test_a_resume_of_a_running_agent_is_refused():
    # Two children on one session id would fight over one transcript.
    agent = make_agent(state="idle")
    cmd = {"type": "agent.resume", "agentId": "agent-1"}
    assert code(validate_command(world_with(agents=[agent]), cmd)) == "invalid"


def test_a_resume_that_compacts_may_take_text():
    # The text is the first turn after the compaction.
    agent = make_agent(state="exited", exitCode=1)
    cmd = {"type": "agent.resume", "agentId": "agent-1", "compact": True, "text": "Go"}
    assert validate_command(world_with(agents=[agent]), cmd) is None


@pytest.mark.parametrize(
    ("kind", "state"), [("agent.resume", "exited"), ("agent.say", "idle")]
)
def test_a_compact_flag_is_a_bool(kind, state):
    # "false" is truthy: read loosely, it would compact.
    agent = make_agent(state=state, exitCode=1)
    cmd = {"type": kind, "agentId": "agent-1", "text": "Go", "compact": "false"}
    assert code(validate_command(world_with(agents=[agent]), cmd)) == "invalid"


def test_a_resume_of_an_unknown_agent_is_unknown_id():
    cmd = {"type": "agent.resume", "agentId": "ghost"}
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_not_waiting_when_there_is_no_pending_request():
    world = world_with(agents=[make_agent(state="processing")])
    cmd = {"type": "agent.approve", "agentId": "agent-1", "requestId": "req-1"}
    assert code(validate_command(world, cmd)) == "not_waiting"


def test_stale_request_when_the_request_is_not_the_pending_one():
    world = world_with(agents=[WAITING_FOR_PLAN])
    cmd = {"type": "agent.approve", "agentId": "agent-1", "requestId": "old"}
    assert code(validate_command(world, cmd)) == "stale_request"


def test_wrong_wait_kind_when_answering_a_permission_request():
    world = world_with(
        agents=[make_agent(state="awaiting-permission", pendingRequestIds=["req-2"])]
    )
    cmd = {
        "type": "agent.answer",
        "agentId": "agent-1",
        "requestId": "req-2",
        "answers": {"Which?": "A"},
    }
    assert (
        code(validate_command(world, cmd, wait_kind="permission_request"))
        == "wrong_wait_kind"
    )


def test_a_question_refuses_an_approve_and_takes_a_deny():
    # The daemon does not guard this one: approving a question sends an allow
    # with no ``answers`` key, which the agent reads as no answer at all. This
    # check is the only thing standing between a user and a silently lost
    # answer, so it stays.
    world = world_with(
        agents=[make_agent(state="awaiting-question", pendingRequestIds=["req-2"])]
    )
    cmd = {"type": "agent.approve", "agentId": "agent-1", "requestId": "req-2"}
    assert code(validate_command(world, cmd, wait_kind="question")) == "wrong_wait_kind"
    # A deny is the other reply a question takes: the user declines it.
    deny = {**cmd, "type": "agent.deny", "reason": "The user declined to answer."}
    assert validate_command(world, deny, wait_kind="question") is None


def test_a_reply_suiting_its_own_request_is_allowed_whatever_the_state_says():
    # An agent holds several waits at once, and one state cannot describe them
    # all — see CONTEXT.md, "Wait kind". The state here names neither request.
    world = world_with(
        agents=[
            make_agent(
                state="awaiting-question", pendingRequestIds=["question", "permission"]
            )
        ]
    )
    cmd = {"type": "agent.approve", "agentId": "agent-1", "requestId": "permission"}
    assert validate_command(world, cmd, wait_kind="permission_request") is None


def test_an_unknown_wait_kind_is_left_to_the_host():
    # The caller could not name the request's kind, so there is nothing to check
    # it against. Refusing would strand a wait nobody can answer.
    world = world_with(
        agents=[make_agent(state="awaiting-question", pendingRequestIds=["req-2"])]
    )
    cmd = {"type": "agent.approve", "agentId": "agent-1", "requestId": "req-2"}
    assert validate_command(world, cmd) is None


def test_stale_version_when_approving_an_older_document_version():
    world = world_with(documents=[make_document(version=3)])
    cmd = {"type": "document.approve", "documentId": "doc-1", "version": 2}
    assert code(validate_command(world, cmd)) == "stale_version"


@pytest.mark.parametrize(
    "cmd",
    [
        {"type": "agent.say", "agentId": "agent-1", "text": "   "},
        {
            "type": "agent.deny",
            "agentId": "agent-1",
            "requestId": "req-1",
            "reason": " ",
        },
        {
            "type": "agent.answer",
            "agentId": "agent-1",
            "requestId": "req-1",
            "answers": {},
        },
    ],
)
def test_invalid_for_an_empty_message_reason_or_answer_set(cmd):
    agent = make_agent(
        state="awaiting-question"
        if cmd["type"] == "agent.answer"
        else "awaiting-permission",
        pendingRequestIds=["req-1"],
    )
    assert code(validate_command(world_with(agents=[agent]), cmd)) == "invalid"


def test_invalid_for_launching_a_task_that_is_not_actionable():
    world = world_with(tasks=[make_task(actionable=False)])
    cmd = {"type": "agent.launch", "taskId": "northwind/NORT-7"}
    assert code(validate_command(world, cmd)) == "invalid"


@pytest.mark.parametrize(
    ("status", "follow_status", "new_session", "accepted"),
    [
        ("merged", "published", True, True),
        ("published", None, True, True),
        ("merged", "in-progress", True, False),
        ("merged", "built", True, True),
        ("merged", "missing", True, False),
        ("built", None, True, False),
        ("cancelled", None, True, False),
        ("merged", None, False, False),
        ("merged", None, "yes", False),
    ],
)
def test_a_new_session_may_reopen_a_done_task_whose_followed_builds_ended(
    status, follow_status, new_session, accepted
):
    follows = [] if follow_status is None else ["northwind/NORT-6"]
    task = make_task(
        id="northwind/NORT-7", status=status, follows=follows, actionable=False
    )
    tasks = [task]
    if follow_status not in (None, "missing"):
        tasks.append(make_task(id="northwind/NORT-6", status=follow_status))
    cmd = {
        "type": "agent.launch",
        "taskId": "northwind/NORT-7",
        "newSession": new_session,
    }
    reply = validate_command(world_with(tasks=tasks), cmd)
    assert (reply is None) is accepted, reply


def test_unknown_id_for_launching_a_task_not_in_the_world():
    cmd = {"type": "agent.launch", "taskId": "northwind/NORT-7"}
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_invalid_for_approving_a_document_not_awaiting_review():
    world = world_with(documents=[make_document(status="approved")])
    cmd = {"type": "document.approve", "documentId": "doc-1", "version": 1}
    assert code(validate_command(world, cmd)) == "invalid"


def test_unknown_id_for_dismissing_the_review_of_a_document_not_in_the_world():
    cmd = {"type": "document.dismissReview", "documentId": "doc-1"}
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"
    world = world_with(documents=[make_document(status="approved")])
    assert validate_command(world, cmd) is None


@pytest.mark.parametrize("verdict", ["document.approve", "document.requestChanges"])
def test_invalid_for_a_verdict_on_a_stored_plan(verdict):
    """A stored plan has no wait to answer: only the agent's own review settles it."""
    plan = make_document(source={"type": "stored", "name": "plan"})
    cmd = {"type": verdict, "documentId": "doc-1", "version": 1, "reason": "No."}
    assert code(validate_command(world_with(documents=[plan]), cmd)) == "invalid"


def test_invalid_for_an_unknown_command_type():
    assert code(validate_command(empty_world(), {"type": "nope"})) == "invalid"


def test_accepts_a_well_formed_approve_of_the_pending_request():
    world = world_with(agents=[WAITING_FOR_PLAN])
    cmd = {"type": "agent.approve", "agentId": "agent-1", "requestId": "req-1"}
    assert validate_command(world, cmd) is None


def test_accepts_a_launch_of_an_actionable_task():
    world = world_with(tasks=[make_task()])
    assert (
        validate_command(world, {"type": "agent.launch", "taskId": "northwind/NORT-7"})
        is None
    )


LAUNCHES = {
    "agent.launch": {"type": "agent.launch", "taskId": "northwind/NORT-7"},
    "task.create": {
        "type": "task.create",
        "project": "northwind",
        "title": "Export the orders",
        # Through the comms check, which must not end the checks early.
        "comms": ["comm-1"],
        "launch": True,
    },
    "linear.plan": {
        "type": "linear.plan",
        "project": "northwind",
        "issueId": "ME-1",
        "launch": True,
    },
}


@pytest.mark.parametrize("kind", list(LAUNCHES))
@pytest.mark.parametrize(
    ("host", "message"),
    [("zinc", "No remote host zinc"), ("cobalt", "cobalt is offline")],
)
def test_invalid_for_launching_on_a_host_that_is_unknown_or_offline(
    kind, host, message
):
    world = world_with(
        tasks=[make_task()],
        projects=[{"id": "northwind", "name": "northwind", "hasLinear": True}],
    )
    world["comms"]["comm-1"] = {"id": "comm-1"}
    world["host"][HOST_ID] = {
        "id": HOST_ID,
        "remoteHosts": [{"name": "cobalt", "online": False, "since": ""}],
    }
    error = validate_command(world, {**LAUNCHES[kind], "host": host})
    assert (code(error), error["message"]) == ("invalid", message)


@pytest.mark.parametrize(
    ("cmd", "refused"),
    [
        ({"type": "agent.launch", "taskId": "northwind/NORT-7"}, True),
        ({"sensitive": True}, True),
        ({"parent": "NORT-7"}, True),
        ({"source": "northwind/NORT-7"}, True),
        ({"from": "northwind/NORT-7"}, True),
        ({"parent": "NORT-7", "sensitive": False}, False),
        ({}, False),
    ],
    ids=[
        "launch",
        "create",
        "parent",
        "session",
        "copy",
        "inherited-but-no",
        "not-sensitive",
    ],
)
def test_invalid_for_launching_a_sensitive_task_on_a_host(cmd, refused):
    world = world_with(
        tasks=[make_task(sensitive=True)],
        projects=[{"id": "northwind", "name": "northwind", "hasLinear": True}],
    )
    world["comms"]["comm-1"] = {"id": "comm-1"}
    world["host"][HOST_ID] = {
        "id": HOST_ID,
        "remoteHosts": [{"name": "cobalt", "online": True, "since": ""}],
    }
    error = validate_command(
        world, {**LAUNCHES["task.create"], **cmd, "host": "cobalt"}
    )
    assert (code(error) == "invalid") is refused
    assert not refused or "sensitive" in error["message"]


@pytest.mark.parametrize("kind", ["task.create", "linear.plan"])
def test_invalid_for_a_host_on_a_create_or_plan_that_does_not_launch(kind):
    world = world_with(
        tasks=[make_task()],
        projects=[{"id": "northwind", "name": "northwind", "hasLinear": True}],
    )
    world["comms"]["comm-1"] = {"id": "comm-1"}
    cmd = {**LAUNCHES[kind], "launch": False, "host": "cobalt"}
    error = validate_command(world, cmd)
    assert (code(error), error["message"]) == ("invalid", "host needs launch")


def test_unknown_id_for_adding_a_task_not_in_the_world_to_the_desk():
    cmd = {"type": "desk.add", "id": "task:northwind/NORT-7"}
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_unknown_id_for_adding_an_agent_not_in_the_world_to_the_desk():
    cmd = {"type": "desk.add", "id": "agent:ghost"}
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_unknown_id_for_adding_an_id_that_carries_no_kind():
    world = world_with(tasks=[make_task()])
    cmd = {"type": "desk.add", "id": "northwind/NORT-7"}
    assert code(validate_command(world, cmd)) == "unknown_id"


def test_unknown_id_for_removing_a_task_that_is_not_on_the_desk():
    world = world_with(tasks=[make_task()])
    cmd = {"type": "desk.remove", "id": "task:northwind/NORT-7"}
    assert code(validate_command(world, cmd)) == "unknown_id"


def test_accepts_adding_a_task_that_is_on_the_desk_already():
    world = world_with(tasks=[make_task()], desk=["task:northwind/NORT-7"])
    cmd = {"type": "desk.add", "id": "task:northwind/NORT-7"}
    assert validate_command(world, cmd) is None


def test_accepts_adding_a_free_agent_to_the_desk():
    world = world_with(agents=[make_agent(id="agent-1")])
    cmd = {"type": "desk.add", "id": "agent:agent-1"}
    assert validate_command(world, cmd) is None


def test_accepts_removing_a_task_that_is_on_the_desk():
    world = world_with(tasks=[make_task()], desk=["task:northwind/NORT-7"])
    cmd = {"type": "desk.remove", "id": "task:northwind/NORT-7"}
    assert validate_command(world, cmd) is None


def test_task_I2_status_done_is_accepted_as_a_verb():
    """``done`` is a verb the source resolves, not a stored status."""
    world = world_with(tasks=[make_task()])
    cmd = {"type": "task.setStatus", "taskId": "northwind/NORT-7", "status": "done"}
    assert validate_command(world, cmd) is None


@pytest.mark.parametrize(
    "cmd",
    [
        pytest.param(
            {"type": "task.setStatus", "taskId": "northwind/NORT-7", "status": "done"},
            id="set-status",
        ),
        pytest.param(
            {
                "type": "task.update",
                "taskId": "northwind/NORT-7",
                "fields": {"title": "x"},
            },
            id="update",
        ),
        pytest.param(
            {"type": "task.create", "title": "One", "project": "nowhere"}, id="create"
        ),
        pytest.param(
            {
                "type": "task.promote",
                "project": "nowhere",
                "drafts": [{"name": "1.md", "text": "x"}],
            },
            id="promote",
        ),
        pytest.param(
            {"type": "task.loadMany", "project": "nowhere", "text": "### One"},
            id="load-many",
        ),
    ],
)
def test_task_I4_an_unknown_task_or_project_is_refused(cmd):
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_task_I2_status_an_unknown_status_is_refused():
    world = world_with(tasks=[make_task()])
    cmd = {"type": "task.setStatus", "taskId": "northwind/NORT-7", "status": "finished"}
    assert code(validate_command(world, cmd)) == "invalid"


@pytest.mark.parametrize(
    "cmd",
    [
        {"type": "task.setStatus", "status": "done"},
        {"type": "task.update", "fields": {"title": "x"}},
    ],
)
def test_invalid_for_a_task_write_whose_session_is_no_session_id(cmd):
    world = world_with(tasks=[make_task()])
    cmd = {**cmd, "taskId": "northwind/NORT-7", "session": "me"}
    assert code(validate_command(world, cmd)) == "invalid"


def test_update_task_R1_one_field_is_a_change():
    world = world_with(tasks=[make_task()])
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"branch": "x"},
    }
    assert validate_command(world, cmd) is None


@pytest.mark.parametrize(
    "fields",
    [
        {"executeModel": "claude:opus"},
        {"postMerge": "Check the deploy."},
        {"preAction": "linear.in-progress"},
        {"postAction": "linear.done"},
    ],
)
def test_update_task_R1_a_renamed_field_alone_is_a_change(fields):
    # The membership check must go by the wire name, not the model's.
    world = world_with(tasks=[make_task()])
    cmd = {"type": "task.update", "taskId": "northwind/NORT-7", "fields": fields}
    assert validate_command(world, cmd) is None


def test_update_task_R1_no_field_is_refused():
    world = world_with(tasks=[make_task()])
    cmd = {"type": "task.update", "taskId": "northwind/NORT-7", "fields": {}}
    assert code(validate_command(world, cmd)) == "invalid"


@pytest.mark.parametrize(
    ("fields", "refusal"),
    [
        pytest.param({"title": "  "}, "invalid", id="title"),
        pytest.param({"priority": "urgent"}, "invalid", id="priority"),
        pytest.param({"mode": "turbo"}, "invalid", id="mode"),
        pytest.param({"follows": ["northwind/NOPE"]}, "unknown_id", id="follows"),
        pytest.param({"trigger": "nightly"}, "invalid", id="trigger"),
    ],
)
def test_task_I2_an_update_refuses_an_illegal_value(fields, refusal):
    world = world_with(tasks=[make_task()])
    cmd = {"type": "task.update", "taskId": "northwind/NORT-7", "fields": fields}
    assert code(validate_command(world, cmd)) == refusal


def test_rename_task_R7_an_in_progress_task_is_refused():
    world = world_with(tasks=[make_task(status="in-progress")])
    cmd = {"type": "task.rename", "taskId": "northwind/NORT-7", "id": "x"}
    error = validate_command(world, cmd)
    assert code(error) == "invalid"
    assert "move it back to todo first" in error["message"]


def test_task_I2_follows_an_update_accepts_a_known_task():
    world = world_with(tasks=[make_task(), make_task(id="northwind/NORT-8")])
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-8",
        "fields": {"follows": ["northwind/NORT-7"]},
    }
    assert validate_command(world, cmd) is None


def test_task_I2_follows_an_update_accepts_an_empty_list():
    world = world_with(tasks=[make_task()])
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"follows": []},
    }
    assert validate_command(world, cmd) is None


def test_invalid_for_a_follows_that_is_not_a_list():
    world = world_with(tasks=[make_task()])
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"follows": "northwind/NORT-8"},
    }
    assert code(validate_command(world, cmd)) == "invalid"


CONTOSO = {"id": "contoso", "name": "contoso"}


def test_task_I2_follows_an_update_accepts_a_task_of_another_project():
    world = world_with(
        projects=[CONTOSO],
        tasks=[make_task(), make_task(id="contoso/CONT-1", project="contoso")],
    )
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"follows": ["contoso/CONT-1"]},
    }
    assert validate_command(world, cmd) is None


@pytest.mark.parametrize("followed", ["contoso/CONT-9", "acme/CONT-1"])
def test_task_I2_follows_an_update_refuses_an_unknown_task_of_another_project(followed):
    world = world_with(
        projects=[CONTOSO],
        tasks=[make_task(), make_task(id="contoso/CONT-1", project="contoso")],
    )
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"follows": [followed]},
    }
    assert code(validate_command(world, cmd)) == "unknown_id"


def test_task_I3_an_update_refuses_a_cycle_across_projects():
    """CONT-1 already follows NORT-7, so NORT-7 may not follow CONT-1 back."""
    world = world_with(
        projects=[CONTOSO],
        tasks=[
            make_task(),
            make_task(
                id="contoso/CONT-1", project="contoso", follows=["northwind/NORT-7"]
            ),
        ],
    )
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"follows": ["contoso/CONT-1"]},
    }
    assert code(validate_command(world, cmd)) == "invalid"


def test_task_I3_an_update_refuses_a_task_that_follows_itself():
    world = world_with(tasks=[make_task()])
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"follows": ["northwind/NORT-7"]},
    }
    assert code(validate_command(world, cmd)) == "invalid"


def test_task_I3_an_update_refuses_a_cycle_of_two():
    """NORT-8 already follows NORT-7, so NORT-7 may not follow NORT-8 back."""
    world = world_with(
        tasks=[
            make_task(),
            make_task(id="northwind/NORT-8", follows=["northwind/NORT-7"]),
        ]
    )
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"follows": ["northwind/NORT-8"]},
    }
    assert code(validate_command(world, cmd)) == "invalid"


def test_update_task_R1_a_null_field_is_no_change():
    world = world_with(tasks=[make_task()])
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"branch": None},
    }
    assert code(validate_command(world, cmd)) == "invalid"


# --- subagents are read, never driven ---------------------------------------


SUBAGENT = make_agent(
    id="agent-1.1", parent="agent-1", description="Scan the docs", state="processing"
)


@pytest.mark.parametrize(
    "cmd",
    [
        {"type": "agent.say", "agentId": "agent-1.1", "text": "hi"},
        {"type": "agent.stop", "agentId": "agent-1.1"},
        {"type": "agent.interrupt", "agentId": "agent-1.1"},
        {"type": "agent.setMode", "agentId": "agent-1.1", "mode": "auto"},
        {"type": "agent.approve", "agentId": "agent-1.1", "requestId": "req-1"},
        {
            "type": "agent.deny",
            "agentId": "agent-1.1",
            "requestId": "req-1",
            "reason": "no",
        },
        {
            "type": "agent.answer",
            "agentId": "agent-1.1",
            "requestId": "req-1",
            "answers": {"q": "a"},
        },
        {"type": "agent.resume", "agentId": "agent-1.1"},
    ],
)
def test_every_agent_command_on_a_subagent_is_invalid(cmd):
    world = world_with(agents=[make_agent(), SUBAGENT])
    error = validate_command(world, cmd)
    assert code(error) == "invalid"
    assert error["message"] == "agent-1.1 is a subagent of agent-1; drive agent-1"


def test_an_exited_subagent_is_still_refused_as_a_subagent_not_as_exited():
    """The refusal a user can act on is the one naming the parent."""
    exited = {**SUBAGENT, "state": "exited", "exitCode": 0}
    world = world_with(agents=[make_agent(), exited])
    cmd = {"type": "agent.resume", "agentId": "agent-1.1"}
    assert (
        validate_command(world, cmd)["message"]
        == "agent-1.1 is a subagent of agent-1; drive agent-1"
    )


# --- task.infer, task.create and agent.start ---

PROJECT = {"id": "northwind", "name": "northwind"}


def test_unknown_id_for_inference_in_a_project_the_world_does_not_hold():
    cmd = {"type": "task.infer", "project": "nowhere", "draft": "Do a thing"}
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_invalid_for_inference_with_nothing_to_read():
    world = world_with(projects=[PROJECT])
    cmd = {"type": "task.infer", "project": "northwind", "draft": "  "}
    assert code(validate_command(world, cmd)) == "invalid"


def test_inference_from_a_draft_in_a_known_project_is_allowed():
    world = world_with(projects=[PROJECT])
    cmd = {"type": "task.infer", "project": "northwind", "draft": "Do a thing"}
    assert validate_command(world, cmd) is None


def _create(**over) -> dict:
    cmd = {
        "type": "task.create",
        "project": "northwind",
        "title": "Add order export",
        "content": "Do a thing",
        "branch": "feat/order-export",
        "command": "",
        "mode": "auto",
        "priority": "medium",
        "model": "",
    }
    cmd.update(over)
    return cmd


def test_validate_command_accepts_a_full_create():
    assert validate_command(world_with(projects=[PROJECT]), _create()) is None


def test_create_task_R1_no_title_and_no_content_is_refused():
    world = world_with(projects=[PROJECT])
    assert code(validate_command(world, _create(title="  ", content=""))) == "invalid"


def test_create_task_R1_content_alone_is_enough():
    world = world_with(projects=[PROJECT])
    assert validate_command(world, _create(title="", content="Do it.")) is None


def test_invalid_for_a_create_whose_field_is_null():
    # A null is not "left out": it reaches the notebook and breaks the write.
    world = world_with(projects=[PROJECT])
    assert code(validate_command(world, _create(content=None))) == "invalid"


def test_invalid_for_a_create_whose_execute_model_is_null():
    # Same wire-vs-model spelling as the update check above.
    world = world_with(projects=[PROJECT])
    cmd = _create(executeModel=None)
    assert code(validate_command(world, cmd)) == "invalid"


def test_validate_command_accepts_a_create_with_every_wiring_field():
    world = world_with(projects=[PROJECT], tasks=[make_task()])
    cmd = _create(
        parent="NORT-1",
        follows=["northwind/NORT-7"],
        followEnds=["*", "northwind/NORT-7"],
        preAction="linear.in-progress",
        postAction="linear.done",
        status="template",
        schedule="0 9 * * 1-5",
        trigger="gh-action/nightly.yml",
    )
    assert validate_command(world, cmd) is None


def test_task_I2_follows_a_create_accepts_a_task_of_another_project():
    world = world_with(
        projects=[PROJECT, CONTOSO],
        tasks=[make_task(), make_task(id="contoso/CONT-1", project="contoso")],
    )
    assert validate_command(world, _create(follows=["contoso/CONT-1"])) is None


def test_create_task_R1_a_task_to_copy_is_enough():
    world = world_with(projects=[PROJECT], tasks=[make_task()])
    cmd = _create(title="", content="", **{"from": "northwind/NORT-7"})
    assert validate_command(world, cmd) is None


def _refusal_of_create(**over) -> str | None:
    world = world_with(projects=[PROJECT], tasks=[make_task()])
    return code(validate_command(world, _create(**over)))


def test_create_task_R2_a_status_of_done_is_refused():
    assert _refusal_of_create(status="done") == "invalid"


def test_create_template_R1_a_trigger_with_no_kind_is_refused():
    assert _refusal_of_create(trigger="nightly") == "invalid"


def test_create_template_R1_a_trigger_with_kind_and_spec_is_accepted():
    assert _refusal_of_create(trigger="gh-action/nightly.yml") is None


@pytest.mark.parametrize(
    ("over", "refusal"),
    [
        pytest.param({"priority": "urgent"}, "invalid", id="priority"),
        pytest.param({"mode": "turbo"}, "invalid", id="mode"),
        pytest.param({"follows": ["northwind/NOPE"]}, "unknown_id", id="follows"),
        pytest.param(
            {"follows": ["acme/NORT-7"]}, "unknown_id", id="follows-unknown-project"
        ),
        pytest.param({"comms": ["ghost"]}, "unknown_id", id="comm-link"),
    ],
)
def test_task_I2_a_create_refuses_an_illegal_value(over, refusal):
    assert _refusal_of_create(**over) == refusal


def test_task_I2_comm_link_a_create_accepts_a_known_comm():
    world = world_with(projects=[PROJECT])
    world["comms"]["c1"] = {"id": "c1"}
    assert validate_command(world, _create(comms=["c1"])) is None


@pytest.mark.parametrize(
    ("cmd", "refusal"),
    [
        pytest.param(
            {"type": "task.log", "taskId": "northwind/NOPE", "message": "m"},
            "unknown_id",
            id="log-unknown-task",
        ),
        pytest.param(
            {"type": "task.log", "taskId": "northwind/NORT-7", "message": " "},
            "invalid",
            id="log-blank-message",
        ),
        pytest.param(
            {"type": "task.log", "taskId": "northwind/NORT-7", "message": "m"},
            None,
            id="log",
        ),
        pytest.param(
            {"type": "task.writeMarkdown", "taskId": "northwind/NORT-7"},
            "invalid",
            id="markdown-no-text",
        ),
        pytest.param(
            {
                "type": "task.writeMarkdown",
                "taskId": "northwind/NORT-7",
                "markdown": "x",
                "updated": 5,
            },
            "invalid",
            id="markdown-updated-not-text",
        ),
        pytest.param(
            {"type": "comm.create", "title": "T", "defaultProject": 5},
            "invalid",
            id="create-default-project-not-text",
        ),
        pytest.param(
            {
                "type": "comm.update",
                "commId": "c1",
                "fields": {"content": "x", "base": 5},
            },
            "invalid",
            id="update-base-not-text",
        ),
        pytest.param(
            {"type": "comm.link", "commId": "c9", "taskIds": ["northwind/NORT-7"]},
            "unknown_id",
            id="link-unknown-comm",
        ),
        pytest.param(
            {"type": "comm.link", "commId": "c1", "taskIds": ["northwind/NOPE"]},
            "unknown_id",
            id="link-unknown-task",
        ),
        pytest.param(
            {"type": "comm.link", "commId": "c1", "taskIds": []},
            "invalid",
            id="link-no-task",
        ),
        pytest.param(
            {"type": "comm.link", "commId": "c1", "taskIds": ["northwind/NORT-7"]},
            None,
            id="link",
        ),
    ],
)
def test_the_commands_of_the_moved_cli_refuse_a_bad_value(cmd, refusal):
    world = world_with(tasks=[make_task()], projects=[PROJECT])
    world["comms"]["c1"] = {"id": "c1"}
    assert code(validate_command(world, cmd)) == refusal


def _update_comms(held: list[str], comms: list[str]) -> str | None:
    """The refusal of an update of the comms of a task that holds ``held``."""
    world = world_with(tasks=[make_task(comms=held)])
    world["comms"]["c1"] = {"id": "c1"}
    cmd = {
        "type": "task.update",
        "taskId": "northwind/NORT-7",
        "fields": {"comms": comms},
    }
    return code(validate_command(world, cmd))


def test_task_I2_comm_link_an_update_refuses_a_new_unknown_comm():
    assert _update_comms(held=[], comms=["c1", "ghost"]) == "unknown_id"


def test_task_I2_comm_link_an_update_does_not_check_a_comm_that_the_task_holds():
    assert _update_comms(held=["ghost"], comms=["ghost", "c1"]) is None


def test_delete_task_R1_a_task_with_a_running_agent_is_not_deleted():
    agent = make_agent(taskId="northwind/NORT-7", state="idle")
    world = world_with(agents=[agent], tasks=[make_task()])
    cmd = {"type": "task.delete", "taskId": "northwind/NORT-7"}
    assert code(validate_command(world, cmd)) == "invalid"


def test_delete_task_R1_a_task_whose_agent_has_exited_is_deleted():
    agent = make_agent(taskId="northwind/NORT-7", state="exited", exitCode=0)
    world = world_with(agents=[agent], tasks=[make_task()])
    cmd = {"type": "task.delete", "taskId": "northwind/NORT-7"}
    assert validate_command(world, cmd) is None


def test_task_I4_an_unknown_task_to_copy_is_refused():
    assert _refusal_of_create(**{"from": "northwind/NOPE"}) == "unknown_id"


def test_create_task_R3_a_task_to_copy_of_another_project_is_refused():
    assert _refusal_of_create(**{"from": "acme/NORT-7"}) == "invalid"


@pytest.mark.parametrize(
    "over",
    [
        # The notebook stores a bare id, which only a qualified one names.
        {"follows": ["NORT-7"]},
        {"followEnds": ["NORT-7"]},
        # A follows may name another known project; a Chain end may not.
        {"followEnds": ["acme/NORT-7"]},
        {"preAction": None},
    ],
)
def test_a_create_refuses_a_bad_new_key(over):
    assert _refusal_of_create(**over) == "invalid"


def _promote(**over) -> dict:
    cmd = {
        "type": "task.promote",
        "project": "northwind",
        "drafts": [{"name": "1.md", "text": "---\ntitle: One\n---\n"}],
        "parent": "",
        "overrides": {"mode": "auto", "executeModel": None},
        "after": "northwind/NORT-7",
    }
    cmd.update(over)
    return cmd


def test_load_tasks_R1_one_task_file_is_accepted():
    world = world_with(projects=[PROJECT], tasks=[make_task()])
    assert validate_command(world, _promote()) is None


def _refusal_of_promote(**over) -> str | None:
    world = world_with(projects=[PROJECT], tasks=[make_task()])
    return code(validate_command(world, _promote(**over)))


def test_load_tasks_R1_no_task_file_is_refused():
    assert _refusal_of_promote(drafts=[]) == "invalid"


@pytest.mark.parametrize(
    ("over", "refusal"),
    [
        pytest.param({"overrides": {"priority": "urgent"}}, "invalid", id="priority"),
        pytest.param({"overrides": {"mode": "turbo"}}, "invalid", id="mode"),
        pytest.param({"follows": ["northwind/NOPE"]}, "unknown_id", id="follows"),
    ],
)
def test_task_I2_a_load_refuses_an_illegal_value(over, refusal):
    assert _refusal_of_promote(**over) == refusal


def test_load_tasks_R3_a_load_after_a_task_of_another_project_is_refused():
    assert _refusal_of_promote(after="acme/NORT-7") == "invalid"


def test_load_tasks_R2_a_title_from_the_caller_is_refused():
    overrides = {"title": "Not a recipe field"}
    assert _refusal_of_promote(overrides=overrides) == "invalid"


@pytest.mark.parametrize(
    "over",
    [
        {"drafts": [{"name": "1.md"}]},
        {"followEnds": ["NORT-7"]},
        {"after": "NORT-7"},
    ],
)
def test_a_promote_refuses_a_bad_body(over):
    assert _refusal_of_promote(**over) == "invalid"


@pytest.mark.parametrize(
    ("text", "expected"),
    [("---CREATE TASK a---", None), ("  ", "invalid")],
)
def test_load_tasks_R1_a_load_many_needs_text(text, expected):
    world = world_with(projects=[PROJECT])
    cmd = {"type": "task.loadMany", "project": "northwind", "text": text}
    assert code(validate_command(world, cmd)) == expected


def test_invalid_for_a_load_many_whose_default_parent_is_null():
    world = world_with(projects=[PROJECT])
    cmd = {
        "type": "task.loadMany",
        "project": "northwind",
        "text": "x",
        "defaultParent": None,
    }
    assert code(validate_command(world, cmd)) == "invalid"


def test_create_task_R1_a_title_alone_is_enough():
    world = world_with(projects=[PROJECT])
    cmd = {"type": "task.create", "project": "northwind", "title": "Add order export"}
    assert validate_command(world, cmd) is None


def test_unknown_id_for_a_free_agent_in_a_project_the_world_does_not_hold():
    cmd = {
        "type": "agent.start",
        "project": "nowhere",
        "branch": "feat/x",
        "prompt": "Look at the logs",
        "mode": "normal",
    }
    assert code(validate_command(empty_world(), cmd)) == "unknown_id"


def test_invalid_for_a_free_agent_with_no_prompt():
    world = world_with(projects=[PROJECT])
    cmd = {
        "type": "agent.start",
        "project": "northwind",
        "branch": "feat/x",
        "prompt": "  ",
        "mode": "normal",
    }
    assert code(validate_command(world, cmd)) == "invalid"


def test_a_free_agent_with_no_branch_is_named_from_its_prompt():
    world = world_with(projects=[PROJECT])
    cmd = {
        "type": "agent.start",
        "project": "northwind",
        "branch": "",
        "prompt": "Look at the logs",
        "mode": "normal",
    }
    assert validate_command(world, cmd) is None


def test_invalid_for_a_free_agent_in_a_mode_the_host_cannot_start():
    world = world_with(projects=[PROJECT])
    cmd = {
        "type": "agent.start",
        "project": "northwind",
        "branch": "feat/x",
        "prompt": "Look at the logs",
        "mode": "turbo",
    }
    assert code(validate_command(world, cmd)) == "invalid"


def test_invalid_for_an_investigation_in_plan_mode():
    """A plan leads to an execute session, which changes code."""
    world = world_with(projects=[PROJECT])
    cmd = {
        "type": "agent.start",
        "project": "northwind",
        "branch": "main",
        "prompt": "Look at the logs",
        "mode": "plan",
        "investigate": True,
    }
    assert code(validate_command(world, cmd)) == "invalid"


def test_a_free_agent_on_a_branch_with_a_prompt_is_allowed():
    world = world_with(projects=[PROJECT])
    cmd = {
        "type": "agent.start",
        "project": "northwind",
        "branch": "feat/x",
        "prompt": "Look at the logs",
        "mode": "normal",
    }
    assert validate_command(world, cmd) is None


def _start(**over) -> dict:
    cmd = {
        "type": "agent.start",
        "project": "northwind",
        "branch": "feat/x",
        "prompt": "Look at the logs",
        "mode": "normal",
    }
    cmd.update(over)
    return cmd


DELEGATED = {
    "parentUrl": "https://monolith.example:8080",
    "session": "sess-1",
    "taskId": "monolith/northwind/NORT-7",
}


def test_a_delegated_start_naming_its_task_session_and_env_is_allowed():
    world = world_with(projects=[PROJECT])
    cmd = _start(**DELEGATED, env={"PORT_BASE": "310"})
    assert validate_command(world, cmd) is None
    # A never-run Codex task has no session yet.
    assert validate_command(world, {**cmd, "session": ""}) is None
    # A parent on older code still sends the removed task base.
    assert validate_command(world, {**cmd, "base": "feat/x"}) is None


@pytest.mark.parametrize(
    ("over", "message"),
    [
        ({**DELEGATED, "session": 7}, "session must be a string"),
        ({**DELEGATED, "taskId": 7}, "taskId must be a string"),
        ({"parentUrl": 7}, "parentUrl must be a string"),
        ({**DELEGATED, "env": ["PORT_BASE=310"]}, "env maps names to strings"),
        ({**DELEGATED, "env": {"PORT_BASE": 310}}, "env maps names to strings"),
        (
            {**DELEGATED, "parentUrl": "ftp://monolith.example"},
            "parentUrl is an HTTP(S) URL",
        ),
        ({**DELEGATED, "taskId": ""}, "A delegated start names its task"),
        ({"session": "sess-1"}, "Only a delegated start names a session, env or task"),
        ({"parentKey": "mael_k"}, "Only a delegated start carries a parentKey"),
        ({**DELEGATED, "parentKey": 7}, "parentKey must be a string"),
        (
            {"taskId": "northwind/NORT-7"},
            "Only a delegated start names a session, env or task",
        ),
        (
            {"env": {"PORT_BASE": "310"}},
            "Only a delegated start names a session, env or task",
        ),
    ],
)
def test_a_start_refuses_a_bad_spec(over, message):
    world = world_with(projects=[PROJECT])
    assert validate_command(world, _start(**over)) == {
        "code": "invalid",
        "message": message,
    }


def test_a_pr_registration_with_a_number_and_an_https_url_is_allowed():
    world = world_with(tasks=[make_task()])
    cmd = {
        "type": "task.registerPr",
        "taskId": "northwind/NORT-7",
        "number": 42,
        "url": "https://github.com/acme/northwind/pull/42",
    }
    assert validate_command(world, cmd) is None


@pytest.mark.parametrize(
    ("over", "message"),
    [
        ({"number": 0}, "number is a PR number"),
        ({"number": "42"}, "number is a PR number"),
        ({"number": True}, "number is a PR number"),
        ({"url": "http://github.com/acme/northwind/pull/42"}, "url is the PR's URL"),
        ({"url": None}, "url is the PR's URL"),
    ],
)
def test_a_pr_registration_refuses_a_bad_number_or_url(over, message):
    world = world_with(tasks=[make_task()])
    cmd = {
        "type": "task.registerPr",
        "taskId": "northwind/NORT-7",
        "number": 42,
        "url": "https://github.com/acme/northwind/pull/42",
        **over,
    }
    assert validate_command(world, cmd) == {"code": "invalid", "message": message}


@pytest.mark.parametrize(
    ("number", "error"),
    [
        (None, None),
        (42, None),
        (7, "Task northwind/NORT-7 does not link PR #7"),
        ("42", "number is a PR number"),
    ],
)
def test_a_pr_withdrawal_names_a_linked_pr_or_none(number, error):
    pr = {"number": 42, "url": "https://github.com/acme/northwind/pull/42"}
    world = world_with(tasks=[make_task(prs=[pr])])
    cmd = {"type": "task.withdrawPr", "taskId": "northwind/NORT-7", "number": number}
    reply = validate_command(world, cmd)
    assert (reply["message"] if reply else None) == error


def test_a_pr_withdrawal_from_a_task_with_no_pr_is_refused():
    world = world_with(tasks=[make_task()])
    cmd = {"type": "task.withdrawPr", "taskId": "northwind/NORT-7"}
    assert code(validate_command(world, cmd)) == "invalid"


SUBMIT = {
    "type": "mergeRequest.submit",
    "taskId": "northwind/NORT-7",
    "branch": "feat/x",
    "sha": "a" * 40,
    "base": "c" * 40,
}


def test_a_merge_request_submit_with_a_branch_and_two_shas_is_allowed():
    assert validate_command(world_with(tasks=[make_task()]), SUBMIT) is None


@pytest.mark.parametrize(
    ("over", "message"),
    [
        ({"branch": ""}, "branch is the task branch"),
        ({"branch": "main"}, "branch is the task branch"),
        ({"branch": "--all"}, "branch is the task branch"),
        ({"branch": "feat/a..b"}, "branch is the task branch"),
        ({"sha": "abc1234"}, "sha is a 40-hex commit SHA"),
        ({"base": "C" * 40}, "base is a 40-hex commit SHA"),
        ({"sha": None}, "sha is a 40-hex commit SHA"),
        ({"description": 7}, "description is the PR draft's text"),
        (
            {"type": "mergeRequest.merge", "sha": "abc1234"},
            "sha is the 40-hex commit SHA to merge",
        ),
    ],
)
def test_a_merge_request_submit_refuses_a_bad_branch_or_sha(over, message):
    world = world_with(tasks=[make_task()])
    assert validate_command(world, {**SUBMIT, **over}) == {
        "code": "invalid",
        "message": message,
    }


@pytest.mark.parametrize(
    "kind",
    [
        "mergeRequest.submit",
        "mergeRequest.withdraw",
        "mergeRequest.merge",
        "mergeRequest.rebase",
        "mergeRequest.retry",
    ],
)
def test_a_merge_request_command_for_an_unknown_task_is_refused(kind):
    cmd = {**SUBMIT, "type": kind, "taskId": "northwind/NORT-99"}
    assert (
        validate_command(world_with(tasks=[make_task()]), cmd)["code"] == "unknown_id"
    )


def test_a_say_carrying_only_an_image_is_allowed():
    """An image with no words is a message in its own right.

    The blank-text refusal above still holds for a `say` with nothing on it;
    it is the attachment, not the text, that makes this one a message.
    """
    world = world_with(agents=[make_agent()])
    cmd = {
        "type": "agent.say",
        "agentId": "agent-1",
        "text": "",
        "attachments": [{"path": "/tmp/shot.png"}],
    }
    assert validate_command(world, cmd) is None


def test_a_say_with_neither_words_nor_an_image_is_still_refused():
    world = world_with(agents=[make_agent()])
    cmd = {"type": "agent.say", "agentId": "agent-1", "text": "  ", "attachments": []}
    assert code(validate_command(world, cmd)) == "invalid"


def make_worktree(**over) -> dict:
    """One worktree row, open on a branch unless a test says otherwise."""
    return {
        "id": "northwind-alpha",
        "project": "northwind",
        "nato": "alpha",
        "path": "/Users/dev/Projects/northwind/northwind-alpha",
        "branch": "feat/orders",
        "isClosed": False,
        "dirtyFiles": 0,
        "localCommits": 0,
        "prNumber": None,
        "env": {"state": "stopped", "services": []},
        "sessionCount": 0,
        **over,
    }


def close(worktree_id: str) -> dict:
    return {"type": "worktree.close", "worktreeId": worktree_id}


def test_closing_an_open_worktree_is_allowed():
    world = world_with(worktrees=[make_worktree()])
    assert validate_command(world, close("northwind-alpha")) is None


def test_closing_a_worktree_the_world_does_not_hold_is_unknown_id():
    error = validate_command(empty_world(), close("northwind-zulu"))
    assert error == {"code": "unknown_id", "message": "No worktree northwind-zulu"}


@pytest.mark.parametrize(("online", "error"), [(False, "unreachable"), (True, None)])
def test_closing_a_worktree_of_a_remote_host_needs_the_host_online(online, error):
    world = world_with(worktrees=[make_worktree(id="cobalt:northwind-alpha")])
    world["host"][HOST_ID] = {
        "id": HOST_ID,
        "remoteHosts": [{"name": "cobalt", "online": online, "since": ""}],
    }
    refused = validate_command(world, close("cobalt:northwind-alpha"))
    assert (refused and refused["code"]) == error


def test_closing_an_already_closed_worktree_is_refused():
    world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
    error = validate_command(world, close("northwind-alpha"))
    assert code(error) == "invalid"
    assert "closed already" in error["message"]


def test_closing_main_is_refused_without_touching_git():
    """_main holds the main checkout. Refused here, so no git call runs."""
    world = world_with(
        worktrees=[make_worktree(id="_main", nato="_main", branch="main")]
    )
    error = validate_command(world, close("_main"))
    assert code(error) == "invalid"
    assert "_main" in error["message"]
    # The reason, not only the name: it is the whole of what the user reads.
    assert "main checkout" in error["message"]


# ---------------------------------------------------------------------------
# the other worktree operations
# ---------------------------------------------------------------------------


def worktree_cmd(kind: str, worktree_id: str, **over) -> dict:
    return {"type": kind, "worktreeId": worktree_id, **over}


class TestForceClose:
    """Force close refuses where close does: it is still a close."""

    def test_forcing_an_open_worktree_is_allowed(self):
        world = world_with(worktrees=[make_worktree()])
        cmd = worktree_cmd("worktree.forceClose", "northwind-alpha")
        assert validate_command(world, cmd) is None

    def test_forcing_main_is_refused_without_touching_git(self):
        world = world_with(
            worktrees=[make_worktree(id="_main", nato="_main", branch="main")]
        )
        error = validate_command(world, worktree_cmd("worktree.forceClose", "_main"))
        assert code(error) == "invalid"
        assert "main checkout" in error["message"]

    def test_forcing_a_closed_worktree_is_refused(self):
        world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
        error = validate_command(
            world, worktree_cmd("worktree.forceClose", "northwind-alpha")
        )
        assert code(error) == "invalid"
        assert "closed already" in error["message"]

    def test_forcing_a_worktree_the_world_does_not_hold_is_unknown_id(self):
        error = validate_command(
            empty_world(), worktree_cmd("worktree.forceClose", "northwind-zulu")
        )
        assert error == {"code": "unknown_id", "message": "No worktree northwind-zulu"}


class TestTrash:
    """Trash takes the worktree away, so it refuses where a close does."""

    def test_trashing_main_is_refused(self):
        world = world_with(
            worktrees=[make_worktree(id="_main", nato="_main", branch="main")]
        )
        error = validate_command(world, worktree_cmd("worktree.trash", "_main"))
        assert code(error) == "invalid"
        assert "main checkout" in error["message"]

    def test_trashing_a_closed_worktree_is_refused(self):
        world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
        error = validate_command(
            world, worktree_cmd("worktree.trash", "northwind-alpha")
        )
        assert code(error) == "invalid"
        assert "is closed" in error["message"]


class TestRemove:
    def test_removing_an_open_worktree_is_allowed(self):
        world = world_with(worktrees=[make_worktree()])
        assert (
            validate_command(world, worktree_cmd("worktree.remove", "northwind-alpha"))
            is None
        )

    def test_removing_a_closed_worktree_is_allowed(self):
        """A closed worktree is parked, not gone. Deleting it is the point."""
        world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
        assert (
            validate_command(world, worktree_cmd("worktree.remove", "northwind-alpha"))
            is None
        )

    def test_removing_main_is_refused_without_touching_git(self):
        world = world_with(
            worktrees=[make_worktree(id="_main", nato="_main", branch="main")]
        )
        error = validate_command(world, worktree_cmd("worktree.remove", "_main"))
        assert code(error) == "invalid"
        assert "main checkout" in error["message"]

    def test_removing_a_worktree_the_world_does_not_hold_is_unknown_id(self):
        error = validate_command(
            empty_world(), worktree_cmd("worktree.remove", "northwind-zulu")
        )
        assert error == {"code": "unknown_id", "message": "No worktree northwind-zulu"}


class TestSync:
    def test_syncing_an_open_worktree_is_allowed(self):
        world = world_with(worktrees=[make_worktree()])
        cmd = worktree_cmd("worktree.sync", "northwind-alpha", mode="plain")
        assert validate_command(world, cmd) is None

    def test_syncing_a_closed_worktree_is_refused(self):
        """A closed worktree holds no branch, so there is nothing to rebase."""
        world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
        error = validate_command(
            world, worktree_cmd("worktree.sync", "northwind-alpha", mode="plain")
        )
        assert code(error) == "invalid"
        assert "closed" in error["message"]

    def test_syncing_main_is_allowed(self):
        """`_main` cannot close, but it rebases like any other checkout."""
        world = world_with(
            worktrees=[make_worktree(id="_main", nato="_main", branch="main")]
        )
        cmd = worktree_cmd("worktree.sync", "_main", mode="plain")
        assert validate_command(world, cmd) is None

    def test_an_unknown_mode_is_refused(self):
        world = world_with(worktrees=[make_worktree()])
        error = validate_command(
            world, worktree_cmd("worktree.sync", "northwind-alpha", mode="autorepair")
        )
        assert code(error) == "invalid"
        assert "autorepair" in error["message"]


class TestEnv:
    def test_starting_an_environment_is_allowed(self):
        world = world_with(worktrees=[make_worktree()])
        cmd = worktree_cmd("worktree.env", "northwind-alpha", action="start")
        assert validate_command(world, cmd) is None

    def test_an_environment_in_a_closed_worktree_is_refused(self):
        world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
        error = validate_command(
            world, worktree_cmd("worktree.env", "northwind-alpha", action="start")
        )
        assert code(error) == "invalid"
        assert "closed" in error["message"]

    def test_an_unknown_action_is_refused(self):
        world = world_with(worktrees=[make_worktree()])
        error = validate_command(
            world, worktree_cmd("worktree.env", "northwind-alpha", action="bounce")
        )
        assert code(error) == "invalid"
        assert "bounce" in error["message"]

    LADLE_ENV = {
        "state": "running",
        "services": [
            {"name": "web", "optional": False, "running": True, "url": ""},
            {"name": "ladle", "optional": True, "running": False, "url": ""},
        ],
        "sharedServices": ["db"],
    }

    @pytest.mark.parametrize("action", ["start", "stop", "restart"])
    def test_a_shared_service_is_allowed(self, action):
        """A shared service is not in the env's services, but the config declares it."""
        world = world_with(worktrees=[make_worktree(env=self.LADLE_ENV)])
        cmd = worktree_cmd(
            "worktree.env", "northwind-alpha", action=action, service="db"
        )
        assert validate_command(world, cmd) is None

    @pytest.mark.parametrize(("service", "allowed"), [("web", True), ("db", False)])
    def test_an_env_from_an_older_host_checks_only_its_services(self, service, allowed):
        """An older Remote host sends no sharedServices."""
        env = {k: v for k, v in self.LADLE_ENV.items() if k != "sharedServices"}
        world = world_with(worktrees=[make_worktree(env=env)])
        cmd = worktree_cmd(
            "worktree.env", "northwind-alpha", action="start", service=service
        )
        assert (validate_command(world, cmd) is None) is allowed

    def test_starting_an_optional_service_is_allowed(self):
        world = world_with(worktrees=[make_worktree(env=self.LADLE_ENV)])
        cmd = worktree_cmd(
            "worktree.env", "northwind-alpha", action="start", service="ladle"
        )
        assert validate_command(world, cmd) is None

    def test_a_service_the_environment_lacks_is_refused(self):
        world = world_with(worktrees=[make_worktree(env=self.LADLE_ENV)])
        error = validate_command(
            world,
            worktree_cmd(
                "worktree.env", "northwind-alpha", action="start", service="storybook"
            ),
        )
        assert code(error) == "invalid"
        assert "storybook" in error["message"]

    def test_a_service_that_is_not_a_name_is_refused(self):
        world = world_with(worktrees=[make_worktree(env=self.LADLE_ENV)])
        error = validate_command(
            world,
            worktree_cmd(
                "worktree.env", "northwind-alpha", action="start", service=["ladle"]
            ),
        )
        assert code(error) == "invalid"

    @pytest.mark.parametrize("service", ["web", "ladle"])
    def test_restarting_one_service_is_allowed(self, service):
        """Any service restarts on its own, optional or not."""
        world = world_with(worktrees=[make_worktree(env=self.LADLE_ENV)])
        cmd = worktree_cmd(
            "worktree.env", "northwind-alpha", action="restart", service=service
        )
        assert validate_command(world, cmd) is None

    def test_an_install_that_is_not_a_bool_is_refused(self):
        world = world_with(worktrees=[make_worktree()])
        cmd = worktree_cmd(
            "worktree.env", "northwind-alpha", action="start", install="yes"
        )
        assert code(validate_command(world, cmd)) == "invalid"

    def test_an_environment_on_a_worktree_the_world_lacks_is_unknown_id(self):
        error = validate_command(
            empty_world(), worktree_cmd("worktree.env", "northwind-zulu", action="stop")
        )
        assert error == {"code": "unknown_id", "message": "No worktree northwind-zulu"}


def test_a_script_in_a_closed_worktree_is_refused():
    world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
    error = validate_command(world, worktree_cmd("worktree.script", "northwind-alpha"))
    assert code(error) == "invalid"
    assert "closed" in error["message"]


class TestCreateTerminal:
    def test_a_terminal_for_a_known_worktree_is_allowed(self):
        world = world_with(worktrees=[make_worktree()])
        cmd = worktree_cmd("worktree.createTerminal", "northwind-alpha")
        assert validate_command(world, cmd) is None

    def test_a_terminal_in_a_closed_worktree_is_refused(self):
        world = world_with(worktrees=[make_worktree(isClosed=True, branch="")])
        error = validate_command(
            world, worktree_cmd("worktree.createTerminal", "northwind-alpha")
        )
        assert code(error) == "invalid"
        assert "closed" in error["message"]

    def test_a_terminal_for_a_worktree_the_world_lacks_is_unknown_id(self):
        error = validate_command(
            empty_world(), worktree_cmd("worktree.createTerminal", "northwind-zulu")
        )
        assert error == {"code": "unknown_id", "message": "No worktree northwind-zulu"}


def comment_cmd(worktree_id: str = "northwind-alpha", comments=None) -> dict:
    listed = [make_change_comment()] if comments is None else comments
    return worktree_cmd("worktree.comment", worktree_id, comments=listed)


class TestChangeComments:
    """A post needs a comment to carry and an agent to carry it to."""

    def test_comments_for_a_worktree_with_an_agent_are_allowed(self):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        assert validate_command(world, comment_cmd()) is None

    def test_comments_on_a_worktree_the_world_lacks_are_unknown_id(self):
        error = validate_command(empty_world(), comment_cmd("northwind-zulu"))
        assert error == {"code": "unknown_id", "message": "No worktree northwind-zulu"}

    def test_comments_on_a_closed_worktree_are_refused(self):
        world = world_with(
            agents=[make_agent()],
            worktrees=[make_worktree(isClosed=True, branch="")],
        )
        assert validate_command(world, comment_cmd()) == {
            "code": "invalid",
            "message": "Worktree northwind-alpha is closed",
        }

    def test_a_comment_with_no_body_is_refused(self):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        cmd = comment_cmd(
            comments=[make_change_comment(), make_change_comment(body="  ")]
        )
        assert validate_command(world, cmd) == {
            "code": "invalid",
            "message": "A comment is empty",
        }

    @pytest.mark.parametrize(
        "comments",
        [None, [], "x"],
        ids=["no key", "empty list", "not a list"],
    )
    def test_a_post_with_no_comments_is_refused(self, comments):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        cmd = worktree_cmd("worktree.comment", "northwind-alpha", comments=comments)
        assert validate_command(world, cmd) == {
            "code": "invalid",
            "message": "No comments to post",
        }

    @pytest.mark.parametrize(
        "comment",
        [
            "x",
            {"body": "no lines named"},
            make_change_comment(side="both"),
            make_change_comment(lines="+x"),
            make_change_comment(startLine="13"),
        ],
        ids=["not an object", "body alone", "side", "lines", "line number"],
    )
    def test_a_comment_the_message_cannot_be_built_from_is_refused(self, comment):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        assert validate_command(world, comment_cmd(comments=[comment])) == {
            "code": "invalid",
            "message": "A comment is malformed",
        }

    def test_a_worktree_with_no_agent_to_tell_is_refused(self):
        """Which agents count is the server test's to pin; see ``agents_in_worktree``."""
        world = world_with(
            agents=[make_agent(state="exited")], worktrees=[make_worktree()]
        )
        assert validate_command(world, comment_cmd()) == {
            "code": "invalid",
            "message": "No agent is running in northwind-alpha",
        }


def feedback_cmd(feedback=None, **over) -> dict:
    sent = {"type": "monkeypatch", "css": ".chip{padding:2px}", "note": "", **over}
    return worktree_cmd(
        "worktree.feedback",
        "northwind-alpha",
        feedback=sent if feedback is None else feedback,
    )


class TestFeedback:
    """Feedback needs a type the server knows; the agents are the change comments' rule."""

    def test_a_monkeypatch_for_a_worktree_with_an_agent_is_allowed(self):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        assert validate_command(world, feedback_cmd()) is None

    def test_feedback_for_a_closed_worktree_is_refused(self):
        world = world_with(
            agents=[make_agent()],
            worktrees=[make_worktree(isClosed=True, branch="")],
        )
        assert validate_command(world, feedback_cmd()) == {
            "code": "invalid",
            "message": "Worktree northwind-alpha is closed",
        }

    def test_feedback_for_a_worktree_with_no_agent_is_refused(self):
        world = world_with(
            agents=[make_agent(state="exited")], worktrees=[make_worktree()]
        )
        assert validate_command(world, feedback_cmd()) == {
            "code": "invalid",
            "message": "No agent is running in northwind-alpha",
        }

    @pytest.mark.parametrize(
        ("feedback", "message"),
        [
            (None, "Feedback is an object"),
            ("x", "Feedback is an object"),
            ({"css": ".a{}"}, "Unknown feedback type: None"),
            ({"type": "poke"}, "Unknown feedback type: 'poke'"),
        ],
        ids=["none", "not an object", "no type", "unknown type"],
    )
    def test_feedback_of_no_known_type_is_refused(self, feedback, message):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        cmd = worktree_cmd("worktree.feedback", "northwind-alpha", feedback=feedback)
        assert validate_command(world, cmd) == {"code": "invalid", "message": message}

    @pytest.mark.parametrize(
        ("over", "message"),
        [
            ({"css": None}, "No CSS to send"),
            ({"css": " \n"}, "No CSS to send"),
            ({"css": 3}, "No CSS to send"),
            ({"note": ["x"]}, "A note is text"),
        ],
        ids=["no css", "blank css", "not text", "note not text"],
    )
    def test_a_monkeypatch_the_message_cannot_be_built_from_is_refused(
        self, over, message
    ):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        assert validate_command(world, feedback_cmd(**over)) == {
            "code": "invalid",
            "message": message,
        }

    @pytest.mark.parametrize(
        "element",
        [None, {"selector": "#toolbar > button", "tag": "button"}],
        ids=["alone", "about an element"],
    )
    def test_an_instruction_with_text_is_allowed(self, element):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        sent = {"type": "instruction", "text": "Make it bigger."}
        if element is not None:
            sent["element"] = element
        assert validate_command(world, feedback_cmd(sent)) is None

    @pytest.mark.parametrize(
        ("over", "message"),
        [
            ({}, "No text to send"),
            ({"text": " \n"}, "No text to send"),
            ({"text": 3}, "No text to send"),
            ({"text": "Hi", "element": "button"}, "A picked element is an object"),
            (
                {"text": "Hi", "element": {"tag": "p"}},
                "A picked element has a selector",
            ),
            (
                {"text": "Hi", "element": {"selector": 3}},
                "A picked element has a selector",
            ),
            (
                {"text": "Hi", "element": {"selector": " "}},
                "A picked element has a selector",
            ),
        ],
        ids=[
            "no text",
            "blank text",
            "text not text",
            "element not an object",
            "element with no selector",
            "selector not text",
            "blank selector",
        ],
    )
    def test_an_instruction_the_message_cannot_be_built_from_is_refused(
        self, over, message
    ):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        cmd = feedback_cmd({"type": "instruction", **over})
        assert validate_command(world, cmd) == {"code": "invalid", "message": message}

    @pytest.mark.parametrize("scope", ["element", "similar", "area"])
    def test_a_pick_with_a_scope_and_an_element_is_allowed(self, scope):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        sent = {"type": "pick", "scope": scope, "element": {"selector": "p"}}
        assert validate_command(world, feedback_cmd(sent)) is None

    @pytest.mark.parametrize(
        ("over", "message"),
        [
            ({"scope": None}, "A pick has a scope: element, similar or area"),
            ({"scope": "page"}, "A pick has a scope: element, similar or area"),
            ({"element": None}, "A picked element is an object"),
            ({"element": {"tag": "p"}}, "A picked element has a selector"),
            ({"note": 3}, "A note is text"),
        ],
        ids=["no scope", "unknown scope", "no element", "no selector", "note"],
    )
    def test_a_pick_the_message_cannot_be_built_from_is_refused(self, over, message):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        sent = {"type": "pick", "scope": "similar", "element": {"selector": "p"}}
        cmd = feedback_cmd({**sent, **over})
        assert validate_command(world, cmd) == {"code": "invalid", "message": message}

    def test_controls_with_a_change_are_allowed(self):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        sent = {
            "type": "controls",
            "title": "Chip spacing",
            "changes": [
                {"var": "--jig-pad", "label": "Pad", "from": "4px", "to": "8px"},
                {"var": "--accent", "to": "red"},
            ],
            "css": ".chip { padding: var(--jig-pad); }",
            "note": "",
        }
        assert validate_command(world, feedback_cmd(sent)) is None

    @pytest.mark.parametrize(
        ("over", "message"),
        [
            ({"title": None}, "A control set has a title"),
            ({"changes": []}, "No changes to send"),
            ({"changes": "x"}, "No changes to send"),
            ({"changes": ["x"]}, "A change has a var and a value"),
            ({"changes": [{"var": "--a"}]}, "A change has a var and a value"),
            ({"changes": [{"to": "1px"}]}, "A change has a var and a value"),
            (
                {"changes": [{"var": "--a", "to": "1", "from": 1}]},
                "A change's label and from are text",
            ),
            (
                {"changes": [{"var": "--a", "to": "1", "label": None}]},
                "A change's label and from are text",
            ),
            ({"css": 3}, "The CSS is text"),
            ({"note": 3}, "A note is text"),
        ],
        ids=[
            "no title",
            "no changes",
            "changes not a list",
            "change not an object",
            "no to",
            "no var",
            "from not text",
            "label null",
            "css not text",
            "note not text",
        ],
    )
    def test_controls_the_message_cannot_be_built_from_are_refused(self, over, message):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        sent = {
            "type": "controls",
            "title": "Chips",
            "changes": [{"var": "--a", "to": "1px"}],
            **over,
        }
        assert validate_command(world, feedback_cmd(sent)) == {
            "code": "invalid",
            "message": message,
        }

    def test_feedback_with_a_screenshot_file_name_is_allowed(self):
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        assert validate_command(world, feedback_cmd(screenshot="shot-1.jpg")) is None

    @pytest.mark.parametrize(
        "name",
        ["../secret.jpg", "a/b.jpg", "..", "", 3],
        ids=["up", "separator", "dot-dot", "empty", "not text"],
    )
    def test_a_screenshot_that_is_not_a_bare_file_name_is_refused(self, name):
        """The server joins it under ``.drafts/jig/``; a path would reach outside."""
        world = world_with(agents=[make_agent()], worktrees=[make_worktree()])
        assert validate_command(world, feedback_cmd(screenshot=name)) == {
            "code": "invalid",
            "message": "A screenshot is a file name",
        }


JIG_PARAM = {"label": "Jig", "type": "boolean", "description": "", "value": False}


def feedback_world(agents: list | None = None) -> dict:
    """A worktree whose web dev server exposes the ``jig`` param. One agent unless told."""
    worktree = make_worktree(
        liveFeedback=[{"service": "web", "params": {"jig": JIG_PARAM}}]
    )
    agents = [make_agent()] if agents is None else agents
    return world_with(agents=agents, worktrees=[worktree])


def set_params_cmd(service: str = "web", **params) -> dict:
    return worktree_cmd(
        "worktree.setFeedbackParams",
        "northwind-alpha",
        service=service,
        params=params or {"jig": True},
    )


class TestSetFeedbackParams:
    """A param change needs a connected service that declares it, and an agent to hear it."""

    @pytest.mark.parametrize("value", [True, False], ids=["on", "off"])
    def test_a_declared_param_on_a_connected_service_may_be_set(self, value):
        assert validate_command(feedback_world(), set_params_cmd(jig=value)) is None

    @pytest.mark.parametrize(
        ("cmd", "message"),
        [
            (set_params_cmd("ladle"), "ladle has no live feedback client"),
            (set_params_cmd(grid=True), "web exposes no param grid"),
            (set_params_cmd(jig="yes"), "A param value is true or false"),
            (
                worktree_cmd(
                    "worktree.setFeedbackParams",
                    "northwind-alpha",
                    service="web",
                    params=[],
                ),
                "No params to set",
            ),
        ],
        ids=["not-connected", "undeclared", "not-a-bool", "not-an-object"],
    )
    def test_a_change_the_service_cannot_take_is_refused(self, cmd, message):
        assert validate_command(feedback_world(), cmd) == {
            "code": "invalid",
            "message": message,
        }

    @pytest.mark.parametrize("value", [True, False], ids=["on", "off"])
    def test_any_change_with_no_agent_is_refused(self, value):
        assert validate_command(
            feedback_world(agents=[]), set_params_cmd(jig=value)
        ) == {
            "code": "invalid",
            "message": "No agent is running in northwind-alpha",
        }


# --- worktree.refresh --------------------------------------------------------


NORTHWIND = {"id": "northwind", "name": "northwind"}


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ({}, None),
        ({"project": "northwind", "branch": "feat/x"}, None),
        # A half-named refresh would reach the PR read without its project.
        ({"project": "northwind"}, "invalid"),
        ({"branch": "feat/x"}, "invalid"),
        ({"project": "northwind", "branch": ""}, "invalid"),
        ({"project": 7, "branch": "feat/x"}, "invalid"),
        ({"project": "globex", "branch": "feat/x"}, "unknown_id"),
    ],
)
def test_a_refresh_names_a_known_project_and_a_branch_or_neither(body, expected):
    world = world_with(projects=[NORTHWIND])
    assert code(validate_command(world, {"type": "worktree.refresh", **body})) == (
        expected
    )


# --- project.add ---


@pytest.mark.parametrize("git_url", [None, "", "   ", 7, "--upload-pack=touch x"])
def test_adding_a_project_needs_a_git_url(git_url):
    cmd = {"type": "project.add", "gitUrl": git_url}
    assert code(validate_command(empty_world(), cmd)) == "invalid"


def test_a_project_whose_name_the_world_holds_is_refused_before_the_clone():
    world = world_with(projects=[PROJECT])
    cmd = {"type": "project.add", "gitUrl": "git@github.com:acme/northwind.git"}
    error = validate_command(world, cmd)
    assert code(error) == "invalid"
    assert "northwind" in error["message"]


def test_a_new_project_may_be_added():
    world = world_with(projects=[PROJECT])
    cmd = {"type": "project.add", "gitUrl": "https://github.com/acme/demo.git"}
    assert validate_command(world, cmd) is None


class TestTaskDocumentCommands:
    """The shape check only: the Task document rules are the model's."""

    WORLD = world_with(tasks=[make_task(), make_task(id="northwind/NORT-8")])
    REF = "northwind:NORT-7:a.md"

    @pytest.mark.parametrize(
        "cmd",
        [
            {
                "type": "taskDocument.add",
                "taskId": "northwind/NORT-7",
                "name": "a.md",
                "body": "",
            },
            {"type": "taskDocument.link", "taskId": "northwind/NORT-8", "ref": REF},
            {"type": "taskDocument.unlink", "taskId": "northwind/NORT-8", "ref": REF},
            {"type": "taskDocument.archive", "ref": REF, "archived": True},
            {
                "type": "taskDocument.unlink",
                "taskId": "northwind/NORT-8",
                "documentId": "doc1",
                "fragment": "set-up",
            },
            {
                "type": "taskDocument.archive",
                "ref": REF,
                "archived": False,
                "by": "northwind/NORT-8",
            },
        ],
    )
    def test_a_well_formed_command_passes(self, cmd):
        assert validate_command(self.WORLD, cmd) is None

    @pytest.mark.parametrize(
        ("cmd", "expected"),
        [
            (
                {
                    "type": "taskDocument.add",
                    "taskId": "northwind/GONE",
                    "name": "a",
                    "body": "",
                },
                "unknown_id",
            ),
            (
                {"type": "taskDocument.add", "taskId": "northwind/NORT-7", "body": ""},
                "invalid",
            ),
            (
                {
                    "type": "taskDocument.add",
                    "taskId": "northwind/NORT-7",
                    "name": "a",
                    "body": 3,
                },
                "invalid",
            ),
            ({"type": "taskDocument.link", "ref": REF}, "unknown_id"),
            ({"type": "taskDocument.link", "taskId": "northwind/NORT-8"}, "invalid"),
            (
                {
                    "type": "taskDocument.link",
                    "taskId": "northwind/NORT-8",
                    "documentId": "doc1",
                    "fragment": 3,
                },
                "invalid",
            ),
            (
                {
                    "type": "taskDocument.link",
                    "taskId": "northwind/NORT-8",
                    "ref": REF,
                    "fragment": "set-up",
                },
                "invalid",
            ),
            (
                {"type": "taskDocument.archive", "ref": REF, "archived": "yes"},
                "invalid",
            ),
            (
                {
                    "type": "taskDocument.archive",
                    "ref": REF,
                    "archived": True,
                    "by": "northwind/GONE",
                },
                "unknown_id",
            ),
        ],
    )
    def test_a_malformed_command_is_refused(self, cmd, expected):
        assert code(validate_command(self.WORLD, cmd)) == expected


def _comm_world():
    world = world_with()
    world["comms"]["c1"] = {"id": "c1", "codename": "Lantern"}
    world["comms"]["c2"] = {"id": "c2", "codename": ""}
    return world


@pytest.mark.parametrize(
    ("codename", "expected"),
    [
        ("Night Owl", None),
        ("", None),
        ("lantern", "invalid"),
        ("Three Word Name", "invalid"),
        (7, "invalid"),
    ],
)
def test_a_codename_edit_is_one_or_two_words_no_other_comm_uses(codename, expected):
    cmd = {"type": "comm.update", "commId": "c2", "fields": {"codename": codename}}
    assert code(validate_command(_comm_world(), cmd)) == expected


def test_a_comm_may_keep_its_own_codename():
    cmd = {"type": "comm.update", "commId": "c1", "fields": {"codename": "Lantern"}}
    assert validate_command(_comm_world(), cmd) is None


@pytest.mark.parametrize(
    ("kind", "body"),
    [
        ("task.create", {"title": "Export the orders"}),
        ("task.loadMany", {"text": "### Export the orders"}),
    ],
)
@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("northwind/NORT-7", None),
        # Stale: the notebook skips a source it cannot load.
        ("northwind/GONE", None),
        ("NORT-7", "invalid"),
        ("southwind/NORT-7", "invalid"),
    ],
)
def test_a_source_is_a_qualified_task_id_in_the_project(kind, body, source, expected):
    world = world_with(tasks=[make_task()], projects=[PROJECT])
    cmd = {"type": kind, "project": "northwind", "source": source, **body}
    assert code(validate_command(world, cmd)) == expected


def _login(**over) -> dict:
    return {
        "type": "login.raise",
        "session": "sess-1",
        "title": "AWS SSO: example",
        "url": "https://example.awsapps.com/start/#/device",
        "code": "ABCD-EFGH",
        "expiresAt": "2026-09-01T00:10:00+00:00",
        **over,
    }


@pytest.mark.parametrize(
    "agent",
    [
        pytest.param(make_agent(session="other"), id="no-agent-runs-the-session"),
        pytest.param(make_agent(state="exited", exitCode=0), id="the-agent-exited"),
    ],
)
def test_unknown_id_for_a_login_raise_that_matches_no_live_agent(agent):
    assert code(validate_command(world_with(agents=[agent]), _login())) == "unknown_id"


@pytest.mark.parametrize(
    "over",
    [
        pytest.param({"url": "http://example.awsapps.com/start"}, id="not-https"),
        pytest.param({"code": ""}, id="no-code"),
        pytest.param({"expiresAt": "soon"}, id="expiry-not-a-time"),
        pytest.param({"facts": [{"label": "dev"}]}, id="fact-with-no-value"),
    ],
)
def test_invalid_for_a_malformed_login_raise(over):
    world = world_with(agents=[make_agent()])
    assert code(validate_command(world, _login(**over))) == "invalid"


def test_accepts_a_login_raise_from_a_live_agent():
    assert validate_command(world_with(agents=[make_agent()]), _login()) is None
