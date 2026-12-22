"""The agent state machine, replayed against recorded ``claude`` event streams.

Every fixture in ``agent-daemon/fixtures/agent_events/`` is a real NDJSON
transcript, captured from
``claude -p --input-format stream-json --output-format stream-json``.
Nothing here is designed from an assumed event shape.

Two plan-review fixtures record the two shapes ``ExitPlanMode`` takes.
``plan-review-with-plan.jsonl`` is the normal one, where the request carries the
plan. ``plan-review.jsonl`` is an agent whose plan-file write a sandbox refused,
so the request arrives bare and the plan is in a message instead.
"""

import json
import os
from dataclasses import replace
from pathlib import Path

import pytest
from agent_replay import FIXTURES, STATES, replay, state_snapshot

from mael_agent.agent_wire import (
    AWAITING_PERMISSION,
    EXITED,
    IDLE,
    PROCESSING,
    SEQ_KEY,
    TS_KEY,
    PendingRequest,
    detail_frame,
)
from mael_common.shell.env import resolve_env
from mael_daemon.agent_model import (
    MESSAGE_CHARS,
    MESSAGE_SUMMARY_CHARS,
    NOTE_CHARS,
    SPEC_STOPPED,
    SUB_COMPLETED,
    SUB_FAILED,
    SUB_RUNNING,
    SUB_STOPPED,
    SUBAGENT_LIMIT,
    AgentSpec,
    AgentState,
    TranscriptMeta,
    UsageWindow,
    agent_command,
    apply_event,
    build_agent_argv,
    build_agent_detail,
    build_agent_row,
    build_plan_handover_prompt,
    build_stopped_row,
    build_stopped_rows,
    build_subagent_detail,
    build_subagent_rows,
    mark_exited,
    shell_message,
    spec_from_dict,
    spec_to_dict,
)


def only_pending(state: AgentState) -> PendingRequest:
    """The one ask ``state`` holds, for a test about a single wait.

    An agent can hold several. A test that means "the wait" says so through
    this, and fails loudly rather than silently reading the first of many.
    """
    assert len(state.own_pending) == 1, (
        f"expected one wait, found {len(state.own_pending)}"
    )
    return next(iter(state.own_pending.values()))


# --- states derived from real transcripts ---------------------------------


EVENT_NAMES = sorted(p.name for p in FIXTURES.glob("*.jsonl"))
# An empty glob would turn every golden test into a skip, not a failure.
assert EVENT_NAMES, f"no recordings under {FIXTURES}"


@pytest.mark.parametrize("name", EVENT_NAMES)
def test_every_fixture_replays_to_its_golden_state(name):
    """A reducer change is a deliberate re-record, never a silent drift.

    The golden holds the whole final state: status, waits, cost, tokens and
    context. ``UPDATE_GOLDEN=1`` re-records.
    """
    actual = state_snapshot(replay(name))
    path = STATES / name.replace(".jsonl", ".json")
    if os.environ.get("UPDATE_GOLDEN") == "1":
        path.write_text(json.dumps(actual, indent=2, ensure_ascii=False) + "\n")
    assert actual == json.loads(path.read_text())


def test_an_assistant_message_marks_the_agent_processing():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, {"type": "assistant", "message": {"content": []}})
    assert state.status == "processing"


def test_a_permission_request_awaits_permission():
    state = replay("permission-request.jsonl", stop_before_control=True)
    assert state.status == "awaiting-permission"
    assert only_pending(state).tool_name == "WebFetch"


def test_a_question_awaits_a_question_not_a_permission():
    """The tool name is what separates the two wait kinds."""
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    assert state.status == "awaiting-question"
    assert only_pending(state).questions == ["Which colour do you prefer?"]


def test_an_exit_plan_mode_awaits_plan_review():
    state = replay("plan-review.jsonl", stop_before_control=True)
    assert state.status == "awaiting-plan-review"
    assert only_pending(state).tool_name == "ExitPlanMode"


def test_answering_the_pending_request_clears_the_wait():
    state = replay("question-answered.jsonl")
    assert (state.status, state.own_pending) == ("idle", {})


def test_a_denied_tool_does_not_leave_the_agent_waiting():
    """A hard deny is terminal — the agent carries on, it does not wait."""
    state = replay("permission-denied.jsonl")
    assert (state.status, state.own_pending) == ("idle", {})


def test_an_assistant_event_does_not_wipe_a_pending_wait():
    """A row must never say ``processing`` while it still names what it waits on."""
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    state = apply_event(state, {"type": "assistant", "message": {"content": []}})
    assert state.status == "awaiting-question"


def test_a_second_turn_adds_to_the_token_total_rather_than_replacing_it():
    """A ``result`` reports the turn, not the session — unlike ``total_cost_usd``."""
    state = replay("normal-turn.jsonl")
    state = apply_event(
        state,
        {
            "type": "result",
            "total_cost_usd": 0.1495855,
            "usage": {"input_tokens": 5, "output_tokens": 7},
        },
    )
    assert state.total_tokens == 24561 + 12
    assert state.total_cost_usd == pytest.approx(0.1495855)


def test_a_result_without_usage_leaves_the_token_total_alone():
    """A malformed or usage-free result must not zero what the session spent."""
    state = replay("normal-turn.jsonl")
    state = apply_event(state, {"type": "result", "total_cost_usd": 0.2})
    assert state.total_tokens == 24561


def test_a_smaller_later_reading_brings_the_context_down():
    """Occupancy is a level, not a total, so it falls as well as climbs.

    The fall is the point, not a side effect: a compact is what the number is
    read for, and taking the larger of two readings — as the poll deliberately
    does for spend and size, which only climb — would hide exactly that. The
    second reading here is lower than the first for that reason.
    """
    state = replay("normal-turn.jsonl")
    state = apply_event(
        state,
        {
            "type": "assistant",
            "message": {
                "content": [],
                "usage": {"input_tokens": 3, "cache_read_input_tokens": 18159},
            },
        },
    )
    assert state.context_tokens == 18162


def test_each_assistant_event_moves_the_last_request_time():
    """A tool-only event is a model request too; a row reports the time."""
    state = replay("normal-turn.jsonl")
    state = apply_event(
        state,
        {
            "type": "assistant",
            "message": {"content": []},
            "timestamp": "2026-09-01T10:05:00Z",
        },
    )
    assert state.last_request_at == "2026-09-01T10:05:00Z"


def test_an_assistant_event_without_usage_leaves_the_context_alone():
    """A malformed or usage-free event must not read as an emptied context."""
    state = replay("normal-turn.jsonl")
    state = apply_event(state, {"type": "assistant", "message": {"content": []}})
    assert state.context_tokens == 24552


def test_a_result_event_does_not_move_the_context():
    """A ``result`` sums the turn's requests, so its counts are not occupancy.

    Its ``cache_read`` is every request's read added up. Taking it would report
    a context larger than the one the agent actually holds, so the usage here
    is deliberately unlike the assistant reading it must not displace.
    """
    state = replay("normal-turn.jsonl")
    state = apply_event(state, {"type": "result", "usage": {"input_tokens": 999_999}})
    assert state.context_tokens == 24552


def test_a_blocked_agent_still_reports_the_context_it_holds():
    """A wait does not empty the prompt, so the reading outlives the block.

    This is why the level is set above the pending-wait guard. A refactor that
    moved it below the early return would read 0 for every blocked agent —
    which is the state a reader deciding to compact is most often looking at.
    """
    state = replay("permission-request.jsonl", stop_before_control=True)
    assert state.status == "awaiting-permission"
    # The last reading before the wait: 2 + 18123 + 441 off the fixture.
    assert state.context_tokens == 18566


def test_a_compact_boundary_brings_the_context_down_to_what_it_left():
    """A compact reports its own result, so the header must not wait to hear.

    Every other reading of occupancy comes off an ``assistant`` event, and
    after a compact the agent may never speak again. The boundary carries the
    new occupancy itself, in ``post_tokens``, so the reducer takes it there.
    """
    state = replay("compact.jsonl")
    assert state.context_tokens == 3046


def test_a_compact_boundary_without_a_post_count_leaves_the_context_alone():
    """A malformed boundary must not read as an emptied context.

    ``0`` is a real occupancy, so the guard is on the field being absent
    rather than on it being falsy.
    """
    state = replay("normal-turn.jsonl")
    boundary = {"type": "system", "subtype": "compact_boundary"}
    assert apply_event(state, boundary).context_tokens == 24552
    emptied = {**boundary, "compact_metadata": {"post_tokens": 0}}
    assert apply_event(state, emptied).context_tokens == 0
    # No stream event is worth a crash, as ``_sum_usage`` says of every other
    # count: a malformed boundary leaves the last reading up rather than
    # taking the agent's state down with it.
    for broken in ({"post_tokens": "3046"}, {"post_tokens": None}, [], "x"):
        odd = {**boundary, "compact_metadata": broken}
        assert apply_event(state, odd).context_tokens == 24552, broken


def test_a_dead_agent_is_not_left_looking_like_it_waits():
    """A crashed agent must not keep advertising a wait nobody can answer."""
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    state = mark_exited(state, 1)
    assert state.status == EXITED
    assert state.own_pending == {}
    assert build_agent_row(state)["waiting_on"] == ""


def test_an_exited_row_reports_the_exit_code():
    state = mark_exited(AgentState(agent_id="a1", cwd="/tmp/x"), 137)
    assert build_agent_row(state)["state"] == "exited(137)"


# --- partial messages ------------------------------------------------------


def _fold(events: list[dict]) -> AgentState:
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    for event in events:
        state = apply_event(state, event)
    return state


def _events(name: str) -> list[dict]:
    lines = (FIXTURES / name).read_text().splitlines()
    return [json.loads(line) for line in lines if line.strip()]


def test_a_partial_message_moves_nothing_the_daemon_keeps():
    """The ring, the seq and the status are what the whole messages made them.

    A recorded turn holds about 150 chunks. Stamped, they would fill the ring
    and push the turn's own events out of it.
    """
    events = _events("partial-turn.jsonl")
    whole = [event for event in events if event["type"] != "stream_event"]
    assert len(events) - len(whole) > 100, "the fixture must carry its chunks"
    assert _fold(events) == _fold(whole)


def test_a_subagents_chunk_does_not_reopen_it():
    """A parented event puts an ended subagent back to running; a chunk must not."""
    state = replay("subagent-turn.jsonl")
    [(dotted, sub)] = state.subagents.items()
    assert sub.status == SUB_COMPLETED
    chunk = {
        "type": "stream_event",
        "parent_tool_use_id": sub.tool_use_id,
        "event": {
            "type": "content_block_delta",
            "index": 0,
            "delta": {"type": "text_delta", "text": "more"},
        },
    }
    assert apply_event(state, chunk) == state


# --- argv ------------------------------------------------------------------


def test_argv_carries_the_flags_the_pipe_needs():
    argv = build_agent_argv()
    assert argv[:2] == ["claude", "-p"]
    for flag in ("--input-format", "--output-format", "--verbose"):
        assert flag in argv
    # Without this the agent auto-allows instead of asking, so no wait is ever
    # observable. Confirmed against v2.1.252.
    assert "--permission-prompt-tool" in argv
    # Without this a subagent's stream carries its tool calls only, never its
    # words. Confirmed against v2.1.260.
    assert "--forward-subagent-text" in argv
    # Without this the child echoes no stdin user turn, so a `say` never
    # reaches the transcript. Confirmed against v2.1.261.
    assert "--replay-user-messages" in argv
    # Without this the child says nothing until a message is complete, so the
    # session tab has no partial message to draw. Confirmed against v2.1.287.
    assert "--include-partial-messages" in argv


def test_argv_names_the_system_prompt_file_it_is_given():
    """By file, not inline: the argv rides every ``ps`` line, and the process
    table is scanned for the session id in those strings."""
    argv = build_agent_argv(system_prompt_file="/shared/agent-prompt.md")
    assert argv[argv.index("--append-system-prompt-file") + 1] == (
        "/shared/agent-prompt.md"
    )


def test_argv_without_a_system_prompt_file_omits_the_flag():
    """A missing prompt costs a note; a refused launch costs the session."""
    assert "--append-system-prompt-file" not in build_agent_argv()


def test_argv_names_one_plugin_dir_flag_per_dir():
    argv = build_agent_argv(plugin_dirs=["/shared/plugins/maelstrom", "/other"])
    flags = [argv[i + 1] for i, arg in enumerate(argv) if arg == "--plugin-dir"]
    assert flags == ["/shared/plugins/maelstrom", "/other"]


def test_argv_without_plugin_dirs_omits_the_flag():
    assert "--plugin-dir" not in build_agent_argv()


def test_argv_pins_a_session_id_when_given():
    argv = build_agent_argv(session_id="dead-beef")
    assert argv[argv.index("--session-id") + 1] == "dead-beef"


def test_argv_passes_the_permission_mode_through():
    argv = build_agent_argv(permission_mode="auto")
    assert argv[argv.index("--permission-mode") + 1] == "auto"


def test_argv_resumes_an_existing_session_instead_of_pinning_one():
    # `--session-id <id>` on an id claude already knows is refused, so a resume
    # has to switch flags. Same switch as worktree_launcher.build_claude_command.
    argv = build_agent_argv(session_id="dead-beef", resume=True)
    assert argv[argv.index("--resume") + 1] == "dead-beef"
    assert "--session-id" not in argv


# --- the child's environment ------------------------------------------------


def child_env(base, extra, root=None):
    """The env a driven child gets, when the daemon's own env is ``base``."""
    return resolve_env(agent_command(["claude"], None, extra, root, base).env, base)


def test_env_drops_the_markers_that_suppress_a_transcript():
    # An inherited CLAUDE_CODE_CHILD_SESSION can stop the child writing a
    # transcript, which is the one thing a resume depends on.
    base = {"PATH": "/bin", "CLAUDECODE": "1", "CLAUDE_CODE_CHILD_SESSION": "1"}
    env = child_env(base, None)
    assert "CLAUDECODE" not in env
    assert "CLAUDE_CODE_CHILD_SESSION" not in env
    assert env["CLAUDE_CODE_FORCE_SESSION_PERSISTENCE"] == "1"
    assert env["PATH"] == "/bin"


def test_env_leaves_the_caller_the_last_word():
    # The socket contract has no allowlist: a client may set anything, including
    # the vars the scrub removes.
    env = child_env({"PATH": "/bin"}, {"MAEL_TASK_ID": "t1", "CLAUDECODE": "1"})
    assert env["MAEL_TASK_ID"] == "t1"
    assert env["CLAUDECODE"] == "1"


def test_env_marks_driven_children_for_the_daemon():
    env = child_env({"PATH": "/bin"}, {"MAEL_HARNESS_TYPE": "cli"})
    assert env["MAEL_HARNESS_TYPE"] == "daemon"


def test_env_drops_the_daemons_cmux_pane():
    # A daemon started in a cmux terminal must not make every agent look like
    # that terminal.
    base = {
        "PATH": "/bin",
        "CMUX_SOCKET_PATH": "/tmp/cmux.sock",
        "CMUX_WORKSPACE_ID": "ws-1",
        "CMUX_SURFACE_ID": "sf-1",
    }
    env = child_env(base, None)
    cmux = {k: v for k, v in env.items() if k.startswith("CMUX_")}
    # The socket says where cmux listens, not which pane the daemon is in.
    assert cmux == {
        "CMUX_SOCKET_PATH": "/tmp/cmux.sock",
        "CMUX_CLAUDE_HOOKS_DISABLED": "1",
    }


def test_env_drops_the_inherited_virtualenv():
    # The daemon is started as a service from `_main`, so its own VIRTUAL_ENV
    # names `_main`'s venv — the wrong one for an agent in any other worktree.
    env = child_env({"PATH": "/bin", "VIRTUAL_ENV": "/p/_main/.venv"}, None)
    assert "VIRTUAL_ENV" not in env
    assert env["PATH"] == "/bin"


def test_env_lets_a_client_set_the_virtualenv_outright():
    # The socket contract has no allowlist, and the scrub does not add one.
    env = child_env(
        {"VIRTUAL_ENV": "/p/_main/.venv"}, {"VIRTUAL_ENV": "/p/alpha/.venv"}
    )
    assert env["VIRTUAL_ENV"] == "/p/alpha/.venv"


def test_env_does_not_mutate_the_base():
    base = {"CLAUDECODE": "1"}
    child_env(base, None)
    assert base == {"CLAUDECODE": "1"}


# --- the spawn record -------------------------------------------------------


def test_spec_round_trips_through_plain_json():
    spec = AgentSpec(
        agent_id="a1",
        cwd="/w",
        session_id="sid",
        permission_mode="auto",
        model="opus",
        execute_model="sonnet",
        env={"MAEL_TASK_ID": "t1"},
        prompt="go",
        status="exited",
        exit_code=-9,
        plan_file="/plans/p.md",
        pid=4242,
        started_at="2026-01-01T00:00:00Z",
        last_status="idle",
        stopped_at_shutdown=True,
        system_prompt_file="/shared/agent-prompt.md",
        plugin_dirs=["/shared/plugins/maelstrom"],
    )
    # The record is the resume contract, so a field it drops is one a restarted
    # daemon would approve the plan without.
    assert spec_from_dict(spec_to_dict(spec)) == spec


def test_spec_from_dict_fills_in_what_an_older_record_lacks():
    spec = spec_from_dict({"agent_id": "a1", "cwd": "/w", "session_id": "sid"})
    assert spec.status == "running"
    assert spec.env == {}
    # The fields that name the child: absent from a record an older daemon
    # wrote, and read as "unknown" rather than refused.
    assert spec.pid is None
    assert spec.started_at == ""
    assert spec.last_status == ""


def test_spec_from_dict_reads_a_null_text_field_as_its_default():
    """An older daemon wrote ``null`` for a text field it had no value for."""
    spec = spec_from_dict(
        {"agent_id": "a1", "cwd": "/w", "session_id": "sid", "plan_file": None}
        | {"prompt": None, "status": None, "env": None}
    )
    assert (spec.plan_file, spec.prompt, spec.status, spec.env) == (
        "",
        "",
        "running",
        {},
    )


def test_spec_from_dict_refuses_a_record_with_no_session():
    with pytest.raises(KeyError):
        spec_from_dict({"agent_id": "a1", "cwd": "/w"})


def test_the_row_carries_the_childs_pid():
    """So `mael agent list` and the orchestrator can see which process an agent is."""
    row = build_agent_row(AgentState(agent_id="a1", cwd="/tmp/x", pid=4242))
    assert row["pid"] == 4242
    assert build_agent_row(AgentState(agent_id="a1", cwd="/tmp/x"))["pid"] is None


# --- the row `mael agent list` renders -------------------------------------


def test_row_reports_the_wait_kind_not_just_busy():
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    row = build_agent_row(state)
    assert row["state"] == "awaiting-question"
    assert row["waiting_on"] == "Which colour do you prefer?"


def test_row_of_an_idle_agent_has_nothing_pending():
    row = build_agent_row(replay("normal-turn.jsonl"))
    assert row["state"] == "idle"
    assert row["waiting_on"] == ""
    # 2 + 14429 + 10121 + 9 spent; 2 + 10121 + 14429 held, off the fixture.
    assert (row["tokens"], row["context_tokens"]) == (24561, 24552)


def test_every_row_key_is_always_present():
    """Same contract as ``build_session_row`` — no key is ever missing."""
    keys = set(build_agent_row(AgentState(agent_id="a1", cwd="/tmp/x")))
    assert keys == set(build_agent_row(replay("plan-review.jsonl")))


# --- what the agent last said ------------------------------------------------


def test_the_agent_keeps_what_it_last_said():
    """A row that says only "processing" cannot say what the agent is doing."""
    state = replay("normal-turn.jsonl")
    assert state.last_message == "Hello there, friend"


def test_a_tool_call_is_not_a_message():
    """A tool call is an action, not something the agent chose to say."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(
        state,
        {
            "type": "assistant",
            "message": {"content": [{"type": "tool_use", "name": "Bash", "input": {}}]},
        },
    )
    assert state.last_message == ""


def test_a_thinking_block_is_not_a_message():
    """Reasoning the agent did not choose to say is not a message."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(
        state,
        {
            "type": "assistant",
            "message": {"content": [{"type": "thinking", "thinking": "hmm"}]},
        },
    )
    assert state.last_message == ""


def _say(state: AgentState, text: str) -> AgentState:
    return apply_event(
        state,
        {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}},
    )


# --- what the agent says it is doing -----------------------------------------


def test_the_agent_keeps_the_note_it_wrote():
    """`last_message` answers "what did it say"; this answers "what is it doing"."""
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "<note>Rebasing</note>")
    assert state.last_note == "Rebasing"


def test_the_note_is_cut_from_what_the_agent_last_said():
    """The daemon parses the tag itself, or the note shows twice in a row."""
    state = _say(
        AgentState(agent_id="a1", cwd="/tmp/x"), "Working.\n\n<note>Rebasing</note>"
    )
    assert state.last_message == "Working."
    assert state.last_note == "Rebasing"


def test_a_note_after_a_very_long_message_is_still_read():
    """The note is parsed before the message is capped.

    Capping first cuts the closing `</note>` off a long message, so the note
    goes unread and its opening tag stays in `last_message` as raw syntax —
    the leak the cut exists to prevent.
    """
    state = _say(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        "x" * (MESSAGE_CHARS + 100) + "\n\n<note>Rebasing</note>",
    )
    assert state.last_note == "Rebasing"
    assert "<note>" not in state.last_message
    assert len(state.last_message) == MESSAGE_CHARS


def test_marker_syntax_never_shows_in_what_the_agent_last_said():
    """Otherwise raw tag syntax shows in `mael agent list`.

    The name a milestone carries is left standing. It is a word rather than
    syntax, and keeping it costs a stray word in a truncated column where
    cutting it would need to know where every marker's body ends.
    """
    state = _say(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        "Gates pass.\n\n<milestone>built</milestone>",
    )
    assert state.last_message == "Gates pass.\n\nbuilt"


def test_a_message_that_is_only_markers_says_what_they_held():
    """Nothing is left to say once the syntax goes, bar the bodies.

    A marker that carries no body leaves nothing at all, so a message of only
    unpaired markers empties — which is what `<user-attention>` alone does.
    """
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "Working on it.")
    state = _say(state, "<user-attention low>")
    assert state.last_message == ""


def test_every_marker_is_scrubbed_whatever_its_name():
    """The daemon reads no marker but `<note>`, so it knows none by name.

    The orchestrator owns the marker vocabulary. A daemon that knew the names
    would leak each one it had not been told about — and `<user-attention>`
    opens every message an agent writes.
    """
    state = _say(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        "<user-attention high>\nRebase is clean.\n"
        '<image src="docs/shot.png" alt="The dialog">\n'
        '<doc-file kind="pr" filename=".drafts/pr.md" title="PR">',
    )
    assert state.last_message == "Rebase is clean."


def test_prose_an_agent_wrapped_in_markup_is_kept():
    """The scrub takes syntax, never words.

    An agent writes HTML in a message — `<details>`, `<section>` — and a cut
    that took a tag's body with it would delete the paragraphs between the
    halves of a pair. No shape tells such a pair from a marker pair whose body
    is arbitrary markdown, so the body is what stays.
    """
    state = _say(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        "Consider this:\n<section>\nBody text here\n</section>\nThat is the fix.",
    )
    assert "Body text here" in state.last_message
    assert "<section>" not in state.last_message
    assert "</section>" not in state.last_message


def test_a_closing_tag_leaves_no_orphan():
    """Both halves of a pair are syntax, so both go.

    Cutting only what it recognised as an opening tag would leave a bare
    `</outer>` standing — the raw syntax the scrub exists to remove.
    """
    state = _say(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        "<outer>\n<outer>x</outer>\n</outer>\ntail",
    )
    assert state.last_message == "x\n\ntail"


def test_prose_that_looks_like_a_tag_is_left_alone():
    """A cut bounded by arbitrary angle brackets would eat the agent's words."""
    state = _say(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        "The guard holds when a < b and the count is <= 3.",
    )
    assert state.last_message == "The guard holds when a < b and the count is <= 3."


def test_a_fenced_code_block_keeps_its_markup():
    """Prose about HTML is prose, not a marker the daemon should swallow."""
    text = 'Fixed the template:\n\n```html\n<div class="row">hi</div>\n```'
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), text)
    assert state.last_message == text


def test_a_note_replaces_the_one_before_it():
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "<note>Reading</note>")
    state = _say(state, "<note>Fixing</note>")
    assert state.last_note == "Fixing"


def test_a_message_with_no_note_leaves_the_note_standing():
    """A note describes work in progress, so silence does not clear it."""
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "<note>Rebasing</note>")
    state = _say(state, "Still going.")
    assert state.last_note == "Rebasing"


def test_the_note_is_dated_when_it_was_written():
    state = apply_event(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        {
            "type": "assistant",
            "message": {"content": [{"type": "text", "text": "<note>Rebasing</note>"}]},
            "timestamp": "2026-09-05T03:00:04.000Z",
        },
    )
    assert state.last_note_at == "2026-09-05T03:00:04.000Z"


def test_a_row_carries_the_note():
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "<note>Rebasing</note>")
    assert build_agent_row(state)["last_note"] == "Rebasing"


def test_a_long_note_is_capped_but_not_cut_to_one_message_line():
    """A note is authored to be read whole, unlike a row's one-line message."""
    note = "word " * 200
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), f"<note>{note}</note>")
    row = build_agent_row(state)
    assert len(row["last_note"]) == NOTE_CHARS
    assert len(row["last_note"]) > len(row["last_message"])


def test_only_the_last_message_is_kept():
    """Claude's session transcript holds the conversation; this holds one message."""
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "first")
    state = _say(state, "second")
    assert state.last_message == "second"


def test_a_huge_message_is_truncated_at_capture():
    """One agent must not be able to hold megabytes in the daemon."""
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "x" * (MESSAGE_CHARS * 3))
    assert len(state.last_message) <= MESSAGE_CHARS


def test_a_message_arriving_during_a_wait_is_still_kept():
    """The pending guard protects the status only. The words are the point."""
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    state = _say(state, "while you decide, here is the context")
    assert state.status == "awaiting-question"
    assert state.last_message == "while you decide, here is the context"


def test_the_row_shows_what_the_agent_last_said():
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "done with the tests")
    assert build_agent_row(state)["last_message"] == "done with the tests"


def test_the_row_message_is_one_short_line():
    """A table cell is one line, however the agent laid its message out."""
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), "first\nsecond " + "y" * 200)
    cell = build_agent_row(state)["last_message"]
    assert "\n" not in cell
    assert cell.startswith("first second")
    assert len(cell) <= MESSAGE_SUMMARY_CHARS


# --- the detail `mael agent show` renders ----------------------------------


def test_detail_is_a_superset_of_the_row():
    """``show`` and ``list`` must never disagree about the same agent.

    The pinned session is passed, because that is the field the two could
    disagree about: given none, both fall back and agree trivially.
    """
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    detail = build_agent_detail(state, "pinned")
    assert build_agent_row(state, "pinned").items() <= detail.items()
    assert detail["session"] == "pinned"


def test_detail_carries_every_option_with_its_description():
    """The options never reached the user before — that is the whole point."""
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    detail = build_agent_detail(state)
    question = detail["questions"][0]
    assert question["question"] == "Which colour do you prefer?"
    assert question["header"] == "Colour"
    assert question["multi_select"] is False
    assert [o["label"] for o in question["options"]] == ["Red", "Green", "Blue"]
    assert question["options"][1]["description"] == "Natural, calm, fresh."


def test_detail_names_the_waiting_tool_and_its_input():
    state = replay("permission-request.jsonl", stop_before_control=True)
    detail = build_agent_detail(state)
    assert detail["waiting_kind"] == "awaiting-permission"
    assert detail["waiting_tool"] == "WebFetch"
    assert detail["waiting_input"]["url"]
    assert detail["questions"] == []


def test_detail_reads_the_plan_the_request_carries():
    """``ExitPlanMode`` carries the plan in its input. Prefer it to any guess."""
    state = replay("plan-review-with-plan.jsonl", stop_before_control=True)
    detail = build_agent_detail(state)
    assert "## Verification" in detail["plan"]
    assert detail["plan"] == only_pending(state).input["plan"]
    assert detail["plan_file"].endswith(".md")


def test_detail_falls_back_to_the_last_message_when_the_request_is_bare():
    """A sandboxed plan write leaves an empty input, and the text in a message."""
    state = replay("plan-review.jsonl", stop_before_control=True)
    assert only_pending(state).input == {}
    detail = build_agent_detail(state)
    assert "Verification" in detail["plan"]
    assert detail["plan_file"] == ""


def test_detail_has_no_plan_when_the_wait_is_not_a_plan_review():
    state = replay("question-unanswered.jsonl", stop_before_control=True)
    assert build_agent_detail(state)["plan"] == ""


def test_the_handover_prompt_sends_the_agent_to_the_plan_file():
    """The file is the handover: the canonical copy, and no size limit.

    The framing matters as much as the path. An agent that does not know its
    context was cleared reads the plan as a reminder of a discussion it thinks
    it still holds, and skips the reading the plan assumes it already did.
    """
    prompt = build_plan_handover_prompt("/p/plan.md")
    assert "/p/plan.md" in prompt
    assert "fresh conversation" in prompt


def test_detail_shows_the_last_message_in_full():
    """A summary is a table's job. ``show`` is where the whole text belongs."""
    long_text = "y" * (MESSAGE_SUMMARY_CHARS * 4)
    state = _say(AgentState(agent_id="a1", cwd="/tmp/x"), long_text)
    assert build_agent_detail(state)["message"] == long_text


def test_detail_of_an_idle_agent_still_has_every_key():
    keys = set(build_agent_detail(AgentState(agent_id="a1", cwd="/tmp/x")))
    assert keys == set(build_agent_detail(replay("plan-review.jsonl")))


@pytest.mark.parametrize(
    "fixture",
    [
        None,
        "permission-request.jsonl",
        "question-unanswered.jsonl",
        "plan-review-with-plan.jsonl",
    ],
)
def test_the_wire_detail_frame_matches_the_daemons_detail(fixture):
    """A stand-in host builds its frame with ``detail_frame``; it must not drift.

    The same agent, holding one recorded ask or none, through both builders.
    """
    pending = (
        only_pending(replay(fixture, stop_before_control=True)) if fixture else None
    )
    state = AgentState(agent_id="a1", cwd="/w/alpha")
    if pending is not None:
        state = replace(
            state,
            own_pending={pending.request_id: pending},
            status=pending.wait_kind,
        )
    assert detail_frame("a1", "/w/alpha", pending) == build_agent_detail(state)


def test_an_interrupted_turn_ends_idle():
    """The child answers the interrupt, then closes the turn with an error result."""
    state = replay("interrupt.jsonl")
    assert state.status == IDLE
    assert state.own_pending == {}


def test_an_interrupt_while_waiting_clears_the_wait():
    """The denial the daemon sends first is what releases the blocked request."""
    state = replay("interrupt-while-waiting.jsonl")
    assert state.status == IDLE
    assert state.own_pending == {}


def test_a_cancelled_request_stops_being_pending():
    """The child withdrew the ask, so nothing can answer it any more."""
    state = replay("interrupt-while-waiting.jsonl", stop_before_control=True)
    cancel = {
        "type": "control_cancel_request",
        "request_id": only_pending(state).request_id,
    }
    state = apply_event(state, cancel)
    assert state.own_pending == {}
    assert state.status == PROCESSING


def test_a_cancel_for_another_request_is_ignored():
    before = replay("interrupt-while-waiting.jsonl", stop_before_control=True)
    after = apply_event(
        before, {"type": "control_cancel_request", "request_id": "other"}
    )
    assert after.own_pending == before.own_pending != {}
    assert after.status == before.status


def test_apply_event_stamps_each_event_with_its_seq_and_leaves_the_input_alone():
    """The stamp lives on the copy in ``recent``: the same dict goes to the child."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    events = [{"type": "rate_limit_event"}, {"type": "assistant"}, {"type": "result"}]
    for event in events:
        state = apply_event(state, event, now="2026-09-05T10:00:00Z")
    assert [e[SEQ_KEY] for e in state.recent] == [1, 2, 3]
    assert [e[TS_KEY] for e in state.recent] == ["2026-09-05T10:00:00Z"] * 3
    assert state.seq == 3
    assert all(SEQ_KEY not in event and TS_KEY not in event for event in events)


def test_an_event_with_no_clock_is_stamped_unstamped():
    """``now`` defaults to empty, so "we do not know when" stays representable."""
    state = apply_event(AgentState(agent_id="a1", cwd="/tmp/x"), {"type": "result"})
    assert state.recent[-1][TS_KEY] == ""


# --- when an event happened: its own clock, or ours ------------------------


def test_an_event_with_its_own_timestamp_keeps_it():
    """The resume rule. A ``--resume`` replays days-old turns through the live
    pump, so preferring the event's own clock is what stops one claiming it
    just happened."""
    state = apply_event(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        {"type": "assistant", "timestamp": "2026-09-04T09:15:00Z"},
        now="2026-09-05T22:00:00Z",
    )
    assert state.recent[-1][TS_KEY] == "2026-09-04T09:15:00Z"


def test_a_frame_with_no_timestamp_takes_the_receive_clock():
    """``control_request`` and friends only ever arrive live."""
    state = apply_event(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        {"type": "control_request", "request_id": "r1"},
        now="2026-09-05T22:00:00Z",
    )
    assert state.recent[-1][TS_KEY] == "2026-09-05T22:00:00Z"


def test_a_replayed_fixture_keeps_every_recorded_conversation_time():
    """A whole recorded stream, replayed with an absurd ``now``: every turn
    Claude timestamped keeps its own time, and nothing else invents one."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    # Pair by seq, not by position: a subagent event goes to a different ring,
    # so positional pairing would silently compare the wrong two events.
    raw: dict[int, dict] = {}
    for line in (FIXTURES / "normal-turn.jsonl").read_text().splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        state = apply_event(state, event, now="2099-01-01T00:00:00Z")
        raw[state.seq] = event
    own = [
        (e, raw[e[SEQ_KEY]]) for e in state.recent if raw[e[SEQ_KEY]].get("timestamp")
    ]
    assert own, "the fixture must carry timestamped turns"
    assert all(e[TS_KEY] == r["timestamp"] for e, r in own)
    borrowed = [e for e in state.recent if not raw[e[SEQ_KEY]].get("timestamp")]
    assert borrowed and all(e[TS_KEY] == "2099-01-01T00:00:00Z" for e in borrowed)


def test_an_ended_subagents_summary_carries_the_time_it_arrived():
    """A row shows ``last_message`` and ``last_message_at`` as a pair, and an
    ended subagent's message is its summary. The stamp must be the summary's,
    not that of the last thing it said before finishing."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    for line in (FIXTURES / "subagent-turn.jsonl").read_text().splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        # The notification carries no clock of its own, so it takes ours.
        now = (
            "2026-09-04T09:00:00Z"
            if event.get("subtype") == "task_notification"
            else ""
        )
        state = apply_event(state, event, now=now)
    sub = state.subagents["a1.1"]
    assert sub.summary
    [row] = build_subagent_rows(state)
    assert row["last_message"].startswith("`docs/dev` exists")
    assert row["last_message_at"] == "2026-09-04T09:00:00Z"


def test_last_message_at_moves_only_when_the_last_message_does():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    said = {
        "type": "assistant",
        "message": {"content": [{"type": "text", "text": "Done."}]},
        "timestamp": "2026-09-04T09:15:00Z",
    }
    state = apply_event(state, said, now="2026-09-05T22:00:00Z")
    assert state.last_message == "Done."
    assert state.last_message_at == "2026-09-04T09:15:00Z"
    state = apply_event(state, {"type": "result"}, now="2026-09-05T23:00:00Z")
    assert state.last_message_at == "2026-09-04T09:15:00Z"


# --- the permission mode, read off the stream ------------------------------


def test_init_carries_the_permission_mode():
    """Every recorded transcript's ``system``/``init`` names the mode it runs in."""
    assert replay("interrupt.jsonl").permission_mode == "auto"
    assert replay("plan-review-with-plan.jsonl").permission_mode == "plan"


def test_the_wire_word_default_reads_as_normal():
    """``default`` is claude's word for the mode maelstrom calls ``normal``."""
    assert replay("normal-turn.jsonl").permission_mode == "normal"


def test_a_status_event_changes_the_mode():
    """``plan-review.jsonl`` starts in plan and leaves it when the plan is approved."""
    state = replay("plan-review.jsonl", stop_before_control=True)
    assert state.permission_mode == "plan"
    assert replay("plan-review.jsonl").permission_mode == "normal"


def test_a_status_event_without_a_mode_leaves_the_mode_alone():
    state = AgentState(agent_id="a1", cwd="/tmp/x", permission_mode="auto")
    state = apply_event(state, {"type": "system", "subtype": "status", "status": None})
    assert state.permission_mode == "auto"


def test_the_row_carries_the_mode():
    assert build_agent_row(replay("interrupt.jsonl"))["mode"] == "auto"


def test_argv_omits_the_flag_for_normal():
    """`normal` is the absence of `--permission-mode`, not a value it takes."""
    assert "--permission-mode" not in build_agent_argv(permission_mode="normal")
    assert build_agent_argv(permission_mode="plan")[-2:] == [
        "--permission-mode",
        "plan",
    ]


# --- the usage windows, read off the stream --------------------------------


def test_a_rate_limit_event_records_both_windows():
    """``rate_limit_event`` is how the account's budget reaches the daemon.

    The percentages are the source's own: it quantises to whole percent, so
    ``0.07`` is 7% and nothing finer is available to round.
    """
    state = replay("normal-turn.jsonl")
    five_hour, seven_day = state.usage.five_hour, state.usage.seven_day
    assert five_hour is not None and seven_day is not None
    assert (five_hour.utilization, five_hour.resets_at) == (0.05, 1788241800)
    assert (seven_day.utilization, seven_day.resets_at) == (0.24, 1788480000)


def test_the_last_reading_wins():
    """A stream carries several. The freshest is the one the account is at."""
    state = replay("subagent-turn.jsonl")
    assert state.usage.five_hour.utilization == 0.45


def test_a_reading_is_stamped_with_when_it_was_seen():
    """A reading with no clock is stale the moment no agent is running, so
    the time it was taken travels with it rather than being inferred later."""
    state = apply_event(
        AgentState(agent_id="a1", cwd="/tmp/x"),
        {
            "type": "rate_limit_event",
            "rate_limit_info": {
                "unifiedWindows": {"five_hour": {"utilization": 0.5, "resetsAt": 1}}
            },
        },
        now="2026-09-11T10:00:00Z",
    )
    assert state.usage.at == "2026-09-11T10:00:00Z"


def test_an_event_without_windows_leaves_the_last_reading_standing():
    """A partial event is not news that the budget is empty."""
    state = replay("normal-turn.jsonl")
    state = apply_event(state, {"type": "rate_limit_event", "rate_limit_info": {}})
    assert state.usage.five_hour.utilization == 0.05


def test_an_event_carrying_one_window_leaves_the_other_standing():
    """The windows are reported together but need not be. A five-hour figure
    on its own says nothing about the week, so replacing the whole reading
    would blank a good seven-day one the moment the source sent one window."""
    state = replay("normal-turn.jsonl")
    state = apply_event(
        state,
        {
            "type": "rate_limit_event",
            "rate_limit_info": {
                "unifiedWindows": {"five_hour": {"utilization": 0.6, "resetsAt": 9}}
            },
        },
        now="2026-09-11T10:00:00Z",
    )
    assert state.usage.five_hour == UsageWindow(utilization=0.6, resets_at=9)
    assert state.usage.seven_day == UsageWindow(utilization=0.24, resets_at=1788480000)
    assert state.usage.at == "2026-09-11T10:00:00Z"


def test_a_stream_with_no_reading_has_no_usage():
    """Nothing to say is said as nothing, never as zero."""
    state = replay("interrupt.jsonl")
    assert state.usage.five_hour is None
    assert state.usage.seven_day is None


def test_a_rate_limit_event_does_not_disturb_the_status():
    """It is a fact about the account, not about what this agent is doing."""
    state = replay("normal-turn.jsonl")
    assert state.status == IDLE


# --- the stopped listing ----------------------------------------------------


def _meta(**kw) -> TranscriptMeta:
    fields = {
        "session_id": "s1",
        "cwd": Path("/w/alpha"),
        "branch": "feat/x",
        "label": "Improve plan mode",
        "modified_at": 1_000.0,
    }
    fields.update(kw)
    return TranscriptMeta(**fields)


def _spec(session_id: str, **kw) -> AgentSpec:
    fields = {
        "agent_id": session_id,
        "cwd": "/w/alpha",
        "session_id": session_id,
        "status": SPEC_STOPPED,
    }
    fields.update(kw)
    return AgentSpec(**fields)


def _specs(*session_ids: str) -> dict[str, AgentSpec]:
    """A record per session, which is what makes each one resumable."""
    return {session_id: _spec(session_id) for session_id in session_ids}


def test_a_stopped_row_names_the_agent_it_would_resume():
    """The id is the whole point: ``mael agent resume`` cannot be typed without it."""
    row = build_stopped_row(_meta(), _spec("s1", agent_id="a1"), now=1_060.0)
    assert row["id"] == "a1"
    assert row["session"] == "s1"
    assert row["cwd"] == "/w/alpha"
    assert row["branch"] == "feat/x"
    assert row["label"] == "Improve plan mode"


def test_a_record_supplies_the_model_and_permission_mode():
    """These are unrecoverable from a transcript, so the record is why it is kept."""
    spec = AgentSpec(
        agent_id="s1",
        cwd="/w/alpha",
        session_id="s1",
        model="opus",
        permission_mode="auto",
        status=SPEC_STOPPED,
    )
    row = build_stopped_row(_meta(), spec, now=1_000.0)
    assert row["model"] == "opus"
    assert row["mode"] == "auto"


def test_a_stopped_row_reports_how_long_ago_the_session_last_wrote():
    row = build_stopped_row(_meta(modified_at=1_000.0), _spec("s1"), now=1_000.0 + 7200)
    assert row["age"] == "2h"


def test_stopped_rows_drop_a_session_that_is_still_live():
    """Two children on one transcript fight, and ``resume`` refuses one for it."""
    rows = build_stopped_rows(
        [_meta(session_id="s1"), _meta(session_id="s2")],
        _specs("s1", "s2"),
        {"s1"},
        set(),
        now=1_000.0,
    )
    assert [row["id"] for row in rows] == ["s2"]


def test_stopped_rows_keep_a_session_that_only_shares_a_worktree():
    """One PR per parent means siblings share a worktree; that is not the same session."""
    rows = build_stopped_rows(
        [_meta(session_id="s1")], _specs("s1"), {"other"}, set(), now=1_000.0
    )
    assert [row["id"] for row in rows] == ["s1"]


def test_stopped_rows_drop_a_hand_started_session_running_in_the_same_cwd():
    """A bare ``claude`` reports no session id, so the cwd is the only key left.

    Its transcript is on disk all the same. Without this it would be offered for
    resume while its own process is still writing to it.
    """
    rows = build_stopped_rows(
        [_meta(session_id="s1"), _meta(session_id="s2", cwd=Path("/w/bravo"))],
        _specs("s1", "s2"),
        set(),
        {Path("/w/alpha")},
        now=1_000.0,
    )
    assert [row["id"] for row in rows] == ["s2"]


def test_stopped_rows_merge_a_record_and_a_transcript_for_one_session():
    """A record and a transcript for the same session are one resumable thing."""
    spec = AgentSpec(
        agent_id="s1",
        cwd="/w/alpha",
        session_id="s1",
        model="opus",
        status=SPEC_STOPPED,
    )
    rows = build_stopped_rows(
        [_meta(session_id="s1")],
        {"s1": spec},
        set(),
        set(),
        now=1_000.0,
    )
    assert len(rows) == 1
    assert rows[0]["model"] == "opus"


def test_stopped_rows_are_newest_first():
    """A listing to pick a resume from wants what was just stopped at the top."""
    rows = build_stopped_rows(
        [
            _meta(session_id="old", modified_at=1.0),
            _meta(session_id="new", modified_at=9.0),
        ],
        _specs("old", "new"),
        set(),
        set(),
        now=10.0,
    )
    assert [row["id"] for row in rows] == ["new", "old"]


def test_stopped_rows_drop_a_session_with_no_record():
    """A resume reads the record, so a session without one cannot be resumed.

    Its transcript is on disk and ``claude --resume`` would replay it, but
    ``_resume`` needs the model, permission mode and env the record holds.
    Listing one offers a resume that can only fail with ``no such agent``.
    """
    rows = build_stopped_rows(
        [_meta(session_id="kept"), _meta(session_id="orphan")],
        _specs("kept"),
        set(),
        set(),
        now=1_000.0,
    )
    assert [row["id"] for row in rows] == ["kept"]


# --- subagents: a parented event is a stream of its own -----------------------


def _parented(parent_id: str, text: str, **extra) -> dict:
    """One ``assistant`` text event a subagent produced."""
    return {
        "type": "assistant",
        "message": {"content": [{"type": "text", "text": text}]},
        "parent_tool_use_id": parent_id,
        "task_description": extra.pop("description", "a task"),
        **extra,
    }


def _agent_call(tool_use_id: str, **extra) -> dict:
    """One ``assistant`` event carrying an ``Agent`` tool call."""
    return {
        "type": "assistant",
        "message": {
            "content": [
                {"type": "tool_use", "id": tool_use_id, "name": "Agent", "input": {}}
            ]
        },
        "parent_tool_use_id": None,
        **extra,
    }


def _notification(tool_use_id: str, status: str = "completed", summary: str = "done"):
    return {
        "type": "system",
        "subtype": "task_notification",
        "task_id": "t",
        "tool_use_id": tool_use_id,
        "status": status,
        "summary": summary,
    }


def test_the_parent_ring_holds_none_of_its_subagents_events():
    """What the parent said and did, and nothing a subagent did."""
    state = replay("subagent-turn.jsonl")
    assert all(e.get("parent_tool_use_id") is None for e in state.recent)
    raw = (FIXTURES / "subagent-turn.jsonl").read_text().splitlines()
    parent_lines = [
        line for line in raw if json.loads(line).get("parent_tool_use_id") is None
    ]
    assert state.seq == len(parent_lines)
    assert [e[SEQ_KEY] for e in state.recent] == list(range(1, state.seq + 1))


def test_the_parents_last_message_is_never_a_subagents():
    state = replay("subagent-turn.jsonl", stop_before_control=False)
    # The subagent speaks between the Agent call and its result; the parent's
    # own last words are what the row shows.
    assert "docs/dev" in state.last_message
    assert state.last_message.startswith("The subagent")


def test_a_subagent_opens_under_a_dotted_id_with_its_description():
    state = replay("subagent-turn.jsonl")
    sub = state.subagents["a1.1"]
    assert sub.description == "List and summarise docs/dev"
    assert sub.subagent_type == "Explore"
    assert sub.tool_use_id == "toolu_01GYXSgBQ1wcW9LA8SSvM5uJ"


def test_a_subagent_ring_carries_its_own_seq():
    sub = replay("subagent-turn.jsonl").subagents["a1.1"]
    assert all(e.get("parent_tool_use_id") == sub.tool_use_id for e in sub.recent)
    assert [e[SEQ_KEY] for e in sub.recent] == list(range(1, sub.seq + 1))
    assert sub.seq == len(sub.recent) > 0


def test_a_subagent_runs_until_its_notification_then_carries_the_summary():
    raw = (FIXTURES / "subagent-turn.jsonl").read_text().splitlines()
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    for line in raw:
        event = json.loads(line)
        if event.get("subtype") == "task_notification":
            assert state.subagents["a1.1"].status == SUB_RUNNING
            assert state.subagents["a1.1"].summary == ""
        state = apply_event(state, event)
    sub = state.subagents["a1.1"]
    assert sub.status == SUB_COMPLETED
    assert sub.summary.startswith("`docs/dev` exists")
    assert "docs/dev" in sub.last_message


def test_a_subagents_last_message_is_what_it_last_said():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "looking"))
    state = apply_event(state, _parented("t1", "found it"))
    assert state.subagents["a1.1"].last_message == "found it"
    assert state.last_message == ""


def test_a_second_subagent_is_dot_two():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "one"))
    state = apply_event(state, _parented("t2", "two"))
    assert list(state.subagents) == ["a1.1", "a1.2"]
    assert state.subagents["a1.2"].tool_use_id == "t2"


def test_an_unseen_id_opens_a_subagent_named_by_the_frame():
    """No ``task_started`` came, so the frame's own description is all there is."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t9", "hi", description="Find the tests"))
    sub = state.subagents["a1.1"]
    assert sub.description == "Find the tests"
    assert sub.seq == 1


def test_a_parented_event_after_the_end_reopens_the_subagent():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "one"))
    state = apply_event(state, _notification("t1"))
    assert state.subagents["a1.1"].status == SUB_COMPLETED
    state = apply_event(state, _parented("t1", "more"))
    assert state.subagents["a1.1"].status == SUB_RUNNING
    assert state.subagents["a1.1"].seq == 2
    assert list(state.subagents) == ["a1.1"]


def test_a_failed_or_stopped_notification_is_kept_as_such():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "one"))
    state = apply_event(state, _parented("t2", "two"))
    state = apply_event(state, _notification("t1", "failed", "boom"))
    state = apply_event(state, _notification("t2", "stopped", ""))
    assert state.subagents["a1.1"].status == SUB_FAILED
    assert state.subagents["a1.1"].summary == "boom"
    assert state.subagents["a1.2"].status == SUB_STOPPED


def test_a_notification_for_no_known_subagent_is_ignored():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _notification("nope"))
    assert state.subagents == {}


def test_a_background_shell_task_is_not_a_subagent():
    """``subagent-background.jsonl`` has a ``local_bash`` task inside the subagent."""
    state = replay("subagent-background.jsonl")
    assert list(state.subagents) == ["a1.1"]


def test_a_backgrounded_subagent_outlives_the_parents_tool_result():
    """The parent's ``tool_result`` arrives at launch, so it must not end anything."""
    raw = (FIXTURES / "subagent-background.jsonl").read_text().splitlines()
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    seq_at_result = None
    for line in raw:
        event = json.loads(line)
        state = apply_event(state, event)
        # The first turn ends while the subagent runs; a second turn reports
        # its summary once the notification wakes the parent.
        if event.get("type") == "result" and seq_at_result is None:
            assert state.subagents["a1.1"].status == SUB_RUNNING
            seq_at_result = state.subagents["a1.1"].seq
    assert seq_at_result is not None
    assert state.subagents["a1.1"].seq > seq_at_result
    assert state.subagents["a1.1"].status == SUB_COMPLETED


#: The two background tasks in ``subagent-background.jsonl``, by ``tool_use_id``.
TASK_NAMES = {
    "toolu_01Psu3ew4jVXe96yarRAujE5": "subagent ends",
    "toolu_015penBXps91JNaUmB5hKzj3": "shell ends",
}


def test_a_turn_that_ends_under_a_running_subagent_is_delegating():
    """The row says ``delegating`` until the subagent's notification, then ``idle``.

    The fixture's ``local_bash`` notification arrives first, and changes nothing.
    """
    raw = (FIXTURES / "subagent-background.jsonl").read_text().splitlines()
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    seen = []
    for line in raw:
        event = json.loads(line)
        state = apply_event(state, event)
        if event.get("type") == "result":
            seen.append(("result", build_agent_row(state)["state"]))
        elif event.get("subtype") == "task_notification":
            task = TASK_NAMES[event["tool_use_id"]]
            seen.append((task, build_agent_row(state)["state"]))
    assert seen == [
        ("result", "delegating"),
        ("shell ends", "delegating"),
        ("subagent ends", "idle"),
        ("result", "idle"),
    ]
    # The reducer's own status stays idle: the row derives the word.
    assert state.status == IDLE


def _task_started(tool_use_id: str, task_type: str, task_id: str = "t") -> dict:
    return {
        "type": "system",
        "subtype": "task_started",
        "task_id": task_id,
        "tool_use_id": tool_use_id,
        "description": "a task",
        "task_type": task_type,
    }


#: The one shell ``bash-background.jsonl`` runs in the background.
SLEEP_SHELL = {"id": "bbs1cjtq4", "description": "Sleep 15 seconds then print done"}


def test_a_turn_that_ends_under_a_background_shell_is_background():
    """The row says ``background`` and lists the shell until the snapshot drops it.

    The fixture's foreground ``ls`` raises no task, so it is never listed.
    """
    raw = (FIXTURES / "bash-background.jsonl").read_text().splitlines()
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    seen = []
    for line in raw:
        event = json.loads(line)
        state = apply_event(state, event)
        if event.get("type") == "result":
            label = "result"
        elif event.get("subtype") == "background_tasks_changed":
            label = "changed"
        else:
            continue
        row = build_agent_row(state)
        seen.append((label, row["state"], row["background"]))
    assert seen == [
        ("changed", PROCESSING, [SLEEP_SHELL]),
        ("result", "background", [SLEEP_SHELL]),
        ("changed", IDLE, []),
        ("result", IDLE, []),
    ]
    assert state.status == IDLE


def _tasks_changed(*tasks: tuple[str, str]) -> dict:
    return {
        "type": "system",
        "subtype": "background_tasks_changed",
        "tasks": [
            {"task_id": task_id, "task_type": task_type, "description": "a task"}
            for task_id, task_type in tasks
        ],
    }


def test_a_running_subagent_outranks_a_background_shell():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _task_started("t1", "local_agent", task_id="task-1"))
    state = apply_event(
        state, _tasks_changed(("task-1", "local_agent"), ("b1", "local_bash"))
    )
    state = apply_event(state, {"type": "result"})
    row = build_agent_row(state)
    # The subagent has a row of its own, so the list holds the shell alone.
    assert (row["state"], row["background"]) == (
        "delegating",
        [{"id": "b1", "description": "a task"}],
    )


def test_a_new_turn_keeps_the_shell_that_still_runs():
    """``init`` opens every turn, so it must not clear the set: a user message
    sent while the shell runs would drop it."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _tasks_changed(("b1", "local_bash")))
    state = apply_event(state, {"type": "result"})
    state = apply_event(state, {"type": "system", "subtype": "init"})
    state = apply_event(state, {"type": "result"})
    row = build_agent_row(state)
    assert (row["state"], row["background"]) == (
        "background",
        [{"id": "b1", "description": "a task"}],
    )


def test_an_exited_agent_holds_no_background_shell():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _tasks_changed(("b1", "local_bash")))
    state = mark_exited(state, 0)
    assert build_agent_row(state)["background"] == []


def test_a_subagents_ask_outranks_delegating_until_it_is_answered():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _task_started("t1", "local_agent", task_id="task-1"))
    state = apply_event(state, {"type": "result"})
    ask = {
        "type": "control_request",
        "request_id": "r1",
        "request": {
            "subtype": "can_use_tool",
            "tool_name": "WebFetch",
            "input": {},
            "agent_id": "task-1",
        },
    }
    state = apply_event(state, ask)
    assert build_agent_row(state)["state"] == AWAITING_PERMISSION
    answer = {"type": "control_response", "response": {"request_id": "r1"}}
    state = apply_event(state, answer)
    assert build_agent_row(state)["state"] == "delegating"


def test_a_subagent_of_a_subagent_is_dot_one_dot_one():
    """The ring holding the spawning call decides the level, not the tool name."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _agent_call("outer"))
    state = apply_event(state, _agent_call("inner", parent_tool_use_id="outer"))
    state = apply_event(state, _parented("inner", "deep"))
    assert list(state.subagents) == ["a1.1", "a1.1.1"]
    assert state.subagents["a1.1.1"].seq == 1
    assert state.subagents["a1.1"].seq == 1  # the inner call only


def test_task_started_opens_the_subagent_before_it_speaks():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    started = {
        "type": "system",
        "subtype": "task_started",
        "task_id": "t",
        "tool_use_id": "t1",
        "description": "Scan the docs",
        "subagent_type": "Explore",
        "task_type": "local_agent",
    }
    state = apply_event(state, started)
    sub = state.subagents["a1.1"]
    assert sub.status == SUB_RUNNING
    assert sub.description == "Scan the docs"
    assert sub.seq == 0
    # And the parent's ring kept the system event, as it keeps any other.
    assert state.recent[-1]["subtype"] == "task_started"


def test_past_the_limit_the_oldest_finished_subagent_goes_and_no_ordinal_returns():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    for n in range(SUBAGENT_LIMIT):
        state = apply_event(state, _parented(f"t{n}", "x"))
    # The first stays running; the second finished, so it is the one to go.
    state = apply_event(state, _notification("t1"))
    state = apply_event(state, _parented("t-new", "y"))
    assert len(state.subagents) == SUBAGENT_LIMIT
    assert "a1.2" not in state.subagents
    assert "a1.1" in state.subagents
    assert state.subagents[f"a1.{SUBAGENT_LIMIT + 1}"].tool_use_id == "t-new"


def test_an_evicted_subagent_that_speaks_again_comes_back_under_its_old_id():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    for n in range(SUBAGENT_LIMIT):
        state = apply_event(state, _parented(f"t{n}", "x"))
    state = apply_event(state, _notification("t1"))
    state = apply_event(state, _parented("t-new", "y"))
    assert "a1.2" not in state.subagents
    state = apply_event(state, _parented("t1", "again"))
    assert state.subagents["a1.2"].tool_use_id == "t1"
    assert state.subagents["a1.2"].seq == 1


def test_a_permission_a_subagent_asks_for_names_the_subagent():
    """The wait is the subagent's; the parent still reports it.

    The reply goes to the parent's pipe, so a user looking at the parent has
    to see that something under it is blocked. A parent reading `processing`
    while a subagent waits is the failure this whole mechanism exists to stop.
    """
    state = replay("subagent-permission.jsonl", stop_before_control=True)
    assert state.own_pending == {}, "the wait belongs to the subagent"
    assert state.subagents["a1.1"].pending
    row = build_agent_row(state)
    assert row["state"] == "awaiting-permission"
    assert row["waiting_on"] == "https://example.com"


def test_a_permission_the_parent_asks_for_names_no_subagent():
    state = replay("permission-request.jsonl", stop_before_control=True)
    assert only_pending(state).subagent == ""


def test_mark_exited_leaves_the_subagents_alone():
    state = replay("subagent-turn.jsonl")
    before = state.subagents
    assert mark_exited(state, 0).subagents == before


# --- the rows and detail a subagent renders as ------------------------------


def test_a_top_level_row_has_no_parent_and_no_description():
    row = build_agent_row(AgentState(agent_id="a1", cwd="/tmp/x"))
    assert row["parent"] == ""
    assert row["description"] == ""


def test_subagent_rows_take_the_row_shape_under_the_parent():
    state = replay("subagent-turn.jsonl")
    [row] = build_subagent_rows(state)
    last_message = row.pop("last_message")
    assert row == {
        "id": "a1.1",
        "parent": "a1",
        "description": "List and summarise docs/dev",
        "state": "exited(0)",
        "session": "67abe140-d302-472e-aae5-99d423dfa180",
        "cwd": "/tmp/x",
        "pid": None,
        "model": "claude-opus-5",
        "mode": "auto",
        "waiting_on": "",
        "last_message_at": "",
        # A subagent writes no note, for the reason it mints no document.
        "last_note": "",
        "last_note_at": "",
        # The parent's dollars: the host reports one figure per session.
        "cost": "",
        # Its own spend, summed off its assistant events. Not in the parent's
        # `tokens`, which covers the parent's own requests alone.
        "tokens": 52443,
        # A subagent of a subagent is counted on the top-level agent's row.
        "subagent_tokens": {
            "input": 0,
            "output": 0,
            "cache_read": 0,
            "cache_creation": 0,
            "total": 0,
        },
        # Its context is the parent's prompt, which the parent's row reports.
        "context_tokens": 0,
        "last_request_at": "",
        # The parent's snapshot lists the parent's shells only.
        "background": [],
    }
    assert last_message.startswith("`docs/dev` exists")
    assert "\n" not in last_message
    assert set(row) | {"last_message"} == set(build_agent_row(state))


def test_a_running_subagent_row_is_processing_and_shows_its_last_words():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "reading the docs"))
    [row] = build_subagent_rows(state)
    assert row["state"] == "processing"
    assert row["last_message"] == "reading the docs"


def test_an_ended_subagent_row_shows_its_summary_over_its_last_words():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "still working"))
    state = apply_event(state, _notification("t1", "completed", "the answer"))
    [row] = build_subagent_rows(state)
    assert row["last_message"] == "the answer"
    assert build_subagent_detail(state, "a1.1")["message"] == "the answer"


def test_a_failed_or_stopped_subagent_row_is_exited_one():
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "one"))
    state = apply_event(state, _parented("t2", "two"))
    state = apply_event(state, _notification("t1", "failed", "boom"))
    state = apply_event(state, _notification("t2", "stopped", ""))
    rows = build_subagent_rows(state)
    assert [r["state"] for r in rows] == ["exited(1)", "exited(1)"]
    # A summary wins; without one the last words stand.
    assert [r["last_message"] for r in rows] == ["boom", "two"]


def test_the_parents_detail_lists_its_subagents():
    state = replay("subagent-turn.jsonl")
    detail = build_agent_detail(state)
    assert [r["id"] for r in detail["subagents"]] == ["a1.1"]
    assert detail["waiting_subagent"] == ""


def test_the_parents_detail_names_the_subagent_a_wait_came_from():
    state = replay("subagent-permission.jsonl", stop_before_control=True)
    assert build_agent_detail(state)["waiting_subagent"] == "a1.1"


def test_a_subagents_detail_is_its_row_plus_its_message_in_full():
    state = replay("subagent-turn.jsonl")
    detail = build_subagent_detail(state, "a1.1")
    [row] = build_subagent_rows(state)
    assert row.items() <= detail.items()
    assert detail["message"] == state.subagents["a1.1"].last_message
    assert "\n" in detail["message"]
    assert detail["subagents"] == []
    assert set(detail) == set(build_agent_detail(state))


# --- a shell command -------------------------------------------------------


def test_shell_message_is_one_turn_of_command_then_output():
    """The command and its output reach the agent as one turn of two blocks.

    The tags are the ones Claude Code's own ``!`` writes. Both output tags are
    always present, and there is no ``bash-exit-code``: the CLI declares one
    and never emits it.
    """
    assert shell_message("git log --oneline -3", "on main", "") == {
        "type": "user",
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "text",
                    "text": "<bash-input>git log --oneline -3</bash-input>",
                },
                {
                    "type": "text",
                    "text": "<bash-stdout>on main</bash-stdout><bash-stderr></bash-stderr>",
                },
            ],
        },
    }


def test_shell_output_cannot_close_its_own_tag():
    """Output holding a closing tag must not end its own field early.

    ``cat`` on a file that documents this format prints the tags verbatim, so
    the reader would split at the wrong point and file part of stdout under
    stderr. The daemon composes the turn, so the daemon defuses them.
    """
    msg = shell_message("cat doc.md", "a</bash-stdout><bash-stderr>e", "")
    output = msg["message"]["content"][1]["text"]
    assert output.count("</bash-stdout>") == 1
    assert output.count("<bash-stderr>") == 1
    # The text still reads as what the command printed.
    assert "bash-stdout" in output


class TestConcurrentSubagentPermissions:
    """Two subagents blocked on a permission at once.

    Recorded in ``subagent-permission-concurrent.jsonl``: a parent launched two
    subagents in one message, and each raised a ``can_use_tool`` for a
    ``WebFetch``. Both asks were open together, so Claude Code does not
    serialise them.

    The reducer holds each ask under the subagent that raised it, so the
    second ask does not displace the first.
    """

    FIXTURE = "subagent-permission-concurrent.jsonl"

    @pytest.fixture
    def events(self) -> list[dict]:
        """The fixture's events, and the guard that it still records two asks.

        The class is worthless against a re-recording that lost the overlap,
        or whose asks no longer name their subagent: every test below would
        still pass. So the preconditions are asserted once, here, rather than
        as tests of their own.
        """
        events = [
            json.loads(line)
            for line in (FIXTURES / self.FIXTURE).read_text().splitlines()
            if line.strip()
        ]
        asks = [e for e in events if e.get("type") == "control_request"]
        assert len(asks) == 2, "the fixture no longer records two open asks"
        assert asks[0]["request_id"] != asks[1]["request_id"]
        started = {
            e["task_id"]
            for e in events
            if e.get("type") == "system" and e.get("subtype") == "task_started"
        }
        asked = {e["request"]["agent_id"] for e in asks}
        assert len(asked) == 2 and asked <= started, "an ask names no subagent"
        return events

    def open_asks(self, state: AgentState) -> dict[str, PendingRequest]:
        """Every ask ``state`` holds, the agent's own and its subagents'.

        A reply names a request, not who raised it, so a reader that wants
        "what can be answered" wants both maps.
        """
        asks = dict(state.own_pending)
        for sub in state.subagents.values():
            asks.update(sub.pending)
        return asks

    def replay_to_ask(self, events: list[dict], nth: int) -> AgentState:
        """The state just after the ``nth`` ``can_use_tool`` of ``events``."""
        state = AgentState(agent_id="a1", cwd="/tmp/x")
        seen = 0
        for event in events:
            state = apply_event(state, event)
            if event.get("type") == "control_request":
                seen += 1
                if seen == nth:
                    break
        return state

    def test_the_second_ask_does_not_displace_the_first(self, events):
        """Both waits are held, so either can still be answered."""
        asks = [e["request_id"] for e in events if e.get("type") == "control_request"]
        first = self.replay_to_ask(events, 1)
        assert list(self.open_asks(first)) == asks[:1]

        second = self.replay_to_ask(events, 2)
        assert list(self.open_asks(second)) == asks, "the first wait was displaced"

    def test_answering_one_leaves_the_other_answerable(self, events):
        """The point of the change: one answer releases one subagent.

        The fixture answers only the second ask. The first must survive as a
        wait the user can still act on, rather than being cleared with it.
        """
        answered = {
            e["response"]["request_id"]
            for e in events
            if e.get("type") == "control_response"
        }
        asked = [e["request_id"] for e in events if e.get("type") == "control_request"]
        unanswered = [r for r in asked if r not in answered]
        assert unanswered, "the fixture answers every ask"

        state = AgentState(agent_id="a1", cwd="/tmp/x")
        for event in events:
            state = apply_event(state, event)
        assert list(self.open_asks(state)) == unanswered
        assert state.subagents["a1.1"].pending, "the unanswered ask was cleared with it"

    def test_each_ask_is_attributed_to_the_subagent_that_raised_it(self, events):
        """``agent_id`` names the subagent, so a ring scan is not needed.

        A recording of a parent carries no parented events, so the subagent
        rings hold no ``tool_use`` block to scan. The ask says whose it is.
        """
        first = self.replay_to_ask(events, 1)
        assert [p.subagent for p in self.open_asks(first).values()] == ["a1.1"]

        second = self.replay_to_ask(events, 2)
        assert [p.subagent for p in self.open_asks(second).values()] == ["a1.1", "a1.2"]

    def test_an_evicted_subagent_is_not_named(self, events):
        """``subagent_tasks`` outlives eviction, as ``subagent_ids`` does.

        A dotted id whose state has gone names no stream a reader could open,
        so the ask reads as the parent's own rather than pointing at nothing.
        """
        state = self.replay_to_ask(events, 1)
        assert [p.subagent for p in self.open_asks(state).values()] == ["a1.1"]

        # Evict the subagent the ask named, keeping the task map.
        gone = replace(state, subagents={})
        again = apply_event(
            gone,
            {
                "type": "control_request",
                "request_id": "r-late",
                "request": {
                    "subtype": "can_use_tool",
                    "tool_name": "WebFetch",
                    "agent_id": next(iter(state.subagent_tasks)),
                },
            },
        )
        assert again.own_pending["r-late"].subagent == ""

    def test_each_subagents_wait_is_its_own(self, events):
        """The wait is recorded on the subagent that raised it.

        A subagent has no process, so the reply still goes to the parent. The
        record is the subagent's, which is what lets its row say what it waits
        on rather than looking merely busy.
        """
        asks = [e["request_id"] for e in events if e.get("type") == "control_request"]
        state = self.replay_to_ask(events, 2)
        assert list(state.subagents["a1.1"].pending) == asks[:1]
        assert list(state.subagents["a1.2"].pending) == asks[1:]

    def test_a_waiting_subagents_row_says_what_it_waits_on(self, events):
        """`processing` would read as busy, and hide a subagent that is stuck."""
        state = self.replay_to_ask(events, 2)
        rows = {r["id"]: r for r in build_subagent_rows(state)}
        assert rows["a1.1"]["state"] == AWAITING_PERMISSION
        assert rows["a1.1"]["waiting_on"] == "https://example.com"
        assert rows["a1.2"]["state"] == AWAITING_PERMISSION

    def test_a_notified_subagent_stops_advertising_its_wait(self, events):
        """An ended subagent holds nothing a reply could reach.

        Claude Code should not notify a blocked subagent, but a wait left on
        an `exited` row would be advertised for ever and answerable never.
        """
        state = self.replay_to_ask(events, 2)
        assert state.subagents["a1.1"].pending
        ended = apply_event(
            state,
            {
                "type": "system",
                "subtype": "task_notification",
                "tool_use_id": state.subagents["a1.1"].tool_use_id,
                "status": "completed",
                "summary": "done",
            },
        )
        assert ended.subagents["a1.1"].pending == {}

    def test_a_waiting_subagents_detail_names_the_request(self, events):
        """`show` on the dotted id is how a user learns what to answer."""
        state = self.replay_to_ask(events, 1)
        detail = build_subagent_detail(state, "a1.1")
        [ask] = state.subagents["a1.1"].pending.values()
        assert detail["request_id"] == ask.request_id
        assert detail["waiting_kind"] == AWAITING_PERMISSION
        assert detail["waiting_tool"] == "WebFetch"
        # The asker is this subagent, so it names no other.
        assert detail["waiting_subagent"] == ""

    def test_a_dead_agent_does_not_report_a_subagents_wait(self, events):
        """An exited agent answers nothing, whoever was waiting under it.

        `mark_exited` clears the agent's own asks. A subagent's would
        otherwise still be reported, so a dead agent would render as
        answerable and every reply to it be refused.
        """
        state = self.replay_to_ask(events, 2)
        assert build_agent_row(state)["state"] == AWAITING_PERMISSION
        dead = mark_exited(state, 1)
        row = build_agent_row(dead)
        assert row["state"] == "exited(1)"
        assert row["waiting_on"] == ""

    def test_both_subagents_are_known_even_so(self, events):
        """The subagents themselves open fine; only the wait loses them."""
        state = AgentState(agent_id="a1", cwd="/tmp/x")
        for event in events:
            state = apply_event(state, event)
        assert sorted(state.subagents) == ["a1.1", "a1.2"]


class TestNestedSubagentPermission:
    """A subagent of a subagent asking for a permission.

    Recorded in ``subagent-permission-nested.jsonl``. The claim under test is
    the one the findings document rests on: ``agent_id`` names a nested
    subagent as exactly as it names a direct one.
    """

    FIXTURE = "subagent-permission-nested.jsonl"

    @pytest.fixture
    def events(self) -> list[dict]:
        """The fixture's events, and the guard that its ask is a nested one.

        ``agent_id`` must match the ``task_started`` of the deeper subagent,
        the one the subagent spawned rather than the parent.
        """
        events = [
            json.loads(line)
            for line in (FIXTURES / self.FIXTURE).read_text().splitlines()
            if line.strip()
        ]
        started = {
            e["task_id"]: e
            for e in events
            if e.get("type") == "system" and e.get("subtype") == "task_started"
        }
        [ask] = [e for e in events if e.get("type") == "control_request"]
        asked = ask["request"]["agent_id"]
        assert asked in started, "the ask names no subagent"
        assert started[asked]["spawn_depth"] == 2, "the ask is not a nested one"
        return events

    def test_the_ask_lands_under_the_nested_subagent(self, events):
        """The reducer files the ask under the subagent ``agent_id`` names."""
        state = AgentState(agent_id="a1", cwd="/tmp/x")
        for event in events:
            state = apply_event(state, event)
            if event.get("type") == "control_request":
                nested = state.subagent_tasks[event["request"]["agent_id"]]
                break
        [(owner, sub)] = [(k, v) for k, v in state.subagents.items() if v.pending]
        [ask] = sub.pending.values()
        assert owner == ask.subagent == nested
        assert state.own_pending == {}


# --- a subagent's own token spend -------------------------------------------


#: The three distinct ``message.id``s ``subagent-turn.jsonl`` records for its
#: subagent, and what each one's ``usage`` sums to. Written out so the dedupe
#: test asserts against a hand-computed figure rather than against the code.
SUBAGENT_MESSAGE_TOTALS = {
    "msg_011Cei5jmMBbMcC1qqp5ZfNo": 2 + 1 + 0 + 15497,
    "msg_011Cei5n4RuBMYpWMSQfNRjD": 2 + 2 + 15497 + 799,
    "msg_011Cei5oVSq2kiUHPPLFMiUY": 2 + 1 + 16296 + 4344,
}


def test_a_subagents_assistant_events_are_counted_once_per_message_id():
    """The load-bearing rule: two blocks of one request are one reading.

    The fixture records five ``assistant`` events for three requests, because
    a text block and a tool_use block of the same request each carry the whole
    ``usage``. Summing the events would count two of the three twice.
    """
    state = replay("subagent-turn.jsonl")
    assert state.subagents["a1.1"].tokens.total == sum(SUBAGENT_MESSAGE_TOTALS.values())


def test_a_subagents_tokens_and_its_parents_are_disjoint():
    """Neither figure holds the other, so the cumulative total is their sum.

    The parent's ``result`` reports only its own requests — a subagent emits
    no ``result`` at all. Both figures are hand-computed off the fixture.
    """
    state = replay("subagent-turn.jsonl")
    assert state.total_tokens == 4 + 12198 + 39691 + 528
    assert state.subagent_tokens.total == 52443


def test_a_later_reading_of_one_message_id_replaces_the_earlier_one():
    """A partial block reports a low ``output_tokens``; the final block is real."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    state = apply_event(state, _parented("t1", "working"))
    partial = _subagent_usage("t1", "msg_1", output_tokens=1)
    final = _subagent_usage("t1", "msg_1", output_tokens=500)
    state = apply_event(state, partial)
    state = apply_event(state, final)
    assert state.subagents["a1.1"].tokens.output == 500
    assert state.subagent_tokens.output == 500


def test_an_evicted_subagents_tokens_stay_on_the_parent():
    """``SUBAGENT_LIMIT`` drops the state; the tokens it spent were still spent."""
    state = AgentState(agent_id="a1", cwd="/tmp/x")
    for n in range(SUBAGENT_LIMIT + 1):
        state = apply_event(state, _parented(f"t{n}", "working"))
        state = apply_event(
            state, _subagent_usage(f"t{n}", f"msg_{n}", output_tokens=10)
        )
        # Only a finished subagent is evicted, so each one ends before the
        # next opens.
        state = apply_event(state, _notification(f"t{n}", "completed", "done"))
    assert len(state.subagents) == SUBAGENT_LIMIT
    assert "a1.1" not in state.subagents
    assert state.subagent_tokens.output == (SUBAGENT_LIMIT + 1) * 10


def test_an_agent_row_splits_its_own_tokens_from_its_subagents():
    state = replay("subagent-turn.jsonl")
    row = build_agent_row(state)
    # The existing key is unchanged: it is the agent's own, as it always was.
    assert row["tokens"] == state.total_tokens
    assert row["subagent_tokens"]["total"] == 52443


def test_a_subagent_row_reports_the_tokens_it_spent():
    state = replay("subagent-turn.jsonl")
    [row] = build_subagent_rows(state)
    assert row["tokens"] == 52443
    # Its context is the parent's prompt, and its dollars are the parent's.
    assert row["context_tokens"] == 0
    assert row["cost"] == ""


def _subagent_usage(tool_use_id: str, message_id: str, **counts: int) -> dict:
    """One ``assistant`` event from a subagent, carrying a usage block."""
    return {
        "type": "assistant",
        "parent_tool_use_id": tool_use_id,
        "message": {
            "id": message_id,
            "content": [{"type": "text", "text": "working"}],
            "usage": {"input_tokens": 0, **counts},
        },
    }
