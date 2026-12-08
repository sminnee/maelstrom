"""Raw stream-json from the agent host, as the events the web UI wants.

A port of ``orchestrator-ui/src/protocol/normalise.ts``. The state machine follows
:func:`mael_daemon.agent_model.apply_event`: a pending request outranks assistant
output, a ``control_response`` for the pending request ends the wait, a
``result`` ends the turn idle. No clock, and what depends on the machine is
injected: the one read it does — the file a ``<doc-file>`` tag names — and the
rewrite of a user message's attachment refs. A test decides what each sees.

The TypeScript module is the reference; see "Normaliser parity" in
``docs/dev/orchestrator-server.md``.
"""

import base64
import binascii
import hashlib
import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any

from mael_agent.agent_wire import (
    PLAN_TOOL,
    QUESTION_TOOL,
    STREAM_EVENT,
    TS_KEY,
    context_of,
    from_wire_mode,
    remember_label,
    tokens_of,
)
from mael_agent.codex_wire import REASON_KEY, allowed, approval_of, command_of
from mael_agent.harness_model import codex_mode_of
from mael_agent.host_ids import IdSpace, owner_of

from .attachments import markdown_ref
from .document_tags import (
    DRAFT_KIND,
    MILESTONES,
    CardLink,
    CompactRequest,
    DocumentTag,
    ImageTag,
    MediaRef,
    ParamSet,
    as_plan,
    not_shown,
    partial_text,
    read_tags,
    read_worktree_file,
    replace_media,
    stays_within,
)
from .external_event import parse as parse_external_event
from .file_registry import FileRegistry
from .link_cards import card_labels, card_markdown
from .protocol import (
    Agent,
    Attention,
    BackgroundShell,
    ClientState,
    Document,
    ServerEvent,
    group_members,
)
from .task import parse_draft
from .task_attachments import attachment_id
from .task_documents import PLAN_NAME

Dict = dict[str, Any]

_USER_ATTENTION_TAG = re.compile(r"<user-attention(?:\s+[^>]*)?>")

#: Reads the file a ``<doc-file>`` tag names, given the agent's ``cwd``. The
#: normaliser's one piece of I/O, injected.
ReadFile = Callable[[str, str], str | None]

#: Rewrites the attachment refs in a user message, given its markdown and the
#: agent's project. The server passes ``attachments.attachment_urls``.
ShowRefs = Callable[[str, str], str]


def _as_written(markdown: str, _project: str) -> str:
    return markdown


def _mode_of(raw: Dict) -> str:
    """The permission mode an event announces, in maelstrom's words, else empty."""
    mode = raw.get("permissionMode")
    return from_wire_mode(mode) if isinstance(mode, str) and mode else ""


@dataclass(frozen=True)
class PendingContext:
    """The request the agent is blocked on and what the UI made of it."""

    request_id: str
    #: The tool_use block the request belongs to; ``""`` when the stream did not say.
    tool_use_id: str
    tool: str
    #: One line naming what the ask is for: a question's text, a permission's
    #: description, else the tool name. What ``waitingOn`` shows.
    summary: str
    input: Dict
    item_id: str
    attention_id: str
    document_id: str | None


@dataclass(frozen=True)
class PartialMessage:
    """The message the agent is writing now, as far as its chunks have come.

    ``message_id`` is the id ``message_start`` gave. The whole message arrives
    under the same id, and takes ``item_id`` instead of a new one.
    """

    message_id: str
    #: The text block the chunks belong to, or ``None`` between blocks.
    index: int | None = None
    #: The block's raw text so far, markers and all.
    text: str = ""
    #: The transcript item that shows it, or ``""`` while nothing has shown.
    item_id: str = ""
    #: What that item shows.
    shown: str = ""


@dataclass(frozen=True)
class NormaliseContext:
    """What the normaliser remembers between events for one agent.

    Ids it handed out, the tool calls still open, the pending request, and the
    last thing the agent said (a plan review without a plan falls back to it).
    """

    agent_id: str
    next_id: int = 1
    open_tool_calls: dict[str, str] = field(default_factory=dict)
    #: The path of each open ``Read`` call, by ``tool_use_id``. An image read
    #: registers it when its result comes back.
    read_paths: dict[str, str] = field(default_factory=dict)
    #: Every ask the agent is blocked on, by request id, oldest first.
    #: Claude Code does not serialise them. See
    #: ``docs/dev/agent-daemon.md``, "A subagent's permission ask".
    pending: dict[str, PendingContext] = field(default_factory=dict)
    last_assistant_text: str = ""
    #: Tool uses the CLI refused by rule; their tool_result arrives as ``denied``.
    denied_tool_uses: tuple[str, ...] = ()
    #: The shell item still waiting for its output turn, if any.
    open_shell: str | None = None
    #: The ``tool_use_id`` of each subagent still running. A turn that ends
    #: while one runs is ``delegating``. Mirrors
    #: ``agent_model._status_without_asks``.
    running_subagents: frozenset[str] = frozenset()
    #: Whether a background shell runs. See :func:`_state_after_turn`, which
    #: mirrors ``agent_model._status_without_asks``.
    shells_running: bool = False
    #: Whether the last turn ended: a Claude ``result`` or a Codex
    #: ``turn/completed``. A subagent's ask can arrive after it, and its answer
    #: must not reopen the turn.
    turn_ended: bool = False
    #: Whether a plan was approved and its handover has not arrived. See
    #: docs/dev/agent-daemon.md, "The control socket protocol".
    handing_over: bool = False
    #: The partial message on screen, if the agent is writing one.
    partial: PartialMessage | None = None


@dataclass(frozen=True)
class Milestone:
    """A stage of the work the agent says it has reached.

    ``recognised`` is whether the name is one of :data:`MILESTONES`.
    """

    agent_id: str
    name: str
    at: str
    recognised: bool


@dataclass(frozen=True)
class Normalised:
    events: list[ServerEvent]
    ctx: NormaliseContext
    #: The milestone the event carried, if any. Not a :class:`ServerEvent`:
    #: it changes no world entity, and the ledger it writes is the server's
    #: own table. The caller writes it; this module stays a pure function.
    milestone: "Milestone | None" = None
    #: The PR number or URL the event's ``<link rel="gh-pr">`` named, else
    #: ``""``. The caller registers it on the agent's task, for the reason the
    #: caller writes a milestone.
    pr_link: str = ""
    #: Whether that link unlinks the PR. See docs/specs/tasks/CONTEXT.md, "Registered PR".
    pr_withdrawn: bool = False
    #: The live feedback params the agent set, in order. Not a
    #: :class:`ServerEvent` either: the params are the server's, and live
    #: outside the world until it writes them in.
    feedback_params: tuple[ParamSet, ...] = ()
    #: The compaction request the agent wrote, if any.
    compact_request: CompactRequest | None = None
    #: What a compact boundary reported, as (pre, post) tokens, if the event
    #: was one. A figure the boundary did not carry is ``None``.
    compacted: tuple[int | None, int | None] | None = None
    #: Why the harness refused a compact, if the event says it did.
    compact_refused: str | None = None
    #: Whether the agent asked to end its session.
    end_session: bool = False
    #: The event a conditional end waits for, if the agent wrote one.
    end_on: str | None = None
    #: The attribute text of an end marker that was cut and ignored.
    end_refused: str = ""
    #: Whether the event was a message the user wrote, not an External event.
    user_said: bool = False
    #: Whether the event ended a turn: a Claude ``result`` or a Codex
    #: ``turn/completed``. A parked milestone, end or compact waits for it.
    turn_end: bool = False


def context_for_agent(agent_id: str, seed: int = 0) -> NormaliseContext:
    """A fresh context for one agent's stream.

    Nothing is rebuilt, because there is nothing to rebuild from: the server
    keeps no transcript. What the agent is waiting on comes from the host's
    own detail frame (:func:`apply_agent_detail`), which opens every attach.

    ``seed`` starts the id counter past the ids a previous context handed out,
    so a re-attach cannot mint an id an earlier item already has. The counter
    is the only source of item ids; deriving one from a transcript's length
    would not be unique across a rebuild.
    """
    return NormaliseContext(agent_id=agent_id, next_id=seed + 1)


def apply_agent_detail(
    state: ClientState, ctx: NormaliseContext, detail: Dict, now: str
) -> Normalised:
    """The events that make the world agree with the host's opening detail frame.

    ``agent_model.build_agent_detail`` always writes ``request_id``, empty
    when the agent waits on nothing, so an empty id ends the wait the world
    holds rather than saying nothing. See ``docs/dev/orchestrator-server.md``,
    "Agents".

    Applied after the backlog, so a wait the backlog just replayed is
    legitimately held by both and the frame says nothing about it.
    """
    agent = state["world"]["agents"].get(ctx.agent_id)
    if agent is None or agent["parent"]:
        # A subagent's asks are reported through the parent, whatever its detail says.
        return Normalised([], ctx)
    out = _Emitter(state, agent, ctx, now)
    if isinstance(detail.get("background"), list):
        # The backlog may have lost the last snapshot; the frame is the host's
        # whole fold. A host that predates the field says nothing.
        out.shells(background_shells_of_row(detail["background"]))
    request_id = _str(detail.get("request_id"))
    held = list(agent["pendingRequestIds"])
    if request_id in held or (not request_id and not held):
        # The frame names one wait; the world may hold several. A frame naming
        # one we already hold says nothing about the others.
        return out.done()
    if held:
        # A wait the frame does not name is over, whatever replaces it.
        out.end_every_wait()
    if not request_id:
        return out.done()
    out.request(
        request_id,
        "",
        _str(detail.get("waiting_tool")),
        _dict(detail.get("waiting_input")),
        _str(detail.get("waiting_on")),
    )
    return out.done()


def close_partial_message(
    state: ClientState, ctx: NormaliseContext, now: str
) -> Normalised:
    """The events that end the partial message on screen, keeping its text.

    For an attach stream that stops with no exit marker. The next attach gets
    a new context and replays no chunk, so nothing later could close the item.
    """
    agent = state["world"]["agents"].get(ctx.agent_id)
    if agent is None:
        return Normalised([], ctx)
    out = _Emitter(state, agent, ctx, now)
    out.close_partial()
    return out.done()


def normalise_gap(
    state: ClientState, ctx: NormaliseContext, dropped: int, now: str
) -> Normalised:
    """The item that stands where ``dropped`` events should be.

    The host dropped them before this client could read them, so the
    transcript shows a gap rather than pretending the turns ran into each
    other.
    """
    agent = state["world"]["agents"].get(ctx.agent_id)
    if agent is None:
        return Normalised([], ctx)
    out = _Emitter(state, agent, ctx, now)
    out.append({"type": "gap", "droppedEvents": dropped})
    return out.done()


def normalise_milestone(
    state: ClientState, ctx: NormaliseContext, row: Dict, now: str
) -> Normalised:
    """The bar that divides the transcript where a stage closed.

    ``row`` is the ledger snapshot the server has just written, so the figures
    are the stage's own delta rather than a running total — the reading the
    ledger exists to give. The delta arithmetic stays in
    :func:`~mael_domain.agent_store._snapshot`; this only reports it.

    A transcript item, not a world entity: ``apply_event`` leaves the world
    untouched for a ``transcript.append``, so the ledger reaches no reducer.

    The item takes the ledger's own timestamp, which is when the agent wrote
    the marker. The bar still lands after the declaring turn, because the
    server records on that turn's ``result``: a bar minted where the marker
    was read would sit above the work it prices.
    """
    agent = state["world"]["agents"].get(ctx.agent_id)
    if agent is None:
        return Normalised([], ctx)
    out = _Emitter(state, agent, ctx, now, event_ts=_str(row.get("at")))
    out.append(
        {
            "type": "milestone",
            "name": _str(row.get("name")),
            "recognised": bool(row.get("recognised")),
            "deltaTokens": row["own_delta"] + row["sub_delta"],
            "costDelta": float(row["cost_delta"]),
        }
    )
    return out.done()


def normalise_stream_event(
    state: ClientState,
    ctx: NormaliseContext,
    raw: Dict,
    now: str,
    *,
    read_file: ReadFile = read_worktree_file,
    show_refs: ShowRefs = _as_written,
    files: FileRegistry | None = None,
    replay: bool = False,
) -> Normalised:
    """One raw agent-host event, as the events the UI wants.

    A parentless agent's stream drops any event a subagent produced (one with
    a ``parent_tool_use_id``): the host serves each subagent as a stream of its
    own, and a host that did not would otherwise merge the two transcripts.

    A subagent's own stream is a transcript and its last message, and nothing
    more. Its state comes from the host's row, its asks are the parent's
    waits, and it raises no attention and writes no document — so on a stream
    whose agent has a ``parent`` the agent patch is limited to ``lastMessage``
    and a ``control_request`` is ignored, and a document tag is left as text.

    ``read_file`` reads the file a ``<doc-file>`` tag names, against the
    agent's own ``cwd``.

    ``show_refs`` rewrites the attachment refs in a user message. The default
    leaves them as written, which is what a terminal reader wants: the path a
    first prompt holds is one it can open.

    ``files`` registers every file an agent names, so an ``<image>`` can be
    served by id later. A caller that passes none gets a registry of its own
    and the ids go nowhere, which is what a golden wants.

    A ``stream_event`` is a chunk of a message the agent is still writing. It
    moves the transcript and nothing else: see :func:`_partial_chunk`.

    ``replay`` marks an event from the backlog an attach replays rather than a
    live one. A running total must not add such a turn: the host counted it
    before it handed over the row the total was seeded from. Only a total is
    affected — every other field on an event replaces, so replaying it is safe.
    """
    agent = state["world"]["agents"].get(ctx.agent_id)
    if agent is None:
        return Normalised([], ctx)
    is_child = bool(agent["parent"])
    # No symmetric guard: the host serves a subagent's ring alone, so a child
    # stream never carries the parent's events.
    if raw.get("parent_tool_use_id") and not is_child:
        return Normalised([], ctx)
    out = _Emitter(
        state,
        agent,
        ctx,
        now,
        message_only=is_child,
        event_ts=_str(raw.get(TS_KEY)),
        files=files if files is not None else FileRegistry(),
    )
    kind = raw.get("type")

    if kind == STREAM_EVENT:
        if not is_child:
            _partial_chunk(out, _dict(raw.get("event")))
    elif kind == "codex_raw":
        _codex_event(out, raw, read_file, show_refs)
    elif kind == "system":
        if raw.get("subtype") == "init":
            session_id = _str(raw.get("session_id"))
            model = _str(raw.get("model"))
            mode = _mode_of(raw)
            out.append(
                {
                    "type": "system",
                    "subtype": "init",
                    "sessionId": session_id,
                    "model": model,
                }
            )
            # The session is not adopted here: the agent poll moves it, in
            # the pass that appends it to the task. The item above keeps the
            # live id, because it names the conversation it belongs to.
            out.agent(
                {
                    "model": model or agent["model"],
                    "permissionMode": mode or agent["permissionMode"],
                }
            )
        elif raw.get("subtype") == "status":
            # A mode is a state, not something said, so no transcript item.
            mode = _mode_of(raw)
            if mode:
                out.agent({"permissionMode": mode})
            # A refused compact has no boundary, and its `result` reads as a
            # success. See docs/dev/agent-daemon.md, "A compact".
            if raw.get("compact_result") == "failed":
                out.compact_refused = _str(raw.get("compact_error")) or "refused"
        elif raw.get("subtype") == "compact_boundary":
            # The only event that says a compact finished, in snake_case where
            # the wire is camelCase — see docs/dev/agent-daemon.md, "A compact".
            meta = _dict(raw.get("compact_metadata"))
            post = meta.get("post_tokens")
            # `0` is a real occupancy, but a non-number is not one at all:
            # `_num` would turn it into 0 and draw the context as empty.
            reported = isinstance(post, (int, float)) and not isinstance(post, bool)
            out.append(
                {
                    "type": "compact",
                    "trigger": _str(meta.get("trigger")) or "manual",
                    "preTokens": _num(meta.get("pre_tokens")),
                    "postTokens": _num(post),
                }
            )
            out.compacted = (_count(meta.get("pre_tokens")), _count(post))
            # The compact reports its own occupancy, as in ``apply_event``.
            if reported:
                out.agent({"contextTokens": _num(post)})
        elif raw.get("subtype") == "task_started":
            # A background shell is a task too, but no subagent.
            tool_use_id = _str(raw.get("tool_use_id"))
            if raw.get("task_type") == "local_agent" and tool_use_id:
                out.ctx = replace(
                    out.ctx,
                    running_subagents=out.ctx.running_subagents | {tool_use_id},
                )
        elif raw.get("subtype") == "task_notification":
            running = out.ctx.running_subagents - {_str(raw.get("tool_use_id"))}
            out.ctx = replace(out.ctx, running_subagents=running)
            # Idle until the ``<task-notification>`` turn sets ``processing``.
            if not running and agent["state"] == "delegating":
                out.agent({"state": _state_after_turn(out.ctx)})
        elif raw.get("subtype") == "background_tasks_changed":
            out.shells(_background_shells(raw))
        elif raw.get("subtype") == "permission_denied":
            out.ctx = replace(
                out.ctx,
                denied_tool_uses=out.ctx.denied_tool_uses
                + (_str(raw.get("tool_use_id")),),
            )

    elif kind == "user":
        for block in _blocks(raw):
            if block.get("type") == "text" and _str(block.get("text")):
                _user_text(out, _str(block["text"]), show_refs)
            elif block.get("type") == "tool_result":
                out.tool_result(block, _dict(raw.get("tool_use_result")))
            elif block.get("type") == "image":
                # Deliberately dropped, not overlooked. The block carries
                # base64 and no path, so rendering it here would mean inlining
                # a data URI into the transcript — megabytes per turn, held in
                # the world state and pushed to every open socket.
                #
                # The surface that attached the image has already saved it and
                # put a ref to the saved file in the text block beside this
                # one. `show_refs` above turns that ref into an
                # `/api/attachments/…` URL, and that is what the reader sees.
                # The image block is what the model sees. Do not "fix" this by
                # inlining the data.
                continue

    elif kind == "assistant":
        # Mirrors ``agent_model.apply_event``, so the live stream and the next
        # world poll agree on the number. Set per event rather than per block:
        # an event whose blocks are all tool calls still reports a prompt. A
        # replayed event is as good as a live one here, because occupancy
        # replaces rather than adds — unlike the running total below.
        if context := context_of(raw):
            out.agent({"contextTokens": context})
        # The time of the agent's newest model request: how warm its cache is.
        out.agent({"lastRequestAt": out.event_ts or out.now})
        for block in _blocks(raw):
            if block.get("type") == "text" and _str(block.get("text")):
                _assistant_text(
                    out,
                    _str(block["text"]),
                    _str(_dict(raw.get("message")).get("id")),
                    read_file,
                )
            elif block.get("type") == "tool_use":
                tool_use_id = _str(block.get("id"))
                out.append(
                    {
                        "type": "tool_call",
                        "toolUseId": tool_use_id,
                        "tool": _str(block.get("name")),
                        "input": _dict(block.get("input")),
                        "status": "running",
                    },
                    tool_use_id,
                )
                out.ctx = replace(
                    out.ctx,
                    open_tool_calls={
                        **out.ctx.open_tool_calls,
                        tool_use_id: tool_use_id,
                    },
                )
                read_path = _str(_dict(block.get("input")).get("file_path"))
                if block.get("name") == "Read" and read_path:
                    out.ctx = replace(
                        out.ctx,
                        read_paths={**out.ctx.read_paths, tool_use_id: read_path},
                    )
        # An agent that speaks after an approval was not cleared, so no
        # handover is coming. The host's own reply to `/model` is not the
        # agent speaking.
        synthetic = _dict(raw.get("message")).get("model") == SYNTHETIC_MODEL
        out.ctx = replace(
            out.ctx,
            turn_ended=False,
            handing_over=out.ctx.handing_over and synthetic,
        )
        if not out.ctx.pending and agent["state"] != "processing":
            out.agent({"state": "processing"})

    elif kind == "control_request":
        request = _dict(raw.get("request"))
        if request.get("subtype") == "can_use_tool" and not is_child:
            out.request(
                _str(raw.get("request_id")),
                _str(request.get("tool_use_id")),
                _str(request.get("tool_name")),
                _dict(request.get("input")),
                _str(request.get("description")),
                remember=remember_label(request.get("permission_suggestions")),
            )

    elif kind == "control_cancel_request":
        cancelled = _str(raw.get("request_id"))
        if cancelled in out.ctx.pending:
            out.end_wait(cancelled)

    elif kind == "control_response":
        response = _dict(raw.get("response"))
        request_id = _str(response.get("request_id"))
        if request_id in out.ctx.pending:
            reply = _dict(response.get("response"))
            out.response(
                request_id, reply, remembered=bool(reply.get("updatedPermissions"))
            )

    elif kind == "result":
        # A turn that ended with no whole message: an interrupt the child did
        # not answer with one.
        out.close_partial()
        out.append(
            {
                "type": "turn_result",
                "subtype": _str(raw.get("subtype")) or "success",
                "costUsd": _num(raw.get("total_cost_usd")),
                "durationMs": _num(raw.get("duration_ms")),
            }
        )
        out.end_every_wait()
        out.ctx = replace(out.ctx, turn_ended=True)
        out.turn_end = True
        out.agent(
            {
                "state": (
                    "processing" if out.ctx.handing_over else _state_after_turn(out.ctx)
                ),
                "costUsd": _num(raw.get("total_cost_usd")),
                # Mirrors ``agent_model.apply_event``, so the live stream and
                # the next world poll agree on the number.
                "totalTokens": agent["totalTokens"] + (0 if replay else tokens_of(raw)),
            }
        )

    return out.done()


def _user_text(out: "_Emitter", text: str, show_refs: ShowRefs) -> None:
    """One user text block, as Claude and Codex both deliver it.

    Classified the same way for both harnesses, so an External event, a skill
    body or a shell turn draws the same whichever harness the agent runs on.
    """
    command = _shell_input(text)
    output = _shell_output(text)
    skill = _skill_loaded(text)
    if command is not None:
        # The shell turns carry no request, so the agent's state
        # does not move here. An assistant event that follows
        # moves it on its own.
        item_id = out.append(
            {
                "type": "shell",
                "command": command,
                "output": "",
                "status": "running",
            }
        )
        out.ctx = replace(out.ctx, open_shell=item_id)
        return
    if output is not None:
        patch = {"output": output, "status": "done"}
        if out.ctx.open_shell is not None:
            out.update(out.ctx.open_shell, patch)
            out.ctx = replace(out.ctx, open_shell=None)
        else:
            # The ring truncated the command away. Showing the
            # output alone beats dropping it.
            out.append({"type": "shell", "command": "", **patch})
        return
    # Any other turn ends the wait for an output turn. A pair
    # broken by a daemon restart would otherwise leave the binding
    # set, and the next command's output would land on this item.
    out.ctx = replace(out.ctx, open_shell=None)
    if _local_command_echo(text):
        # Says nothing the transcript does not already say, and
        # draws as though the operator typed a raw tag.
        return
    if not _interrupt_marker(text):
        # The approval's own interrupt writes the marker; any
        # other turn is the handover, or follows it.
        out.ctx = replace(out.ctx, handing_over=False)
    notification = _task_notification(text)
    if (event := parse_external_event(text)) is not None:
        # The server wrote it, so it is not drawn as the user's
        # words. The agent acts on it, so the turn started.
        out.append(
            {
                "type": "external_event",
                "source": event.source,
                "eventType": event.type,
                "attrs": event.attrs,
                "markdown": event.body,
            }
        )
    elif notification is not None:
        # Unlike the echo above, this is a background command's
        # only trace, so it folds rather than dropping. No
        # `return`: the agent acts on it, so the turn started.
        out.append({"type": "task_notification", **notification})
    elif skill is not None:
        out.append({"type": "skill", "skill": skill, "markdown": text})
    elif _compact_summary(text):
        # Thousands of characters the harness wrote, landing right
        # under the rule that reports the compact. Folded, it stays
        # readable without burying the boundary it belongs to.
        out.append({"type": "compact_summary", "markdown": text})
    else:
        markdown = show_refs(text, out.agent_entity["project"])
        out.append({"type": "message", "role": "user", "markdown": markdown})
        out.user_said = True
    # A message to the agent is the start of a turn. Without this
    # the UI shows "idle" until the agent's first event lands,
    # which reads as though nothing was sent.
    out.ctx = replace(out.ctx, turn_ended=False)
    if not out.ctx.pending:
        out.agent({"state": "processing"})


def _assistant_text(
    out: "_Emitter", raw_text: str, message_id: str, read_file: ReadFile
) -> None:
    """One assistant text block, as Claude and Codex both deliver it.

    One marker contract for both harnesses: the tags, the documents, the note,
    the milestone, the PR link, live feedback, compaction and the end. A
    partial message with ``message_id`` on screen becomes this one in place.
    """
    # A subagent writes no document and shows no picture, so its
    # tags stay as text.
    tagged = (
        read_tags(raw_text, out.show_image, out.show_link)
        if not out.message_only
        else None
    )
    text = tagged.text if tagged else raw_text
    partial = out.ctx.partial
    if partial and partial.item_id and partial.message_id == message_id:
        # The partial message on screen is this one. It becomes the
        # whole message in place, and takes the time the whole
        # message has, as an item appended now would.
        out.update(
            partial.item_id,
            {
                "markdown": text,
                "partial": False,
                "ts": out.event_ts or out.now,
            },
        )
        out.ctx = replace(out.ctx, partial=PartialMessage(message_id=message_id))
    else:
        out.close_partial()
        out.append({"type": "message", "role": "assistant", "markdown": text})
    if tagged:
        for tag in tagged.tags:
            out.tagged_document(tag, read_file)
    out.ctx = replace(out.ctx, last_assistant_text=text)
    out.agent(
        {
            "lastMessage": _one_line(
                card_labels(_USER_ATTENTION_TAG.sub("", text)).strip()
            ),
            "lastMessageAt": out.event_ts or out.now,
        }
    )
    # A note replaces, so only a message that carried one moves it.
    # A subagent writes none, for the reason it mints no document:
    # `read_tags` did not run for it.
    if tagged and tagged.note:
        out.agent(
            {
                "lastNote": tagged.note,
                "lastNoteAt": out.event_ts or out.now,
            }
        )
    # A milestone marks a stage rather than moving the world, so
    # it leaves the agent alone and rides out on `Normalised`.
    if tagged and tagged.milestone:
        out.milestone = Milestone(
            agent_id=out.ctx.agent_id,
            name=tagged.milestone,
            at=out.event_ts or out.now,
            recognised=tagged.milestone in MILESTONES,
        )
    if tagged and tagged.pr_link:
        out.pr_link = tagged.pr_link
        out.pr_withdrawn = tagged.pr_withdrawn
    if tagged and tagged.feedback_params:
        out.feedback_params += tagged.feedback_params
    if tagged and tagged.compact:
        out.compact_request = tagged.compact
    if tagged and tagged.end_session:
        out.end_session = True
        out.end_on = None
    elif tagged and tagged.end_on:
        out.end_on = tagged.end_on
    if tagged and tagged.end_refused:
        out.end_refused = tagged.end_refused


#: Codex notifications that move the agent's state or usage, or say nothing a
#: reader needs, so they draw nothing. See ``docs/dev/codex-app-server-events.md``.
_CODEX_SILENT = frozenset(
    {
        "thread/started",
        "thread/status/changed",
        "thread/name/updated",
        "thread/goal/updated",
        "thread/goal/cleared",
        "mcpServer/startupStatus/updated",
        "turn/diff/updated",
        "item/plan/delta",
        "item/reasoning/summaryTextDelta",
        "item/reasoning/summaryPartAdded",
        "item/reasoning/textDelta",
        "item/commandExecution/outputDelta",
        "item/commandExecution/terminalInteraction",
        "item/fileChange/outputDelta",
        "item/fileChange/patchUpdated",
        "item/mcpToolCall/progress",
        "hook/started",
        "hook/completed",
        "item/autoApprovalReview/started",
        "deprecationNotice",
        # Codex 0.154 also reports a compaction as a ``contextCompaction`` item,
        # which is the one that draws.
        "thread/compacted",
    }
)

#: Codex thread items that are bookkeeping, or that no card can show, so they
#: draw nothing. An ``imageGeneration`` result is base64 image data.
_CODEX_SILENT_ITEMS = frozenset(
    {
        "subAgentActivity",
        "hookPrompt",
        "sleep",
        "functionCallOutput",
        "imageGeneration",
        "enteredReviewMode",
        "exitedReviewMode",
    }
)

#: Codex notifications a reader must see, drawn as an error item.
_CODEX_WARNINGS = frozenset({"warning", "configWarning", "guardianWarning"})

#: A finished Codex auto-review status that refused the action, as its verb.
_CODEX_REVIEW_REFUSED = {"denied": "denied", "timedOut": "timed out"}

#: The field that names what a Codex auto-review action does, by action type.
_CODEX_REVIEW_SUBJECT = {
    "command": "command",
    "execve": "program",
    "writeStdin": "processId",
    "networkAccess": "target",
    "mcpToolCall": "toolName",
    "requestPermissions": "reason",
}

#: A Codex turn status, as the ``turn_result`` subtype a Claude turn uses.
_CODEX_TURN_RESULT = {"completed": "success", "failed": "error"}

#: A Codex plan step status, as a ``TodoWrite`` todo status.
_CODEX_TODO_STATUS = {"inProgress": "in_progress"}


def _codex_event(
    out: "_Emitter", raw: Dict, read_file: ReadFile, show_refs: ShowRefs
) -> None:
    """One Codex app-server notification, as the items a Claude event makes.

    The method table is ``docs/dev/codex-app-server-events.md``.
    """
    method = _str(raw.get("method"))
    params = _dict(raw.get("params"))
    if "id" in raw:
        _codex_request(out, raw, method, params)
    elif method == "serverRequest/resolved":
        # Codex settled a request no reply answered. One the user answered has
        # left the pending set already.
        request_id = str(params.get("requestId"))
        if request_id in out.ctx.pending:
            out.end_wait(request_id)
    elif method == "thread/settings/updated":
        if mode := codex_mode_of(_dict(params.get("threadSettings"))):
            out.agent({"permissionMode": mode})
    elif method == "item/agentMessage/delta":
        if not out.message_only:
            _codex_delta(out, _str(params.get("itemId")), _str(params.get("delta")))
    elif method in ("item/started", "item/completed"):
        _codex_item(
            out,
            _dict(params.get("item")),
            method == "item/completed",
            read_file,
            show_refs,
        )
    elif method == "turn/started":
        out.ctx = replace(out.ctx, turn_ended=False)
        if not out.ctx.pending:
            out.agent({"state": "processing"})
    elif method == "turn/completed":
        _codex_turn_completed(out, _dict(params.get("turn")))
    elif method == "turn/plan/updated":
        steps = params.get("plan")
        todos = [
            {
                "content": _str(step.get("step")),
                "status": _CODEX_TODO_STATUS.get(
                    _str(step.get("status")), _str(step.get("status"))
                ),
                "activeForm": _str(step.get("step")),
            }
            for step in (steps if isinstance(steps, list) else [])
            if isinstance(step, dict)
        ]
        out.append(
            {
                "type": "tool_call",
                "toolUseId": "",
                "tool": "TodoWrite",
                "input": {"todos": todos},
                "status": "done",
            }
        )
    elif method == "thread/tokenUsage/updated":
        usage = _dict(params.get("tokenUsage"))
        # ``total`` is the thread's running sum, so a replay replaces it rather
        # than adding to it. ``last`` is the newest request: the occupancy.
        total = _count(_dict(usage.get("total")).get("totalTokens"))
        last = _count(_dict(usage.get("last")).get("totalTokens"))
        # Codex reports usage once per model request.
        patch: Dict = {"lastRequestAt": out.event_ts or out.now}
        if total is not None:
            patch["totalTokens"] = total
        if last is not None:
            patch["contextTokens"] = last
        out.agent(patch)
    elif method in _CODEX_WARNINGS:
        out.append({"type": "error", "message": _str(params.get("message"))})
    elif method == "item/autoApprovalReview/completed":
        _codex_review(out, params)
    elif method == "error":
        # A final error also fails the turn, and ``turn/completed`` reports it.
        if params.get("willRetry"):
            message = _str(_dict(params.get("error")).get("message"))
            out.append({"type": "error", "message": f"{message} Retrying."})
    elif method not in _CODEX_SILENT:
        out.append({"type": "raw_event", "method": method, "params": params})


def _codex_review(out: "_Emitter", params: Dict) -> None:
    """A refused auto-review, as an error item; an approved one draws nothing.

    Codex marks the payload ``[UNSTABLE]``, so each field is read defensively.
    """
    review = _dict(params.get("review"))
    verb = _CODEX_REVIEW_REFUSED.get(_str(review.get("status")))
    if not verb:
        return
    action = _dict(params.get("action"))
    kind = _str(action.get("type"))
    if kind == "applyPatch":
        files = action.get("files")
        subject = ", ".join(_str(f) for f in (files if isinstance(files, list) else []))
    else:
        field = _CODEX_REVIEW_SUBJECT.get(kind)
        subject = _str(action.get(field)) if field else ""
    risk = _str(review.get("riskLevel"))
    head = " ".join(
        part for part in (kind, subject, f"({risk})" if risk else "") if part
    )
    message = ": ".join(
        part
        for part in (f"Auto-review {verb}", head, _str(review.get("rationale")))
        if part
    )
    out.append({"type": "error", "message": message})


def _codex_delta(out: "_Emitter", item_id: str, text: str) -> None:
    """One chunk of a Codex agent message, into the partial message."""
    partial = out.ctx.partial
    if partial is None or partial.message_id != item_id:
        out.close_partial()
        partial = PartialMessage(message_id=item_id, index=0)
    _grow_partial(out, partial, text)


def _codex_turn_completed(out: "_Emitter", turn: Dict) -> None:
    status = _str(turn.get("status"))
    out.close_partial()
    if error := _str(_dict(turn.get("error")).get("message")):
        out.append({"type": "error", "message": error})
    out.append(
        {
            "type": "turn_result",
            "subtype": _CODEX_TURN_RESULT.get(status, status or "success"),
            # Codex reports no price.
            "costUsd": 0,
            "durationMs": _num(turn.get("durationMs")),
        }
    )
    out.end_every_wait()
    out.ctx = replace(out.ctx, turn_ended=True)
    out.turn_end = True
    out.agent({"state": _state_after_turn(out.ctx)})


def _codex_item(
    out: "_Emitter",
    item: Dict,
    completed: bool,
    read_file: ReadFile,
    show_refs: ShowRefs,
) -> None:
    """One Codex thread item, started or completed.

    A message draws when it completes; its deltas drew it so far. A tool call
    draws running when it starts, and settles in place when it completes.
    """
    kind = _str(item.get("type"))
    item_id = _str(item.get("id"))
    if kind in _CODEX_SILENT_ITEMS:
        return
    if kind == "userMessage":
        if completed and (text := _codex_text(item.get("content"))):
            _user_text(out, text, show_refs)
        return
    if kind in ("agentMessage", "plan"):
        if completed and (text := _str(item.get("text"))):
            _assistant_text(out, text, item_id, read_file)
        return
    if kind == "reasoning":
        text = _codex_text([item.get("summary"), item.get("content")])
        if completed and text:
            out.append(
                {
                    "type": "message",
                    "role": "assistant",
                    "markdown": f"<user-attention low>\n{text}",
                }
            )
        return
    if kind == "contextCompaction":
        if completed:
            # The usage update before it already holds the compacted size.
            post = out.agent_entity["contextTokens"]
            out.append(
                {
                    "type": "compact",
                    "trigger": "manual",
                    "preTokens": 0,
                    "postTokens": post,
                }
            )
            out.compacted = (None, post)
        return
    if kind == "commandExecution" and item.get("source") == "userShell":
        _codex_shell(out, item, completed)
        return
    calls = _codex_tool_calls(kind, item)
    if calls is None:
        # Every start draws nothing. A completed item of a type Codex 0.154
        # does not define is kept, so a new type shows until it is mapped.
        if completed:
            out.append(
                {"type": "raw_event", "method": "item/completed", "params": item}
            )
        return
    status = _codex_status(item)
    for tool_use_id, tool, tool_input in calls:
        opened = out.ctx.open_tool_calls.get(tool_use_id)
        if not completed:
            if opened is None:
                out.append(
                    {
                        "type": "tool_call",
                        "toolUseId": tool_use_id,
                        "tool": tool,
                        "input": tool_input,
                        "status": "running",
                    },
                    tool_use_id,
                )
                out.ctx = replace(
                    out.ctx,
                    open_tool_calls={
                        **out.ctx.open_tool_calls,
                        tool_use_id: tool_use_id,
                    },
                )
            continue
        settled = {
            "input": tool_input,
            "status": status,
            "output": _codex_output(kind, item),
        }
        if opened is None:
            out.append(
                {
                    "type": "tool_call",
                    "toolUseId": tool_use_id,
                    "tool": tool,
                    **settled,
                },
                tool_use_id,
            )
        else:
            out.update(opened, settled)
            open_calls = dict(out.ctx.open_tool_calls)
            open_calls.pop(tool_use_id, None)
            out.ctx = replace(out.ctx, open_tool_calls=open_calls)


def _codex_shell(out: "_Emitter", item: Dict, completed: bool) -> None:
    """A ``thread/shellCommand`` command, as the shell item a ``!`` line makes."""
    key = f"shell:{_str(item.get('id'))}"
    opened = out.ctx.open_tool_calls.get(key)
    if not completed:
        if opened is None:
            item_id = out.append(
                {
                    "type": "shell",
                    "command": command_of(item),
                    "output": "",
                    "status": "running",
                }
            )
            out.ctx = replace(
                out.ctx, open_tool_calls={**out.ctx.open_tool_calls, key: item_id}
            )
        return
    patch = {
        "output": _str(item.get("aggregatedOutput")),
        "status": _codex_status(item),
    }
    if opened is None:
        out.append({"type": "shell", "command": command_of(item), **patch})
        return
    out.update(opened, patch)
    open_calls = dict(out.ctx.open_tool_calls)
    open_calls.pop(key, None)
    out.ctx = replace(out.ctx, open_tool_calls=open_calls)


def _codex_tool_calls(kind: str, item: Dict) -> list[tuple[str, str, Dict]] | None:
    """The Claude tool calls a Codex item is, as (tool use id, tool, input).

    ``None`` for an item that is no tool call.
    """
    item_id = _str(item.get("id"))
    if kind == "commandExecution":
        return [
            (
                item_id,
                "Bash",
                {"command": command_of(item), "cwd": _str(item.get("cwd"))},
            )
        ]
    if kind == "fileChange":
        changes = item.get("changes")
        return [
            # The first change keeps the item id, which an approval names.
            (item_id if n == 0 else f"{item_id}:{n}", *_codex_file_change(change))
            for n, change in enumerate(changes if isinstance(changes, list) else [])
            if isinstance(change, dict)
        ]
    if kind == "mcpToolCall":
        tool = f"mcp__{_str(item.get('server'))}__{_str(item.get('tool'))}"
        return [(item_id, tool, _dict(item.get("arguments")))]
    if kind == "webSearch":
        return [(item_id, "WebSearch", {"query": _str(item.get("query"))})]
    if kind == "collabAgentToolCall":
        agent_input = {
            "description": _str(item.get("tool")),
            "prompt": _str(item.get("prompt")),
        }
        if model := _str(item.get("model")):
            agent_input["model"] = model
        return [(item_id, "Agent", agent_input)]
    if kind == "dynamicToolCall":
        tool = _str(item.get("tool"))
        if namespace := _str(item.get("namespace")):
            tool = f"{namespace}__{tool}"
        return [(item_id, tool, _dict(item.get("arguments")))]
    if kind == "imageView":
        return [(item_id, "Read", {"file_path": _str(item.get("path"))})]
    return None


def _codex_file_change(change: Dict) -> tuple[str, Dict]:
    """One changed file, as the ``Edit`` or ``Write`` the Edit card draws.

    The card diffs two strings, so the unified diff is split into its sides.
    """
    path = _str(change.get("path"))
    diff = _str(change.get("diff"))
    kind = _str(_dict(change.get("kind")).get("type"))
    old, new = _diff_sides(diff)
    if kind == "add":
        return "Write", {"file_path": path, "content": new if "@@" in diff else diff}
    if kind == "delete":
        return "Edit", {
            "file_path": path,
            "old_string": old if "@@" in diff else diff,
            "new_string": "",
        }
    return "Edit", {"file_path": path, "old_string": old, "new_string": new}


def _diff_sides(diff: str) -> tuple[str, str]:
    """The old and new text a unified diff's hunks show."""
    old: list[str] = []
    new: list[str] = []
    for line in diff.splitlines(keepends=True):
        if line.startswith(("@@", "---", "+++", "\\")):
            continue
        if line.startswith("-"):
            old.append(line[1:])
        elif line.startswith("+"):
            new.append(line[1:])
        else:
            text = line[1:] if line.startswith(" ") else line
            old.append(text)
            new.append(text)
    return "".join(old), "".join(new)


def _codex_request(out: "_Emitter", raw: Dict, method: str, params: Dict) -> None:
    """A Codex server request, or the adapter's reply to one.

    An approval is a permission ask, and its reply the answer. Any other
    request draws raw: the adapter refused it.
    """
    # Codex numbers its requests; the Claude wire's request ids are strings.
    request_id = str(raw.get("id"))
    if "result" in raw or "error" in raw:
        if request_id in out.ctx.pending:
            decision = _dict(raw.get("result")).get("decision")
            response: Dict = {"behavior": "allow" if allowed(decision) else "deny"}
            if not allowed(decision):
                response["message"] = _str(raw.get(REASON_KEY)) or "Denied by user"
            remembered = allowed(decision) and decision != "accept"
            out.response(request_id, response, remembered=remembered)
        return
    approval = approval_of(method, params)
    if approval is None:
        out.append({"type": "raw_event", "method": method, "params": params})
    elif not out.message_only:
        out.request(
            request_id,
            approval.tool_use_id,
            approval.tool,
            approval.input,
            approval.description,
            remember=approval.remember_label,
        )


def _codex_output(kind: str, item: Dict) -> str:
    if kind == "dynamicToolCall":
        return _codex_text(item.get("contentItems"))
    if kind == "collabAgentToolCall":
        states = _dict(item.get("agentsStates")).values()
        return _codex_text([_dict(state).get("message") for state in states])
    if "aggregatedOutput" in item:
        return _str(item.get("aggregatedOutput"))
    if error := _str(_dict(item.get("error")).get("message")):
        return error
    content = _dict(item.get("result")).get("content")
    return _codex_text(content)


def _codex_text(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, dict):
        return _codex_text(value.get("text"))
    if isinstance(value, list):
        return "\n\n".join(part for entry in value if (part := _codex_text(entry)))
    return ""


def _codex_status(item: Dict) -> str:
    status = _str(item.get("status"))
    if status in {"inProgress", "running"}:
        return "running"
    if status in {"declined", "denied"}:
        return "denied"
    exit_code = item.get("exitCode")
    if (
        status in {"failed", "error"}
        or item.get("error")
        or item.get("success") is False
        or (
            isinstance(exit_code, int)
            and not isinstance(exit_code, bool)
            and exit_code != 0
        )
    ):
        return "error"
    return "done"


def _partial_chunk(out: "_Emitter", chunk: Dict) -> None:
    """One chunk of the message the agent is writing, into its partial message.

    Emits transcript events only. The rules are in
    ``docs/dev/orchestrator-server.md``, "A partial message".
    """
    kind = chunk.get("type")
    if kind == "message_start":
        out.close_partial()
        message_id = _str(_dict(chunk.get("message")).get("id"))
        out.ctx = replace(out.ctx, partial=PartialMessage(message_id=message_id))
        return
    partial = out.ctx.partial
    index = chunk.get("index")
    if partial is None or not isinstance(index, int):
        return
    if kind == "content_block_start":
        out.close_partial()
        is_text = _dict(chunk.get("content_block")).get("type") == "text"
        out.ctx = replace(
            out.ctx,
            partial=PartialMessage(
                message_id=partial.message_id, index=index if is_text else None
            ),
        )
        return
    delta = _dict(chunk.get("delta"))
    if kind != "content_block_delta" or delta.get("type") != "text_delta":
        return
    if index != partial.index:
        return
    _grow_partial(out, partial, _str(delta.get("text")))


def _grow_partial(out: "_Emitter", partial: PartialMessage, text: str) -> None:
    """Add ``text`` to the partial message, and show what may be shown of it."""
    partial = replace(partial, text=partial.text + text)
    shown = partial_text(partial.text)
    if not partial.item_id:
        if shown:
            item_id = out.append(
                {
                    "type": "message",
                    "role": "assistant",
                    "markdown": shown,
                    "partial": True,
                }
            )
            partial = replace(partial, item_id=item_id, shown=shown)
    elif shown != partial.shown:
        # A chunk inside a held-back tag changes nothing on screen.
        out.partial(partial.item_id, shown)
        partial = replace(partial, shown=shown)
    out.ctx = replace(out.ctx, partial=partial)


def _state_after_turn(ctx: NormaliseContext) -> str:
    """What an agent whose turn has ended reads: ``delegating`` while a
    subagent runs, else ``background`` while a shell runs, else ``idle``."""
    if ctx.running_subagents:
        return "delegating"
    return "background" if ctx.shells_running else "idle"


def _background_shells(raw: Dict) -> list[BackgroundShell]:
    """The shells a ``background_tasks_changed`` snapshot lists, subagents left out.

    Mirrors ``agent_model._background_shells``.
    """
    tasks = raw.get("tasks")
    return [
        {"id": _str(task.get("task_id")), "description": _str(task.get("description"))}
        for task in (tasks if isinstance(tasks, list) else [])
        if isinstance(task, dict) and task.get("task_type") != "local_agent"
    ]


def background_shells_of_row(value: Any) -> list[BackgroundShell]:
    """The shells a host row or detail frame lists under ``background``.

    None from a host that predates the field.
    """
    return [
        {"id": _str(row.get("id")), "description": _str(row.get("description"))}
        for row in (value if isinstance(value, list) else [])
        if isinstance(row, dict)
    ]


def mark_exited(
    state: ClientState, ctx: NormaliseContext, exit_code: int | None, now: str
) -> Normalised:
    """The events for an agent whose process has gone. Mirrors ``agent_model.mark_exited``."""
    agent = state["world"]["agents"].get(ctx.agent_id)
    if agent is None:
        return Normalised([], ctx)
    out = _Emitter(state, agent, ctx, now)
    out.close_partial()
    out.end_every_wait()
    # The shells died with the process.
    out.ctx = replace(out.ctx, shells_running=False)
    out.agent({"state": "exited", "exitCode": exit_code, "backgroundShells": []})
    if exit_code not in (0, None) and not agent["parent"]:
        # A subagent's failure is the parent's to report: the parent gets the
        # notification and says what it makes of it. A `None` code is an exit
        # nobody observed — a daemon that could not confirm the agent, not a
        # process that failed — so it raises nothing.
        out.raise_attention("agent_exited", f"Exited with code {exit_code}", None, None)
    return out.done()


def revive_agent(
    state: ClientState,
    ctx: NormaliseContext,
    row_state: str,
    now: str,
    *,
    task_id: str,
    project: str,
    worktree_id: str,
) -> Normalised:
    """The events for an exited agent that has come back under its own id.

    A resume keeps the agent id, so the row that returns names the agent the
    world already holds. The exit is over: the code is cleared and the item
    that asked someone to look at it goes with it. The inverse of
    :func:`mark_exited`.

    The links are re-resolved in the same event, not a following one. A task or
    worktree that arrived while the agent was gone would otherwise leave the
    revived agent on screen with a stale link until the next poll.
    """
    agent = state["world"]["agents"].get(ctx.agent_id)
    if agent is None:
        return Normalised([], ctx)
    out = _Emitter(state, agent, ctx, now)
    out.agent(
        {
            "state": row_state,
            "exitCode": None,
            "taskId": task_id,
            "project": project,
            "worktreeId": worktree_id,
        }
    )
    for item in state["world"]["attention"].values():
        if (
            item["kind"] == "agent_exited"
            and item["agentId"] == ctx.agent_id
            and item["clearedAt"] is None
        ):
            out.clear(item["id"])
    return out.done()


class _Emitter:
    """Collects the events for one raw event and threads the context through."""

    def __init__(
        self,
        state: ClientState,
        agent: Agent,
        ctx: NormaliseContext,
        now: str,
        *,
        message_only: bool = False,
        event_ts: str = "",
        files: FileRegistry | None = None,
    ):
        self.state = state
        self.files = files if files is not None else FileRegistry()
        self.now = now
        #: When the event being normalised happened, as the daemon stamped it.
        #: An item takes this over ``now``, so a replayed backlog keeps its own
        #: times instead of collapsing onto the moment of reattach. An emitter
        #: built without a source event leaves it empty and stamps ``now``.
        self.event_ts = event_ts
        self.agent_entity: Agent = agent
        self.agent_dirty = False
        #: Keep only what the agent last said of any agent patch: a subagent's
        #: stream moves nothing else about it.
        self.message_only = message_only
        self.ctx = ctx
        self.events: list[ServerEvent] = []
        # Entities this batch created, so a later step in the batch can update them.
        self.local_attention: dict[str, Attention] = {}
        self.local_documents: dict[str, Document] = {}
        #: The stage the agent marked, if it marked one. Last wins, as a note does.
        self.milestone: Milestone | None = None
        #: The PR the agent registered, if it named one. Last wins.
        self.pr_link = ""
        self.pr_withdrawn = False
        #: The live feedback params the agent set. Each one applies, in order.
        self.feedback_params: tuple[ParamSet, ...] = ()
        #: The compaction request the agent wrote. Last wins.
        self.compact_request: CompactRequest | None = None
        #: (pre, post) tokens, when the event was a compact boundary.
        self.compacted: tuple[int | None, int | None] | None = None
        self.compact_refused: str | None = None
        #: Whether the agent asked to end its session.
        self.end_session = False
        #: The event a conditional end waits for. Last wins.
        self.end_on: str | None = None
        self.end_refused = ""
        self.user_said = False
        #: Whether the event ended a turn.
        self.turn_end = False

    def _task_document_id(self, task_id: str, name: str) -> str:
        """The world id of the task's document ``name``: its store id, owned.

        The agent's prefix routes a request for the document to the server
        that runs the agent. See ``docs/dev/remote-hosts.md``, "Dispatch".
        """
        owner = IdSpace(owner_of(self.ctx.agent_id))
        return owner.own(attachment_id(task_id, name))

    def new_id(self) -> str:
        item_id = f"{self.ctx.agent_id}-{self.ctx.next_id}"
        self.ctx = replace(self.ctx, next_id=self.ctx.next_id + 1)
        return item_id

    def append(self, item: Dict, item_id: str | None = None) -> str:
        item_id = item_id if item_id is not None else self.new_id()
        self.events.append(
            {
                "type": "transcript.append",
                "agentId": self.ctx.agent_id,
                "item": {**item, "id": item_id, "ts": self.event_ts or self.now},
            }
        )
        return item_id

    def update(self, item_id: str, patch: Dict) -> None:
        self.events.append(
            {
                "type": "transcript.update",
                "agentId": self.ctx.agent_id,
                "itemId": item_id,
                "patch": patch,
            }
        )

    def partial(self, item_id: str, markdown: str) -> None:
        """The whole text so far of a partial message. It takes no seq."""
        self.events.append(
            {
                "type": "transcript.partial",
                "agentId": self.ctx.agent_id,
                "itemId": item_id,
                "markdown": markdown,
            }
        )

    def close_partial(self) -> None:
        """End the partial message on screen, keeping the text it has.

        For a message that will not arrive whole. One that does is closed by
        the ``assistant`` branch, under the same id.
        """
        partial = self.ctx.partial
        if partial is None:
            return
        if partial.item_id:
            self.update(partial.item_id, {"partial": False})
        self.ctx = replace(self.ctx, partial=None)

    def agent(self, patch: Dict) -> None:
        if self.message_only:
            patch = {
                k: v for k, v in patch.items() if k in ("lastMessage", "lastMessageAt")
            }
            if not patch:
                return
        self.agent_entity = {**self.agent_entity, **patch}  # type: ignore[typeddict-item]
        self.agent_dirty = True

    def tool_result(self, block: Dict, tool_use_result: Dict | None = None) -> None:
        tool_use_id = _str(block.get("tool_use_id"))
        item_id = self.ctx.open_tool_calls.get(tool_use_id)
        if not item_id:
            return
        denied = tool_use_id in self.ctx.denied_tool_uses
        if denied:
            self.ctx = replace(
                self.ctx,
                denied_tool_uses=tuple(
                    t for t in self.ctx.denied_tool_uses if t != tool_use_id
                ),
            )
        status = "denied" if denied else ("error" if block.get("is_error") else "done")
        patch: Dict = {"status": status, "output": _result_text(block.get("content"))}
        read_paths = dict(self.ctx.read_paths)
        read_path = read_paths.pop(tool_use_id, None)
        image = _result_image(block.get("content"))
        if read_path and image is not None:
            patch["image"] = {
                "url": self.file_url(read_path),
                "sha256": _comparable_sha256(image, tool_use_result or {}),
            }
        self.update(item_id, patch)
        open_calls = dict(self.ctx.open_tool_calls)
        open_calls.pop(tool_use_id, None)
        self.ctx = replace(self.ctx, open_tool_calls=open_calls, read_paths=read_paths)

    def file_url(self, path: str) -> str | None:
        """The ``/api/files`` URL of a file the agent named, or ``None`` when refused.

        See "The file registry" in ``docs/dev/orchestrator-server.md``.
        """
        file_id = self.files.register(self.new_id(), self.agent_entity["cwd"], path)
        return None if file_id is None else f"/api/files/{file_id}"

    def previous_version(self, kind: str, title: str) -> Document | None:
        """The plan this one is the next version of, if there is one.

        A plan sent back for changes comes around again as the next version of
        the same document, so its comments stay attached. Anything else starts
        at version 1. A tagged document versions by path instead.
        """
        return next(
            (
                d
                for d in self.state["world"]["documents"].values()
                if d["agentId"] == self.ctx.agent_id
                and d["kind"] == kind
                and d["title"] == title
                and d["status"] == "changes-requested"
            ),
            None,
        )

    def documents(self) -> dict[str, Document]:
        """Every document, with the ones this batch changed in their new state."""
        return {**self.state["world"]["documents"], **self.local_documents}

    def _in_scope(self, doc: Document) -> bool:
        """Whether ``doc`` shares this agent's scope: its task, else the agent itself."""
        task_id = self.agent_entity["taskId"]
        if task_id:
            return doc["taskId"] == task_id
        return doc["agentId"] == self.ctx.agent_id

    def tagged_document(self, tag: DocumentTag, read_file: ReadFile) -> None:
        """Mint one document per file a ``<doc-file>`` tag names.

        The path is the document's identity. A path presented before, in the
        same scope, is that document's next version whatever its status, so a
        revision replaces its entry rather than adding one. A task agent's
        document takes the id its Task document is stored under, so the entry
        the server built from the store at start is the one it finds.

        A tagged document opens at ``draft``: nothing waits behind it, so a
        changelog the user was asked to read must not present as a decision.
        ``review="true"`` is how an agent asks for a verdict, and only that
        raises an attention item — one for the group.
        """
        task_id = self.agent_entity["taskId"]
        earlier: dict[str, Document] = {}
        if task_id:
            found = self.documents()
            for name in tag.filenames:
                stored = found.get(self._task_document_id(task_id, name))
                if stored is not None:
                    earlier[name] = stored
        else:
            for doc in self.documents().values():
                source = doc["source"]
                if source.get("type") == "draft_file" and self._in_scope(doc):
                    earlier.setdefault(source["filename"], doc)
        matched = [earlier[name] for name in tag.filenames if name in earlier]
        group_id = matched[0]["group"]["id"] if matched else self.new_id()
        # Every group a named path came from is replaced by this tag, not only
        # the one it joins: a path moved out of a group takes that group's
        # verdict with it.
        replaced = {group_id} | {d["group"]["id"] for d in matched}
        members: list[str] = []
        for position, filename in enumerate(tag.filenames):
            previous = earlier.get(filename)
            document_id = (
                self._task_document_id(task_id, filename)
                if task_id
                else previous["id"]
                if previous
                else self.new_id()
            )
            body = replace_media(
                self._file_body(filename, read_file), self._shown_media
            )
            doc: Document = {
                "id": document_id,
                "agentId": self.ctx.agent_id,
                "taskId": self.agent_entity["taskId"],
                "kind": tag.kind,
                "title": self._member_title(tag, filename, body),
                "markdown": as_plan(body) if tag.kind == DRAFT_KIND else body,
                "version": (previous["version"] if previous else 0) + 1,
                "status": "awaiting-review" if tag.review else "draft",
                "source": {
                    "type": "draft_file",
                    # `None` for a file that cannot be read: there is nothing
                    # to serve or promote, and the markdown says so.
                    "fileId": self.files.register(
                        self.new_id(), self.agent_entity["cwd"], filename
                    ),
                    "filename": filename,
                },
                "group": {"id": group_id, "title": tag.title, "position": position},
                "archived": previous["archived"] if previous else False,
                "links": previous["links"] if previous else [],
            }
            self.local_documents[document_id] = doc
            self.events.append({"type": "upsert", "kind": "document", "entity": doc})
            members.append(document_id)
        # A member the new tag left out is no longer part of what is decided.
        for gid in replaced:
            for doc in group_members(self.documents().values(), gid):
                if doc["id"] not in members:
                    self.document_status(doc["id"], "superseded")
        # A re-present replaces the group's item rather than stacking another.
        in_group = {
            d["id"] for d in self.documents().values() if d["group"]["id"] in replaced
        }
        attention = {**self.state["world"]["attention"], **self.local_attention}
        for item in attention.values():
            if (
                item["kind"] == "document_review"
                and item["documentId"] in in_group
                and item["clearedAt"] is None
            ):
                self.clear(item["id"])
        if tag.review:
            self.raise_attention(
                "document_review", f"{tag.title} awaiting review", None, members[0]
            )

    @staticmethod
    def _member_title(tag: DocumentTag, filename: str, body: str) -> str:
        """A task draft's own title, else the tag's for one file, else the path."""
        if tag.kind == DRAFT_KIND:
            try:
                return parse_draft(body).title
            except ValueError:
                pass
        return tag.title if len(tag.filenames) == 1 else filename

    def show_image(self, image: ImageTag) -> str | None:
        """The markdown that shows one ``<image>``, or ``None`` to refuse it.

        Registering the file is what makes it reachable, so a path the registry
        refuses yields no URL and the reader is told the picture is missing.
        The bytes are not read here: an image's body must stay out of the
        world, so only a pointer to it goes in.
        """
        url = self.file_url(image.src)
        return None if url is None else markdown_ref(image.alt, url)

    def show_link(self, link: CardLink) -> str:
        """The markdown link that shows one link card.

        A document card's id takes the agent's prefix, as a tagged document's
        does, so the card finds the entry the world holds.
        """
        return card_markdown(link, self._task_document_id)

    def _shown_media(self, ref: MediaRef) -> str:
        """One media ref of a document body, pointed at the route that serves it.

        A document's path resolves against the worktree root, as an
        ``<image src>`` does, and a refused one leaves the same prose.
        """
        url = self.file_url(ref.target)
        return not_shown(ref.target) if url is None else markdown_ref(ref.alt, url)

    def _file_body(self, filename: str, read_file: ReadFile) -> str:
        """``filename``'s content, or prose saying why the user is not reading it."""
        cwd = self.agent_entity["cwd"]
        body = read_file(cwd, filename) if stays_within(cwd, filename) else None
        if body is not None:
            return body
        return (
            f"`{filename}` could not be read.\n\n"
            f"The agent named it, and it is not a readable file in `{cwd or 'its worktree'}`."
        )

    def request(
        self,
        request_id: str,
        tool_use_id: str,
        tool: str,
        inp: Dict,
        description: str,
        *,
        remember: str = "",
    ) -> None:
        document_id: str | None = None
        if tool == QUESTION_TOOL:
            questions = _questions_of(inp)
            item_id = self.append(
                {"type": "question", "requestId": request_id, "questions": questions}
            )
            kind = "question"
            summary = questions[0]["question"] if questions else tool
            wait_state = "awaiting-question"
        elif tool == PLAN_TOOL:
            plan = _str(inp.get("plan"))
            task_id = self.agent_entity["taskId"]
            if task_id:
                # One plan document per task: see docs/adr/0001-task-documents.md.
                document_id = self._task_document_id(task_id, PLAN_NAME)
                previous = self.documents().get(document_id)
            else:
                previous = self.previous_version("plan", "Plan")
                document_id = previous["id"] if previous else self.new_id()
            doc: Document = {
                "id": document_id,
                "agentId": self.ctx.agent_id,
                "taskId": self.agent_entity["taskId"],
                "kind": "plan",
                "title": "Plan",
                "markdown": plan or self.ctx.last_assistant_text,
                "version": (previous["version"] if previous else 0) + 1,
                "status": "awaiting-review",
                "source": {
                    "type": "plan_review",
                    "requestId": request_id,
                    "planFilePath": _str(inp.get("planFilePath")) if plan else "",
                },
                # A plan is a group of one.
                "group": {"id": document_id, "title": "Plan", "position": 0},
                "archived": previous["archived"] if previous else False,
                "links": previous["links"] if previous else [],
            }
            self.local_documents[document_id] = doc
            self.events.append({"type": "upsert", "kind": "document", "entity": doc})
            item_id = self.append(
                {
                    "type": "plan_review",
                    "requestId": request_id,
                    "documentId": document_id,
                }
            )
            kind = "plan_review"
            summary = "Plan awaiting review"
            wait_state = "awaiting-plan-review"
        else:
            ask: Dict = {
                "type": "permission_request",
                "requestId": request_id,
                "tool": tool,
                "input": inp,
                "description": description,
            }
            if remember:
                ask["remember"] = remember
            item_id = self.append(ask)
            kind = "permission"
            summary = description or tool
            wait_state = "awaiting-permission"
        attention_id = self.raise_attention(kind, summary, request_id, document_id)
        held = {
            **self.ctx.pending,
            request_id: PendingContext(
                request_id=request_id,
                tool_use_id=tool_use_id,
                tool=tool,
                summary=summary,
                input=inp,
                item_id=item_id,
                attention_id=attention_id,
                document_id=document_id,
            ),
        }
        self.ctx = replace(self.ctx, pending=held)
        self.agent(
            {
                "state": wait_state,
                "pendingRequestIds": list(held),
                "waitingOn": summary,
            }
        )

    def response(
        self, request_id: str, payload: Dict, *, remembered: bool = False
    ) -> None:
        pending = self.ctx.pending.get(request_id)
        if pending is None:
            return
        allow = payload.get("behavior") == "allow"
        if pending.tool == QUESTION_TOOL:
            answers = _dict(_dict(payload.get("updatedInput")).get("answers"))
            if answers:
                self.update(pending.item_id, {"answers": answers})
            elif not allow:
                # A deny is a reply: the question is settled, not stale.
                self.update(
                    pending.item_id,
                    {"declined": True, "reason": _str(payload.get("message"))},
                )
        elif pending.tool == PLAN_TOOL:
            patch: Dict = {"decision": "approve" if allow else "deny"}
            if not allow:
                patch["reason"] = _str(payload.get("message"))
            self.update(pending.item_id, patch)
            if pending.document_id:
                self.document_status(
                    pending.document_id, "approved" if allow else "changes-requested"
                )
            if allow:
                # Maelstrom's own marker, not the agent's. An approval
                # interrupts the agent and clears its context before it says
                # anything, so there is no turn in which it could write one.
                # A denial reaches no stage: the agent goes back to planning.
                self.milestone = Milestone(
                    agent_id=self.ctx.agent_id,
                    name="planned",
                    at=self.event_ts or self.now,
                    recognised=True,
                )
                self.ctx = replace(self.ctx, handing_over=True)
        else:
            patch = {"decision": "allow" if allow else "deny"}
            if not allow:
                patch["reason"] = _str(payload.get("message"))
            elif remembered:
                patch["remembered"] = True
            self.update(pending.item_id, patch)
        self.end_wait(request_id, answered=True)

    def end_wait(self, request_id: str, *, answered: bool = False) -> None:
        """End one wait, and mark its item stale unless ``answered``.

        See ``CONTEXT.md``, "Stale prompt". ``answered`` is for ``response``,
        which has patched the item already. A result, a cancel and an exit all
        leave it false. The other waits stand: an answer to one ask says
        nothing about another.
        """
        pending = self.ctx.pending.get(request_id)
        if pending is not None:
            if not answered:
                self.update(pending.item_id, {"stale": True})
                # The plan's own review bar reads the document, not the
                # transcript item, so the document has to leave
                # ``awaiting-review`` with it.
                if pending.document_id:
                    self.document_status(pending.document_id, "stale")
            self.clear(pending.attention_id)
        held = {k: v for k, v in self.ctx.pending.items() if k != request_id}
        self.ctx = replace(self.ctx, pending=held)
        self._report_waits(held)

    def end_every_wait(self) -> None:
        """End every wait at once: a result, an exit, or a host that moved on.

        Unconditional on the agent patch: a truncated transcript can leave the
        row naming a request the context could not rebuild, and that row still
        has to come clean.
        """
        for request_id in list(self.ctx.pending):
            self.end_wait(request_id)
        self._report_waits({})

    def shells(self, shells: list[BackgroundShell]) -> None:
        """Take the background shells as the host now lists them.

        An idle agent's state follows, as ``agent_model._status_without_asks``
        derives it whatever order the events came in. ``delegating`` is left
        alone: this context may not know the subagents that set it.
        """
        self.ctx = replace(self.ctx, shells_running=bool(shells))
        self.agent({"backgroundShells": shells})
        if self.agent_entity["state"] in ("idle", "background"):
            self.agent({"state": _state_after_turn(self.ctx)})

    def _report_waits(self, held: dict[str, PendingContext]) -> None:
        """Tell the world which asks are still open, and what it waits on."""
        oldest = next(iter(held.values()), None)
        self.agent(
            {
                "pendingRequestIds": list(held),
                "waitingOn": oldest.summary if oldest else "",
            }
        )
        if not held:
            ended = self.ctx.turn_ended
            self.agent(
                {"state": _state_after_turn(self.ctx) if ended else "processing"}
            )

    def raise_attention(
        self, kind: str, summary: str, request_id: str | None, document_id: str | None
    ) -> str:
        attention_id = f"att-{self.new_id()}"
        item: Attention = {
            "id": attention_id,
            "kind": kind,
            "agentId": self.ctx.agent_id,
            "taskId": self.agent_entity["taskId"],
            "documentId": document_id,
            "requestId": request_id,
            "summary": summary,
            "raisedAt": self.event_ts or self.now,
            "clearedAt": None,
        }
        self.local_attention[attention_id] = item
        self.events.append({"type": "upsert", "kind": "attention", "entity": item})
        return attention_id

    def clear(self, attention_id: str) -> None:
        item = self.local_attention.get(attention_id) or self.state["world"][
            "attention"
        ].get(attention_id)
        if item is None or item["clearedAt"] is not None:
            return
        cleared: Attention = {**item, "clearedAt": self.event_ts or self.now}
        self.local_attention[attention_id] = cleared
        self.events.append({"type": "upsert", "kind": "attention", "entity": cleared})

    def document_status(self, document_id: str, status: str) -> None:
        doc = self.local_documents.get(document_id) or self.state["world"][
            "documents"
        ].get(document_id)
        if doc is None:
            return
        nxt: Document = {**doc, "status": status}
        self.local_documents[document_id] = nxt
        self.events.append({"type": "upsert", "kind": "document", "entity": nxt})

    def done(self) -> Normalised:
        if self.agent_dirty:
            self.events.append(
                {"type": "upsert", "kind": "agent", "entity": self.agent_entity}
            )
        return Normalised(
            self.events,
            self.ctx,
            self.milestone,
            self.pr_link,
            self.pr_withdrawn,
            self.feedback_params,
            self.compact_request,
            self.compacted,
            self.compact_refused,
            self.end_session,
            self.end_on,
            self.end_refused,
            self.user_said,
            self.turn_end,
        )


#: The line the harness opens an injected skill body with: the prefix, an
#: absolute path with no spaces, then a blank line. A user quoting the prefix
#: writes prose after it, so the whole shape is the test and not the prefix
#: alone — matching that loosely would fold a real message out of sight.
_SKILL_OPENING = re.compile(r"^Base directory for this skill: (/\S*)\n\n")

#: The opening of the continuation prompt a compact injects as a user turn.
#: The whole shape is the test, as with a skill: an operator asking about the
#: line writes prose after it, and folding that away would hide a real
#: message. See ``docs/dev/agent-daemon.md``, "A compact".
_COMPACT_SUMMARY_OPENING = re.compile(
    r"^This session is being continued from a previous conversation[^\n]*\n"
)

#: What the host echoes back for a slash command it ran itself. It is plumbing
#: rather than anything the operator wrote, and a compact leaves one directly
#: under the rule that already reports the compact.
#:
#: ``stdout`` only, and the body may not run past its own closing tag. A
#: greedy match spans from the first tag to the last, so a turn holding two
#: echoes either side of a real message would drop the message with them.
#: ``stderr`` is deliberately left on the transcript: a local command that
#: failed is the one whose output an operator is looking for.
_LOCAL_COMMAND_ECHO = re.compile(
    r"^<local-command-stdout>((?!</local-command-stdout>)[\s\S])*</local-command-stdout>\s*$"
)


#: The whole turn is one `<task-notification>` and nothing else. The children
#: vary — a background shell carries `<tool-use-id>` and `<output-file>`, a
#: subagent carries neither — so the anchor is the outer tag and the fields are
#: read separately. The body may not run past its own closing tag: a greedy
#: match would span two notifications either side of a real message and drop
#: the message with them, the failure `_LOCAL_COMMAND_ECHO` guards against.
_TASK_NOTIFICATION = re.compile(
    r"^<task-notification>((?!</task-notification>)[\s\S])*</task-notification>$"
)

#: One child of a notification: its name, then everything up to the matching
#: closing tag. Scanned across the body in order, so only direct children are
#: seen — a `<summary>` nested inside another child would otherwise win over
#: the real one, and the line would report the wrong result for finished work.
#: Whitespace between tags is free: the harness writes them newline-separated
#: in one place and space-separated in another, and neither is a promise.
_NOTIFICATION_CHILD = re.compile(r"<([a-z-]+)>([\s\S]*?)</\1>")


def _task_notification(text: str) -> dict[str, str] | None:
    """The fields of a task notification worth showing, or ``None``.

    Only ``status`` and ``summary``. A notification carrying neither is not
    worth a row, so it falls back to a message rather than drawing an empty
    line under a timestamp. See ``docs/dev/orchestrator-server.md``, "A task
    notification".
    """
    match = _TASK_NOTIFICATION.match(text.strip())
    if match is None:
        return None
    body = match.group(0)[len("<task-notification>") : -len("</task-notification>")]
    fields = {"status": "", "summary": ""}
    for child in _NOTIFICATION_CHILD.finditer(body):
        name, value = child.group(1), child.group(2)
        if name in fields and not fields[name]:
            fields[name] = value.strip()
    return fields if any(fields.values()) else None


def _count(value: object) -> int | None:
    """A token count off the wire, or ``None`` when it is not a number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return int(value)


def _compact_summary(text: str) -> bool:
    """Whether a user turn is the summary a compact wrote to continue on."""
    return _COMPACT_SUMMARY_OPENING.match(text) is not None


def _local_command_echo(text: str) -> bool:
    """Whether a user turn is only the host's echo of a slash command."""
    return _LOCAL_COMMAND_ECHO.match(text.strip()) is not None


#: The model an assistant event names when the host wrote it, not the model.
SYNTHETIC_MODEL = "<synthetic>"


def _interrupt_marker(text: str) -> bool:
    """Whether a user turn is the host's note that a turn was interrupted."""
    return text.startswith("[Request interrupted by user")


def _skill_loaded(text: str) -> str | None:
    """The skill a user turn is the body of, or ``None`` for an ordinary turn.

    The name is the last part of the path the opening line names, qualified
    by its plugin when it has one, as the harness names it. A path with no
    name left to read still loaded a skill, so it folds under a bare label
    rather than falling back to a message. See
    ``docs/dev/orchestrator-server.md``, "A loaded skill".
    """
    match = _SKILL_OPENING.match(text)
    if match is None:
        return None
    parts = [p for p in match.group(1).split("/") if p]
    if not parts:
        return "skill"
    name = parts[-1]
    plugin = _plugin_of(parts)
    return f"{plugin}:{name}" if plugin else name


#: The whole turn is one tag and nothing else, which is how the harness writes
#: it. Matching the tag loosely would fold any message that merely quotes it
#: out of sight behind a shell card.
_SHELL_INPUT = re.compile(r"^<bash-input>([\s\S]*)</bash-input>$")
_SHELL_OUTPUT = re.compile(
    r"^<bash-stdout>([\s\S]*)</bash-stdout><bash-stderr>([\s\S]*)</bash-stderr>$"
)


def _shell_input(text: str) -> str | None:
    """The command a shell-input turn names, or ``None`` for another turn."""
    match = _SHELL_INPUT.match(text)
    return match.group(1) if match else None


def _shell_output(text: str) -> str | None:
    """What a shell command wrote, or ``None`` for another turn.

    The two streams join for display: the card shows what the terminal would.
    They travel apart because the agent reads a failure as stderr text.
    """
    match = _SHELL_OUTPUT.match(text)
    if match is None:
        return None
    return "".join(part for part in (match.group(1), match.group(2)) if part)


def _plugin_of(parts: list[str]) -> str:
    """The plugin a skill path belongs to, or ``""`` for a plain skill."""
    for i, part in enumerate(parts):
        if part == "plugins" and i + 1 < len(parts):
            return parts[i + 1]
    return ""


def _blocks(raw: Dict) -> list[Dict]:
    """The content blocks of one message, whichever shape it takes.

    A turn the agent replays carries a list of blocks, but one the harness
    injects — a task notification, the echo of a slash command — carries its
    text as a plain string. Reading it as a text block keeps both on the
    transcript, so a turn the agent acted on is never shown as nothing.

    An ``isMeta`` turn stays on the transcript, unlike in
    ``transcript_store._first_prompt``, which skips one. The two answer
    different questions: this builds the transcript, which shows what the
    agent was given, and that one picks a session label, which should say
    what the session was for.
    """
    content = _dict(raw.get("message")).get("content")
    if isinstance(content, str):
        return [{"type": "text", "text": content}] if content else []
    if not isinstance(content, list):
        return []
    return [b for b in content if isinstance(b, dict)]


def _result_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [
            _str(b.get("text")) for b in content if isinstance(b, dict) and "text" in b
        ]
        return "\n".join(p for p in parts if p)
    return ""


def _result_image(content: Any) -> bytes | None:
    """The decoded bytes of the first base64 image in a tool result, if any."""
    if not isinstance(content, list):
        return None
    for b in content:
        if not isinstance(b, dict) or b.get("type") != "image":
            continue
        source = _dict(b.get("source"))
        if source.get("type") != "base64":
            continue
        try:
            return base64.b64decode(_str(source.get("data")), validate=True)
        except (binascii.Error, ValueError):
            return None
    return None


def _comparable_sha256(image: bytes, tool_use_result: Dict) -> str | None:
    """The hex SHA-256 of ``image``, or ``None`` when it is not the file's bytes.

    Claude Code resizes or re-encodes a large image before the agent sees it.
    Those bytes cannot hash to the file on disk, so a hash would mark every
    such read as changed. ``tool_use_result.file`` says when this happened.
    """
    file = _dict(tool_use_result.get("file"))
    dims = _dict(file.get("dimensions"))
    resized = (dims.get("displayWidth"), dims.get("displayHeight")) != (
        dims.get("originalWidth"),
        dims.get("originalHeight"),
    )
    size = file.get("originalSize")
    if resized or (isinstance(size, int) and size != len(image)):
        return None
    return hashlib.sha256(image).hexdigest()


def _questions_of(inp: Dict) -> list[Dict]:
    raw = inp.get("questions")
    questions = raw if isinstance(raw, list) else []
    out = []
    for q in questions:
        if not isinstance(q, dict):
            continue
        options = q.get("options")
        out.append(
            {
                "question": _str(q.get("question")),
                "header": _str(q.get("header")),
                "multiSelect": bool(q.get("multiSelect")),
                "options": [
                    {
                        "label": _str(o.get("label")),
                        "description": _str(o.get("description")),
                    }
                    for o in (options if isinstance(options, list) else [])
                    if isinstance(o, dict)
                ],
            }
        )
    return out


def _one_line(text: str, limit: int = 60) -> str:
    # ``re.split`` keeps the empty leading/trailing parts JS ``split`` keeps,
    # so a message with leading whitespace collapses identically on both sides.
    return " ".join(re.split(r"\s+", text))[:limit]


def _str(v: Any) -> str:
    return v if isinstance(v, str) else ""


def _num(v: Any) -> float | int:
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else 0


def _dict(v: Any) -> Dict:
    return v if isinstance(v, dict) else {}
