"""What the CLI shows of one agent: the ``attach`` view and the ``show`` text.

Pure model layer, per ``docs/dev/architecture-patterns.md``, and the sibling of
``session_cli``: a reducer over the attach stream plus the small derivations
the TUI renders. No I/O, no clock, no widgets — so the whole view is
exercisable by replaying a recorded transcript.

The transcript itself is not reduced here. This module carries a one-agent
:class:`~mael_domain.protocol.ClientState` and reduces through
``mael_domain.normalise``, which is golden-tested against the TypeScript
reference.

What that normaliser does not carry, this module adds: the working directory,
the two ``mael_*`` stream markers, and whether the stream ended because the
agent did or because the connection went.

It also keeps its own token total, split by kind for the footer. The agent row
carries a session total too, summed by ``agent_wire.tokens_of``; this one is
per attach, and both read the same fields so the two can never disagree.

The ``show`` text renders a detail the daemon built, not the event stream.
"""

import json
import shlex
from dataclasses import dataclass, field, replace
from pathlib import PurePosixPath
from typing import Any

from mael_agent.agent_wire import (
    AGENT_DETAIL,
    AGENT_EXITED,
    AWAITING_PERMISSION,
    AWAITING_PLAN_REVIEW,
    AWAITING_QUESTION,
    BACKLOG_END,
    PLAN_TOOL,
    QUESTION_TOOL,
    STREAM_EVENT,
    TRUNCATED,
    TokenUsage,
    usage_of,
)
from mael_agent.harness_model import HARNESS_CLAUDE
from mael_common.table import format_table
from mael_domain.normalise import NormaliseContext, normalise_stream_event
from mael_domain.normalise import mark_exited as normalise_exited
from mael_domain.protocol import (
    Agent,
    ClientState,
    ServerEvent,
    TranscriptItem,
    apply_event,
    initial_client_state,
)

#: Item types that carry a ``requestId`` the user can answer.
PROMPT_ITEMS = ("question", "permission_request", "plan_review")


@dataclass(frozen=True)
class AttachView:
    """Everything one attached client knows, derived from the stream it reads."""

    agent_id: str
    #: One agent in ``world.agents``, reduced by the orchestrator protocol so
    #: the TUI and the web UI show the same items.
    client: ClientState
    #: The items this client has built from the transcript events it read.
    #: The server keeps none — the projection is relayed, not stored — so a
    #: client accumulates its own, next to the thing that renders it.
    items: tuple[TranscriptItem, ...] = ()
    ctx: NormaliseContext = field(default_factory=lambda: NormaliseContext(""))
    usage: TokenUsage = TokenUsage()
    cwd: str = ""
    #: Whether the replayed backlog has ended. A wait resolved inside the
    #: backlog must not prompt, so nothing prompts until the marker lands.
    backlog_done: bool = False
    #: The daemon said events this client should have seen are gone: the ring
    #: rolled past them before the attach, or the queue overflowed mid-stream.
    truncated: bool = False
    #: How many events the daemon said were dropped, in total.
    dropped: int = 0
    exit_code: int | None = None
    exited: bool = False
    #: The stream stopped without an exit marker — the daemon or the socket
    #: went, not the agent.
    connection_lost: bool = False


def _blank_agent(agent_id: str) -> Agent:
    """The one agent entry the normaliser needs, with nothing an attach knows."""
    return {
        "id": agent_id,
        "parent": "",
        "description": "",
        "state": "idle",
        "session": "",
        "cwd": "",
        "model": "",
        "permissionMode": "",
        "waitingOn": "",
        "lastMessage": "",
        "lastMessageAt": "",
        "lastNote": "",
        "lastNoteAt": "",
        "startedAt": "",
        "costUsd": 0.0,
        "totalTokens": 0,
        "subagentTokens": 0,
        "contextTokens": 0,
        "lastRequestAt": "",
        "taskId": "",
        "project": "",
        "worktreeId": "",
        "exitCode": None,
        "pendingRequestIds": [],
        "pid": None,
        "backgroundShells": [],
        "harness": HARNESS_CLAUDE,
        "host": "",
        "parentUrl": "",
        "foreman": False,
    }


def initial_view(agent_id: str) -> AttachView:
    """A view of an agent whose stream has said nothing yet."""
    client = initial_client_state()
    client["world"]["agents"][agent_id] = _blank_agent(agent_id)
    return AttachView(
        agent_id=agent_id, client=client, ctx=NormaliseContext(agent_id=agent_id)
    )


def apply_stream_event(
    view: AttachView, raw: dict[str, Any], now: str
) -> tuple[AttachView, list[ServerEvent]]:
    """The view after one raw attach event, and the transcript events it made.

    The events come back so a renderer can mount and patch the widgets that
    actually changed, instead of redrawing the whole transcript.
    """
    kind = raw.get("type")

    if kind == BACKLOG_END:
        return replace(view, backlog_done=True), []

    if kind == TRUNCATED:
        dropped = _int_or_none(raw.get("dropped")) or 0
        return replace(view, truncated=True, dropped=view.dropped + dropped), []

    if kind == AGENT_EXITED:
        # Coerced once, so the view and the world cannot disagree about the
        # same exit code.
        exit_code = _int_or_none(raw.get("exit_code"))
        result = normalise_exited(view.client, view.ctx, exit_code, now)
        client = _reduce(view.client, result.events)
        items = _with_items(view.items, result.events)
        return (
            replace(
                view,
                client=client,
                items=items,
                ctx=result.ctx,
                exit_code=exit_code,
                exited=True,
            ),
            result.events,
        )

    if kind == AGENT_DETAIL:
        # The host's opening frame, not one of the agent's own events. It says
        # what the agent waits on; the backlog that follows usually replays the
        # request itself, so nothing is derived from it here.
        return view, []

    if kind == STREAM_EVENT:
        # A chunk of a partial message. Teleport draws whole messages only.
        return view, []

    if kind == "system" and raw.get("subtype") == "init":
        cwd = raw.get("cwd")
        if isinstance(cwd, str) and cwd:
            view = replace(view, cwd=cwd)

    if kind == "result":
        # A ``result`` reports the turn that just ended, not the session, so
        # each reading adds. The cost on the same event is the session's and
        # replaces, which is why the footer reads one and sums the other.
        view = replace(view, usage=view.usage + usage_of(raw.get("usage")))

    result = normalise_stream_event(view.client, view.ctx, raw, now)
    client = _reduce(view.client, result.events)
    items = _with_items(view.items, result.events)
    return replace(view, client=client, items=items, ctx=result.ctx), result.events


def mark_stream_ended(view: AttachView) -> AttachView:
    """The view of a stream that stopped without saying why.

    An attach ends with an exit marker when the agent's process goes. A stream
    that simply stops means the daemon or the socket went instead, and the
    agent may well still be running — so this is a different thing to say.
    """
    if view.exited:
        return view
    return replace(view, connection_lost=True)


def _reduce(client: ClientState, events: list[ServerEvent]) -> ClientState:
    for event in events:
        client = apply_event(client, event)
    return client


def _with_items(
    items: tuple[TranscriptItem, ...], events: list[ServerEvent]
) -> tuple[TranscriptItem, ...]:
    """``items`` after the transcript events in ``events``.

    The same reduction ``orchestrator-ui/src/protocol/reducer.ts`` runs. The server relays
    these events rather than storing what they add up to, so every client
    keeps its own copy.
    """
    out = list(items)
    for event in events:
        kind = event.get("type")
        if kind == "transcript.append":
            out.append(event["item"])
        elif kind == "transcript.update":
            out = [
                {**i, **event["patch"]} if i["id"] == event["itemId"] else i
                for i in out
            ]
    return tuple(out)


def _int_or_none(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


# --- what the TUI renders --------------------------------------------------


def transcript_items(view: AttachView) -> list[TranscriptItem]:
    """Every item of the agent's transcript, oldest first."""
    return list(view.items)


def agent_status(view: AttachView) -> str:
    """The agent's state, in the vocabulary of ``mael agent list``."""
    agent = view.client["world"]["agents"].get(view.agent_id)
    return agent["state"] if agent else "idle"


def pending_prompt(view: AttachView) -> TranscriptItem | None:
    """The wait this client should ask the user about, if any.

    Nothing prompts while the backlog is still replaying: a request answered
    before this client attached is still in the history, and re-asking it would
    put a modal in front of a question the agent has already moved past.

    An agent can hold several asks. Teleport shows the oldest, and the next one
    once that is answered: a terminal has one modal, so a queue is the only way
    to offer them all.
    """
    if not view.backlog_done or view.exited or view.connection_lost:
        return None
    agent = view.client["world"]["agents"].get(view.agent_id)
    held = agent.get("pendingRequestIds") if agent else None
    request_id = held[0] if held else None
    if not request_id:
        return None
    for item in reversed(transcript_items(view)):
        if item["type"] in PROMPT_ITEMS and item.get("requestId") == request_id:
            return item
    return None


def plan_markdown(view: AttachView, item: TranscriptItem) -> str:
    """The plan under review, from the document the normaliser filed it in.

    The document already holds the fallback for a plan the agent could not
    write to a file: the normaliser puts the last thing the agent said there
    when ``ExitPlanMode`` arrives with no ``plan``.
    """
    document_id = item.get("documentId")
    if not document_id:
        return ""
    document = view.client["world"]["documents"].get(document_id)
    return document["markdown"] if document else ""


#: Which card draws a tool call. A port of ``orchestrator-ui/src/session/toolCards.ts``, so
#: the TUI and the web UI classify the same call the same way.
_TOOL_KINDS = {
    "Bash": "bash",
    "Edit": "edit",
    "Write": "write",
    "Read": "read",
    QUESTION_TOOL: "wait",
    PLAN_TOOL: "wait",
}


def classify_tool_call(item: TranscriptItem) -> str:
    return _TOOL_KINDS.get(_str(item.get("tool")), "generic")


def tool_call_title(item: TranscriptItem) -> str:
    """One line naming the call, for the card header."""
    inp = item.get("input")
    inp = inp if isinstance(inp, dict) else {}
    kind = classify_tool_call(item)
    if kind == "bash":
        return _str(inp.get("command")) or _str(inp.get("description"))
    if kind in ("edit", "write", "read"):
        return _str(inp.get("file_path"))
    return (
        _str(inp.get("url")) or _str(inp.get("query")) or _str(inp.get("description"))
    )


def turn_result_line(item: TranscriptItem) -> str:
    """A finished turn as one dim line: how it ended, what it cost, how long."""
    parts = [f"turn {_str(item.get('subtype')) or 'success'}"]
    cost = item.get("costUsd")
    if isinstance(cost, (int, float)) and cost:
        parts.append(f"${cost:.2f}")
    duration = item.get("durationMs")
    if isinstance(duration, (int, float)) and duration:
        parts.append(f"{duration / 1000:.1f}s")
    return " · ".join(parts)


def footer_fields(view: AttachView, branch: str) -> dict[str, str]:
    """The status footer: where the agent is, what it runs on, and what it does."""
    agent = view.client["world"]["agents"].get(view.agent_id)
    return {
        "cwd": PurePosixPath(view.cwd).name if view.cwd else "",
        "model": agent["model"] if agent else "",
        # How full the context is, not what the attach has summed: the footer
        # is read to decide whether to compact, and a cumulative total re-counts
        # the cached prompt every turn. ``view.usage`` still carries that total
        # for the turn lines. See ``docs/dev/agent-daemon.md``, "A turn".
        "tokens": _context(agent["contextTokens"] if agent else 0),
        "branch": branch,
        "state": agent_status(view),
        "mode": agent["permissionMode"] if agent else "",
    }


def _context(tokens: int) -> str:
    """How full the context is, short enough for a footer.

    Truncates rather than rounding, so "148k ctx" means at least 148,000 and a
    size never reads larger than the context is. ``contextSize`` in
    ``orchestrator-ui/src/protocol/tokens.ts`` is this rule for the web UI, over the same
    figure, so one agent reads the same on both surfaces.
    """
    if not tokens:
        return ""
    if tokens >= 1_000_000:
        return f"{tokens // 100_000 / 10:.1f}M ctx"
    if tokens >= 1000:
        return f"{tokens // 1000}k ctx"
    return f"{tokens} ctx"


# --- what `mael agent show` prints ----------------------------------------

#: Columns ``mael agent show`` prints for a parent's subagents, in order. No
#: ``last_note``: a subagent writes none, so the column would always be empty.
SUBAGENT_COLUMNS = ["id", "state", "description", "last_message"]


def render_agent_detail(detail: dict[str, Any]) -> str:
    """One detail, an agent's or a subagent's, as ``show`` prints it.

    An agent shows its state, its words, its wait and its subagents. A
    subagent's detail has the same keys with the last two empty, so it prints
    its state and its words and stops.
    """
    lines: list[str] = []
    for key in (
        "id",
        "parent",
        "description",
        "state",
        "session",
        "cwd",
        "model",
        "cost",
    ):
        if detail.get(key):
            lines.append(f"{key + ':':<13} {detail[key]}")

    if detail.get("message"):
        lines.append(f"\n{detail['message']}")

    if detail.get("plan"):
        lines.append(f"\nPlan:\n{detail['plan']}")
    if detail.get("plan_file"):
        lines.append(f"\nPlan file: {detail['plan_file']}")

    for question in detail.get("questions", []):
        header = question.get("header") or "Question"
        multi = " (choose any)" if question.get("multi_select") else ""
        lines.append(f"\n{header}{multi}: {question['question']}")
        for option in question.get("options", []):
            description = option.get("description", "")
            suffix = f" — {description}" if description else ""
            lines.append(f"  {option['label']}{suffix}")

    if detail.get("waiting_tool") and not detail.get("questions"):
        origin = detail.get("waiting_subagent", "")
        suffix = f" (from {origin})" if origin else ""
        lines.append(f"\nWaiting on: {detail['waiting_tool']}{suffix}")
        if detail.get("waiting_input"):
            lines.append(f"  {json.dumps(detail['waiting_input'])[:400]}")

    hint = _answer_hint(detail)
    if hint:
        lines.append(f"\nAnswer with:  {hint}")

    if detail.get("subagents"):
        lines.append("\nSubagents:")
        lines.append(format_table(detail["subagents"], SUBAGENT_COLUMNS))

    return "\n".join(lines)


def _answer_hint(detail: dict[str, Any]) -> str:
    """The command that resolves this agent's wait, or ``""`` when none does."""
    agent_id = detail["id"]
    kind = detail.get("waiting_kind", "")
    if kind == AWAITING_QUESTION:
        options = [
            option["label"]
            for question in detail.get("questions", [])
            for option in question.get("options", [])
        ]
        choice = options[0] if options else "<choice>"
        # An option label is model-written text. Unquoted, one carrying a `$` or
        # a backtick becomes a live substitution the moment a user pastes it.
        return f"mael agent answer {agent_id} {shlex.quote(choice)}"
    if kind == AWAITING_PLAN_REVIEW:
        return f"mael agent approve {agent_id}"
    if kind == AWAITING_PERMISSION:
        return f"mael agent approve {agent_id}   (or deny)"
    return ""


def _str(value: Any) -> str:
    return value if isinstance(value, str) else ""
