"""The orchestrator server, end to end over a real port.

The sources are in-memory and the agent host is scripted from the recorded
fixtures, so every case runs against ``Orchestrator`` as the browser would see
it: REST reads, change notices, transcript sockets, and commands with their
replies.
"""

import asyncio
import functools
import gzip
import ipaddress
import json
import os
import socket
import subprocess
import sys
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import AsyncExitStack, asynccontextmanager
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import quote

import aiohttp
import pytest
from agent_fixtures import make_change_comment, read_stamped_fixture
from aiohttp import web
from git_helpers import bare_remote, create_commit, setup_git_repo, setup_origin_main
from git_helpers import run_git as git
from yarl import URL

from mael_agent.agent_transport import ScriptedAsyncDaemonClient
from mael_agent.agent_wire import (
    PendingRequest,
    reply_for_approval,
    reply_for_denial,
)
from mael_agent.host_ids import IdSpace
from mael_common.audit_log import AuditLog
from mael_common.process_table import ProcessTableUnavailable
from mael_daemon.agent_model import (
    AgentState,
    build_agent_row,
)
from mael_domain import attachments, shared_dir, task_documents
from mael_domain import comms as comms_model
from mael_domain import operations as operations_model
from mael_domain import task as model
from mael_domain.agent_store import SqliteAgentStore, new_agent_record
from mael_domain.auth.model import DELEGATE, HOST, ApiKey, hash_secret
from mael_domain.auth.store import InMemoryAuthStore
from mael_domain.comm_store import (
    CommItem,
    CommUpdate,
    InMemoryCommStore,
    InMemoryCommUpdateStore,
)
from mael_domain.config import MaelstromConfig
from mael_domain.external_event import (
    ORCHESTRATOR,
    SESSION_COMPACTED,
    SESSION_NOT_COMPACTED,
    ExternalEvent,
    pr_events,
)
from mael_domain.external_event import parse as parse_external_event
from mael_domain.external_event import render as render_event
from mael_domain.feedback import format_controls, format_pick
from mael_domain.github_model import PrStatus, RateLimited
from mael_domain.integrations.errors import IntegrationError
from mael_domain.landing import (
    Deploy,
    Landings,
    Merge,
    NoLandingSignals,
    TrackedTask,
    tracked_tasks,
)
from mael_domain.landing_store import InMemoryTaskStepStore, StepEvent
from mael_domain.language_servers import LanguageServer, LocalRuntime
from mael_domain.live_feedback_key import sign
from mael_domain.operation_store import InMemoryOperationStore, OperationRecord
from mael_domain.orchestrator_data import InMemoryOrchestratorDataStore
from mael_domain.pr_ledger_store import SqlitePrLedgerStore
from mael_domain.protocol import HostUsage
from mael_domain.release_bundle.layout import MANIFEST, Manifest
from mael_domain.session_discovery import LiveSessionSet
from mael_domain.session_logs import SessionLogArchive
from mael_domain.shared_dir import agent_prompt_file, core_plugin_dir, foreman_dir
from mael_domain.state_db.migrate import open_state_db
from mael_domain.system_info import SystemPaths
from mael_domain.task_attachments import InMemoryTaskAttachmentTable, attachment_id
from mael_domain.task_launch import open_conflict_event
from mael_domain.task_metadata_generator import TaskNames
from mael_domain.task_table import InMemoryTaskTable
from mael_domain.worktree import CloseResult, WorktreeSetup
from mael_domain.worktree_changes import format_change_comments
from mael_domain.worktree_close import reopen_task_fields
from mael_domain.worktree_model import extract_project_name
from mael_domain.worktree_ops import SyncReport
from mael_domain.worktree_steps import Step, StepOutcome, run_sequence
from mael_orchestrator import linear_source, server
from mael_orchestrator.agent_queue import Stop
from mael_orchestrator.auth import AuthParty
from mael_orchestrator.cli import clone_project
from mael_orchestrator.daemon_bridge import DaemonRouter
from mael_orchestrator.gate_source import GateSourceError
from mael_orchestrator.language_servers import LanguageServers
from mael_orchestrator.live_feedback import LiveFeedbackHub
from mael_orchestrator.machine_metrics import MachineReading
from mael_orchestrator.operations import worktree_key
from mael_orchestrator.remote_hosts import MERGED_KINDS, HostUnreachable, RemoteHost
from mael_orchestrator.routes import SOCKETS, build_app, serving
from mael_orchestrator.server import Orchestrator
from mael_orchestrator.sources import (
    CloseBlocked,
    EnvNeedsUnlock,
    InMemoryWorktreeSource,
    NotebookTaskSource,
    PrStateCache,
    RemoteTaskSource,
    TaskSourceRemote,
    WorktreeOpener,
)
from mael_orchestrator.voice import VoiceRefused, VoiceUnavailable
from mael_orchestrator.world_build import (
    agent_entity,
    project_entity,
)

NOW = "2026-09-01T00:00:00Z"
ZAP_SARIF = (
    Path(__file__).parents[2]
    / "lib"
    / "domain"
    / "fixtures"
    / "sarif"
    / "zap.sarif.json"
).read_text()
PROJECT = "northwind"
WORKTREE_PATH = "/Users/dev/Projects/northwind/northwind-alpha"


read_fixture = read_stamped_fixture

#: The API keys every harness's server knows.
HOST_KEY = "mael_test-host-key"
HOST_AUTH = {"Authorization": f"Bearer {HOST_KEY}"}


def session_of(task_id: str) -> str:
    """The Claude session a test stores on ``task_id``."""
    return f"session-{task_id}"


def _count_calls(monkeypatch, cls, name, *, first_raises=None) -> list[tuple]:
    """Record each call of ``cls.name``. The first one raises ``first_raises``."""
    calls: list[tuple] = []
    real = getattr(cls, name)

    async def counted(self, *args):
        calls.append(args)
        if first_raises is not None and len(calls) == 1:
            raise first_raises
        return await real(self, *args)

    monkeypatch.setattr(cls, name, counted)
    return calls


async def no_live_sessions() -> set[str]:
    """Never the real machine's claude processes."""
    return set()


class Harness:
    """An orchestrator over in-memory sources and a scripted agent host."""

    def __init__(self, store, *, desk=None, projects=(PROJECT,), daemon=None, **over):
        self.store = store
        self.version = 0
        self.projects = list(projects)
        self.tasks = NotebookTaskSource(
            store,
            lambda: list(self.projects),
            version=lambda: str(self.version),
            landings=over.get("landings"),
            documents=over.pop("document_store", None),
        )
        self.comms = InMemoryCommStore()
        self.worktrees = InMemoryWorktreeSource(
            projects=[
                {
                    "id": PROJECT,
                    "name": PROJECT,
                    "hasLinear": True,
                }
            ],
            worktrees=[
                {
                    "id": "northwind-alpha",
                    "project": PROJECT,
                    "nato": "alpha",
                    "path": WORKTREE_PATH,
                    "branch": "feat/orders",
                    "isClosed": False,
                    "dirtyFiles": 0,
                    "localCommits": 0,
                    "prNumber": None,
                    "env": {
                        "state": "stopped",
                        "services": [
                            {
                                "name": "ladle",
                                "optional": True,
                                "running": False,
                                "url": "",
                            }
                        ],
                    },
                    "sessionCount": 0,
                }
            ],
        )
        #: The scripted host, or the router a remote-host test puts in front.
        self.daemon = daemon if daemon is not None else ScriptedAsyncDaemonClient()
        self.opener = WorktreeOpener(
            lambda project, branch: WorktreeSetup(
                path=Path(WORKTREE_PATH), name="alpha", action="reused"
            ),
            # Never the real machine's claude processes, or its transcripts.
            live_sessions=lambda: LiveSessionSet([]),
            has_transcript=lambda path, session: False,
        )
        self.tasks.infer = lambda draft: TaskNames(
            title="Export the orders", branch="feat/order-export", command=""
        )
        options = {
            "task_poll": 0.02,
            "worktree_poll": 0.02,
            # Long, so a test's own refresh_landings call is the one that syncs.
            "landing_poll": 30.0,
            "agent_poll": 0.02,
            "live_session_ids": no_live_sessions,
        }
        options.update(over)
        self.orch = Orchestrator(
            self.tasks,
            self.worktrees,
            self.daemon,
            clock=lambda: NOW,
            desk=desk,
            comms=self.comms,
            opener=self.opener,
            **options,
        )
        self.auth = InMemoryAuthStore([ApiKey(hash_secret(HOST_KEY), HOST, NOW)])
        self.orch.delegate_keys = self.auth
        self.party = AuthParty(self.auth, user_name="maelstrom (test)")
        #: The speech provider the app serves; ``None`` has none.
        self.voice = None
        #: The **Perf log** the app writes; ``None`` turns perf reporting off.
        self.perf_log = None

    def add_task(self, task_id: str, *, project: str = PROJECT, **fields) -> None:
        """Seed one task, from outside a running loop.

        ``session`` stores a Claude session on the task, as a launch would.

        The model is async now, so the write is driven on its own loop — the
        same way the tests drive the server itself through :func:`run`. A
        scenario already inside a loop must use :meth:`add_task_async`, because
        ``asyncio.run`` refuses to nest.
        """
        run(self.add_task_async(task_id, project=project, **fields))

    async def add_task_async(
        self, task_id: str, *, project: str = PROJECT, **fields
    ) -> None:
        """Seed one task from inside a running loop."""
        title = fields.pop("title", task_id)
        session = fields.pop("session", "")
        await model.create(
            self.store, project=project, title=title, id=task_id, **fields
        )
        if session:
            await model.add_session(self.store, project, task_id, session, "claude")
        self.version += 1

    def app(self, web_root: Path | None = None):
        return build_app(
            self.orch,
            self.party,
            web_root=web_root,
            voice=self.voice,
            perf_log=self.perf_log,
        )

    def serving(self, web_root: Path | None = None):
        """Serve the orchestrator on a free port for the length of the block."""
        return serving(self.app(web_root), [("127.0.0.1", None)], 0)

    @asynccontextmanager
    async def client(self, web_root: Path | None = None, *, key: str | None = HOST_KEY):
        """Serve, and yield an :class:`Api` client on the bound port.

        The client carries ``key`` as a bearer; ``None`` makes a bare client.
        """
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        async with self.serving(web_root) as port:
            async with aiohttp.ClientSession(
                base_url=f"http://127.0.0.1:{port}", headers=headers
            ) as session:
                yield Api(session)


class Reply:
    """One HTTP reply: its status, its parsed body, and its headers."""

    def __init__(self, status: int, body, headers) -> None:
        self.status = status
        self.body = body
        self.headers = headers


class Api:
    """The server as the browser reaches it: GETs, POSTs, the notice stream, the socket."""

    def __init__(self, session: aiohttp.ClientSession) -> None:
        self.session = session

    async def get(self, path: str, **headers) -> Reply:
        async with self.session.get(path, headers=headers) as response:
            return await _reply(response)

    async def get_json(self, path: str):
        """The body of a GET that must succeed."""
        reply = await self.get(path)
        assert reply.status == 200, (reply.status, reply.body)
        return reply.body

    async def post(self, path: str, body=None, *, raw: bytes | None = None) -> Reply:
        kwargs = {"data": raw} if raw is not None else {"json": body or {}}
        async with self.session.post(path, **kwargs) as response:
            return await _reply(response)

    async def patch(self, path: str, body=None) -> Reply:
        async with self.session.patch(path, json=body or {}) as response:
            return await _reply(response)

    async def delete(self, path: str, body: dict | None = None) -> Reply:
        async with self.session.delete(path, json=body) as response:
            return await _reply(response)

    @asynccontextmanager
    async def events(self):
        """The change-notice stream, open for the block."""
        async with self.session.get("/api/events") as response:
            assert response.status == 200
            assert response.content_type == "text/event-stream"
            yield EventStream(response)

    def transcript_stream(self, agent_id: str, from_seq: int | None = None):
        """A socket on one agent's transcript, resuming from ``from_seq`` when given."""
        query = f"?from={from_seq}" if from_seq is not None else ""
        return self.session.ws_connect(f"/api/agents/{agent_id}/stream{query}")


async def ws_next(ws, predicate=lambda message: True, timeout: float = 2.0) -> dict:
    """The next JSON message on ``ws`` matching ``predicate``."""
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        remaining = deadline - asyncio.get_running_loop().time()
        message = json.loads(
            await asyncio.wait_for(ws.receive_str(), max(remaining, 0.01))
        )
        if predicate(message):
            return message


def is_event(kind: str):
    """A live frame carrying an event of ``kind``."""
    return lambda m: "seq" in m and m.get("event", {}).get("type") == kind


async def _reply(response: aiohttp.ClientResponse) -> Reply:
    text = await response.text()
    try:
        body = json.loads(text) if text else None
    except json.JSONDecodeError:
        body = text
    return Reply(response.status, body, response.headers)


class EventStream:
    """A reader of server-sent events: ``next`` skips pings."""

    def __init__(self, response: aiohttp.ClientResponse) -> None:
        self.response = response

    async def next(self, kind: str | None = None, timeout: float = 2.0) -> dict:
        """The next event, or the next of ``kind``."""
        deadline = asyncio.get_running_loop().time() + timeout
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            event = await asyncio.wait_for(self._read(), max(remaining, 0.01))
            if kind is None or event["event"] == kind:
                return event

    async def change(
        self, kind: str, entity_id: str | None = None, timeout: float = 2.0
    ) -> list[str]:
        """The ids of the next ``change`` notice for ``kind`` (naming ``entity_id``)."""
        deadline = asyncio.get_running_loop().time() + timeout
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            event = await self.next("change", max(remaining, 0.01))
            data = event["data"]
            if data["kind"] != kind:
                continue
            if entity_id is None or entity_id in data["ids"]:
                return data["ids"]

    async def _read(self) -> dict:
        name = None
        data: list[str] = []
        while True:
            raw = await self.response.content.readline()
            if not raw:
                raise EOFError("the notice stream closed")
            line = raw.decode().rstrip("\n")
            if line == "":
                if name is not None:
                    return {"event": name, "data": json.loads("\n".join(data))}
                continue
            if line.startswith(":"):
                continue
            key, _, value = line.partition(":")
            value = value.lstrip()
            if key == "event":
                name = value
            elif key == "data":
                data.append(value)


async def settled(
    stream: EventStream,
    api: Api,
    kind: str,
    path: str,
    predicate,
    timeout: float = 2.0,
):
    """GET ``path`` after each ``kind`` notice, until ``predicate`` holds of the body.

    The notice says something about the kind changed; the GET says what. A
    change that takes several events lands as several notices, so the read
    repeats until the body is what the test waits for, or ``timeout`` passes
    and the last body seen names what the predicate rejected.
    """
    deadline = asyncio.get_running_loop().time() + timeout
    body = None
    while True:
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= 0:
            raise TimeoutError(f"{path} never settled; last body: {body!r}")
        await stream.change(kind, timeout=remaining)
        body = await api.get_json(path)
        if predicate(body):
            return body


async def until(api: Api, path: str, predicate, timeout: float = 2.0):
    """GET ``path`` until ``predicate`` holds of the body, or time runs out.

    The notice-driven :func:`settled` needs a change to arrive while its stream
    is open. A backlog the host replays on attach lands before that, so a test
    reading one polls instead.
    """
    deadline = asyncio.get_running_loop().time() + timeout
    body = None
    while True:
        body = await api.get_json(path)
        if predicate(body):
            return body
        if asyncio.get_running_loop().time() >= deadline:
            raise TimeoutError(f"{path} never settled; last body: {body!r}")
        await asyncio.sleep(0.02)


async def ended(api: Api, operation_id: str, timeout: float = 2.0) -> dict:
    """The operation ``operation_id`` once it has stopped running."""
    body = await until(
        api,
        "/api/operations",
        lambda b: any(
            o["id"] == operation_id and o["state"] != "running" for o in b["operations"]
        ),
        timeout,
    )
    return next(o for o in body["operations"] if o["id"] == operation_id)


async def operated(api: Api, path: str, body=None, *, delete: bool = False) -> dict:
    """Start an operation over its route, and return it once it has ended.

    The route answers ``202`` at once with the operation's id; the work and
    its refusal arrive on the operation entity.
    """
    reply = await (api.delete(path) if delete else api.post(path, body))
    assert reply.status == 202, (reply.status, reply.body)
    return await ended(api, reply.body["operationId"])


@pytest.fixture
def harness(store):
    return Harness(store)


@pytest.fixture
def harness_factory(store):
    """A harness built with constructor options, for a test that needs one.

    Options reach ``Orchestrator`` through ``Harness``'s own ``**over``, so a
    test tunes the server the way production does rather than by writing a
    private attribute.
    """

    def build(**over):
        return Harness(store, **over)

    return build


def run(coro):
    return asyncio.run(coro)


# --- agents ------------------------------------------------------------------


def test_the_started_row_carries_every_key_the_real_builder_does():
    """A hand-written row that drifts from the real one fails nothing.

    ``world_build.agent_entity`` reads every field with ``.get(…) or ""``, so a
    key the fake omits reads as empty rather than raising. The gap shows in the
    UI, one layer from the fake that caused it, which is why the shapes are
    compared here rather than trusted.
    """
    real = set(build_agent_row(AgentState(agent_id="ag1", cwd=WORKTREE_PATH)))
    started = set(server._started_row("ag1", {"cwd": WORKTREE_PATH}))
    assert started - real == set(), "the fake invents keys the real row lacks"
    # What the fake leaves out, it leaves out because nothing knows it yet: the
    # host fills each in on the next `list`. Named one by one so a new key
    # cannot join them silently — that is the drift this test exists to catch.
    assert real - started == {
        "last_message_at",
        "tokens",
        "subagent_tokens",
        "context_tokens",
        "last_request_at",
        "background",
        "pid",
    }


def agent_row(agent_id: str = "ag1", **over) -> dict:
    """What ``mael agent list --json`` prints for one agent."""
    row = {
        "id": agent_id,
        "state": "idle",
        "session": "",
        "cwd": WORKTREE_PATH,
        "model": "",
        "waiting_on": "",
        "last_message": "",
        "last_note": "",
        "last_note_at": "",
        "cost": "",
    }
    row.update(over)
    return row


def split_at_control_response(events: list[dict]) -> tuple[list[dict], list[dict]]:
    """A fixture cut where the user would answer: the backlog, and what follows.

    The cut is the ``control_response`` to a ``control_request`` seen earlier;
    the init handshake's reply comes first and is not it.
    """
    asked: set[str] = set()
    for i, event in enumerate(events):
        if event["type"] == "control_request":
            asked.add(event.get("request_id", ""))
        if event["type"] == "control_response":
            if (event.get("response") or {}).get("request_id") in asked:
                return events[:i], events[i:]
    return events, []


async def transcript_of(api: Api, agent_id: str = "ag1") -> dict:
    return await api.get_json(f"/api/agents/{agent_id}/transcript")


def test_the_world_carries_the_wait_and_the_transcript_holds_the_backlog(harness):
    """The world holds the wait; the transcript holds what the host replayed.

    A client that connects after the backlog was relayed gets the wait from
    the world and the scrollback from the transcript route.
    """
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    session = session_of("NORT-7")
    backlog, _ = split_at_control_response(read_fixture("question-unanswered.jsonl"))
    harness.daemon.rows["ag1"] = agent_row(session=session, state="awaiting-question")
    harness.daemon.backlog["ag1"] = backlog
    harness.daemon.pending["ag1"] = pending_from(backlog)

    async def scenario():
        async with harness.client() as api:
            agent = await api.get_json("/api/agents/ag1")
            attention = await api.get_json("/api/attention?open=1")
            transcript = await transcript_of(api)
            return (
                agent,
                attention["attention"],
                transcript,
                list(harness.daemon.attached),
            )

    agent, open_items, transcript, attached = run(scenario())
    assert attached == ["ag1"]
    assert agent["state"] == "awaiting-question"
    assert agent["taskId"] == "northwind/NORT-7"
    assert agent["project"] == PROJECT
    assert agent["worktreeId"] == "northwind-alpha"
    assert agent["pendingRequestIds"] == ["2ba1273d-d878-4923-ba21-31faa1067613"]
    assert transcript["agentId"] == "ag1"
    assert [i["type"] for i in transcript["items"]][-1] == "question"
    assert transcript["truncatedBefore"] is False
    assert transcript["seq"] == len(transcript["items"])
    assert [a["kind"] for a in open_items] == ["question"]
    assert open_items[0]["taskId"] == "northwind/NORT-7"


def test_a_backlog_the_host_says_it_cut_is_marked_truncated(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = read_fixture("normal-turn.jsonl")
    harness.daemon.truncated["ag1"] = 5

    async def scenario():
        async with harness.client() as api:
            return await transcript_of(api)

    transcript = run(scenario())
    assert transcript["truncatedBefore"] is True
    assert [i["type"] for i in transcript["items"]][0] == "system"


def test_a_backlog_the_size_of_the_hosts_window_is_not_truncated_on_its_own(harness):
    """Only the host's marker says events are gone; a full window alone does not."""
    from mael_agent.agent_wire import RECENT_LIMIT

    events = read_fixture("normal-turn.jsonl")
    padding = [{"type": "rate_limit_event"}] * (RECENT_LIMIT - len(events))
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = padding + events

    async def scenario():
        async with harness.client() as api:
            return await transcript_of(api)

    assert run(scenario())["truncatedBefore"] is False


async def wait_until(predicate, timeout: float = 2.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        if asyncio.get_running_loop().time() > deadline:
            raise TimeoutError("condition not met")
        await asyncio.sleep(0.01)


def test_an_attach_the_host_refuses_is_retried_on_the_next_reconciliation(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.attach_failures.add("ag1")

    async def scenario():
        async with harness.client() as api:
            await wait_until(lambda: harness.daemon.attached == ["ag1"])
            return await api.get_json("/api/agents/ag1")

    agent = run(scenario())
    assert agent["state"] == "idle"
    attaches = [c for c in harness.daemon.calls if c["cmd"] == "attach"]
    assert len(attaches) == 2


def test_a_poll_refreshes_the_numbers_an_adopted_row_did_not_carry(harness):
    """An agent adopted before its first turn must not read 0 for ever.

    A launch adopts a synthesised row, which carries no spend and no size — the
    agent has not had a turn yet. The real row arrives on the next poll, and
    that poll is the only route these numbers have: the live stream moves them
    only on an event this server itself saw.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            before = await api.get_json("/api/agents/ag1")
            assert (before["totalTokens"], before["contextTokens"]) == (0, 0)
            assert before["lastRequestAt"] == ""
            harness.daemon.rows["ag1"] = agent_row(
                cost="0.1496",
                tokens=24561,
                context_tokens=24552,
                last_request_at="2026-09-01T10:00:00Z",
            )
            await harness.orch.refresh_agents()
            return await api.get_json("/api/agents/ag1")

    agent = run(scenario())
    assert (agent["totalTokens"], agent["contextTokens"]) == (24561, 24552)
    assert agent["lastRequestAt"] == "2026-09-01T10:00:00Z"
    assert agent["costUsd"] == pytest.approx(0.1496)


def test_a_stale_row_does_not_walk_the_spend_and_the_size_backwards(harness):
    """A poll can carry a row stamped before a turn the stream already brought.

    Spend, size and the last request's time only climb within one agent, so
    the world keeps the larger reading. Occupancy is the exception: it is a
    level, and a compact is meant to bring it down, so a lower row wins there.
    """
    harness.daemon.rows["ag1"] = agent_row(
        cost="0.5000",
        tokens=50_000,
        context_tokens=40_000,
        last_request_at="2026-09-01T10:00:00Z",
    )

    async def scenario():
        async with harness.client() as api:
            await api.get_json("/api/agents/ag1")
            harness.daemon.rows["ag1"] = agent_row(
                cost="0.2000",
                tokens=20_000,
                context_tokens=9_000,
                last_request_at="2026-09-01T09:00:00Z",
            )
            await harness.orch.refresh_agents()
            return await api.get_json("/api/agents/ag1")

    agent = run(scenario())
    assert (agent["totalTokens"], agent["contextTokens"]) == (50_000, 9_000)
    assert agent["costUsd"] == pytest.approx(0.5)
    # An older time would read a warm cache as cold.
    assert agent["lastRequestAt"] == "2026-09-01T10:00:00Z"


def test_a_row_that_reports_no_context_leaves_the_streams_reading_alone(harness):
    """An older host sends no ``context_tokens``; that is not an empty context.

    Reading a missing field as 0 would wipe what the stream learned on every
    poll — the symptom this refresh exists to cure, in the other direction.
    """
    harness.daemon.rows["ag1"] = agent_row(tokens=100, context_tokens=18_000)

    async def scenario():
        async with harness.client() as api:
            await api.get_json("/api/agents/ag1")
            # The same host, now answering as an older one would.
            harness.daemon.rows["ag1"] = agent_row(tokens=100)
            await harness.orch.refresh_agents()
            return await api.get_json("/api/agents/ag1")

    assert run(scenario())["contextTokens"] == 18_000


def test_a_replayed_backlog_does_not_count_its_turns_twice(harness):
    """The row already holds the session total; the backlog must not add it again.

    ``agent_entity`` seeds ``totalTokens`` from the host's row, which is the
    whole session. The attach then replays the ring, and those same ``result``
    events would add their usage a second time. Cost is immune because it
    replaces; a running total is the first field on this event that adds.
    """
    events = read_fixture("normal-turn.jsonl")
    # What the host's own row says, summed from the very turns the backlog holds.
    harness.daemon.rows["ag1"] = agent_row(tokens=24561)
    harness.daemon.backlog["ag1"] = events

    async def scenario():
        async with harness.client() as api:
            await transcript_of(api)
            return await api.get_json("/api/agents/ag1")

    agent = run(scenario())
    assert agent["totalTokens"] == 24561


def test_a_live_turn_lands_on_the_socket_and_in_the_agent_row(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream, api.transcript_stream("ag1") as ws:
                await stream.next("reset")
                await ws_next(ws, lambda m: m["type"] == "transcript.snapshot")
                for event in read_fixture("normal-turn.jsonl"):
                    harness.daemon.push("ag1", event)
                appended = await ws_next(ws, is_event("transcript.append"))
                idle = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "idle" and a["costUsd"] > 0,
                )
        return appended, idle

    appended, idle = run(scenario())
    assert appended["event"]["agentId"] == "ag1"
    assert appended["event"]["item"]["type"] == "system"
    assert idle["lastMessage"] == "Hello there, friend"


def test_the_exit_marker_marks_the_agent_exited_and_raises_attention(harness):
    from mael_agent.agent_wire import AGENT_EXITED

    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                # The host reports the exit on its list too, or the next
                # reconciliation would take the still-live row as a revive.
                harness.daemon.rows["ag1"]["state"] = "exited(2)"
                harness.daemon.push("ag1", {"type": AGENT_EXITED, "exit_code": 2})
                harness.daemon.end_stream("ag1")
                agent = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "exited",
                )
                # The exit and its attention item land in one batch, so the
                # world holds both by the time the agent notice arrives.
                attention = await api.get_json("/api/attention?open=1")
                return agent, attention["attention"]

    agent, attention = run(scenario())
    assert agent["exitCode"] == 2
    assert [a["kind"] for a in attention] == ["agent_exited"]
    assert attention[0]["agentId"] == "ag1"


def test_reconciliation_attaches_new_agents_and_retires_gone_ones(harness):
    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.rows["ag2"] = agent_row("ag2", cwd="/private/tmp")
                await stream.change("agent", "ag2")
                appeared = await api.get_json("/api/agents/ag2")
                await wait_until(lambda: "ag2" in harness.daemon.attached)
                attached = list(harness.daemon.attached)
                del harness.daemon.rows["ag2"]
                harness.daemon.end_stream("ag2")
                gone = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag2",
                    lambda a: a["state"] == "exited",
                )
        return appeared, attached, gone

    appeared, attached, gone = run(scenario())
    assert appeared["taskId"] == ""
    assert appeared["worktreeId"] == ""
    assert attached == ["ag2"]
    assert gone["exitCode"] == 0


def test_a_row_reporting_an_exit_the_stream_never_showed_is_applied(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.rows["ag1"]["state"] = "exited(1)"
                return await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "exited",
                )

    assert run(scenario())["exitCode"] == 1


def test_an_agent_that_comes_back_under_its_old_id_is_revived(harness):
    """A resumed agent keeps its id, so the row that returns is the same agent."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await wait_until(lambda: "ag1" in harness.daemon.attached)
                harness.daemon.rows["ag1"]["state"] = "exited(1)"
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "exited",
                )
                harness.daemon.rows["ag1"]["state"] = "idle"
                back = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "idle",
                )
                await wait_until(
                    lambda: (
                        harness.daemon.calls.count({"cmd": "attach", "id": "ag1"}) == 2
                    )
                )
                return back

    # The re-attached backlog re-normalises into the same transcript, which
    # still holds the turns from before the exit.
    assert run(scenario())["exitCode"] is None


def test_a_revived_agent_loses_the_attention_its_exit_raised(harness):
    """The exit is over, so the item asking someone to look at it must go."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.rows["ag1"]["state"] = "exited(1)"
                raised = await settled(
                    stream,
                    api,
                    "attention",
                    "/api/attention?open=1",
                    lambda body: len(body["attention"]) == 1,
                )
                harness.daemon.rows["ag1"]["state"] = "idle"
                await settled(
                    stream,
                    api,
                    "attention",
                    "/api/attention?open=1",
                    lambda body: body["attention"] == [],
                )
                everything = await api.get_json("/api/attention")
                return raised["attention"][0], everything["attention"]

    raised, everything = run(scenario())
    assert raised["kind"] == "agent_exited"
    assert raised["agentId"] == "ag1"
    [cleared] = everything
    assert cleared["id"] == raised["id"]
    assert cleared["clearedAt"] is not None


def test_a_revived_agent_links_to_the_task_that_arrived_while_it_was_gone(harness):
    """An agent away during a task's arrival must still find it on the way back."""
    session = session_of("NORT-7")
    harness.daemon.rows["ag1"] = agent_row(session=session)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.rows["ag1"]["state"] = "exited(1)"
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "exited",
                )
                # The task appears only while the agent is gone, so the link it
                # held at exit is stale by the time it comes back.
                await harness.add_task_async("NORT-7", session=session_of("NORT-7"))
                await stream.change("task", "northwind/NORT-7")
                harness.daemon.rows["ag1"]["state"] = "idle"
                # Every agent frame from the moment it comes back. The revive
                # pass must carry the link itself: a later poll fixing it leaves
                # a stale link on screen in between.
                await stream.change("agent", "ag1")
                return await api.get_json("/api/agents/ag1")

    agent = run(scenario())
    # The first notice of the revive already finds the task on the agent, so
    # nothing renders an agent that has come back with no task on it.
    assert agent["state"] == "idle"
    assert agent["taskId"] == "northwind/NORT-7"


def test_a_wait_older_than_the_hosts_window_is_raised_from_the_detail_frame(harness):
    """The gap the detail frame fills: the request fell out of the backlog.

    The host still knows what the agent waits on, so the wait is answerable
    even though no ``control_request`` replays.
    """
    backlog, _ = split_at_control_response(read_fixture("permission-request.jsonl"))
    pending = pending_from(backlog)
    harness.daemon.rows["ag1"] = agent_row(state="awaiting-permission")
    # The window rolled past the request: the host replays none of it.
    harness.daemon.backlog["ag1"] = []
    harness.daemon.pending["ag1"] = pending

    async def scenario():
        async with harness.client() as api:
            agent = await api.get_json("/api/agents/ag1")
            attention = await api.get_json("/api/attention?open=1")
            transcript = await transcript_of(api)
            return agent, attention["attention"], transcript["items"]

    agent, open_items, items = run(scenario())
    assert agent["pendingRequestIds"] == [pending.request_id]
    assert [r["type"] for r in agent["pendingRequests"]] == ["permission_request"]
    assert [i["type"] for i in items] == ["permission_request"]
    assert [a["requestId"] for a in open_items] == [pending.request_id]


def test_a_wait_the_backlog_replays_is_raised_once(harness):
    """The detail frame names the same wait the backlog carries; one item wins."""
    backlog, _ = waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            attention = await api.get_json("/api/attention?open=1")
            transcript = await transcript_of(api)
            return attention["attention"], transcript["items"]

    open_items, items = run(scenario())
    assert len([i for i in items if i["type"] == "permission_request"]) == 1
    assert len(open_items) == 1


def test_a_revive_mints_no_item_id_twice(harness):
    """A resume re-attaches, and the host replays its window into the same transcript.

    The re-normalised replay gets fresh ids, seeded past the ones already
    handed out, so no two items share an id however many lives the agent has.
    """
    events = read_fixture("normal-turn.jsonl")
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = events

    async def scenario():
        async with harness.client() as api:
            first = (await transcript_of(api))["items"]
            # The agent dies and is resumed under its own id: the host
            # replays the same window to the re-attach.
            harness.daemon.rows["ag1"]["state"] = "exited(1)"
            await harness.orch.refresh_agents()
            harness.daemon.rows["ag1"]["state"] = "idle"
            await harness.orch.refresh_agents()
            attaches = len([c for c in harness.daemon.calls if c["cmd"] == "attach"])
            return first, (await transcript_of(api))["items"], attaches

    first, after, attaches = run(scenario())
    # The revive really did re-attach and replay, or this proves nothing.
    assert attaches == 2
    assert len(first) > 0
    ids = [i["id"] for i in after]
    assert len(ids) == len(set(ids)), "an item was published under two ids"
    assert [i["id"] for i in first] == ids[: len(first)]


def test_a_launch_the_poll_interrupts_follows_its_agent_once(harness):
    """The host lists a launched agent before the launch has adopted it.

    A launch re-reads the notebook and saves the desk between starting the
    agent and adopting it. A poll that lands in that gap adopts the agent
    first, and the launch must not follow it a second time.
    """
    harness.add_task("NORT-7", mode="auto", content="Do it.")
    harness.daemon.backlog["new1"] = read_fixture("normal-turn.jsonl")

    real_refresh = harness.orch.refresh_tasks
    raced = []

    async def refresh_then_poll(**kwargs):
        """The agent poll, landing where a launch yields to re-read tasks."""
        await real_refresh(**kwargs)
        if "new1" in harness.daemon.rows:
            raced.append(True)
            await harness.orch.refresh_agents()

    harness.orch.refresh_tasks = refresh_then_poll

    async def scenario():
        await harness.orch.start()
        try:
            reply = await harness.orch.handle_command(
                {"type": "agent.launch", "taskId": "northwind/NORT-7"}
            )
            assert reply["ok"], reply
            op = await world_op_ended(harness, reply["result"]["operationId"])
            assert op["state"] == "done", op
            return (
                harness.orch.transcript_snapshot("new1")["items"],
                harness.orch.world["agents"]["new1"],
            )
        finally:
            await harness.orch.stop()

    items, agent = run(scenario())
    # The poll really did land in the gap, or the rest proves nothing.
    assert raced, "the poll never reached the agent before the launch adopted it"
    attaches = [c for c in harness.daemon.calls if c["cmd"] == "attach"]
    assert len(attaches) == 1, f"the agent was followed {len(attaches)} times"
    ids = [i["id"] for i in items]
    assert len(ids) == len(set(ids)), "an item was published under two ids"
    # The poll adopted the host's real row. The launch must not overwrite it
    # with the synthetic one it built, which carries no description.
    assert agent["description"] == f"started in {WORKTREE_PATH}"


# --- commands ----------------------------------------------------------------


def waiting_on(harness, fixture: str, **row) -> tuple[list[dict], list[dict]]:
    """Park ``ag1`` in the wait ``fixture`` records, and return the cut.

    The host knows what the agent waits on, so the fake is told too: that is
    what it builds its echoed reply from, as the real daemon builds one from
    its own ``PendingRequest``.

    The row's ``state`` and ``waiting_on`` follow that wait, because the real
    host's do: ``build_agent_row`` reports the pending request's kind and its
    summary. A row left saying ``idle`` under a live wait is a shape no host
    produces, and the server reads such a row as a wait that is over.
    """
    backlog, rest = split_at_control_response(read_fixture(fixture))
    pending = pending_from(backlog)
    row.setdefault("state", pending.wait_kind)
    row.setdefault("waiting_on", pending.summary)
    harness.daemon.rows["ag1"] = agent_row(**row)
    harness.daemon.backlog["ag1"] = backlog
    harness.daemon.pending["ag1"] = pending
    return backlog, rest


def pending_from(events: list[dict]) -> PendingRequest:
    """The request the last ``can_use_tool`` in ``events`` is waiting on."""
    asks = [
        e
        for e in events
        if e["type"] == "control_request"
        and (e.get("request") or {}).get("subtype") == "can_use_tool"
    ]
    ask = asks[-1]
    request = ask["request"]
    return PendingRequest(
        request_id=ask.get("request_id", ""),
        tool_name=request.get("tool_name", ""),
        input=request.get("input") or {},
        description=request.get("description", "") or "",
        suggestions=request.get("permission_suggestions") or [],
    )


async def pending_id(api: Api, agent_id: str = "ag1") -> str:
    """The one ask the agent holds. Fails loudly rather than picking from many."""
    held = (await api.get_json(f"/api/agents/{agent_id}"))["pendingRequestIds"]
    assert len(held) == 1, f"expected one wait, found {len(held)}"
    return held[0]


def published(harness) -> int:
    """How many notice batches the server has published so far."""
    return harness.orch.notices.published


def host_calls(harness) -> list[str]:
    """The commands that reached the host, less the reads every run makes."""
    return [
        c["cmd"] for c in harness.daemon.calls if c["cmd"] not in ("list", "attach")
    ]


def test_approve_reaches_the_host_and_resolves_the_wait(harness):
    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                request_id = await pending_id(api)
                reply = await api.post(
                    "/api/agents/ag1/approve", {"requestId": request_id}
                )
                agent = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "processing",
                )
                attention = await api.get_json("/api/attention")
                return reply, agent, attention["attention"], request_id

    reply, agent, attention, request_id = run(scenario())
    assert reply.status == 200
    assert reply.body == {}
    # The id the user answered, not merely "whatever ag1 is waiting on".
    assert {
        "cmd": "approve",
        "id": "ag1",
        "request": request_id,
    } in harness.daemon.calls
    assert agent["pendingRequestIds"] == []
    assert agent["pendingRequests"] == []
    assert [a["clearedAt"] is not None for a in attention] == [True]


def test_a_remembered_approve_relays_remember(harness):
    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                request_id = await pending_id(api)
                reply = await api.post(
                    "/api/agents/ag1/approve",
                    {"requestId": request_id, "remember": True},
                )
                return reply, request_id

    reply, request_id = run(scenario())
    assert reply.status == 200
    assert {
        "cmd": "approve",
        "id": "ag1",
        "request": request_id,
        "remember": True,
    } in harness.daemon.calls


def test_deny_sends_the_reason_and_records_it(harness):
    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                request_id = await pending_id(api)
                reply = await api.post(
                    "/api/agents/ag1/deny",
                    {"requestId": request_id, "reason": "not on this network"},
                )
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "processing",
                )
                return reply, (await transcript_of(api))["items"], request_id

    reply, items, request_id = run(scenario())
    assert reply.status == 200
    assert {
        "cmd": "deny",
        "id": "ag1",
        "request": request_id,
        "reason": "not on this network",
    } in harness.daemon.calls
    request = next(i for i in items if i["type"] == "permission_request")
    assert request["decision"] == "deny"
    assert request["reason"] == "not on this network"


def test_deny_declines_a_question(harness):
    waiting_on(harness, "question-unanswered.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                request_id = await pending_id(api)
                reply = await api.post(
                    "/api/agents/ag1/deny",
                    {"requestId": request_id, "reason": "The user declined to answer."},
                )
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "processing",
                )
                return reply, (await transcript_of(api))["items"], request_id

    reply, items, request_id = run(scenario())
    assert reply.status == 200
    assert {
        "cmd": "deny",
        "id": "ag1",
        "request": request_id,
        "reason": "The user declined to answer.",
    } in harness.daemon.calls
    question = next(i for i in items if i["type"] == "question")
    assert question["declined"] is True
    assert question["reason"] == "The user declined to answer."
    assert "stale" not in question


def test_answer_sends_the_answers_map_and_files_it_on_the_question(harness):
    waiting_on(harness, "question-unanswered.jsonl")
    answers = {"Which colour do you prefer?": "Blue"}

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                request_id = await pending_id(api)
                reply = await api.post(
                    "/api/agents/ag1/answer",
                    {"requestId": request_id, "answers": answers},
                )
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "processing",
                )
                return reply, (await transcript_of(api))["items"], request_id

    reply, items, request_id = run(scenario())
    assert reply.status == 200
    assert {
        "cmd": "answer",
        "id": "ag1",
        "request": request_id,
        "answers": answers,
    } in harness.daemon.calls
    question = next(i for i in items if i["type"] == "question")
    assert question["answers"] == answers


def test_say_reaches_the_host_and_the_childs_replay_shows_it(harness):
    """The host does not echo a user turn: the child replays it on its stdout.

    Echoing it as well would put the turn on the stream twice, and the
    normaliser mints a fresh item id per copy — so the message would render
    twice. The server relays the command and waits for the replay.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream, api.transcript_stream("ag1") as ws:
                await stream.next("reset")
                await ws_next(ws, lambda m: m["type"] == "transcript.snapshot")
                before = published(harness)
                reply = await api.post(
                    "/api/agents/ag1/say", {"text": "also the README"}
                )
                # Nothing changes until the child replays the turn.
                assert published(harness) == before
                harness.daemon.push(
                    "ag1",
                    {
                        "type": "user",
                        "message": {
                            "role": "user",
                            "content": [{"type": "text", "text": "also the README"}],
                        },
                        "isReplay": True,
                    },
                )
                frame = await ws_next(ws, is_event("transcript.append"))
                return reply, frame["event"]["item"]

    reply, item = run(scenario())
    assert reply.status == 200
    assert {
        "cmd": "say",
        "id": "ag1",
        "text": "also the README",
    } in harness.daemon.calls
    assert item["type"] == "message"
    assert item["role"] == "user"
    assert item["markdown"] == "also the README"


def test_set_mode_reaches_the_host_and_the_childs_status_shows_it(harness):
    """The child announces the new mode itself, so nothing is synthesised here."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                reply = await api.post("/api/agents/ag1/set-mode", {"mode": "auto"})
                return reply

    reply = run(scenario())
    assert reply.status == 200
    assert {"cmd": "set-mode", "id": "ag1", "mode": "auto"} in harness.daemon.calls


def test_a_wait_answered_outside_the_server_clears_in_the_world(harness):
    """The case the old design could not handle: it only learned of its own answers.

    ``mael agent approve`` writes the reply, and the host echoes it onto the
    stream. The server holds no opinion about how a wait is answered, so the
    UI clears either way.
    """
    waiting_on(harness, "permission-request.jsonl")
    pending = harness.daemon.pending["ag1"]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                assert await pending_id(api) == pending.request_id
                # Nobody asked this server; the answer was made elsewhere.
                harness.daemon.push("ag1", reply_for_approval(pending))
                return await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "processing",
                )

    agent = run(scenario())
    assert agent["pendingRequestIds"] == []
    assert agent["waitingOn"] == ""


def test_terminate_is_an_operation_that_marks_the_agent_exited_cleanly(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/agents/ag1/stop")
            return op, await api.get_json("/api/agents/ag1")

    op, agent = run(scenario())
    assert (op["kind"], op["state"], op["agentId"]) == ("terminate", "done", "ag1")
    assert [s["name"] for s in op["steps"]] == ["stop_agent"]
    assert {"cmd": "stop", "id": "ag1"} in harness.daemon.calls
    assert agent["state"] == "exited"
    assert agent["exitCode"] == 0


def test_a_terminate_the_host_refuses_ends_refused_and_leaves_the_agent(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.replies["stop"] = [{"error": "no such agent: ag1"}]

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/agents/ag1/stop")
            return op, await api.get_json("/api/agents/ag1")

    op, agent = run(scenario())
    assert (op["state"], op["words"]) == ("refused", "no such agent: ag1")
    assert agent["state"] != "exited"


def test_interrupt_reaches_the_host_and_leaves_the_agent_alive(harness):
    """The turn is abandoned; the agent is not."""
    harness.daemon.rows["ag1"] = agent_row(state="processing")

    async def scenario():
        async with harness.client() as api:
            reply = await api.post("/api/agents/ag1/interrupt")
            return reply, await api.get_json("/api/agents/ag1")

    reply, agent = run(scenario())
    assert reply.status == 200
    assert {"cmd": "interrupt", "id": "ag1"} in harness.daemon.calls
    assert agent["state"] != "exited"


def test_a_host_refusal_of_an_interrupt_leaves_the_world_untouched(harness):
    """The host owns the "is there a turn?" refusal, not ``validate.py``."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.replies["interrupt"] = [{"error": "agent ag1 is not running a turn"}]

    async def scenario():
        async with harness.client() as api:
            before = await api.get_json("/api/agents/ag1")
            reply = await api.post("/api/agents/ag1/interrupt")
            return reply, before, await api.get_json("/api/agents/ag1")

    reply, before, after = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert after == before


def test_a_refused_command_answers_its_code_and_publishes_nothing(harness):
    waiting_on(harness, "question-unanswered.jsonl")

    async def scenario():
        async with harness.client() as api:
            before = published(harness)
            unknown = await api.post("/api/agents/nobody/approve", {"requestId": "x"})
            stale = await api.post("/api/agents/ag1/approve", {"requestId": "old"})
            wrong = await api.post(
                "/api/agents/ag1/approve",
                {"requestId": "2ba1273d-d878-4923-ba21-31faa1067613"},
            )
            assert published(harness) == before
            return unknown, stale, wrong

    unknown, stale, wrong = run(scenario())
    assert (unknown.status, unknown.body["error"]["code"]) == (404, "unknown_id")
    assert (stale.status, stale.body["error"]["code"]) == (409, "stale_request")
    assert (wrong.status, wrong.body["error"]["code"]) == (409, "wrong_wait_kind")
    assert host_calls(harness) == []


def test_a_question_behind_a_newer_permission_is_answered(harness):
    """An agent holding two kinds of wait can have either one answered.

    One state cannot describe two waits: here it names the newer permission
    while ``waitingOn`` still names the older question — see CONTEXT.md,
    "Wait kind".
    """
    question, _ = split_at_control_response(read_fixture("question-unanswered.jsonl"))
    permission, _ = split_at_control_response(read_fixture("permission-request.jsonl"))
    # The permission's ask alone: its own handshake would replay a second init.
    ask = [
        e
        for e in permission
        if e["type"] == "control_request"
        and (e.get("request") or {}).get("subtype") == "can_use_tool"
    ]
    harness.daemon.rows["ag1"] = agent_row(state="awaiting-permission")
    harness.daemon.backlog["ag1"] = question + ask
    # The backlog raises both waits; the fake holds one reply shape, and this
    # test answers the question, so that is the one to build it from.
    harness.daemon.pending["ag1"] = pending_from(question)

    async def scenario():
        async with harness.client() as api:
            agent = await api.get_json("/api/agents/ag1")
            reply = await api.post(
                "/api/agents/ag1/answer",
                {
                    "requestId": "2ba1273d-d878-4923-ba21-31faa1067613",
                    "answers": {"Which sort order?": "Newest first"},
                },
            )
            return agent, reply

    agent, reply = run(scenario())
    # One state, two waits: it names the newer permission, not the question.
    assert agent["state"] == "awaiting-permission"
    assert agent["pendingRequestIds"] == [
        "2ba1273d-d878-4923-ba21-31faa1067613",
        "bf4483ca-f847-49c9-8ed5-ceaf97e7b9fa",
    ]
    assert reply.status == 200
    assert [c for c in harness.daemon.calls if c.get("cmd") == "answer"] == [
        {
            "cmd": "answer",
            "id": "ag1",
            "request": "2ba1273d-d878-4923-ba21-31faa1067613",
            "answers": {"Which sort order?": "Newest first"},
        }
    ]


def test_approving_a_trimmed_question_is_refused_on_the_state_alone(harness):
    """A lone wait lets the state stand in for the item the transcript dropped.

    No other layer refuses this: the daemon guards an answer to a non-question
    but not an approve of a question, which reaches the agent as an allow
    carrying no answers — that is, as no answer at all.
    """
    waiting_on(harness, "question-unanswered.jsonl")

    async def scenario():
        async with harness.client() as api:
            # The transcript keeps TRANSCRIPT_ITEMS items, so a pending item can
            # be trimmed while its id is still pending.
            harness.orch.transcript_log("ag1").items.clear()
            return await api.post(
                "/api/agents/ag1/approve",
                {"requestId": "2ba1273d-d878-4923-ba21-31faa1067613"},
            )

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (409, "wrong_wait_kind")
    assert host_calls(harness) == []


@pytest.mark.parametrize(
    ("send", "status", "code"),
    [
        (lambda api: api.post("/api/agents/ag1/say", raw=b"not json"), 400, "invalid"),
        (lambda api: api.post("/api/agents/ag1/say", {}), 400, "invalid"),
        (
            lambda api: api.post("/api/shaping", {"project": PROJECT, "brief": "x"}),
            501,
            "not_implemented",
        ),
    ],
    ids=["a body that is not JSON", "a missing field", "a stub route"],
)
def test_a_request_the_routes_refuse_is_answered_in_the_error_shape(
    harness, send, status, code
):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            before = published(harness)
            reply = await send(api)
            assert published(harness) == before
            return reply

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (status, code)
    assert host_calls(harness) == []


def test_a_host_refusal_maps_to_the_matching_code(harness):
    waiting_on(harness, "permission-request.jsonl")
    harness.daemon.replies["approve"] = [{"error": "agent ag1 is not waiting"}]

    async def scenario():
        async with harness.client() as api:
            request_id = await pending_id(api)
            return await api.post("/api/agents/ag1/approve", {"requestId": request_id})

    reply = run(scenario())
    assert reply.status == 409
    assert reply.body["error"]["code"] == "not_waiting"


async def world_op_ended(harness, operation_id: str, timeout: float = 2.0) -> dict:
    """The operation once it has ended, read off the world with no client."""
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        op = harness.orch.world["operations"][operation_id]
        if op["state"] != "running":
            return op
        if asyncio.get_running_loop().time() >= deadline:
            raise TimeoutError(f"{operation_id} never ended: {op!r}")
        await asyncio.sleep(0.01)


def test_launch_starts_an_agent_for_the_task_and_moves_it_in_progress(harness):
    harness.add_task(
        "NORT-7",
        command="plan-task",
        mode="auto",
        model="claude-opus-5",
        content="Do it.",
    )

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/tasks/northwind/NORT-7/launch")
            # The operation ends after the world changes, so every GET is current.
            task = await api.get_json("/api/tasks/northwind/NORT-7")
            agent = await api.get_json("/api/agents/new1")
            desk = await api.get_json("/api/desk")
            return op, task, agent, desk["desk"]

    op, task, agent, desk = run(scenario())
    assert (op["kind"], op["state"], op["words"]) == (
        "launch",
        "done",
        "Launched NORT-7",
    )
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("open_worktree", "done"),
        ("write_env", "done"),
        ("start_agent", "done"),
    ]
    assert (op["project"], op["worktreeId"], op["taskId"], op["agentId"]) == (
        PROJECT,
        "northwind-alpha",
        "northwind/NORT-7",
        "new1",
    )
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    assert start["cwd"] == WORKTREE_PATH
    assert start["prompt"] == "/plan-task NORT-7\n\nDo it."
    assert start["mode"] == "auto"
    assert start["model"] == "claude-opus-5"
    # The first launch stores a new Claude session on the task, and pins it.
    stored = run(model.load(harness.store, PROJECT, "NORT-7"))
    [entry] = stored.sessions
    assert entry.harness == "claude"
    assert start["session"] == entry.id
    assert start["resume"] is False
    assert task["sessions"] == [{"id": entry.id, "harness": "claude"}]
    assert start["env"] == {
        "MAEL_TASK_ID": "NORT-7",
        "MAEL_TASK_PARENT": "NORT-7",
        "MAEL_TASK_PROJECT": PROJECT,
    }
    assert stored.status == "in-progress"
    assert task["status"] == "in-progress"
    assert agent["taskId"] == "northwind/NORT-7"
    assert agent["worktreeId"] == "northwind-alpha"
    # A task launched from the UI joins the desk.
    assert [e["id"] for e in desk] == ["task:northwind/NORT-7"]


def test_a_codex_launch_stores_its_thread_and_a_relaunch_resumes_it(harness):
    """Codex makes its own thread id, so the task stores the start's reply."""
    harness.add_task("NORT-7", model="codex:luna")
    harness.daemon.next_start_id = "thread-1"

    async def scenario():
        async with harness.client() as api:
            first = await operated(api, "/api/tasks/northwind/NORT-7/launch")
            harness.daemon.rows["thread-1"]["state"] = "exited(0)"
            await harness.orch.refresh_agents()
            await model.move(harness.store, PROJECT, "NORT-7", "todo")
            second = await operated(api, "/api/tasks/northwind/NORT-7/launch")
            return first, second

    first, second = run(scenario())
    assert (first["state"], second["state"]) == ("done", "done")
    first_start, second_start = [c for c in harness.daemon.calls if c["cmd"] == "start"]
    # A never-run Codex task names no thread.
    assert "session" not in first_start
    assert first_start["resume"] is False
    stored = run(model.load(harness.store, PROJECT, "NORT-7"))
    assert [(s.id, s.harness) for s in stored.sessions] == [("thread-1", "codex")]
    assert (second_start["session"], second_start["resume"]) == ("thread-1", True)


def test_a_launch_of_a_task_whose_session_an_agent_holds_is_refused(harness):
    """A Codex thread runs in no process the live-session sweep can see, so
    the agent the host lists for the session is the evidence."""
    harness.add_task("NORT-7")
    run(model.add_session(harness.store, PROJECT, "NORT-7", "thread-1", "codex"))
    harness.daemon.rows["thread-1"] = agent_row("thread-1", session="thread-1")

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/tasks/northwind/NORT-7/launch")

    op = run(scenario())
    assert op["state"] == "refused"
    assert "thread-1" in op["words"]
    assert not any(c["cmd"] == "start" for c in harness.daemon.calls)
    assert run(model.load(harness.store, PROJECT, "NORT-7")).status == "todo"


def test_an_exited_agent_or_a_subagent_on_the_session_does_not_block_a_launch(
    harness,
):
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    session = session_of("NORT-7")
    harness.daemon.rows["thread-1"] = agent_row(
        "thread-1", session=session, state="exited(0)"
    )
    harness.daemon.rows["ag2.1"] = agent_row("ag2.1", session=session, parent="ag2")

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/tasks/northwind/NORT-7/launch")

    assert run(scenario())["state"] == "done"


@pytest.mark.parametrize(
    ("transcript", "resume"),
    [
        # A task that ran before has a transcript of its session: it resumes.
        (True, True),
        # A task that never ran claims its session id fresh.
        (False, False),
    ],
)
def test_a_launch_resumes_its_session_only_when_it_ran_before(
    harness, transcript, resume
):
    """A Codex relaunch is in the stored-thread test above."""
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    asked: list[tuple[Path, str]] = []

    def has_transcript(path: Path, session: str) -> bool:
        asked.append((path, session))
        return transcript

    harness.opener.has_transcript = has_transcript

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/tasks/northwind/NORT-7/launch")

    assert run(scenario())["state"] == "done"
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    assert start["session"] == session_of("NORT-7")
    assert start["resume"] is resume
    assert asked == [(Path(WORKTREE_PATH), session_of("NORT-7"))]


def test_a_new_session_reopens_a_done_task_on_a_new_session_id(harness):
    """New session: the old session has a transcript, the new one starts clean."""
    old = session_of("NORT-7")
    harness.add_task("NORT-7", session=old, status="merged")
    harness.daemon.rows["ag1"] = agent_row(session=old, state="exited(0)")
    harness.opener.has_transcript = lambda path, session: session == old

    async def scenario():
        async with harness.client() as api:
            return await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"newSession": True}
            )

    op = run(scenario())
    assert op["state"] == "done"
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    task = run(model.load(harness.store, PROJECT, "NORT-7"))
    assert task.status == "in-progress"
    assert [s.id for s in task.sessions][0] == old
    assert start["session"] == task.sessions[-1].id != old
    assert start["resume"] is False
    assert f"oldest first: {old}." in start["prompt"]


def test_a_new_session_the_host_refuses_keeps_the_sessions_it_had(harness):
    old = session_of("NORT-7")
    harness.add_task("NORT-7", session=old, status="merged")
    harness.daemon.replies["start"] = [{"error": "could not start claude"}]

    async def scenario():
        async with harness.client() as api:
            return await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"newSession": True}
            )

    assert run(scenario())["state"] == "refused"
    task = run(model.load(harness.store, PROJECT, "NORT-7"))
    assert (task.status, [s.id for s in task.sessions]) == ("merged", [old])


def test_a_new_session_waits_for_the_live_agent_of_its_task(harness):
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    harness.daemon.rows["ag1"] = agent_row(session=session_of("NORT-7"))

    async def scenario():
        async with harness.client() as api:
            await wait_until(lambda: "ag1" in harness.daemon.attached)
            return await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"newSession": True}
            )

    op = run(scenario())
    assert op["state"] == "refused"
    assert "already has a live agent, ag1" in op["words"]
    assert not [c for c in harness.daemon.calls if c["cmd"] == "start"]


def test_a_launch_the_host_refuses_rolls_the_task_back_to_todo(harness):
    harness.add_task("NORT-7")
    harness.daemon.replies["start"] = [
        {"error": "could not start claude: no such file"}
    ]

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/tasks/northwind/NORT-7/launch")
            return op, await api.get_json("/api/tasks/northwind/NORT-7")

    op, task = run(scenario())
    assert op["state"] == "refused"
    assert "no such file" in op["words"]
    assert [s["state"] for s in op["steps"]] == ["done", "done", "refused"]
    assert run(model.load(harness.store, PROJECT, "NORT-7")).status == "todo"
    assert task["status"] == "todo"


def test_a_launch_whose_env_write_fails_rolls_the_task_back_and_fails(harness):
    harness.add_task("NORT-7")

    def refresh_env(project: str, setup: WorktreeSetup) -> list[str]:
        raise OSError("disk full")

    harness.opener.refresh_env = refresh_env
    harness.opener.open_worktree = lambda project, branch: WorktreeSetup(
        path=Path(WORKTREE_PATH), name="alpha", action="recycled"
    )

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/tasks/northwind/NORT-7/launch")

    op = run(scenario())
    assert op["state"] == "failed"
    assert op["words"] == "Could not launch: disk full"
    assert [s["state"] for s in op["steps"]] == ["done", "failed", "pending"]
    assert run(model.load(harness.store, PROJECT, "NORT-7")).status == "todo"
    assert not [c for c in harness.daemon.calls if c["cmd"] == "start"]


def test_write_env_rebuilds_a_reopened_worktree_and_leaves_a_created_one(harness):
    """A created worktree's ``.env`` is fresh already."""
    harness.add_task("NORT-7")
    harness.add_task("NORT-8")
    written: list[tuple[str, str]] = []

    def refresh_env(project: str, setup: WorktreeSetup) -> list[str]:
        written.append((project, setup.name))
        return ["Regenerated .env for northwind/alpha."]

    harness.opener.refresh_env = refresh_env
    actions = iter(["recycled", "created"])
    harness.opener.open_worktree = lambda project, branch: WorktreeSetup(
        path=Path(WORKTREE_PATH), name="alpha", action=next(actions)
    )

    async def scenario():
        async with harness.client() as api:
            logs = []
            for task in ("NORT-7", "NORT-8"):
                op = await operated(api, f"/api/tasks/northwind/{task}/launch")
                log = await api.get_json(f"/api/operations/{op['id']}/log")
                logs.append(next(s for s in log["steps"] if s["name"] == "write_env"))
            return logs

    recycled, created = run(scenario())
    assert written == [(PROJECT, "alpha")]
    assert recycled["lines"] == ["Regenerated .env for northwind/alpha."]
    assert created["lines"] == [".env unchanged."]


def test_a_second_launch_of_one_task_is_busy(harness):
    harness.add_task("NORT-7")
    entered, release = threading.Event(), threading.Event()

    def open_worktree(project: str, branch: str) -> WorktreeSetup:
        entered.set()
        release.wait(timeout=2)
        return WorktreeSetup(path=Path(WORKTREE_PATH), name="alpha", action="reused")

    harness.opener.open_worktree = open_worktree

    async def scenario():
        async with harness.client() as api:
            first = await api.post("/api/tasks/northwind/NORT-7/launch")
            await asyncio.to_thread(entered.wait, 5)
            second = await api.post("/api/tasks/northwind/NORT-7/launch")
            release.set()
            await ended(api, first.body["operationId"])
            return first, second

    first, second = run(scenario())
    assert first.status == 202
    assert second.status == 400
    assert second.body["error"]["operationId"] == first.body["operationId"]


def test_the_server_answers_while_a_launch_opens_its_worktree(harness):
    """Opening a worktree fetches and rebases for seconds. On the loop, that
    would freeze every client until the launch ends."""
    harness.add_task("NORT-7")
    entered, release = threading.Event(), threading.Event()
    held_to_timeout: list[bool] = []

    def open_worktree(project: str, branch: str) -> WorktreeSetup:
        entered.set()
        held_to_timeout.append(not release.wait(timeout=2))
        return WorktreeSetup(path=Path(WORKTREE_PATH), name="alpha", action="reused")

    harness.opener.open_worktree = open_worktree

    async def scenario():
        async with harness.client() as api:
            launch = await api.post("/api/tasks/northwind/NORT-7/launch")
            assert await asyncio.to_thread(entered.wait, 5), "the open never began"
            await api.get_json("/api/agents")
            release.set()
            return await ended(api, launch.body["operationId"])

    assert run(scenario())["state"] == "done"
    # The GET answered before the open was let go, not after it gave up.
    assert held_to_timeout == [False]


@pytest.mark.parametrize("model_name", ["", "codex:sol"])
def test_a_launch_whose_open_could_not_fetch_leaves_the_task_todo(store, model_name):
    """A never-run Codex task has no session yet, and is still checked."""
    from mael_domain.worktree import SyncResult

    harness = Harness(store)
    harness.add_task("NORT-7", model=model_name)
    harness.opener.open_worktree = lambda project, branch: WorktreeSetup(
        path=Path(WORKTREE_PATH),
        name="alpha",
        action="recycled",
        sync=SyncResult(success=False, branch=branch, message="fetch failed"),
    )

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/tasks/northwind/NORT-7/launch")

    op = run(scenario())
    assert op["state"] == "refused"
    assert "fetch failed" in op["words"]
    assert [s["state"] for s in op["steps"]] == ["refused", "pending", "pending"]
    assert run(model.load(harness.store, PROJECT, "NORT-7")).status == "todo"
    assert not [c for c in harness.daemon.calls if c["cmd"] == "start"]


def _conflicted_open(project, branch):
    from mael_domain.worktree import OpenConflict, SyncResult

    return WorktreeSetup(
        path=Path(WORKTREE_PATH),
        name="alpha",
        action="reused",
        sync=SyncResult(
            success=False, branch=branch, message="CONFLICT", had_conflicts=True
        ),
        conflict=OpenConflict(message="CONFLICT (content): app.py", head="abc1234"),
    )


def _launch_on_a_conflict(harness) -> list[dict]:
    """Launch NORT-7 onto a conflict, end the agent's first turn, and return
    the host calls after the start."""

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/tasks/northwind/NORT-7/launch")
            assert op["state"] == "done", op
            await wait_until(lambda: "new1" in harness.daemon.attached)
            harness.daemon.push("new1", end_turn())
            await wait_until(
                lambda: any(
                    c["cmd"] in ("say", "set-mode") for c in harness.daemon.calls
                )
            )
            await asyncio.sleep(0.05)  # a say would follow the set-mode at once
            return harness.daemon.calls

    return run(scenario())


def test_a_launch_whose_open_left_a_conflict_starts_on_the_sync_failed_event(
    harness,
):
    harness.add_task("NORT-7", command="plan-task", mode="auto", content="Do it.")
    opened: list[WorktreeSetup] = []

    def open_worktree(project, branch):
        opened.append(_conflicted_open(project, branch))
        return opened[-1]

    harness.opener.open_worktree = open_worktree

    calls = _launch_on_a_conflict(harness)

    start = next(c for c in calls if c["cmd"] == "start")
    assert start["prompt"] == render_event(open_conflict_event(opened[0]))
    assert start["mode"] == "auto"
    [said] = [c for c in calls if c["cmd"] == "say"]
    assert said["text"] == "/plan-task NORT-7\n\nDo it."
    assert not [c for c in calls if c["cmd"] == "set-mode"]


def test_a_plan_launch_with_a_conflict_resolves_in_auto_then_plans(harness):
    harness.add_task("NORT-7", command="plan-task", mode="plan", content="Do it.")
    harness.opener.open_worktree = _conflicted_open

    calls = _launch_on_a_conflict(harness)

    start = next(c for c in calls if c["cmd"] == "start")
    assert start["mode"] == "auto"
    later = [c for c in calls if c["cmd"] in ("set-mode", "say")]
    assert [(c["cmd"], c.get("mode")) for c in later] == [
        ("set-mode", "plan"),
        ("say", None),
    ]


def test_a_refused_plan_mode_holds_back_the_task_prompt(harness):
    harness.add_task("NORT-7", command="plan-task", mode="plan", content="Do it.")
    harness.opener.open_worktree = _conflicted_open
    harness.daemon.replies["set-mode"] = [{"error": "no such mode"}]

    calls = _launch_on_a_conflict(harness)

    assert [c["cmd"] for c in calls if c["cmd"] in ("set-mode", "say")] == ["set-mode"]


# -- the desk --


def test_two_projects_may_share_a_notebook_id(store):
    harness = Harness(store, projects=("northwind", "askastro"))
    harness.add_task("2026-06-11.1", project="northwind")
    harness.add_task("2026-06-11.1", project="askastro")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/tasks")

    assert {t["id"] for t in run(scenario())["tasks"]} == {
        "northwind/2026-06-11.1",
        "askastro/2026-06-11.1",
    }


def test_desk_add_answers_after_the_entry_is_in_the_world(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                reply = await api.post("/api/desk", {"id": "task:northwind/NORT-7"})
                desk = await api.get_json("/api/desk")
                ids = await stream.change("desk")
                return reply, desk["desk"], ids

    reply, desk, ids = run(scenario())
    assert reply.status == 200
    assert reply.body == {}
    [entry] = desk
    assert entry["id"] == "task:northwind/NORT-7"
    assert entry["addedAt"] == NOW
    assert ids == ["task:northwind/NORT-7"]


def test_set_status_moves_the_task_before_it_answers(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                reply = await api.post(
                    "/api/tasks/northwind/NORT-7/status", {"status": "done"}
                )
                task = await api.get_json("/api/tasks/northwind/NORT-7")
                ids = await stream.change("task")
                return reply, task, ids

    reply, task, ids = run(scenario())
    assert reply.status == 200
    # ``done`` resolves to the task's done status: with no post-merge work, merged.
    assert reply.body == {"status": "merged"}
    assert (task["status"], task["done"]) == ("merged", True)
    assert ids == ["northwind/NORT-7"]
    assert run(model.load(harness.store, PROJECT, "NORT-7")).status == "merged"


def test_set_status_done_names_a_follower_with_a_live_agent_running(harness):
    """The source sees only ``in-progress``; the server tells a live agent apart."""
    harness.add_task("NORT-6")
    an_agent_on_a_task(harness, follows=["NORT-6"], status="in-progress")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await wait_until(
                    lambda: (
                        "ag1" in harness.orch.world["agents"]
                        and harness.orch.world["agents"]["ag1"]["taskId"]
                        == "northwind/NORT-7"
                    )
                )
                return await api.post(
                    "/api/tasks/northwind/NORT-6/status", {"status": "done"}
                )

    reply = run(scenario())
    assert reply.status == 200
    assert reply.body == {
        "status": "merged",
        "follower": {"id": "northwind/NORT-7", "title": "NORT-7", "state": "running"},
    }


def test_update_writes_only_the_fields_it_was_given(harness):
    harness.add_task("NORT-7", branch="feat/orders")

    async def scenario():
        async with harness.client() as api:
            reply = await api.patch(
                "/api/tasks/northwind/NORT-7",
                {
                    "title": "Export the orders",
                    "preAction": "linear.in-progress",
                    "schedule": "0 9 * * 1",
                },
            )
            return reply, await api.get_json("/api/tasks/northwind/NORT-7")

    reply, task = run(scenario())
    assert reply.status == 200
    assert reply.body == {}
    assert task["title"] == "Export the orders"
    stored = run(model.load(harness.store, PROJECT, "NORT-7"))
    assert stored.title == "Export the orders"
    assert stored.pre_action == "linear.in-progress"
    assert stored.schedule == "0 9 * * 1"
    assert stored.branch == "feat/orders"


def test_a_rewire_stores_bare_ids_and_serves_qualified_ones(harness):
    """The wire is qualified both ways; the notebook holds the bare id."""
    harness.add_task("NORT-7")
    harness.add_task("NORT-8")

    async def scenario():
        async with harness.client() as api:
            reply = await api.patch(
                "/api/tasks/northwind/NORT-8", {"follows": ["northwind/NORT-7"]}
            )
            return reply, await api.get_json("/api/tasks/northwind/NORT-8")

    reply, task = run(scenario())
    assert reply.status == 200
    assert task["follows"] == ["northwind/NORT-7"]
    stored = run(model.load(harness.store, PROJECT, "NORT-8"))
    assert stored.follows == ["NORT-7"]


def test_a_rewire_that_would_make_a_cycle_is_refused(harness):
    harness.add_task("NORT-7")
    harness.add_task("NORT-8", follows=["NORT-7"])

    async def scenario():
        async with harness.client() as api:
            return await api.patch(
                "/api/tasks/northwind/NORT-7", {"follows": ["northwind/NORT-8"]}
            )

    reply = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    # Nothing was written: the refusal comes before the notebook is touched.
    assert run(model.load(harness.store, PROJECT, "NORT-7")).follows == []


def test_create_stores_a_wired_follow_as_the_bare_id_the_notebook_holds(harness):
    """``follows`` arrives qualified, as ``update`` takes it, and is stored bare.

    Stored qualified, ``world_build`` would re-qualify it to
    ``northwind/northwind/NORT-7``, and the task would never be actionable.
    """
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Wired at birth",
                    "branch": "feat/wired",
                    "follows": ["northwind/NORT-7"],
                },
            )

    reply = run(scenario())
    assert reply.status == 200, reply.body
    assert run(load_task(harness, reply.body["taskId"])).follows == ["NORT-7"]


def test_a_write_to_a_task_the_notebook_lost_is_unknown_id(harness):
    """The world knew the task; the notebook no longer holds it."""
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            await model.delete(harness.store, PROJECT, "NORT-7")
            return await api.patch("/api/tasks/northwind/NORT-7", {"title": "Gone"})

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


def test_delete_removes_the_task_from_the_notebook(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return await api.delete("/api/tasks/northwind/NORT-7")

    reply = run(scenario())
    assert reply.status == 200
    assert reply.body == {}
    assert [t.id for t in run(model.list_tasks(harness.store, project=PROJECT))] == []


def test_delete_is_refused_while_an_agent_runs_on_the_task(harness):
    """A deleted task would leave its agent alive, naming a row that is gone.

    The world keys agents by ``taskId``, so such an agent is reachable from no
    row. ``agent.launch`` refuses a task it cannot start; this is the same
    check from the other end.
    """
    harness.add_task("NORT-7")

    async def scenario():
        await harness.orch.start()
        try:
            launch = await harness.orch.handle_command(
                {"type": "agent.launch", "taskId": "northwind/NORT-7"}
            )
            assert launch["ok"], launch
            await world_op_ended(harness, launch["result"]["operationId"])
            return await harness.orch.handle_command(
                {"type": "task.delete", "taskId": "northwind/NORT-7"}
            )
        finally:
            await harness.orch.stop()

    reply = run(scenario())
    assert reply["ok"] is False
    assert reply["error"]["code"] == "invalid"
    # Refused before the notebook is touched.
    assert run(model.load(harness.store, PROJECT, "NORT-7")).id == "NORT-7"


def test_delete_is_allowed_once_the_agent_has_exited(harness):
    """The guard is about a live agent, not about ever having had one."""
    harness.add_task("NORT-7")

    async def scenario():
        await harness.orch.start()
        try:
            launch = await harness.orch.handle_command(
                {"type": "agent.launch", "taskId": "northwind/NORT-7"}
            )
            await world_op_ended(harness, launch["result"]["operationId"])
            agent_id = next(iter(harness.orch.world["agents"]))
            harness.daemon.rows[agent_id]["state"] = "exited"
            await harness.orch.refresh_agents()
            return await harness.orch.handle_command(
                {"type": "task.delete", "taskId": "northwind/NORT-7"}
            )
        finally:
            await harness.orch.stop()

    reply = run(scenario())
    assert reply["ok"], reply
    assert [t.id for t in run(model.list_tasks(harness.store, project=PROJECT))] == []


def test_delete_task_E4_a_sensitive_task_is_purged_first(store, tmp_path, monkeypatch):
    logs = SessionLogArchive(tmp_path / "session-logs", tmp_path / "projects")
    transcript = logs.transcript_root / "-dev-alpha" / f"{session_of('NORT-7')}.jsonl"
    transcript.parent.mkdir(parents=True)
    transcript.write_text("secret\n")
    # A purge that fails first, then one that does not.
    live = {session_of("NORT-7")}

    async def live_session_ids():
        return set(live)

    harness = Harness(store, session_logs=logs, live_session_ids=live_session_ids)
    harness.add_task("NORT-7", session=session_of("NORT-7"), sensitive=True)

    async def scenario():
        async with harness.client() as api:
            refused = await api.delete("/api/tasks/northwind/NORT-7")
            assert (await model.load(store, PROJECT, "NORT-7")).id == "NORT-7"
            assert transcript.exists()
            live.clear()
            return refused, await api.delete("/api/tasks/northwind/NORT-7")

    refused, deleted = run(scenario())
    assert (refused.status, refused.body["error"]["code"]) == (400, "invalid")
    assert "live session" in refused.body["error"]["message"]
    assert deleted.status == 200
    assert not transcript.exists()
    assert run(store.load(PROJECT, "NORT-7")) is None


def test_delete_task_E4_a_task_stays_when_another_holds_its_file(store, tmp_path):
    """The first delete also finds the Bucket of an agent that only a record names."""
    db = open_state_db(tmp_path / "state.db")
    run(db.migrate())
    records = SqliteAgentStore(db)
    logs = SessionLogArchive(tmp_path / "session-logs", tmp_path / "projects")
    harness = Harness(store, session_logs=logs, agent_records=records)
    session = session_of("NORT-7")
    harness.add_task("NORT-7", session=session, sensitive=True)
    shared, said = (
        attachments.bucket_dir(PROJECT, bucket) / "x.png"
        for bucket in ("NORT-7", "agent-old")
    )
    for path in (shared, said):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"secret")
    url = attachments.attachment_url(PROJECT, "NORT-7", "x.png")
    harness.add_task("NORT-8", content=f"![x]({url})")

    async def scenario():
        record = new_agent_record(
            "old",
            harness="claude",
            task_session_id=session,
            task_id="",
            cwd=WORKTREE_PATH,
            model="",
            mode="normal",
            started_at="2026-08-30T00:00:00Z",
        )
        async with harness.client() as api:
            # After the start, so the world does not hold the agent.
            await records.save(
                {**record, "status": "ended", "ended_at": "2026-08-31T00:00:00Z"}
            )
            refused = await api.delete("/api/tasks/northwind/NORT-7")
            stays = await store.load(PROJECT, "NORT-7")
            await model.update(store, PROJECT, "NORT-8", content="no link")
            return refused, stays, await api.delete("/api/tasks/northwind/NORT-7")

    refused, stays, deleted = run(scenario())
    assert "links one of its attachments" in refused.body["error"]["message"]
    assert stays is not None
    assert deleted.status == 200
    assert (shared.exists(), said.exists()) == (False, False)


def test_delete_of_a_task_the_notebook_never_had_is_unknown_id(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.delete("/api/tasks/northwind/NOPE")

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


def test_a_deleted_tasks_desk_entry_goes_with_it(harness):
    """Nothing prunes the desk here: the forced refresh a write does already has.

    NORT-8 is seeded so the project survives the delete — ``desk.prune`` keeps
    the entries of a project the reading did not cover.
    """
    harness.add_task("NORT-7")
    harness.add_task("NORT-8")

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/desk", {"id": "task:northwind/NORT-7"})
            before = await api.get_json("/api/desk")
            await api.delete("/api/tasks/northwind/NORT-7")
            return before, await api.get_json("/api/desk")

    before, after = run(scenario())
    assert [e["id"] for e in before["desk"]] == ["task:northwind/NORT-7"]
    assert [e["id"] for e in after["desk"]] == []


# -- the rename of a task --


def test_rename_task_moves_the_row_and_its_follower(harness):
    harness.add_task("NORT-7")
    harness.add_task("NORT-8", follows=["NORT-7"])

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks/northwind/NORT-7/rename", {"id": "NORT-9"}
            )
            return reply, await api.get_json("/api/tasks/northwind/NORT-8")

    reply, follower = run(scenario())
    assert (reply.status, reply.body) == (200, {"taskId": "northwind/NORT-9"})
    assert follower["follows"] == ["northwind/NORT-9"]
    assert run(harness.store.load(PROJECT, "NORT-7")) is None


def test_rename_task_R1_a_taken_id_is_refused_invalid(harness):
    harness.add_task("NORT-7")
    harness.add_task("NORT-8")

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks/northwind/NORT-7/rename", {"id": "NORT-8"}
            )

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert "already exists" in reply.body["error"]["message"]


def test_rename_task_R2_a_live_agent_refuses_the_rename(harness):
    an_agent_on_a_task(harness)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await wait_until(lambda: "ag1" in harness.orch.world["agents"])
                return await api.post("/api/tasks/northwind/NORT-7/rename", {"id": "x"})

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert "live session" in reply.body["error"]["message"]
    assert run(harness.store.load(PROJECT, "NORT-7")) is not None


@pytest.mark.parametrize(
    ("reading", "refusal"),
    [
        pytest.param({session_of("NORT-7")}, "live session", id="claude-process"),
        pytest.param(
            ProcessTableUnavailable("no ps"), "no ps", id="unreadable-process-table"
        ),
    ],
)
def test_rename_task_R2_a_live_claude_process_refuses_the_rename(
    store, reading, refusal
):
    async def live_session_ids():
        if isinstance(reading, Exception):
            raise reading
        return reading

    harness = Harness(store, live_session_ids=live_session_ids)
    harness.add_task("NORT-7", session=session_of("NORT-7"))

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/tasks/northwind/NORT-7/rename", {"id": "x"})

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert refusal in reply.body["error"]["message"]
    assert run(harness.store.load(PROJECT, "NORT-7")) is not None


def test_rename_task_R2_the_live_session_of_another_task_does_not_refuse(store):
    async def live_session_ids():
        return {"sess-other"}

    harness = Harness(store, live_session_ids=live_session_ids)
    harness.add_task("NORT-7", session=session_of("NORT-7"))

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/tasks/northwind/NORT-7/rename", {"id": "x"})

    reply = run(scenario())
    assert reply.status == 200
    assert run(harness.store.load(PROJECT, "x")) is not None


def test_rename_task_E8_the_desk_entry_moves_to_the_new_id(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/desk", {"id": "task:northwind/NORT-7"})
            before = await api.get_json("/api/desk")
            await api.post("/api/tasks/northwind/NORT-7/rename", {"id": "NORT-9"})
            return before, await api.get_json("/api/desk")

    before, after = run(scenario())
    [entry] = after["desk"]
    assert entry["id"] == "task:northwind/NORT-9"
    assert entry["addedAt"] == before["desk"][0]["addedAt"]


def test_desk_remove_takes_a_url_encoded_desk_id(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await api.post("/api/desk", {"id": "task:northwind/NORT-7"})
                await stream.change("desk")
                reply = await api.delete("/api/desk/task%3Anorthwind%2FNORT-7")
                ids = await stream.change("desk")
                return reply, ids, await api.get_json("/api/desk")

    reply, ids, desk = run(scenario())
    assert reply.status == 200
    assert reply.body == {}
    assert ids == ["task:northwind/NORT-7"]
    assert desk == {"desk": []}


def test_a_second_desk_add_is_ok_and_publishes_nothing(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await api.post("/api/desk", {"id": "task:northwind/NORT-7"})
                await stream.change("desk")
                before = published(harness)
                reply = await api.post("/api/desk", {"id": "task:northwind/NORT-7"})
                assert published(harness) == before
                return reply

    assert run(scenario()).status == 200


def test_a_task_deleted_from_the_notebook_leaves_the_desk(harness):
    harness.add_task("NORT-7")
    # A second task keeps the project in the reading. A project with no tasks
    # at all is indistinguishable from one the scan missed, so its desk
    # entries are kept.
    harness.add_task("NORT-8")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await api.post("/api/desk", {"id": "task:northwind/NORT-7"})
                await stream.change("desk")
                await model.delete(harness.store, PROJECT, "NORT-7")
                harness.version += 1
                await stream.change("desk", "task:northwind/NORT-7")
                return await api.get_json("/api/desk")

    assert run(scenario()) == {"desk": []}


def test_a_live_agent_joins_the_desk(harness):
    """Running work is always drawn, so the server puts it on the desk itself."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/desk")

    assert [e["id"] for e in run(scenario())["desk"]] == ["agent:ag1"]


def test_an_agent_with_a_task_joins_the_desk_under_its_task(harness):
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    session = session_of("NORT-7")
    harness.daemon.rows["ag1"] = agent_row(session=session)

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/desk")

    assert [e["id"] for e in run(scenario())["desk"]] == ["task:northwind/NORT-7"]


def test_the_desk_entry_outlives_the_agent(harness):
    """Only a dismiss clears an entry, so a stopped agent stays on the canvas."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                del harness.daemon.rows["ag1"]
                agent = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["state"] == "exited",
                )
                desk = await api.get_json("/api/desk")
                return desk["desk"], agent["state"]

    desk, state = run(scenario())
    assert state == "exited"
    assert [e["id"] for e in desk] == ["agent:ag1"]


def test_a_clear_gives_the_task_a_second_session_and_the_agent_keeps_its_task(
    store, monkeypatch
):
    """A plan approval sends a `/clear`, and the agent moves to a new session id.

    The task gets the new id as a second session, once, and its newest entry
    is then the conversation a later launch resumes. The agent stays linked
    to the task: the card must not lose its agent at each approval.
    """
    first, second = session_of("NORT-7"), str(uuid.uuid4())
    claude = ScriptedAsyncDaemonClient()
    claude.rows["ag1"] = agent_row(session=first)
    appends = _count_calls(monkeypatch, NotebookTaskSource, "add_session")

    async def scenario():
        db = open_state_db(":memory:")
        await db.migrate()
        router = DaemonRouter(claude, ScriptedAsyncDaemonClient(), SqliteAgentStore(db))
        harness = Harness(store, daemon=router)
        await harness.add_task_async("NORT-7", session=first)
        try:
            async with harness.client() as api:
                await until(
                    api, "/api/agents/ag1", lambda a: a["taskId"] == "northwind/NORT-7"
                )
                claude.rows["ag1"]["session"] = second
                agent = await until(
                    api, "/api/agents/ag1", lambda a: a["session"] == second
                )
                # More polls: the append must not repeat.
                await asyncio.sleep(0.1)
                task = await api.get_json("/api/tasks/northwind/NORT-7")
                return agent, task, await api.get_json("/api/agents/ag1")
        finally:
            db.close()

    agent, task, later = run(scenario())
    assert agent["taskId"] == later["taskId"] == "northwind/NORT-7"
    assert [s["id"] for s in task["sessions"]] == [first, second]
    assert len(appends) == 1


def test_the_host_is_reported_unreachable_after_two_failed_polls_and_no_agent_exits(
    store,
):
    """A daemon restart must show as a banner, not as every agent exiting.

    One failed poll is the dropped connection a restart costs, so it raises
    nothing. The second does. The agents stay as they were, and the first
    successful poll after marks the host reachable again with the same ids.

    The host is read through the router, as production reads it. The router
    once dropped the daemon's error, so the banner never showed.
    """
    claude = ScriptedAsyncDaemonClient()
    claude.rows["ag1"] = agent_row()
    unreachable = {"error": "agent daemon not reachable at /x.sock: gone"}

    async def scenario():
        db = open_state_db(":memory:")
        await db.migrate()
        router = DaemonRouter(claude, ScriptedAsyncDaemonClient(), SqliteAgentStore(db))
        harness = Harness(store, daemon=router)
        try:
            async with harness.client() as api:
                async with api.events() as stream:
                    await stream.next("reset")
                    before = await api.get_json("/api/host")
                    # Enough errors to hold the host down past the notice
                    # coalesce window; otherwise "down" and "up" land in one
                    # notice.
                    claude.replies["list"] = [unreachable] * 500
                    await stream.change("host", "agent-host")
                    down = await api.get_json("/api/host")
                    agent_while_down = await api.get_json("/api/agents/ag1")
                    claude.replies["list"].clear()  # the host answers again
                    await stream.change("host", "agent-host")
                    up = await api.get_json("/api/host")
                    calls = [
                        c["cmd"]
                        for c in claude.calls
                        if c["cmd"] not in ("list", "attach")
                    ]
                    return before, down, agent_while_down, up, calls
        finally:
            db.close()

    before, down, agent_while_down, up, calls = run(scenario())
    assert before["host"]["reachable"] is True
    assert down["host"]["reachable"] is False
    assert down["host"]["since"] == NOW
    assert agent_while_down["state"] != "exited"
    assert up["host"]["reachable"] is True
    assert calls == []


def test_the_host_carries_the_accounts_usage(harness):
    """The budget belongs to the account, so it rides the one host entity
    rather than each agent: every agent would otherwise report the same
    figure and the UI would have to pick between duplicates."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.usage = {
        "five_hour": {"utilization": 0.07, "resets_at": 1788241800},
        "seven_day": {"utilization": 0.24, "resets_at": 1788480000},
        "at": NOW,
    }

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.orch.refresh_agents()
                return await api.get_json("/api/host")

    usage: HostUsage = run(scenario())["host"]["usage"]
    five_hour, seven_day = usage["fiveHour"], usage["sevenDay"]
    assert five_hour is not None and seven_day is not None
    assert (five_hour["utilization"], five_hour["resetsAt"]) == (0.07, 1788241800)
    assert (seven_day["utilization"], seven_day["resetsAt"]) == (0.24, 1788480000)
    assert usage["at"] == NOW


def test_a_new_reading_reaches_the_clients(harness):
    """Reachability and the budget change for unrelated reasons, so a change
    to the budget alone must still publish."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.usage = {
        "five_hour": {"utilization": 0.07, "resets_at": 1},
        "seven_day": None,
        "at": "2026-09-11T09:00:00Z",
    }

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.orch.refresh_agents()
                before = await api.get_json("/api/host")
                harness.daemon.usage = {
                    "five_hour": {"utilization": 0.80, "resets_at": 1},
                    "seven_day": None,
                    "at": "2026-09-11T10:00:00Z",
                }
                await stream.change("host", "agent-host")
                return before, await api.get_json("/api/host")

    before, host = run(scenario())
    assert host["host"]["usage"]["fiveHour"]["utilization"] == 0.80
    # The commit's reason for one writer over two: `since` is how long the
    # host has been down, so a budget reading must not reset that clock.
    assert host["host"]["since"] == before["host"]["since"]


def test_an_unchanged_reading_publishes_nothing(harness):
    """The poll runs every 2s. A reading that has not moved must not thrash
    the clients, exactly as an unchanged reachability does not."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.usage = {
        "five_hour": {"utilization": 0.07, "resets_at": 1},
        "seven_day": None,
        "at": NOW,
    }

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.orch.refresh_agents()
                before = published(harness)
                await harness.orch.refresh_agents()
                return published(harness) - before

    assert run(scenario()) == 0


def test_the_host_carries_the_codex_usage_apart(harness):
    """A poll without a Codex reading keeps the last one."""
    harness.daemon.rows["ag1"] = agent_row()
    reading = {
        "five_hour": {"utilization": 0.21, "resets_at": 1793698131},
        "seven_day": {"utilization": 0.31, "resets_at": 1794176534},
        "at": NOW,
    }
    harness.daemon.replies["list"] = [
        {"agents": [agent_row()], "usage": None, "codex_usage": reading}
    ]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.orch.refresh_agents()
                first = await api.get_json("/api/host")
                await harness.orch.refresh_agents()
                return first, await api.get_json("/api/host")

    first, second = run(scenario())
    expected = {
        "fiveHour": {"utilization": 0.21, "resetsAt": 1793698131},
        "sevenDay": {"utilization": 0.31, "resetsAt": 1794176534},
        "at": NOW,
    }
    assert (
        first["host"]["usage"],
        first["host"]["codexUsage"],
        second["host"]["codexUsage"],
    ) == (None, expected, expected)


def test_a_host_with_no_reading_offers_no_usage(harness):
    """Nothing to report is reported as nothing, so the bar draws no chip
    rather than a confident zero."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.orch.refresh_agents()
                return await api.get_json("/api/host")

    host = run(scenario())["host"]
    assert (host["usage"], host["codexUsage"]) == (None, None)


def test_the_host_names_this_server_and_its_id_prefix(store):
    """The UI labels a worktree another host owns from these two fields."""
    harness = Harness(store, ids=IdSpace("cobalt"), own_name="cobalt")
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.orch.refresh_agents()
                return await api.get_json("/api/host")

    host = run(scenario())["host"]
    assert (host["name"], host["idPrefix"]) == ("cobalt", "cobalt")


@pytest.mark.parametrize(("cmux", "ssh"), [(True, False), (False, True)])
def test_the_host_says_whether_cmux_answers_and_its_worktrees_have_an_ssh_target(
    store, cmux, ssh
):
    """``cmux`` is the last worktree read's."""
    harness = Harness(store, ssh=ssh)
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.orch.refresh_agents()
                harness.worktrees.cmux = cmux
                await harness.orch.refresh_worktrees(force=True)
                return (await api.get_json("/api/host"))["host"]

    host = run(scenario())
    assert (host["cmux"], host["ssh"]) == (cmux, ssh)


def test_a_worktree_read_before_the_agent_hosts_first_answer_publishes_no_host(
    harness,
):
    """A host entity made then would read ``reachable: false``."""
    harness.worktrees.cmux = True

    async def scenario():
        await harness.orch.refresh_worktrees(force=True)
        return harness.orch.world["host"]

    assert run(scenario()) == {}


def test_one_failed_poll_raises_no_host_notice(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                before = published(harness)
                harness.daemon.replies["list"] = [{"error": "not reachable"}]
                await harness.orch.refresh_agents()
                await harness.orch.refresh_agents()
                return published(harness) - before, await api.get_json("/api/host")

    extra, host = run(scenario())
    assert extra == 0
    assert host["host"]["reachable"] is True


def test_a_second_agent_poll_publishes_nothing(harness):
    """The 2s poll must not thrash the desk file, nor the clients."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                before = published(harness)
                await harness.orch.refresh_agents()
                assert published(harness) == before

    run(scenario())


def test_a_dismissed_entry_is_not_re_added_by_the_next_poll(harness):
    """A dismiss is the user's decision, so the poll must not undo it."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            await api.delete("/api/desk/agent%3Aag1")
            await harness.orch.refresh_agents()
            return await api.get_json("/api/desk")

    assert run(scenario()) == {"desk": []}


def test_an_agent_already_exited_when_it_is_adopted_does_not_join_the_desk(harness):
    """Only running work joins by itself; a dead agent needs the user to ask."""
    harness.daemon.rows["ag1"] = agent_row(state="exited(1)")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/desk")

    assert run(scenario()) == {"desk": []}


def test_a_free_agent_entry_the_host_has_forgotten_is_dropped_at_load(store):
    """A restart rebuilds the agents, so an entry naming none can never draw."""
    from mael_domain.desk_store import InMemoryDeskStore

    desk = InMemoryDeskStore()
    run(
        desk.save(
            {
                "agent:gone": {"id": "agent:gone", "addedAt": NOW},
                "task:northwind/NORT-7": {
                    "id": "task:northwind/NORT-7",
                    "addedAt": NOW,
                },
            }
        )
    )
    harness = Harness(store, desk=desk)
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/desk")

    assert [e["id"] for e in run(scenario())["desk"]] == ["task:northwind/NORT-7"]


def test_an_agent_adopted_at_start_keeps_its_entry_through_the_load(store):
    """The load merges onto the world, so the join that ran first is not lost."""
    from mael_domain.desk_store import InMemoryDeskStore

    desk = InMemoryDeskStore()
    run(
        desk.save(
            {"task:northwind/NORT-7": {"id": "task:northwind/NORT-7", "addedAt": NOW}}
        )
    )
    harness = Harness(store, desk=desk)
    harness.add_task("NORT-7")
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            desk = await api.get_json("/api/desk")
            tasks = await api.get_json("/api/tasks")
            return desk["desk"], [t["id"] for t in tasks["tasks"]]

    desk, tasks = run(scenario())
    assert tasks == ["northwind/NORT-7"]
    assert sorted(e["id"] for e in desk) == ["agent:ag1", "task:northwind/NORT-7"]


def test_a_free_agent_entry_whose_agent_is_live_survives_the_load(store):
    from mael_domain.desk_store import InMemoryDeskStore

    desk = InMemoryDeskStore()
    run(desk.save({"agent:ag1": {"id": "agent:ag1", "addedAt": NOW}}))
    harness = Harness(store, desk=desk)
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/desk")

    assert [e["id"] for e in run(scenario())["desk"]] == ["agent:ag1"]


def test_a_restart_keeps_each_ended_agent_of_a_task(harness_factory, tmp_path):
    """The host lists live agents only: the record is what keeps a task's last agent.

    Without it, a task whose agent ended has no Session link and no Resume
    after a restart. A record with no task has nothing to draw it, so it stays
    out. One the host lists live again is the same agent, revived.
    """
    db = open_state_db(tmp_path / "state.db")
    run(db.migrate())
    records = SqliteAgentStore(db)
    harness = harness_factory(agent_records=records)
    harness.add_task("NORT-7", session=session_of("NORT-7"))

    def ended(agent_id: str, session: str) -> dict:
        return {
            **new_agent_record(
                agent_id,
                harness="claude",
                task_session_id=session,
                task_id="",
                cwd=WORKTREE_PATH,
                model="",
                mode="normal",
                started_at="2026-08-30T00:00:00Z",
            ),
            "status": "ended",
            "ended_at": "2026-08-31T00:00:00Z",
        }

    async def scenario():
        await records.save(ended("old", session_of("NORT-7")))
        await records.save(ended("loose", "session-of-nothing"))
        async with harness.client() as api:
            restored = await api.get_json("/api/agents/old")
            loose = await api.get("/api/agents/loose")
            harness.daemon.rows["old"] = agent_row("old", session=session_of("NORT-7"))
            await wait_until(lambda: "old" in harness.daemon.attached)
            return restored, loose.status, await api.get_json("/api/agents/old")

    restored, loose, revived = run(scenario())
    assert (restored["state"], restored["taskId"]) == ("exited", "northwind/NORT-7")
    assert restored["startedAt"] == "2026-08-30T00:00:00Z"
    assert loose == 404
    assert revived["state"] == "idle"


def test_the_desk_survives_a_restart(store):
    from mael_domain.desk_store import InMemoryDeskStore

    desk = InMemoryDeskStore()

    async def scenario(harness):
        async with harness.client() as api:
            await api.post("/api/desk", {"id": "task:northwind/NORT-7"})

    first = Harness(store, desk=desk)
    first.add_task("NORT-7")
    run(scenario(first))

    second = Harness(store, desk=desk)

    async def read_back():
        async with second.client() as api:
            return await api.get_json("/api/desk")

    assert [e["id"] for e in run(read_back())["desk"]] == ["task:northwind/NORT-7"]


def test_a_project_the_scan_misses_keeps_its_desk_entries(store):
    """A project briefly absent must not cost the user the desk it holds."""
    harness = Harness(store, projects=("northwind", "askastro"))
    harness.add_task("NORT-7", project="northwind")
    harness.add_task("ASK-1", project="askastro")

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/desk", {"id": "task:askastro/ASK-1"})
            # The project disappears from the scan, as an unmounted volume
            # or a renamed directory would make it.
            harness.projects = ["northwind"]
            harness.version += 1
            await harness.orch.refresh_tasks()
            return await api.get_json("/api/desk")

    assert [e["id"] for e in run(scenario())["desk"]] == ["task:askastro/ASK-1"]


def test_resume_reaches_the_host_and_brings_the_agent_back_at_once(harness_factory):
    """The card goes live as the operation ends, not at the next poll."""
    harness = harness_factory(agent_poll=30.0)
    harness.daemon.rows["ag1"] = agent_row(state="exited(1)")

    async def scenario():
        async with harness.client() as api:
            before = await api.get_json("/api/agents/ag1")
            op = await operated(api, "/api/agents/ag1/resume")
            return before, op, await api.get_json("/api/agents/ag1")

    before, op, agent = run(scenario())
    assert before["state"] == "exited"
    assert (op["kind"], op["state"], op["agentId"]) == ("resume", "done", "ag1")
    assert [s["name"] for s in op["steps"]] == ["resume_agent"]
    (sent,) = [call for call in harness.daemon.calls if call.get("cmd") == "resume"]
    # The daemon knows no shared dir, so the client names the prompt file
    # and the core plugin.
    assert sent == {
        "cmd": "resume",
        "id": "ag1",
        "system_prompt_file": str(agent_prompt_file()),
        "plugin_dirs": [str(core_plugin_dir())],
    }
    assert agent["state"] == "idle"


def test_resume_of_an_agent_that_is_running_is_refused(harness):
    """Validation catches it before the host, so nothing is spawned twice."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/agents/ag1/resume")

    reply = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"


def test_a_host_that_says_the_agent_is_running_refuses_the_resume(harness):
    """The host is the authority: its record may name a child it has lost."""
    harness.daemon.rows["ag1"] = agent_row(state="exited(1)")
    harness.daemon.replies["resume"] = [{"error": "agent ag1 is running"}]

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/agents/ag1/resume")

    op = run(scenario())
    assert (op["state"], op["words"]) == ("refused", "agent ag1 is running")


def test_resume_of_an_agent_the_world_does_not_know_is_refused(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/agents/nope/resume")

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


# --- documents ---------------------------------------------------------------


def tag_event(text: str) -> dict:
    """An assistant message carrying ``text``, as the host streams one."""
    return {
        "type": "assistant",
        "message": {"role": "assistant", "content": [{"type": "text", "text": text}]},
    }


REVIEW_TAG = (
    "Here is the plan.\n\n"
    '<doc-file kind="other" filename="iter1.md" title="Iteration 1" review="true">'
)
DRAFT_TAG = 'Here is a note.\n\n<doc-file kind="other" filename="note.md" title="Note">'
#: A review group of three: one verdict covers every file.
GROUP_TAG = (
    "Here are the notes.\n\n"
    '<doc-file kind="other" filename="a.md, b.md, c.md" title="Notes" review="true">'
)
#: What the tags above name, written into the agent's worktree.
TAGGED_FILES = {
    "iter1.md": "- Do the thing.\n",
    "note.md": "Read this.\n",
    "a.md": "A.\n",
    "b.md": "B.\n",
    "c.md": "C.\n",
}


@pytest.fixture
def doc_harness(store, tmp_path):
    """A harness whose agent works in a real worktree holding the tagged files."""
    worktree = tmp_path / "northwind-alpha"
    worktree.mkdir()
    for name, body in TAGGED_FILES.items():
        (worktree / name).write_text(body)
    harness = Harness(store)
    harness.daemon.rows["ag1"] = agent_row(cwd=str(worktree))
    return harness


async def tagged_documents(
    stream: EventStream, api: Api, harness, tag: str = REVIEW_TAG
) -> list[dict]:
    """Push ``tag`` on ``ag1``'s stream, and return the document rows it minted.

    The route lists documents in the order they were minted, so the new rows
    are the tail.
    """
    before = len((await api.get_json("/api/documents"))["documents"])
    harness.daemon.push("ag1", tag_event(tag))
    body = await settled(
        stream,
        api,
        "document",
        "/api/documents",
        lambda b: len(b["documents"]) > before,
    )
    return body["documents"][before:]


async def tagged_document(
    stream: EventStream, api: Api, harness, tag: str = REVIEW_TAG
) -> dict:
    """Push ``tag`` on ``ag1``'s stream, and return the document row it minted."""
    return (await tagged_documents(stream, api, harness, tag))[0]


def test_a_tagged_message_mints_a_document_the_documents_route_serves(doc_harness):
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                return row, await api.get_json(f"/api/documents/{row['id']}")

    row, doc = run(scenario())
    assert row["kind"] == "other"
    assert row["status"] == "awaiting-review"
    # The list ships slim rows; the detail holds the prose.
    assert "markdown" not in row
    assert doc["markdown"].strip() == "- Do the thing."


def test_approve_moves_the_document_to_approved_and_tells_the_agent(doc_harness):
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                reply = await api.post(
                    f"/api/documents/{row['id']}/approve", {"version": row["version"]}
                )
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert reply.status == 200
    assert doc["status"] == "approved"
    [said] = [c for c in harness.daemon.calls if c["cmd"] == "say"]
    assert said == {
        "cmd": "say",
        "id": "ag1",
        "text": (
            '<external-event source="orchestrator-ui" type="document.approved" '
            'title="Iteration 1">\n'
            "The user approved Iteration 1. Continue with the work.\n"
            "</external-event>"
        ),
    }


PLAN_TAG = (
    "Here is the plan.\n\n"
    '<doc-file kind="other" filename=".drafts/plan.md" title="Plan" review="true">'
)


@pytest.mark.parametrize(
    ("harness_name", "tag", "leaves_plan_mode"),
    [
        ("codex", PLAN_TAG, True),
        # Any other document a planning agent shows is not its plan.
        ("codex", REVIEW_TAG, False),
        # Claude leaves plan mode through ExitPlanMode, never a document.
        ("claude", PLAN_TAG, False),
    ],
)
def test_approving_a_codex_plan_takes_the_agent_out_of_plan_mode(
    doc_harness, tmp_path, harness_name, tag, leaves_plan_mode
):
    """Codex has no ExitPlanMode: its reviewed plan document ends planning."""
    harness = doc_harness
    (tmp_path / "northwind-alpha" / ".drafts").mkdir()
    (tmp_path / "northwind-alpha" / ".drafts" / "plan.md").write_text("- Build.\n")
    harness.daemon.rows["ag1"] = {
        **harness.daemon.rows["ag1"],
        "harness": harness_name,
        "mode": "plan",
    }

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness, tag)
                await api.post(
                    f"/api/documents/{row['id']}/approve", {"version": row["version"]}
                )

    run(scenario())
    told = [c for c in harness.daemon.calls if c["cmd"] in ("set-mode", "say")]
    [said] = [parse_external_event(c["text"]) for c in told if c["cmd"] == "say"]
    if leaves_plan_mode:
        assert told[0] == {"cmd": "set-mode", "id": "ag1", "mode": "auto"}
        assert said.body.endswith("Plan mode is off. Build the plan.")
    else:
        assert [c["cmd"] for c in told] == ["say"]
        assert said.body.endswith("Continue with the work.")


def test_an_approval_the_host_refuses_still_stands(doc_harness):
    harness = doc_harness
    harness.daemon.replies["say"] = [{"error": "agent ag1 has exited"}]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                reply = await api.post(
                    f"/api/documents/{row['id']}/approve", {"version": row["version"]}
                )
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert reply.status == 200
    assert doc["status"] == "approved"
    # The refusal happened: the say was sent and refused, not skipped.
    assert [c["id"] for c in harness.daemon.calls if c["cmd"] == "say"] == ["ag1"]


def test_approve_clears_the_attention_the_document_raised(doc_harness):
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                raised = await api.get_json("/api/attention?open=1")
                await api.post(
                    f"/api/documents/{row['id']}/approve", {"version": row["version"]}
                )
                return raised, await api.get_json("/api/attention?open=1")

    raised, cleared = run(scenario())
    assert [a["kind"] for a in raised["attention"]] == ["document_review"]
    assert cleared["attention"] == []


def test_request_changes_moves_the_document_and_relays_the_summary_to_the_agent(
    doc_harness,
):
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                reply = await api.post(
                    f"/api/documents/{row['id']}/request-changes",
                    {"version": row["version"], "summary": "Split the second task"},
                )
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert reply.status == 200
    assert doc["status"] == "changes-requested"
    said = [c for c in harness.daemon.calls if c["cmd"] == "say"]
    assert len(said) == 1
    assert said[0]["id"] == "ag1"
    assert "Split the second task" in said[0]["text"]
    assert "Iteration 1" in said[0]["text"]


def test_a_review_of_a_stale_version_is_refused_and_changes_nothing(doc_harness):
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                reply = await api.post(
                    f"/api/documents/{row['id']}/approve", {"version": 7}
                )
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (409, "stale_version")
    assert doc["status"] == "awaiting-review"


def test_a_draft_document_is_not_a_review_and_is_refused(doc_harness):
    """A draft blocks nothing, so there is no verdict to give on it."""
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness, DRAFT_TAG)
                assert row["status"] == "draft"
                return await api.post(
                    f"/api/documents/{row['id']}/approve", {"version": row["version"]}
                )

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert host_calls(harness) == []


def test_request_changes_with_no_summary_is_refused(doc_harness):
    """There are no comments yet, so an empty summary says nothing at all."""
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                return await api.post(
                    f"/api/documents/{row['id']}/request-changes",
                    {"version": row["version"], "summary": "   "},
                )

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert host_calls(harness) == []


def test_a_review_of_a_document_that_does_not_exist_is_unknown_id(harness):

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/documents/nope/approve", {"version": 1})

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (404, "unknown_id")


def test_a_request_changes_the_host_refuses_leaves_the_document_awaiting_review(
    doc_harness,
):
    """The relay failed, so the agent never heard: the verdict must not stand."""
    harness = doc_harness
    harness.daemon.replies["say"] = [{"error": "agent ag1 has exited"}]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await tagged_document(stream, api, harness)
                reply = await api.post(
                    f"/api/documents/{row['id']}/request-changes",
                    {"version": row["version"], "summary": "Split it"},
                )
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert reply.status == 409
    assert doc["status"] == "awaiting-review"


def test_approving_one_member_settles_the_whole_group(doc_harness):
    """One verdict covers every file the tag named, whichever the user clicked."""
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                rows = await tagged_documents(stream, api, harness, GROUP_TAG)
                clicked = rows[1]
                reply = await api.post(
                    f"/api/documents/{clicked['id']}/approve",
                    {"version": clicked["version"]},
                )
                return (
                    reply,
                    await api.get_json("/api/documents"),
                    await api.get_json("/api/attention?open=1"),
                )

    reply, docs, attention = run(scenario())
    assert reply.status == 200
    assert [d["status"] for d in docs["documents"]] == ["approved"] * 3
    assert attention["attention"] == []
    # One click, one message, naming the group.
    [said] = [c for c in harness.daemon.calls if c["cmd"] == "say"]
    assert parse_external_event(said["text"]) == ExternalEvent(
        "orchestrator-ui",
        "document.approved",
        {"title": "Notes"},
        "The user approved Notes. Continue with the work.",
    )


def test_request_changes_settles_the_group_and_relays_once(doc_harness):
    harness = doc_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                rows = await tagged_documents(stream, api, harness, GROUP_TAG)
                reply = await api.post(
                    f"/api/documents/{rows[2]['id']}/request-changes",
                    {"version": rows[2]["version"], "summary": "Merge b into a"},
                )
                return reply, await api.get_json("/api/documents")

    reply, docs = run(scenario())
    assert reply.status == 200
    assert [d["status"] for d in docs["documents"]] == ["changes-requested"] * 3
    [said] = [c for c in harness.daemon.calls if c["cmd"] == "say"]
    assert said["text"] == (
        '<external-event source="orchestrator-ui" '
        'type="document.changes_requested" title="Notes">\n'
        "The user requested changes to Notes:\n\nMerge b into a\n"
        "</external-event>"
    )


def test_a_superseded_member_is_left_alone(doc_harness):
    """A file the agent dropped from the group is not part of the verdict."""
    harness = doc_harness
    fewer = GROUP_TAG.replace("a.md, b.md, c.md", "a.md, c.md")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                rows = await tagged_documents(stream, api, harness, GROUP_TAG)
                harness.daemon.push("ag1", tag_event(fewer))
                await settled(
                    stream,
                    api,
                    "document",
                    "/api/documents",
                    lambda b: any(d["status"] == "superseded" for d in b["documents"]),
                )
                head = await api.get_json(f"/api/documents/{rows[0]['id']}")
                await api.post(
                    f"/api/documents/{head['id']}/approve", {"version": head["version"]}
                )
                return await api.get_json("/api/documents")

    docs = run(scenario())
    status = {d["source"]["filename"]: d["status"] for d in docs["documents"]}
    assert status == {"a.md": "approved", "b.md": "superseded", "c.md": "approved"}


def test_dismissing_one_member_ends_the_review_of_the_whole_group(doc_harness):
    """Each current member goes stale, a superseded one is left alone, and no item stays."""
    harness = doc_harness
    fewer = GROUP_TAG.replace("a.md, b.md, c.md", "a.md, c.md")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await tagged_documents(stream, api, harness, GROUP_TAG)
                harness.daemon.push("ag1", tag_event(fewer))
                body = await settled(
                    stream,
                    api,
                    "document",
                    "/api/documents",
                    lambda b: any(d["status"] == "superseded" for d in b["documents"]),
                )
                [clicked] = [
                    d for d in body["documents"] if d["source"]["filename"] == "c.md"
                ]
                reply = await api.post(
                    f"/api/documents/{clicked['id']}/dismiss-review", {}
                )
                return (
                    reply,
                    await api.get_json("/api/documents"),
                    await open_reviews(api),
                )

    reply, docs, reviews = run(scenario())
    assert reply.status == 200
    status = {d["source"]["filename"]: d["status"] for d in docs["documents"]}
    assert status == {"a.md": "stale", "b.md": "superseded", "c.md": "stale"}
    assert reviews == []
    assert said(harness) == []


# --- reads -------------------------------------------------------------------


def test_the_task_list_ships_slim_rows_and_the_detail_holds_the_prose(harness):
    harness.add_task("NORT-7", command="plan-task", content="Do the thing.")

    async def scenario():
        async with harness.client() as api:
            rows = await api.get("/api/tasks")
            detail = await api.get_json("/api/tasks/northwind/NORT-7")
            missing = await api.get("/api/tasks/northwind/NORT-9")
            return rows, detail, missing

    rows, detail, missing = run(scenario())
    assert rows.status == 200
    assert rows.body["version"] == "1"
    [row] = rows.body["tasks"]
    assert row["id"] == "northwind/NORT-7"
    assert row["actionable"] is True
    assert "content" not in row
    assert "log" not in row
    assert detail["content"] == "Do the thing."
    assert detail["log"] == []
    assert missing.status == 404
    assert missing.body["error"]["code"] == "unknown_id"


def test_the_task_search_matches_title_or_content_in_every_project_ignoring_case(
    harness_factory,
):
    harness = harness_factory(projects=(PROJECT, "acme"))
    harness.add_task("NORT-7", title="Foreman pane")
    harness.add_task("NORT-8", content="The FOREMAN reads it.")
    harness.add_task("ACME-1", project="acme", title="The foreman's prompt")
    harness.add_task("NORT-9", title="Unrelated")

    async def scenario():
        async with harness.client() as api:
            found = await api.get_json("/api/tasks/search?q=foreman")
            blank = await api.get("/api/tasks/search?q=%20")
            return found, blank

    found, blank = run(scenario())
    assert sorted(t["id"] for t in found["tasks"]) == [
        "acme/ACME-1",
        "northwind/NORT-7",
        "northwind/NORT-8",
    ]
    assert all("content" not in t for t in found["tasks"])
    assert blank.status == 400
    assert blank.body["error"]["code"] == "invalid"


def test_the_waiting_route_serves_the_report_of_the_world(harness):
    harness.add_task("NORT-7", status="built")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/waiting")

    report = run(scenario())
    assert report["attention"] == report["unanswered"] == []
    assert [t["taskId"] for t in report["awaitingMerge"]] == ["northwind/NORT-7"]


def test_the_task_list_answers_304_until_a_task_changes(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            first = await api.get("/api/tasks")
            etag = first.headers["ETag"]
            same = await api.get("/api/tasks", **{"If-None-Match": etag})
            await harness.add_task_async("NORT-8")
            await harness.orch.refresh_tasks()
            moved = await api.get("/api/tasks", **{"If-None-Match": etag})
            return same, moved, etag

    same, moved, etag = run(scenario())
    assert same.status == 304
    assert moved.status == 200
    assert moved.headers["ETag"] != etag
    assert [t["id"] for t in moved.body["tasks"]] == [
        "northwind/NORT-7",
        "northwind/NORT-8",
    ]


def test_projects_worktrees_and_the_desk_each_have_a_get(harness):
    async def scenario():
        async with harness.client() as api:
            return (
                await api.get_json("/api/projects"),
                await api.get_json("/api/worktrees"),
                await api.get_json("/api/desk"),
            )

    projects, worktrees, desk = run(scenario())
    assert projects["projects"][0]["id"] == PROJECT
    assert worktrees["worktrees"][0]["path"] == WORKTREE_PATH
    assert desk == {"desk": []}


def test_an_agent_detail_carries_the_request_it_waits_on(harness):
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    session = session_of("NORT-7")
    backlog, _ = split_at_control_response(read_fixture("question-unanswered.jsonl"))
    harness.daemon.rows["ag1"] = agent_row(session=session, state="awaiting-question")
    harness.daemon.backlog["ag1"] = backlog
    harness.daemon.pending["ag1"] = pending_from(backlog)

    async def scenario():
        async with harness.client() as api:
            agents = await api.get_json("/api/agents")
            detail = await api.get_json("/api/agents/ag1")
            missing = await api.get("/api/agents/nobody")
            attention = await api.get_json("/api/attention?open=1")
            return agents, detail, missing, attention

    agents, detail, missing, attention = run(scenario())
    [agent] = agents["agents"]
    assert agent["taskId"] == "northwind/NORT-7"
    assert "pendingRequest" not in agent
    assert detail["state"] == "awaiting-question"
    [request] = detail["pendingRequests"]
    assert request["type"] == "question"
    assert detail["pendingRequestIds"] == [request["requestId"]]
    assert missing.status == 404
    assert [a["kind"] for a in attention["attention"]] == ["question"]


def test_an_agent_waiting_on_nothing_has_no_pending_request(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/agents/ag1")

    assert run(scenario())["pendingRequests"] == []


def test_the_document_routes_answer_and_an_unknown_route_is_404(harness):
    async def scenario():
        async with harness.client() as api:
            return (
                await api.get_json("/api/documents"),
                await api.get("/api/documents/nope"),
                await api.get("/api/nothing-here"),
            )

    documents, missing, unknown = run(scenario())
    assert documents == {"documents": []}
    assert missing.status == 404
    assert unknown.status == 404
    assert unknown.body["error"]["code"] == "unknown_id"


# --- change notices ----------------------------------------------------------


def test_the_notice_stream_opens_with_a_short_retry_and_a_reset_carrying_the_epoch(
    harness,
):
    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                first = await stream.response.content.readline()
                return first, await stream.next()

    first, reset = run(scenario())
    assert first == b"retry: 500\n"
    assert reset["event"] == "reset"
    assert reset["data"] == {"epoch": harness.orch.epoch, "idPrefix": ""}
    assert len(harness.orch.epoch) == 8


def test_a_task_change_arrives_as_a_notice_and_the_get_shows_it(harness):
    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.add_task_async("NORT-8")
                ids = await stream.change("task")
                return ids, await api.get_json("/api/tasks/northwind/NORT-8")

    ids, task = run(scenario())
    assert ids == ["northwind/NORT-8"]
    assert task["title"] == "NORT-8"


def test_changes_inside_the_coalesce_window_land_as_one_notice_per_kind(harness):
    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await harness.add_task_async("NORT-1")
                await harness.add_task_async("NORT-2")
                harness.daemon.rows["ag1"] = agent_row()
                # One poll of each source: two task upserts and one agent.
                await harness.orch.refresh_tasks()
                await harness.orch.refresh_agents()
                first = await stream.next("change")
                second = await stream.next("change")
                return first["data"], second["data"]

    first, second = run(scenario())
    by_kind = {n["kind"]: n["ids"] for n in (first, second)}
    assert by_kind["task"] == ["northwind/NORT-1", "northwind/NORT-2"]
    assert by_kind["agent"] == ["ag1"]


def test_a_removed_task_is_named_in_the_notice_and_gone_from_the_get(harness):
    harness.add_task("NORT-7")
    harness.add_task("NORT-8")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await model.delete(harness.store, PROJECT, "NORT-7")
                harness.version += 1
                ids = await stream.change("task", "northwind/NORT-7")
                return ids, await api.get("/api/tasks/northwind/NORT-7")

    ids, gone = run(scenario())
    assert ids == ["northwind/NORT-7"]
    assert gone.status == 404


# --- transcript streams ------------------------------------------------------


def test_a_fresh_transcript_socket_opens_with_the_snapshot_the_get_serves(harness):
    waiting_on(harness, "question-unanswered.jsonl")

    async def scenario():
        async with harness.client() as api:
            snapshot = await transcript_of(api)
            async with api.transcript_stream("ag1") as ws:
                opening = await ws_next(ws)
            return snapshot, opening

    snapshot, opening = run(scenario())
    assert opening["type"] == "transcript.snapshot"
    assert opening["items"] == snapshot["items"]
    assert opening["seq"] == snapshot["seq"] > 0
    assert opening["truncatedBefore"] is False
    assert [i["type"] for i in opening["items"]][-1] == "question"


def test_a_live_event_arrives_as_a_stamped_frame_on_every_socket(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with (
                api.transcript_stream("ag1") as one,
                api.transcript_stream("ag1") as two,
            ):
                first = await ws_next(one)
                await ws_next(two)
                for event in read_fixture("normal-turn.jsonl"):
                    harness.daemon.push("ag1", event)
                a = await ws_next(one, is_event("transcript.append"))
                b = await ws_next(two, is_event("transcript.append"))
            return first["seq"], a, b

    seq, a, b = run(scenario())
    assert a == b
    assert a["seq"] == seq + 1
    assert a["event"]["agentId"] == "ag1"
    assert a["event"]["item"]["type"] == "system"


async def messages_until_the_turn_ends(ws) -> list[dict]:
    """Every live message on ``ws``, up to and including the turn's result."""
    messages = []
    while True:
        message = await ws_next(ws)
        messages.append(message)
        if message.get("event", {}).get("item", {}).get("type") == "turn_result":
            return messages


async def frames_until_the_turn_ends(ws) -> list[dict]:
    """Every live event on ``ws``, up to and including the turn's result."""
    return [m["event"] for m in await messages_until_the_turn_ends(ws) if "seq" in m]


async def push_paced(harness, agent_id: str, events: list[dict]) -> None:
    """Push ``events`` a little apart, as a host streams them.

    In a burst the server runs every event before the socket sends, so a
    reader gets only the last partial.
    """
    for event in events:
        harness.daemon.push(agent_id, event)
        await asyncio.sleep(0.002)


def is_partial(message: dict) -> bool:
    return message.get("type") == "transcript.partial"


def test_a_partial_message_is_appended_once_and_closed_under_the_same_id(harness):
    """The recorded turn sends about 140 chunks for its first message."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                await ws_next(ws)
                for event in read_fixture("partial-turn.jsonl"):
                    harness.daemon.push("ag1", event)
                return await frames_until_the_turn_ends(ws)

    events = run(scenario())
    appended = [
        e["item"]
        for e in events
        if e["type"] == "transcript.append" and e["item"].get("partial")
    ]
    assert len(appended) == 2
    first = appended[0]
    assert first["markdown"]
    [closing] = [e for e in events if e.get("itemId") == first["id"]]
    assert closing["patch"]["partial"] is False
    assert len(closing["patch"]["markdown"]) > len(first["markdown"]) + 500
    # The whole message added no second item for the same text.
    said = [
        e["item"]
        for e in events
        if e["type"] == "transcript.append"
        and e["item"]["type"] == "message"
        and e["item"]["role"] == "assistant"
    ]
    assert said == appended


def test_a_partial_message_grows_in_frames_that_take_no_seq(harness):
    """The item grows between its append and its close."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                await ws_next(ws)
                await push_paced(harness, "ag1", read_fixture("partial-turn.jsonl"))
                return await messages_until_the_turn_ends(ws)

    messages = run(scenario())
    opened = next(
        m for m in messages if m.get("event", {}).get("item", {}).get("partial")
    )
    item_id = opened["event"]["item"]["id"]
    closed = next(m for m in messages if m.get("event", {}).get("itemId") == item_id)
    between = messages[messages.index(opened) + 1 : messages.index(closed)]
    assert len(between) > 20
    assert {(m["type"], m["itemId"], "seq" in m) for m in between} == {
        ("transcript.partial", item_id, False)
    }
    # The growth took no ring slot: the close is the next frame after the append.
    assert closed["seq"] == opened["seq"] + 1
    assert closed["event"]["patch"]["markdown"].startswith(
        between[-1]["markdown"].rstrip()
    )


def test_a_socket_that_comes_back_mid_message_sees_the_text_so_far(harness):
    """A snapshot holds the latest partial text; a replay holds no partial."""
    harness.daemon.rows["ag1"] = agent_row()
    turn = read_fixture("partial-turn.jsonl")
    first_whole = next(n for n, e in enumerate(turn) if e["type"] == "assistant")

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                await ws_next(ws)
                await push_paced(harness, "ag1", turn[:first_whole])
                opened = await ws_next(
                    ws, lambda m: m.get("event", {}).get("item", {}).get("partial")
                )
                last = opened["event"]["item"]["markdown"]
                # The growth has stopped once no partial comes for a while.
                while True:
                    try:
                        last = (await ws_next(ws, is_partial, timeout=0.3))["markdown"]
                    except TimeoutError:
                        break
                async with api.transcript_stream("ag1") as fresh:
                    snapshot = await ws_next(fresh)
                async with api.transcript_stream("ag1", opened["seq"]) as resumed:
                    replay = await ws_next(resumed)
            return opened, last, snapshot, replay

    opened, last, snapshot, replay = run(scenario())
    assert last != opened["event"]["item"]["markdown"]
    item = snapshot["items"][-1]
    assert item["id"] == opened["event"]["item"]["id"]
    assert item["partial"] is True
    assert item["markdown"] == last
    assert replay == {"type": "transcript.replay", "seq": opened["seq"], "frames": []}


def test_a_turn_that_ends_mid_message_closes_the_partial_message(harness):
    """An interrupt the child answers with no whole message, or a lost one."""
    harness.daemon.rows["ag1"] = agent_row()
    recorded = read_fixture("partial-interrupt.jsonl")
    cut = [e for e in recorded if e["type"] != "assistant"]

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                await ws_next(ws)
                for event in cut:
                    harness.daemon.push("ag1", event)
                return await frames_until_the_turn_ends(ws)

    events = run(scenario())
    [partial] = [
        e["item"]
        for e in events
        if e["type"] == "transcript.append" and e["item"].get("partial")
    ]
    [closing] = [e for e in events if e.get("itemId") == partial["id"]]
    assert closing["patch"] == {"partial": False}
    assert events.index(closing) == len(events) - 2


def test_a_lost_attach_stream_closes_the_partial_message(harness):
    """The host restarts mid-message. No exit marker comes, and the next attach
    replays no chunk, so nothing later could close the item."""
    harness.daemon.rows["ag1"] = agent_row()
    turn = read_fixture("partial-turn.jsonl")
    first_whole = next(n for n, e in enumerate(turn) if e["type"] == "assistant")

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                await ws_next(ws)
                for event in turn[:first_whole]:
                    harness.daemon.push("ag1", event)
                appended = await ws_next(
                    ws, lambda m: m.get("event", {}).get("item", {}).get("partial")
                )
                harness.daemon.end_stream("ag1")
                closing = await ws_next(ws, is_event("transcript.update"))
            return appended["event"]["item"], closing["event"]

    partial, closing = run(scenario())
    assert closing["itemId"] == partial["id"]
    assert closing["patch"] == {"partial": False}


def test_approve_patches_the_item_on_the_socket(harness):
    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                opening = await ws_next(ws)
                request_id = await pending_id(api)
                await api.post("/api/agents/ag1/approve", {"requestId": request_id})
                frame = await ws_next(
                    ws,
                    lambda m: (
                        is_event("transcript.update")(m)
                        and "decision" in m["event"]["patch"]
                    ),
                )
            return opening, frame

    opening, frame = run(scenario())
    request = next(i for i in opening["items"] if i["type"] == "permission_request")
    assert frame["event"]["itemId"] == request["id"]
    assert frame["event"]["patch"] == {"decision": "allow"}


def test_a_resume_inside_the_ring_replays_the_frames_it_missed(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                seq = (await ws_next(ws))["seq"]
            for event in read_fixture("normal-turn.jsonl"):
                harness.daemon.push("ag1", event)
            await wait_until(lambda: harness.orch.transcript_log("ag1").seq > seq)
            await asyncio.sleep(0.05)
            async with api.transcript_stream("ag1", from_seq=seq) as resumed:
                replay = await ws_next(resumed)
            current = await transcript_of(api)
            return seq, replay, current

    seq, replay, current = run(scenario())
    assert replay["type"] == "transcript.replay"
    assert replay["seq"] == current["seq"]
    assert [f["seq"] for f in replay["frames"]] == list(
        range(seq + 1, current["seq"] + 1)
    )
    assert replay["frames"][0]["event"]["type"] == "transcript.append"


def test_a_transcript_resume_older_than_the_ring_gets_a_snapshot(store):
    harness = Harness(store, transcript_ring=2)
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                seq = (await ws_next(ws))["seq"]
            for event in read_fixture("normal-turn.jsonl"):
                harness.daemon.push("ag1", event)
            await wait_until(lambda: harness.orch.transcript_log("ag1").seq > seq + 2)
            async with api.transcript_stream("ag1", from_seq=seq) as resumed:
                return await ws_next(resumed)

    opening = run(scenario())
    assert opening["type"] == "transcript.snapshot"
    assert len(opening["items"]) > 2


def test_a_socket_that_falls_behind_is_closed_lagging_and_resumes_from_its_seq(store):
    harness = Harness(store, ws_queue_limit=2)
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                seq = (await ws_next(ws))["seq"]
                # The reader never reads while the whole turn lands.
                for event in read_fixture("normal-turn.jsonl"):
                    harness.daemon.push("ag1", event)
                await wait_until(
                    lambda: harness.orch.transcript_log("ag1").seq > seq + 3
                )
                await asyncio.sleep(0.05)
                received = []
                while True:
                    message = await asyncio.wait_for(ws.receive(), 2.0)
                    if message.type == aiohttp.WSMsgType.CLOSE:
                        break
                    received.append(json.loads(message.data))
                close_code = ws.close_code
            last_read = received[-1]["seq"] if received else seq
            async with api.transcript_stream("ag1", from_seq=last_read) as resumed:
                replay = await ws_next(resumed)
            return close_code, received, replay, seq

    close_code, received, replay, opening_seq = run(scenario())
    assert close_code == 4409
    # It got at most a queue's worth — none, when the overflow came before it
    # read — then the close. The resume brings every frame after the one it
    # last read, with no gap and no repeat.
    assert len(received) <= 2
    last_read = received[-1]["seq"] if received else opening_seq
    assert replay["type"] == "transcript.replay"
    assert [f["seq"] for f in replay["frames"]] == list(
        range(last_read + 1, replay["seq"] + 1)
    )
    assert len(replay["frames"]) > 0


def test_an_unknown_agent_closes_the_socket_4404_and_the_get_is_404(harness):
    async def scenario():
        async with harness.client() as api:
            missing = await api.get("/api/agents/nobody/transcript")
            async with api.transcript_stream("nobody") as ws:
                message = await asyncio.wait_for(ws.receive(), 2.0)
                return missing, message.type, ws.close_code

    missing, kind, code = run(scenario())
    assert missing.status == 404
    assert kind == aiohttp.WSMsgType.CLOSE
    assert code == 4404


# --- the attach cursor -------------------------------------------------------


def test_a_re_attach_after_a_dropped_stream_asks_for_what_it_missed(harness):
    """The host replays only what came after the cursor, so nothing shows twice."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = read_fixture("normal-turn.jsonl")

    async def scenario():
        async with harness.client() as api:
            before = (await transcript_of(api))["items"]
            harness.daemon.end_stream("ag1")
            await wait_until(
                lambda: (
                    len([c for c in harness.daemon.calls if c["cmd"] == "attach"]) == 2
                )
            )
            await wait_until(lambda: harness.daemon.attached == ["ag1"])
            return before, (await transcript_of(api))["items"]

    before, after = run(scenario())
    attaches = [c for c in harness.daemon.calls if c["cmd"] == "attach"]
    assert attaches[0] == {"cmd": "attach", "id": "ag1"}
    seq = len(harness.daemon.backlog["ag1"])
    assert attaches[1] == {
        "cmd": "attach",
        "id": "ag1",
        "from": seq,
        "epoch": "epoch-ag1",
    }
    assert after == before


def test_events_dropped_mid_stream_show_as_a_gap_item(harness):
    from mael_agent.agent_wire import TRUNCATED

    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = read_fixture("normal-turn.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                await ws_next(ws, lambda m: m["type"] == "transcript.snapshot")
                harness.daemon.push("ag1", {"type": TRUNCATED, "dropped": 7})
                frame = await ws_next(ws, is_event("transcript.append"))
            return frame["event"]["item"], await transcript_of(api)

    item, transcript = run(scenario())
    assert item["type"] == "gap"
    assert item["droppedEvents"] == 7
    assert transcript["items"][-1]["id"] == item["id"]
    assert transcript["truncatedBefore"] is False


def test_a_wait_whose_answer_fell_in_a_gap_is_closed_by_the_next_reconcile(harness):
    """The world says waiting; the host's row says not. The gap ate the answer."""
    from mael_agent.agent_wire import TRUNCATED

    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                assert (await api.get_json("/api/agents/ag1"))["pendingRequestIds"]
                harness.daemon.push("ag1", {"type": TRUNCATED, "dropped": 3})
                # The host answered the wait inside the gap: its row moved on.
                harness.daemon.rows["ag1"]["state"] = "processing"
                harness.daemon.pending.pop("ag1", None)
                agent = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["pendingRequestIds"] == [],
                )
                transcript = await transcript_of(api)
                return agent, transcript["items"]

    agent, items = run(scenario())
    assert agent["state"] == "processing"
    request = next(i for i in items if i["type"] == "permission_request")
    assert request["stale"] is True
    assert items[-1]["type"] == "gap"


# --- subagents: in the world, attached only while watched ------------------


def child_row(**over) -> dict:
    """The row the host lists for a subagent of ``ag1``."""
    row = agent_row(
        "ag1.1",
        parent="ag1",
        description="List and summarise docs/dev",
        state="processing",
    )
    row.update(over)
    return row


def child_events() -> list[dict]:
    """The lines ``subagent-turn.jsonl`` carries under its one Agent call."""
    call = "toolu_01GYXSgBQ1wcW9LA8SSvM5uJ"
    return [
        e
        for e in read_fixture("subagent-turn.jsonl")
        if e.get("parent_tool_use_id") == call
    ]


def attaches_to(harness: Harness, agent_id: str) -> list[dict]:
    return [
        c
        for c in harness.daemon.calls
        if c.get("cmd") == "attach" and c.get("id") == agent_id
    ]


def test_a_blocked_subagents_row_reaches_the_world(harness):
    """Its state is how the UI knows which subagent is waiting.

    A subagent's ask never reaches its own stream — the ``control_request``
    carries no ``parent_tool_use_id``, so it arrives on the parent's. The row
    is the only route, and the strip reads it to draw the wait beside the
    subagent that raised it.
    """
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = {
        **child_row(),
        "state": "awaiting-permission",
        "waiting_on": "https://example.com",
    }

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/agents/ag1.1")

    child = run(scenario())
    assert child["state"] == "awaiting-permission"
    assert child["waitingOn"] == "https://example.com"


def test_a_subagent_that_starts_waiting_after_it_is_known_still_reaches_the_world(
    harness,
):
    """The common case: the subagent runs first, then asks."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()

    async def scenario():
        async with harness.client() as api:
            await api.get_json("/api/agents/ag1.1")
            harness.daemon.rows["ag1.1"] = {
                **child_row(),
                "state": "awaiting-permission",
                "waiting_on": "https://example.com",
            }
            await harness.orch.refresh_agents()
            return await api.get_json("/api/agents/ag1.1")

    child = run(scenario())
    assert child["state"] == "awaiting-permission"
    assert child["waitingOn"] == "https://example.com"


def test_a_listed_subagent_is_in_the_world_but_not_attached_or_on_the_desk(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()

    async def scenario():
        async with harness.client() as api:
            agents = await api.get_json("/api/agents")
            child = await api.get_json("/api/agents/ag1.1")
            desk = await api.get_json("/api/desk")
            return agents["agents"], child, desk["desk"], list(harness.daemon.attached)

    agents, child, desk, attached = run(scenario())
    assert [a["id"] for a in agents] == ["ag1", "ag1.1"]
    assert child["parent"] == "ag1"
    assert child["description"] == "List and summarise docs/dev"
    assert child["state"] == "processing"
    assert child["pendingRequests"] == []
    assert child["taskId"] == ""
    assert child["worktreeId"] == "northwind-alpha"
    assert [e["id"] for e in desk] == ["agent:ag1"]
    assert attached == ["ag1"]


def test_opening_a_subagents_transcript_attaches_and_the_snapshot_holds_its_backlog(
    harness,
):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()
    harness.daemon.backlog["ag1.1"] = child_events()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1.1") as ws:
                opening = await ws_next(ws)
                attached = list(harness.daemon.attached)
                harness.daemon.push(
                    "ag1.1",
                    {
                        "type": "assistant",
                        "message": {"content": [{"type": "text", "text": "more"}]},
                        "parent_tool_use_id": "toolu_01GYXSgBQ1wcW9LA8SSvM5uJ",
                    },
                )
                live = await ws_next(ws, is_event("transcript.append"))
            return opening, attached, live["event"]["item"]

    opening, attached, live = run(scenario())
    assert opening["type"] == "transcript.snapshot"
    kinds = [i["type"] for i in opening["items"]]
    assert kinds[:3] == ["message", "message", "tool_call"]
    assert sorted(attached) == ["ag1", "ag1.1"]
    assert live["markdown"] == "more"


def test_the_transcript_get_on_a_subagent_attaches_too(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()
    harness.daemon.backlog["ag1.1"] = child_events()

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/agents/ag1.1/transcript")

    transcript = run(scenario())
    assert len(transcript["items"]) > 3


def test_closing_the_last_socket_on_a_subagent_detaches_after_the_grace(store):
    harness = Harness(store, child_detach=0.05)
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()
    harness.daemon.backlog["ag1.1"] = child_events()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1.1") as ws:
                await ws_next(ws)
            still = list(harness.daemon.attached)
            await wait_until(lambda: "ag1.1" not in harness.daemon.attached)
            # A second open sends the cursor the first watch left.
            async with api.transcript_stream("ag1.1") as ws:
                await ws_next(ws)
            return still, attaches_to(harness, "ag1.1")

    still, attaches = run(scenario())
    assert "ag1.1" in still
    assert len(attaches) == 2
    assert "from" not in attaches[0]
    assert attaches[1]["from"] == len(child_events())
    assert attaches[1]["epoch"] == "epoch-ag1.1"


def _parked_next_tasks() -> list:
    """Tasks still parked in ``TranscriptSubscriber.next``, whoever owns them."""
    return [
        task
        for task in asyncio.all_tasks()
        if "TranscriptSubscriber.next" in repr(task.get_coro()) and not task.done()
    ]


def test_a_socket_the_client_drops_leaves_no_task_parked_on_its_queue(harness):
    """A dropped socket must not orphan the task waiting for its next frame.

    ``asyncio.wait`` does not cancel what it waits on, so a handler cancelled
    mid-wait — which is what ``handler_cancellation`` does when the client goes
    away — used to leave ``TranscriptSubscriber.next`` parked on a queue that
    nothing would ever fill again. Python reports each one as "Task was
    destroyed but it is pending" when it is collected.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            for _ in range(3):
                ws = await api.transcript_stream("ag1").__aenter__()
                await ws_next(ws)
                # Drop it the way a closed tab does: no close handshake.
                ws._writer.transport.abort()
            await wait_until(lambda: not _parked_next_tasks())
            return _parked_next_tasks()

    assert run(scenario()) == []


def test_a_client_that_leaves_while_attaching_does_not_strand_the_watch(
    store, monkeypatch
):
    """A watch opened for a client that never subscribes is still released.

    ``ensure_attached`` runs before the socket subscribes, so a client that
    goes away inside it leaves a watch that ``_transcript_idle`` never hears
    about — it fires from the subscribe block's exit, which was never entered.
    The subagent's stream would then be followed for the life of the server.
    """
    monkeypatch.setattr(server, "BACKLOG_TIMEOUT_SECS", 0.5)
    harness = Harness(store, child_detach=0.05)
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()
    # The stream opens but withholds its marker, so ``ensure_attached`` waits
    # out the timeout and the client has a window to leave inside it.
    harness.daemon.hold_backlog.add("ag1.1")

    async def scenario():
        async with harness.client() as api:
            # Drop the connection itself, mid-attach: cancelling the client's
            # connect leaves the socket open, so the handler never hears it.
            opening = asyncio.create_task(api.transcript_stream("ag1.1").__aenter__())
            await asyncio.sleep(0.1)
            opening.cancel()
            await asyncio.gather(opening, return_exceptions=True)
            await api.session.close()
            await wait_until(
                lambda: "ag1.1" not in harness.daemon.attached, timeout=3.0
            )
            return list(harness.daemon.attached)

    assert "ag1.1" not in run(scenario())


def test_a_shutdown_closes_the_open_sockets_rather_than_dropping_them(harness):
    """A restart must send a close frame, not just drop the transport.

    Both stream handlers loop until cancelled, so a shutdown used to reach
    the timeout with the socket still open. The client then waited out the
    timeout to learn the server had gone.

    The assertion is on the frame, not on ``close_code``: aiohttp's client
    reports 1006 either way under ``handler_cancellation``.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with aiohttp.ClientSession(headers=HOST_AUTH) as session:
            async with harness.serving() as port:
                ws = await session.ws_connect(
                    f"http://127.0.0.1:{port}/api/agents/ag1/stream"
                )
                await ws_next(ws)
            # The server has now shut down under the socket. Read what the
            # client is told: a close frame, or a dropped transport.
            started = asyncio.get_running_loop().time()
            message = await ws.receive(timeout=2.0)
            return message.type, asyncio.get_running_loop().time() - started

    kind, waited = run(scenario())
    assert kind is aiohttp.WSMsgType.CLOSE, kind
    # Promptly, rather than after the shutdown timeout ran out.
    assert waited < 0.5, waited


def test_a_socket_that_reopens_within_the_grace_keeps_the_watch(store):
    harness = Harness(store, child_detach=0.5)
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1.1") as ws:
                await ws_next(ws)
            async with api.transcript_stream("ag1.1") as ws:
                await ws_next(ws)
            return attaches_to(harness, "ag1.1")

    assert len(run(scenario())) == 1


def test_driving_a_subagent_is_refused_before_the_host_is_asked(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()

    async def scenario():
        async with harness.client() as api:
            before = len(harness.daemon.calls)
            reply = await api.post("/api/agents/ag1.1/say", {"text": "hi"})
            return reply, harness.daemon.calls[before:]

    reply, calls = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert reply.body["error"]["message"] == "ag1.1 is a subagent of ag1; drive ag1"
    assert [c["cmd"] for c in calls if c["cmd"] != "list"] == []


def test_a_subagent_that_exits_non_zero_raises_no_attention(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.rows["ag1.1"]["state"] = "exited(1)"
                child = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1.1",
                    lambda a: a["state"] == "exited",
                )
                attention = await api.get_json("/api/attention?open=1")
                return child, attention["attention"]

    child, attention = run(scenario())
    assert child["exitCode"] == 1
    assert attention == []


def test_a_subagent_that_comes_back_live_is_revived_without_an_attach(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = child_row(state="exited(0)")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                first = await api.get_json("/api/agents/ag1.1")
                harness.daemon.rows["ag1.1"]["state"] = "processing"
                back = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1.1",
                    lambda a: a["state"] == "processing",
                )
                return first, back, list(harness.daemon.attached)

    first, back, attached = run(scenario())
    assert first["state"] == "exited"
    assert back["exitCode"] is None
    assert attached == ["ag1"]


def test_a_wait_the_hosts_row_no_longer_shows_is_closed(harness):
    """No gap marker, and the host's row still wins.

    The host runs the same fold, closer to the source. Its row says the agent
    waits on nothing, so the wait the world holds is over however the events
    that ended it went missing.
    """
    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                assert (await api.get_json("/api/agents/ag1"))["pendingRequestIds"]
                # The wait ended out of sight: the host's row moved on, and no
                # event said so.
                harness.daemon.rows["ag1"]["state"] = "processing"
                harness.daemon.pending.pop("ag1", None)
                agent = await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["pendingRequestIds"] == [],
                )
                return agent, (await transcript_of(api))["items"]

    agent, items = run(scenario())
    assert agent["state"] == "processing"
    request = next(i for i in items if i["type"] == "permission_request")
    assert request["stale"] is True


def test_a_wait_the_hosts_row_still_shows_is_left_alone(harness):
    """The row agrees with the world, so a reconciliation changes nothing.

    Clearing a live wait would take the prompt off the screen with no one to
    answer it.
    """
    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            before = await api.get_json("/api/agents/ag1")
            await harness.orch.refresh_agents()
            await harness.orch.refresh_agents()
            return before, await api.get_json("/api/agents/ag1")

    before, after = run(scenario())
    assert before["pendingRequestIds"]
    assert after["pendingRequestIds"] == before["pendingRequestIds"]
    assert after["state"] == "awaiting-permission"


def test_a_wait_that_arrives_while_the_listing_is_in_transit_is_kept(
    harness_factory,
):
    """The row was built before the host took the ask, so it cannot judge it.

    The stream delivers the ``control_request`` while the ``list`` reply is on
    its way. That reply still says ``processing``, but the wait is new, not
    over: closing it hides a question that nothing will raise again.
    """
    events, _ = split_at_control_response(read_fixture("question-unanswered.jsonl"))
    cut = max(i for i, e in enumerate(events) if e["type"] == "control_request")
    backlog, ask = events[:cut], events[cut]
    # The poller stays out of the way, so the explicit poll is the one in transit.
    harness = harness_factory(agent_poll=30.0)
    harness.daemon.rows["ag1"] = agent_row(state="processing")
    harness.daemon.backlog["ag1"] = backlog

    async def ask_in_transit():
        pending = pending_from([ask])
        harness.daemon.pending["ag1"] = pending
        harness.daemon.rows["ag1"].update(
            state=pending.wait_kind, waiting_on=pending.summary
        )
        harness.daemon.push("ag1", ask)
        await wait_until(
            lambda: harness.orch.world["agents"]["ag1"]["pendingRequestIds"]
        )

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/agents/ag1", lambda a: a["state"] == "processing")
            harness.daemon.before_list_reply = ask_in_transit
            await harness.orch.refresh_agents()
            agent = await api.get_json("/api/agents/ag1")
            attention = await api.get_json("/api/attention?open=1")
            items = (await transcript_of(api))["items"]
            question = next(i for i in items if i["type"] == "question")
            return {
                "pending": agent["pendingRequestIds"],
                "state": agent["state"],
                "stale": bool(question.get("stale")),
                "attention": [a["agentId"] for a in attention["attention"]],
            }

    assert run(scenario()) == {
        "pending": [ask["request_id"]],
        "state": "awaiting-question",
        "stale": False,
        "attention": ["ag1"],
    }


def test_a_wait_a_dropped_stream_lost_the_answer_to_is_closed(harness):
    """A dropped stream reports no gap, and the answer is behind the cursor.

    The stream dies under a live wait, so the watch and its context go with
    it. The agent moves on, and the re-attach replays nothing that says so.
    The world still comes clean.
    """
    waiting_on(harness, "permission-request.jsonl")

    async def scenario():
        async with harness.client() as api:
            assert (await api.get_json("/api/agents/ag1"))["pendingRequestIds"]
            # The stream dies, so the watch and its context go with it.
            harness.daemon.end_stream("ag1")
            # The agent answered itself while the server was not listening,
            # and the backlog no longer carries the request.
            harness.daemon.rows["ag1"]["state"] = "idle"
            harness.daemon.pending.pop("ag1", None)
            harness.daemon.backlog["ag1"] = []
            await harness.orch.refresh_agents()
            return await api.get_json("/api/agents/ag1")

    agent = run(scenario())
    assert agent["pendingRequestIds"] == []


def test_a_stale_plan_review_takes_its_document_to_stale(harness):
    """The review bar reads the document, so the document has to go stale too."""
    waiting_on(harness, "plan-review-with-plan.jsonl")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                items = (await transcript_of(api))["items"]
                review = next(i for i in items if i["type"] == "plan_review")
                harness.daemon.rows["ag1"]["state"] = "idle"
                harness.daemon.pending.pop("ag1", None)
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda a: a["pendingRequestIds"] == [],
                )
                document = await api.get_json(f"/api/documents/{review['documentId']}")
                return review, document

    review, document = run(scenario())
    assert review["documentId"]
    assert document["status"] == "stale"


# --- creating a task ---------------------------------------------------------


def test_infer_names_a_task_from_its_prose_and_writes_nothing(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks/infer",
                {"project": PROJECT, "draft": "The order export drops the last row."},
            )
            return reply, await api.get_json("/api/tasks")

    reply, tasks = run(scenario())
    assert reply.status == 200
    assert reply.body == {
        "title": "Export the orders",
        "branch": "feat/order-export",
        "command": "",
        "mode": "auto",
    }
    # Inference only reads: nothing reached the notebook.
    assert tasks["tasks"] == []


def test_infer_carries_the_mode_the_inferred_command_implies(harness):
    harness.tasks.infer = lambda draft: TaskNames(
        title="Plan the export", branch="feat/order-export", command="plan-next-step"
    )

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks/infer", {"project": PROJECT, "draft": "Work out the export"}
            )

    reply = run(scenario())
    assert reply.body["command"] == "plan-next-step"
    assert reply.body["mode"] == "normal"


def test_infer_in_a_project_the_world_does_not_hold_is_unknown_id(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks/infer", {"project": "nowhere", "draft": "x"}
            )

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


# -- the Linear kind --


def _linear_issues(_project):
    return [
        {"identifier": "ME-1", "title": "Do the thing", "state": {"name": "Todo"}},
        {"identifier": "ME-2", "title": "Do the other", "state": {"name": "Planned"}},
    ]


def _linear_plan(_project, issue_id):
    return {
        "title": f"Plan {issue_id}",
        "command": "plan-task",
        "mode": "normal",
        "model": "opus",
        "parent": f"linear.{issue_id}",
        "post_action": "linear.planned",
        "content": f"# {issue_id}: Do the thing\n\nSome details.",
    }


@pytest.fixture
def linear(monkeypatch):
    """Answer the Linear calls from memory: the suite must not reach the API."""
    monkeypatch.setattr(linear_source, "cycle_issues", _linear_issues)
    monkeypatch.setattr(linear_source, "plan_fields", _linear_plan)


def test_linear_issues_lists_the_current_cycle_for_a_project(harness, linear):
    async def scenario():
        async with harness.client() as api:
            return await api.get_json(f"/api/linear/issues?project={PROJECT}")

    body = run(scenario())
    # Value and label both: the picker shows the title and submits the id.
    assert body["issues"] == [
        {"id": "ME-1", "title": "Do the thing", "status": "Todo"},
        {"id": "ME-2", "title": "Do the other", "status": "Planned"},
    ]


def test_linear_issues_refuses_a_project_with_no_linear_team(harness, linear):
    harness.worktrees.projects[0]["hasLinear"] = False

    async def scenario():
        async with harness.client() as api:
            return await api.get(f"/api/linear/issues?project={PROJECT}")

    reply = run(scenario())
    assert reply.status == 400


def test_linear_plan_writes_the_planning_task_and_files_it(harness, linear):
    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api, "/api/linear/tasks", {"project": PROJECT, "issueId": "ME-1"}
            )
            return op, await api.get_json("/api/desk")

    op, desk = run(scenario())
    assert (op["kind"], op["state"], op["project"]) == ("plan", "done", PROJECT)
    assert [s["name"] for s in op["steps"]] == [
        "read_issue",
        "name_task",
        "write_task",
    ]
    task_id = op["taskId"]
    # Not launched, so no agent started.
    assert op["agentId"] is None
    stored = run(model.load(harness.store, PROJECT, task_id.split("/", 1)[1]))
    # The same task `mael linear plan` writes.
    assert stored.title == "Plan ME-1"
    assert stored.command == "plan-task"
    assert stored.mode == "normal"
    assert stored.parent == "linear.ME-1"
    assert stored.post_action == "linear.planned"
    # The branch is the server's own inference over the brief, numbered by the
    # issue as `linear plan` numbers it -- not a second model call.
    assert stored.branch == "feat/1-order-export"
    assert stored.content == "# ME-1: Do the thing\n\nSome details."
    assert [entry["id"] for entry in desk["desk"]] == [f"task:{task_id}"]


@pytest.mark.parametrize(
    ("level", "expected"),
    [
        # Regular, as `mael linear plan --command '' --mode plan` writes.
        ({"command": "", "mode": "plan"}, ("", "plan")),
        # A key left out keeps the default it would have had.
        ({"mode": "plan"}, ("plan-task", "plan")),
    ],
)
def test_linear_plan_takes_the_planning_level_from_the_body(
    harness, linear, level, expected
):
    async def scenario():
        async with harness.client() as api:
            return await operated(
                api,
                "/api/linear/tasks",
                {"project": PROJECT, "issueId": "ME-1", **level},
            )

    op = run(scenario())
    assert op["state"] == "done", op
    stored = run(model.load(harness.store, PROJECT, op["taskId"].split("/", 1)[1]))
    assert (
        stored.title,
        stored.command,
        stored.mode,
        stored.parent,
        stored.post_action,
    ) == ("Plan ME-1", *expected, "linear.ME-1", "linear.planned")


@pytest.mark.parametrize(
    "level", [{"mode": "bogus"}, {"mode": None}, {"command": None}]
)
def test_linear_plan_refuses_a_bad_planning_level(harness, linear, level):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/linear/tasks", {"project": PROJECT, "issueId": "ME-1", **level}
            )
            return reply, await api.get_json("/api/desk")

    reply, desk = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert desk["desk"] == []


def test_linear_plan_with_launch_starts_the_planning_session(harness, linear):
    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                op = await operated(
                    api,
                    "/api/linear/tasks",
                    {"project": PROJECT, "issueId": "ME-1", "launch": True},
                )
                # Read until all three kinds arrive: the launch yields while
                # it opens the worktree, so the create's task notice and the
                # launch's need not coalesce into one.
                kinds = set()
                for _ in range(12):
                    kinds.add((await stream.next("change"))["data"]["kind"])
                    if kinds >= {"task", "agent", "desk"}:
                        break
                return op, kinds

    op, kinds = run(scenario())
    assert op["state"] == "done", op
    assert [s["name"] for s in op["steps"]] == [
        "read_issue",
        "name_task",
        "write_task",
        "open_worktree",
        "write_env",
        "start_agent",
    ]
    assert op["agentId"] == "new1"
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    # The planning session runs the plan-task skill on the brief.
    assert start["prompt"].startswith("/plan-task Plan ME-1")
    assert {"task", "agent", "desk"} <= kinds


def test_a_retried_linear_plan_does_not_write_its_task_twice(harness, linear):
    harness.daemon.replies["start"] = [{"error": "could not start claude"}]

    async def scenario():
        async with harness.client() as api:
            first = await operated(
                api,
                "/api/linear/tasks",
                {"project": PROJECT, "issueId": "ME-1", "launch": True},
            )
            reply = await api.post(f"/api/operations/{first['id']}/retry")
            assert reply.status == 202, reply.body
            return first, await ended(api, first["id"])

    first, again = run(scenario())
    assert first["state"] == "refused"
    assert again["state"] == "done", again
    assert again["taskId"] == first["taskId"]
    assert len(run(model.list_tasks(harness.store, project=PROJECT))) == 1


def test_linear_plan_refuses_a_project_with_no_linear_team(harness, linear):
    harness.worktrees.projects[0]["hasLinear"] = False

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/linear/tasks", {"project": PROJECT, "issueId": "ME-1"}
            )

    reply = run(scenario())
    assert reply.status == 400
    # Nothing was written: the refusal came before the notebook was touched.
    assert run(model.list_tasks(harness.store, project=PROJECT)) == []


def test_linear_plan_relays_why_linear_refused(harness, monkeypatch):
    def boom(_project, _issue_id):
        raise IntegrationError("LINEAR_API_KEY not set")

    monkeypatch.setattr(linear_source, "plan_fields", boom)

    async def scenario():
        async with harness.client() as api:
            return await operated(
                api, "/api/linear/tasks", {"project": PROJECT, "issueId": "ME-1"}
            )

    op = run(scenario())
    # A missing key is the user's to fix, so they are told rather than shown a fault.
    assert op["state"] == "refused"
    assert "LINEAR_API_KEY" in op["words"]
    assert run(model.list_tasks(harness.store, project=PROJECT)) == []


def test_create_writes_the_task_with_the_fields_it_was_given_and_files_it(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Export the orders",
                    "content": "The order export drops the last row.",
                    "branch": "feat/order-export",
                    "command": "",
                    "mode": "auto",
                    "priority": "high",
                },
            )
            return (
                reply,
                await api.get_json("/api/desk"),
                await api.get_json("/api/tasks"),
            )

    reply, desk, tasks = run(scenario())
    assert reply.status == 200
    task_id = reply.body["taskId"]
    # Not launched, so no agent came back.
    assert "agentId" not in reply.body
    stored = run(model.load(harness.store, PROJECT, task_id.split("/", 1)[1]))
    assert stored.title == "Export the orders"
    assert stored.content == "The order export drops the last row."
    # The branch the user saw is the branch written.
    assert stored.branch == "feat/order-export"
    assert stored.mode == "auto"
    assert stored.priority == "high"
    assert stored.status == "todo"
    # The reply follows the world change, so the new task is already there.
    assert [t["id"] for t in tasks["tasks"]] == [task_id]
    # Saved work joins the desk too, so what the user just ordered is on the canvas.
    assert [entry["id"] for entry in desk["desk"]] == [f"task:{task_id}"]


def test_create_with_launch_starts_an_agent_and_moves_the_task_in_progress(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Export the orders",
                    "content": "Do it.",
                    "branch": "feat/order-export",
                    "mode": "auto",
                    "launch": True,
                },
            )
            assert reply.status == 202, reply.body
            op = await ended(api, reply.body["operationId"])
            return reply, op, await api.get_json("/api/desk")

    reply, op, desk = run(scenario())
    task_id = reply.body["taskId"]
    assert (op["kind"], op["state"], op["taskId"], op["agentId"]) == (
        "create",
        "done",
        task_id,
        "new1",
    )
    # Every field was typed, so nothing is named.
    assert [s["name"] for s in op["steps"]] == [
        "open_worktree",
        "write_env",
        "start_agent",
    ]
    stored = run(model.load(harness.store, PROJECT, task_id.split("/", 1)[1]))
    assert stored.status == "in-progress"
    assert [entry["id"] for entry in desk["desk"]] == [f"task:{task_id}"]
    assert host_calls(harness) == ["start"]


def test_a_create_whose_launch_is_refused_keeps_the_task_it_wrote(harness):
    """The task is written and filed before the reply; only the start failed."""
    harness.daemon.replies["start"] = [{"error": "agent ag1 has exited"}]

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Export the orders",
                    "branch": "feat/order-export",
                    "launch": True,
                },
            )
            op = await ended(api, reply.body["operationId"])
            return reply, op, await api.get_json("/api/tasks")

    reply, op, tasks = run(scenario())
    assert reply.status == 202
    assert (op["state"], op["words"]) == ("refused", "agent ag1 has exited")
    task_id = reply.body["taskId"]
    assert [t["id"] for t in tasks["tasks"]] == [task_id]
    assert (
        run(model.load(harness.store, PROJECT, task_id.split("/", 1)[1])).status
        == "todo"
    )


def test_create_with_no_title_and_no_prose_is_refused_before_the_notebook(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks", {"project": PROJECT, "title": "  ", "content": ""}
            )
            return reply, await api.get_json("/api/tasks")

    reply, tasks = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert tasks["tasks"] == []


def test_create_with_empty_names_answers_at_once_then_names_them(harness_factory):
    # Inference runs on the executor, so the gate holds it and not the loop.
    harness = harness_factory(executor=ThreadPoolExecutor(2))
    gate = threading.Event()
    real_infer = harness.tasks.infer

    def infer(draft):
        assert gate.wait(timeout=5), "the gate was never opened"
        return real_infer(draft)

    harness.tasks.infer = infer
    content = (
        "The order export drops the last row of every page that we send to the bank\n"
        "It has done so since the March release."
    )

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {"project": PROJECT, "title": "", "branch": "", "content": content},
            )
            assert reply.status == 202, reply.body
            task_id = reply.body["taskId"]
            # Written and on the desk before the naming has finished.
            written = await load_task(harness, task_id)
            desk = await api.get_json("/api/desk")
            gate.set()
            op = await ended(api, reply.body["operationId"])
            return task_id, written, desk, op

    task_id, written, desk, op = run(scenario())
    # The prose's first line, cut to 60 characters, stands in.
    assert (
        written.title == "The order export drops the last row of every page that we se"
    )
    assert written.branch == f"task/{task_id.split('/', 1)[1]}"
    assert [e["id"] for e in desk["desk"]] == [f"task:{task_id}"]
    assert (op["kind"], op["state"], op["taskId"]) == ("create", "done", task_id)
    assert [s["name"] for s in op["steps"]] == ["name_task"]
    named = run(load_task(harness, task_id))
    assert (named.title, named.branch) == ("Export the orders", "feat/order-export")


def test_the_first_task_under_a_linear_issue_is_named_under_its_number(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Fix the export",
                    "parent": "linear.NORT-9",
                },
            )
            return reply, await ended(api, reply.body["operationId"])

    reply, op = run(scenario())
    assert [s["name"] for s in op["steps"]] == ["name_task"]
    named = run(load_task(harness, reply.body["taskId"]))
    assert named.branch == "feat/9-order-export"


def test_a_create_that_names_and_launches_opens_the_branch_it_named(harness):
    opened: list[str] = []

    def open_worktree(project: str, branch: str) -> WorktreeSetup:
        opened.append(branch)
        return WorktreeSetup(path=Path(WORKTREE_PATH), name="alpha", action="created")

    harness.opener.open_worktree = open_worktree

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "",
                    "branch": "",
                    "content": "Do it.",
                    "launch": True,
                },
            )
            return await ended(api, reply.body["operationId"])

    op = run(scenario())
    assert op["state"] == "done", op
    assert [s["name"] for s in op["steps"]] == [
        "name_task",
        "open_worktree",
        "write_env",
        "start_agent",
    ]
    # The branch name_task wrote, not the task/<id> that stood in for it.
    assert opened == ["feat/order-export"]


def test_naming_keeps_a_field_the_user_edited_while_it_ran(harness_factory):
    # Inference runs on the executor, so the gate holds it and not the loop.
    harness = harness_factory(executor=ThreadPoolExecutor(2))
    gate = threading.Event()
    real_infer = harness.tasks.infer

    def infer(draft):
        assert gate.wait(timeout=5), "the gate was never opened"
        return real_infer(draft)

    harness.tasks.infer = infer

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {"project": PROJECT, "title": "", "branch": "", "content": "Do it."},
            )
            task_id = reply.body["taskId"]
            await api.patch(f"/api/tasks/{task_id}", {"title": "Mine after all"})
            gate.set()
            await ended(api, reply.body["operationId"])
            return task_id

    named = run(load_task(harness, run(scenario())))
    assert (named.title, named.branch) == ("Mine after all", "feat/order-export")


def test_naming_writes_only_the_fields_the_user_left_empty(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Mine",
                    "branch": "",
                    "content": "Do it.",
                },
            )
            await ended(api, reply.body["operationId"])
            return reply.body["taskId"]

    named = run(load_task(harness, run(scenario())))
    assert (named.title, named.branch) == ("Mine", "feat/order-export")


def test_create_writes_the_fields_only_a_new_task_takes(harness):
    """What ``mael task add`` sends: a parent, actions, and a parked template."""
    harness.add_task("NORT-1", branch="feat/orders")
    harness.add_task("NORT-1.1", parent="NORT-1", branch="feat/orders")

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Nightly sweep",
                    "parent": "NORT-1",
                    "followEnds": ["*"],
                    "preAction": "linear.in-progress",
                    "postAction": "linear.done",
                    "status": "template",
                    "schedule": "0 3 * * *",
                    "trigger": "gh-action/nightly.yml",
                },
            )

    reply = run(scenario())
    # A child takes its sibling's branch, so there is nothing to name.
    assert reply.status == 200, reply.body
    assert "operationId" not in reply.body
    assert reply.body["taskId"] == "northwind/NORT-1.2"
    stored = run(load_task(harness, reply.body["taskId"]))
    assert (stored.parent, stored.branch, stored.follows) == (
        "NORT-1",
        "feat/orders",
        ["NORT-1.1"],
    )
    assert (stored.pre_action, stored.post_action) == (
        "linear.in-progress",
        "linear.done",
    )
    assert (stored.status, stored.schedule, stored.trigger) == (
        "template",
        "0 3 * * *",
        "gh-action/nightly.yml",
    )


def test_create_from_a_task_duplicates_its_recipe_under_the_overrides(harness):
    harness.add_task(
        "NORT-7",
        title="Sweep",
        command="plan-task",
        mode="auto",
        content="The body.",
        branch="feat/sweep",
    )

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "from": "northwind/NORT-7",
                    "command": "other",
                    "branch": "feat/copy",
                },
            )

    reply = run(scenario())
    assert reply.status == 200, reply.body
    copy = run(load_task(harness, reply.body["taskId"]))
    assert (copy.title, copy.command, copy.mode, copy.content) == (
        "Sweep",
        "other",
        "auto",
        "The body.",
    )
    assert copy.branch == "feat/copy"


DRAFT_ONE = model.draft_markdown(title="First step", mode="auto")
DRAFT_TWO = model.draft_markdown(title="Second step")


def test_promote_chains_the_drafts_after_the_planner_and_files_each(harness):
    harness.add_task("NORT-1", branch="feat/orders")
    harness.add_task("NORT-2", branch="feat/orders", follows=["NORT-1"])

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks/promote",
                {
                    "project": PROJECT,
                    "drafts": [
                        {"name": "1.md", "text": DRAFT_ONE},
                        {"name": "2.md", "text": DRAFT_TWO},
                    ],
                    "parent": "NORT-1",
                    "overrides": {"priority": "high"},
                    "after": "northwind/NORT-1",
                },
            )
            return reply, await api.get_json("/api/desk")

    reply, desk = run(scenario())
    assert reply.status == 200, reply.body
    one, two = reply.body["taskIds"]
    assert (one, two) == ("northwind/NORT-1.1", "northwind/NORT-1.2")
    first, second, follower = (
        run(load_task(harness, t)) for t in (one, two, "northwind/NORT-2")
    )
    assert (first.title, first.mode, first.priority) == ("First step", "auto", "high")
    # NORT-1 -> 1.1 -> 1.2 -> NORT-2: the set spliced in after the planner.
    assert (first.follows, second.follows, follower.follows) == (
        ["NORT-1"],
        ["NORT-1.1"],
        ["NORT-1.2"],
    )
    assert [e["id"] for e in desk["desk"]] == [f"task:{one}", f"task:{two}"]


def test_promote_of_a_draft_that_will_not_parse_names_it_and_creates_nothing(
    harness,
):
    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks/promote",
                {
                    "project": PROJECT,
                    "drafts": [
                        {"name": "1.md", "text": DRAFT_ONE},
                        {"name": "2.md", "text": '---\ntitle: "unclosed\n---\n'},
                    ],
                },
            )

    reply = run(scenario())
    assert reply.status == 400
    assert "2.md" in reply.body["error"]["message"]
    assert run(model.list_tasks(harness.store, project=PROJECT)) == []


PLAN = """Preamble the parser ignores.

---CREATE TASK head---
title: Head
branch: feat/plan
---
Do the first part.

---CREATE TASK tail---
title: Tail
follow: head
---
Do the rest.
"""


def test_load_many_creates_each_block_and_files_it(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks/load-many", {"project": PROJECT, "text": PLAN}
            )
            return reply, await api.get_json("/api/desk")

    reply, desk = run(scenario())
    assert reply.status == 200, reply.body
    assert [t["title"] for t in reply.body["tasks"]] == ["Head", "Tail"]
    head_id, tail_id = (t["taskId"] for t in reply.body["tasks"])
    tail = run(load_task(harness, tail_id))
    assert tail.follows == [head_id.split("/", 1)[1]]
    assert tail.content == "Do the rest."
    assert reply.body["warnings"] == []
    assert not any("operationId" in t for t in reply.body["tasks"])
    assert [e["id"] for e in desk["desk"]] == [f"task:{head_id}", f"task:{tail_id}"]


def test_load_many_with_launch_starts_each_task_that_waits_on_nothing(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks/load-many",
                {"project": PROJECT, "text": PLAN, "launch": True},
            )
            assert reply.status == 202, reply.body
            head, tail = reply.body["tasks"]
            # The tail waits on the head, so only the head starts.
            assert "operationId" not in tail
            return head["taskId"], await ended(api, head["operationId"])

    head_id, op = run(scenario())
    assert (op["kind"], op["state"], op["taskId"]) == ("launch", "done", head_id)
    assert host_calls(harness) == ["start"]


def test_load_many_of_a_plan_that_will_not_parse_is_refused(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/tasks/load-many", {"project": PROJECT, "text": "No blocks."}
            )

    reply = run(scenario())
    assert reply.status == 400
    assert "No task blocks" in reply.body["error"]["message"]


def load_task(harness, task_id: str):
    """The notebook's task, by wire id, as a coroutine."""
    return model.load(harness.store, *task_id.split("/", 1))


# --- starting a free agent ---------------------------------------------------


def test_a_free_agent_starts_in_the_branch_worktree_with_no_session_and_no_env(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/agents",
                {
                    "project": PROJECT,
                    "branch": "feat/orders",
                    "prompt": "Read the logs and tell me what broke.",
                    "mode": "normal",
                    "model": "claude-opus-5",
                },
            )
            assert reply.status == 202, reply.body
            return (
                await ended(api, reply.body["operationId"]),
                await api.get_json("/api/desk"),
                await api.get_json("/api/tasks"),
            )

    op, desk, tasks = run(scenario())
    assert (op["kind"], op["state"], op["agentId"], op["worktreeId"]) == (
        "start",
        "done",
        "new1",
        "northwind-alpha",
    )
    assert [s["name"] for s in op["steps"]] == [
        "open_worktree",
        "write_env",
        "start_agent",
    ]
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    assert start["cwd"] == WORKTREE_PATH
    assert start["prompt"] == "Read the logs and tell me what broke."
    assert start["model"] == "claude-opus-5"
    assert start["system_prompt_file"].endswith("agent-prompt.md")
    assert start["plugin_dirs"] == [str(core_plugin_dir())]
    # No task session pinned, no task env exported: a free agent.
    assert "session" not in start
    assert "env" not in start
    # Nothing was written to the notebook.
    assert tasks["tasks"] == []
    # The adoption files it on the desk under itself, not under a task.
    assert [entry["id"] for entry in desk["desk"]] == ["agent:new1"]


def _investigate(harness, **over):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/agents",
                {
                    "project": PROJECT,
                    "branch": "main",
                    "prompt": "Why is the export slow?",
                    "mode": "auto",
                    "investigate": True,
                    **over,
                },
            )
            if reply.status == 202:
                await ended(api, reply.body["operationId"])
            return reply

    return run(scenario())


def test_an_investigation_sends_the_investigation_prompt_file(
    harness, monkeypatch, tmp_path
):
    from mael_domain import shared_dir

    monkeypatch.setattr(shared_dir, "get_maelstrom_dir", lambda: tmp_path)
    reply = _investigate(harness)
    assert reply.status == 202
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    assert start["system_prompt_file"] == str(
        tmp_path / "agent-prompts" / "investigation.md"
    )


def test_an_investigation_without_its_rules_is_refused_before_the_worktree(
    harness, monkeypatch, tmp_path
):
    """Without the rules it would be an ordinary free agent in the user's checkout."""
    from mael_domain import shared_dir

    markers_only = tmp_path / "shared"
    markers_only.mkdir()
    (markers_only / "agent-prompt.md").write_text("markers")
    monkeypatch.setattr(shared_dir, "get_shared_dir", lambda: markers_only)
    opened: list[str] = []
    harness.opener.open_worktree = lambda project, branch: opened.append(branch)

    reply = _investigate(harness)
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert opened == []
    assert not [c for c in harness.daemon.calls if c["cmd"] == "start"]


# --- the foreman --------------------------------------------------------------


@pytest.fixture
def foreman_home(monkeypatch, tmp_path) -> Path:
    """A maelstrom dir of the test's own: the foreman's directory and prompt go here."""
    monkeypatch.setattr(shared_dir, "get_maelstrom_dir", lambda: tmp_path)
    return tmp_path


async def _start_foreman(api: Api) -> Reply:
    """``POST /api/foreman``, and the operation's end when it starts one."""
    reply = await api.post("/api/foreman")
    if reply.status == 202:
        await ended(api, reply.body["operationId"])
    return reply


def test_the_foreman_starts_in_its_directory_in_auto_mode_with_its_rules(
    harness, foreman_home
):
    async def scenario():
        async with harness.client() as api:
            reply = await _start_foreman(api)
            return (
                reply,
                await api.get_json("/api/agents/new1"),
                await api.get_json("/api/desk"),
            )

    reply, agent, desk = run(scenario())
    assert reply.status == 202
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    assert start["cwd"] == str(foreman_home / "foreman")
    assert start["mode"] == "auto"
    rules = (shared_dir.get_shared_dir() / "foreman-prompt.md").read_text()
    assert (
        Path(start["system_prompt_file"]).read_text().rstrip().endswith(rules.rstrip())
    )
    assert start["prompt"]
    # The world names it the foreman, and the canvas draws no node for it.
    assert agent["foreman"] is True
    assert desk["desk"] == []


def test_a_live_foreman_starts_nothing_and_stays_off_the_desk(harness, foreman_home):
    """A second click, or a second browser, gets the foreman already running.

    A subagent it spawns shares its directory, but is not the foreman.
    """
    cwd = str(foreman_home / "foreman")
    harness.daemon.rows["fm1"] = agent_row("fm1", cwd=cwd)
    harness.daemon.rows["fm1.1"] = agent_row("fm1.1", cwd=cwd, parent="fm1")

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/agents/fm1", lambda a: a["foreman"])
            return (
                await _start_foreman(api),
                await api.get_json("/api/desk"),
                await api.get_json("/api/agents/fm1.1"),
            )

    reply, desk, subagent = run(scenario())
    assert (reply.status, reply.body) == (200, {"agentId": "fm1"})
    assert subagent["foreman"] is False
    assert not [c for c in harness.daemon.calls if c["cmd"] == "start"]
    assert desk["desk"] == []


def test_a_stopped_foreman_resumes_after_a_restart(
    harness_factory, foreman_home, tmp_path
):
    """Its conversation goes on: the newest ended record resumes, and none starts."""
    db = open_state_db(tmp_path / "state.db")
    run(db.migrate())
    records = SqliteAgentStore(db)
    harness = harness_factory(agent_records=records)

    def ended(agent_id: str, ended_at: str) -> dict:
        return {
            **new_agent_record(
                agent_id,
                harness="claude",
                task_session_id="",
                task_id="",
                cwd=str(foreman_home / "foreman"),
                model="",
                mode="auto",
                started_at="2026-08-30T00:00:00Z",
            ),
            "status": "ended",
            "ended_at": ended_at,
        }

    async def scenario():
        await records.save(ended("fm-old", "2026-08-30T12:00:00Z"))
        await records.save(ended("fm1", "2026-08-31T00:00:00Z"))
        async with harness.client() as api:
            return await _start_foreman(api)

    reply = run(scenario())
    assert reply.status == 202
    assert [c["id"] for c in harness.daemon.calls if c["cmd"] == "resume"] == ["fm1"]
    assert not [c for c in harness.daemon.calls if c["cmd"] == "start"]


def test_a_foreman_without_its_rules_is_refused_before_the_daemon(
    harness, monkeypatch, tmp_path
):
    """Without the rules it would be an ordinary agent in auto mode."""
    markers_only = tmp_path / "shared"
    markers_only.mkdir()
    (markers_only / "agent-prompt.md").write_text("markers")
    monkeypatch.setattr(shared_dir, "get_shared_dir", lambda: markers_only)

    async def scenario():
        async with harness.client() as api:
            return await _start_foreman(api)

    reply = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert not [c for c in harness.daemon.calls if c["cmd"] == "start"]


def test_a_free_agent_opens_a_worktree_for_a_branch_that_has_none(harness):
    opened: list[tuple[str, str]] = []

    def open_worktree(project: str, branch: str):
        opened.append((project, branch))
        return WorktreeSetup(path=Path(WORKTREE_PATH), name="alpha", action="created")

    harness.opener.open_worktree = open_worktree

    async def scenario():
        async with harness.client() as api:
            return await operated(
                api,
                "/api/agents",
                {
                    "project": PROJECT,
                    "branch": "feat/brand-new",
                    "prompt": "Start here.",
                    "mode": "normal",
                },
            )

    assert run(scenario())["state"] == "done"
    # The same path a task launch takes.
    assert opened == [(PROJECT, "feat/brand-new")]


def test_a_free_agent_the_host_refuses_ends_refused(harness):
    harness.daemon.replies["start"] = [{"error": "agent ag1 has exited"}]

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api,
                "/api/agents",
                {
                    "project": PROJECT,
                    "branch": "feat/orders",
                    "prompt": "Start here.",
                    "mode": "normal",
                },
            )
            return op, await api.get_json("/api/desk")

    op, desk = run(scenario())
    assert (op["state"], op["words"]) == ("refused", "agent ag1 has exited")
    # Nothing was adopted, so nothing joined the desk.
    assert desk["desk"] == []


def test_a_free_agent_with_no_branch_names_one_from_its_prompt(harness):
    opened: list[str] = []

    def open_worktree(project: str, branch: str):
        opened.append(branch)
        return WorktreeSetup(path=Path(WORKTREE_PATH), name="alpha", action="created")

    harness.opener.open_worktree = open_worktree

    async def scenario():
        async with harness.client() as api:
            return await operated(
                api,
                "/api/agents",
                {"project": PROJECT, "branch": "", "prompt": "Export the orders."},
            )

    op = run(scenario())
    assert op["state"] == "done", op
    assert [s["name"] for s in op["steps"]] == [
        "name_branch",
        "open_worktree",
        "write_env",
        "start_agent",
    ]
    assert opened == ["feat/order-export"]


def test_a_retried_free_agent_opens_the_branch_its_first_run_named(harness):
    harness.daemon.replies["start"] = [{"error": "could not start claude"}]
    opened: list[str] = []
    named: list[str] = []
    real_infer = harness.tasks.infer

    def infer(draft):
        named.append(draft)
        return real_infer(draft)

    def open_worktree(project: str, branch: str):
        opened.append(branch)
        return WorktreeSetup(path=Path(WORKTREE_PATH), name="alpha", action="created")

    harness.tasks.infer = infer
    harness.opener.open_worktree = open_worktree

    async def scenario():
        async with harness.client() as api:
            first = await operated(
                api,
                "/api/agents",
                {"project": PROJECT, "branch": "", "prompt": "Export the orders."},
            )
            reply = await api.post(f"/api/operations/{first['id']}/retry")
            assert reply.status == 202, reply.body
            return first, await ended(api, first["id"])

    first, again = run(scenario())
    assert first["state"] == "refused"
    assert again["state"] == "done", again
    # Named once; the retry reads the branch the first run kept.
    assert len(named) == 1
    assert opened == ["feat/order-export", "feat/order-export"]


def test_a_free_agent_with_no_prompt_is_refused_before_the_host(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/agents",
                {"project": PROJECT, "branch": "feat/orders", "prompt": "  "},
            )

    reply = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert host_calls(harness) == []


# --- attachments -------------------------------------------------------------

PNG_BYTES = b"\x89PNG\r\n\x1a\n\x00\x00fakepngdata"


@pytest.fixture
def images(tmp_path, monkeypatch):
    """Point the attachments directory at a temp dir, so uploads write nowhere real."""
    root = tmp_path / "attachments"
    monkeypatch.setattr("mael_domain.state_db.paths.attachments_root", lambda: root)
    # `task` binds the root at import, for the token expansion.
    monkeypatch.setattr("mael_domain.task.attachments_root", lambda: root)
    return root


def _upload(
    name: str = "shot.png",
    data: bytes = PNG_BYTES,
    content_type: str = "image/png",
    bucket: str = "t1",
) -> aiohttp.FormData:
    """The multipart body the browser sends for one pasted or picked file."""
    form = aiohttp.FormData()
    form.add_field("project", PROJECT)
    form.add_field("bucket", bucket)
    form.add_field("file", data, filename=name, content_type=content_type)
    return form


def test_an_upload_writes_the_file_and_returns_both_refs(harness, images):
    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/attachments", data=_upload()) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 200, reply.body
    assert reply.body == {
        # The token is what a task stores: portable across a re-clone.
        "markdown": "![shot.png]({{MAEL_TASK_DIR}}/images/t1/shot.png)",
        # The URL is what the browser shows: the token is not fetchable.
        "url": f"/api/attachments/{PROJECT}/t1/shot.png",
        "kind": "image",
    }
    assert (images / PROJECT / "images" / "t1" / "shot.png").read_bytes() == PNG_BYTES


def test_an_upload_reply_names_no_filesystem_path(harness, images):
    """The browser is never told where the file landed.

    A client that knew a path could send one back on a say, and the host would
    read whatever it named. The reply carries a URL the server resolves itself.
    """

    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/attachments", data=_upload()) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 200, reply.body
    assert str(images) not in json.dumps(reply.body)


def test_an_uploaded_image_is_served_back(harness, images):
    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/attachments", data=_upload()) as raw:
                url = (await raw.json())["url"]
            async with api.session.get(url) as got:
                return got.status, await got.read(), got.headers.get("Content-Type")

    status, body, content_type = run(scenario())

    assert status == 200
    assert body == PNG_BYTES
    assert content_type == "image/png"


def test_a_sent_message_shows_its_attachment_by_a_fetchable_url(harness, images):
    """The agent reads the token; the transcript shows the route that serves it."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.transcript_stream("ag1") as ws:
                await ws_next(ws, lambda m: m["type"] == "transcript.snapshot")
                harness.daemon.push(
                    "ag1",
                    {
                        "type": "user",
                        "message": {
                            "role": "user",
                            "content": "![shot.png]({{MAEL_TASK_DIR}}/images/t1/shot.png)",
                        },
                    },
                )
                frame = await ws_next(ws, is_event("transcript.append"))
                return frame["event"]["item"]

    item = run(scenario())
    assert item["markdown"] == f"![shot.png](/api/attachments/{PROJECT}/t1/shot.png)"


def test_a_task_detail_names_its_attachments_by_a_fetchable_url(harness, images):
    """``displayContent`` is what the node card shows; ``content`` is what an edit saves."""
    # `_upload` saves `shot.png` into bucket `t1`.
    content = "See this:\n\n![shot.png]({{MAEL_TASK_DIR}}/images/t1/shot.png)"
    harness.add_task("NORT-7", content=content)

    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/attachments", data=_upload()) as raw:
                assert raw.status == 200
            task = await api.get_json(f"/api/tasks/{PROJECT}/NORT-7")
            url = f"/api/attachments/{PROJECT}/t1/shot.png"
            async with api.session.get(url) as got:
                return task, got.status, await got.read()

    task, status, body = run(scenario())

    assert task["content"] == content
    assert task["displayContent"] == (
        f"See this:\n\n![shot.png](/api/attachments/{PROJECT}/t1/shot.png)"
    )
    assert status == 200
    assert body == PNG_BYTES


def test_a_non_image_upload_is_linked_with_its_size(harness, images):
    async def scenario():
        async with harness.client() as api:
            form = _upload(
                name="spec.json", data=b'{"a": 1}', content_type="application/json"
            )
            async with api.session.post("/api/attachments", data=form) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 200, reply.body
    assert reply.body == {
        "markdown": "[File: spec.json, 8 B]({{MAEL_TASK_DIR}}/images/t1/spec.json)",
        "url": f"/api/attachments/{PROJECT}/t1/spec.json",
        "kind": "file",
    }
    assert (images / PROJECT / "images" / "t1" / "spec.json").read_bytes() == (
        b'{"a": 1}'
    )


def test_an_uploaded_html_file_is_served_as_a_download(harness, images):
    """The route answers on the UI's origin: inline HTML would run script there."""

    async def scenario():
        async with harness.client() as api:
            form = _upload(
                name="page.html",
                data=b"<script>alert(1)</script>",
                content_type="text/html",
            )
            async with api.session.post("/api/attachments", data=form) as raw:
                url = (await raw.json())["url"]
            async with api.session.get(url) as got:
                return got.status, got.headers

    status, headers = run(scenario())

    assert status == 200
    assert headers["Content-Disposition"] == 'attachment; filename="page.html"'
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["Content-Type"] == "application/octet-stream"


def test_an_uploaded_svg_is_served_inline_in_a_sandbox(harness, images):
    """An SVG can carry script: inline is safe only behind the sandbox CSP."""

    async def scenario():
        async with harness.client() as api:
            form = _upload(
                name="flow.svg",
                data=b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
                content_type="image/svg+xml",
            )
            async with api.session.post("/api/attachments", data=form) as raw:
                url = (await raw.json())["url"]
            async with api.session.get(url) as got:
                return got.headers

    headers = run(scenario())

    assert headers["Content-Type"] == "image/svg+xml"
    assert "Content-Disposition" not in headers
    assert headers["Content-Security-Policy"].startswith("sandbox; default-src 'none'")


def test_an_uploaded_json_file_is_served_inline_as_plain_text(harness, images):
    async def scenario():
        async with harness.client() as api:
            form = _upload(
                name="spec.json", data=b'{"a": 1}', content_type="application/json"
            )
            async with api.session.post("/api/attachments", data=form) as raw:
                url = (await raw.json())["url"]
            async with api.session.get(url) as got:
                return got.headers

    headers = run(scenario())

    assert headers["Content-Type"] == "text/plain; charset=utf-8"
    assert "Content-Disposition" not in headers


def test_an_upload_the_store_refuses_is_a_named_refusal(harness, images):
    """A refusal from the store is a 400 that says why, not a 500."""

    async def scenario():
        async with harness.client() as api:
            form = _upload(bucket="..")
            async with api.session.post("/api/attachments", data=form) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert not images.exists()


def test_serving_an_attachment_that_escapes_the_bucket_is_refused(harness, images):
    async def scenario():
        async with harness.client() as api:
            return await api.get(f"/api/attachments/{PROJECT}/t1/..%2F..%2Fsecret.png")

    reply = run(scenario())

    assert reply.status in (400, 404)


def test_serving_an_attachment_that_is_not_there_is_a_404(harness, images):
    async def scenario():
        async with harness.client() as api:
            return await api.get(f"/api/attachments/{PROJECT}/t1/nope.png")

    reply = run(scenario())

    # A real refusal from the handler, not aiohttp's own "no such route".
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


def test_an_upload_with_no_file_is_refused(harness, images):
    async def scenario():
        async with harness.client() as api:
            form = aiohttp.FormData()
            form.add_field("project", PROJECT)
            form.add_field("bucket", "t1")
            async with api.session.post("/api/attachments", data=form) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"


def test_a_say_names_an_attachment_by_its_stored_path(harness, images):
    """The browser knows a URL; the host reads a file.

    The client cannot send a filesystem path -- it has never seen one, and a
    client that could name any path on the host would be a hole. So it sends
    what the upload gave it, and the server resolves that to the path the host
    reads.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/attachments", data=_upload()) as raw:
                url = (await raw.json())["url"]
            return await api.post(
                "/api/agents/ag1/say",
                {"text": "look", "attachments": [{"url": url}]},
            )

    reply = run(scenario())

    assert reply.status == 200, reply.body
    said = [c for c in harness.daemon.calls if c["cmd"] == "say"][0]
    stored = images / PROJECT / "images" / "t1" / "shot.png"
    assert said["attachments"] == [{"path": str(stored)}]


def test_a_say_expands_the_token_to_the_agents_attachments_directory(harness, images):
    """A file link holds the portable token. The agent needs a path it can read."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/agents/ag1/say",
                {"text": "see [File: a.json, 8 B]({{MAEL_TASK_DIR}}/images/t1/a.json)"},
            )

    reply = run(scenario())

    assert reply.status == 200, reply.body
    said = [c for c in harness.daemon.calls if c["cmd"] == "say"][0]
    assert (
        said["text"] == f"see [File: a.json, 8 B]({images}/{PROJECT}/images/t1/a.json)"
    )


def test_a_say_to_an_agent_in_no_project_keeps_the_token(harness, images):
    """With no project, there is no directory to expand to: the text still goes."""
    harness.daemon.rows["ag1"] = agent_row(cwd="/tmp/not-a-worktree")

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/agents/ag1/say",
                {"text": "see {{MAEL_TASK_DIR}}/images/t1/a.json"},
            )

    reply = run(scenario())

    assert reply.status == 200, reply.body
    said = [c for c in harness.daemon.calls if c["cmd"] == "say"][0]
    assert said["text"] == "see {{MAEL_TASK_DIR}}/images/t1/a.json"


def test_a_say_does_not_send_a_non_image_file_as_an_image(harness, images):
    """The host refuses a turn with a non-image file in its attachments."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            form = _upload(
                name="spec.json", data=b'{"a": 1}', content_type="application/json"
            )
            async with api.session.post("/api/attachments", data=form) as raw:
                url = (await raw.json())["url"]
            return await api.post(
                "/api/agents/ag1/say", {"text": "look", "attachments": [{"url": url}]}
            )

    reply = run(scenario())

    assert reply.status == 200, reply.body
    said = [c for c in harness.daemon.calls if c["cmd"] == "say"][0]
    assert "attachments" not in said


def test_a_say_of_an_image_with_no_words_reaches_the_host(harness, images):
    """A turn whose whole point is the picture carries no `text` key at all.

    The route omits `text` when the body has none, so indexing it here answered
    the user a `KeyError` instead of sending their image.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/attachments", data=_upload()) as raw:
                url = (await raw.json())["url"]
            return await api.post(
                "/api/agents/ag1/say", {"attachments": [{"url": url}]}
            )

    reply = run(scenario())

    assert reply.status == 200, reply.body
    said = [c for c in harness.daemon.calls if c["cmd"] == "say"][0]
    assert said["text"] == ""
    assert len(said["attachments"]) == 1


def test_a_say_will_not_forward_a_path_a_client_names(harness, images):
    """A client naming a filesystem path is naming any file the host can read.

    Only a URL this server issued resolves to a path, so a `path` a client
    invents is dropped rather than forwarded. The message still goes: losing
    the words as well would turn a rejected attachment into a lost turn.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/agents/ag1/say",
                {
                    "text": "look",
                    "attachments": [
                        {"path": "/etc/passwd"},
                        {"url": "/api/attachments/northwind/t1/never-uploaded.png"},
                    ],
                },
            )

    reply = run(scenario())

    assert reply.status == 200, reply.body
    said = [c for c in harness.daemon.calls if c["cmd"] == "say"][0]
    assert "attachments" not in said
    assert said["text"] == "look"


def test_a_plan_document_is_not_reviewed_through_the_document_routes(harness):
    """The plan review is the agent's wait, and only a reply to it ends the wait.

    Settling the document alone would flip the status, retire the item that
    asked the user to look, and leave the child blocked on a control request
    nobody will ever answer.
    """
    waiting_on(harness, "plan-review-with-plan.jsonl")

    async def scenario():
        async with harness.client() as api:
            # The backlog replays the plan on attach, so the read is the wait.
            body = await until(api, "/api/documents", lambda b: b["documents"])
            [row] = body["documents"]
            assert row["kind"] == "plan"
            approve = await api.post(
                f"/api/documents/{row['id']}/approve", {"version": row["version"]}
            )
            changes = await api.post(
                f"/api/documents/{row['id']}/request-changes",
                {"version": row["version"], "summary": "Rework it"},
            )
            return (
                approve,
                changes,
                await api.get_json(f"/api/documents/{row['id']}"),
                await api.get_json("/api/attention?open=1"),
                await api.get_json("/api/agents/ag1"),
            )

    approve, changes, doc, attention, agent = run(scenario())
    assert (approve.status, approve.body["error"]["code"]) == (400, "invalid")
    assert (changes.status, changes.body["error"]["code"]) == (400, "invalid")
    # The wait is untouched: the document still awaits its own reply, the item
    # that points the user at it is still open, and the child is still blocked.
    assert doc["status"] == "awaiting-review"
    assert [a["kind"] for a in attention["attention"]] == ["plan_review"]
    assert agent["pendingRequestIds"]
    assert host_calls(harness) == []


# --- approving a task set ----------------------------------------------------
#
# Approving a `tasks` document promotes its drafts into the notebook, so these
# need a real directory to hold the draft files. The notebook itself can stay
# in memory: `InMemoryTaskTable.transact` really rolls back, which is what
# these tests turn on.


@pytest.fixture
def notebook_harness(tmp_path):
    """A harness with the agent in a real worktree, for the draft files.

    The table is in memory: what these tests need from it is a transaction that
    really rolls back, which :class:`InMemoryTaskTable` gives them. Only the
    drafts have to be real files, because the approve reads them off disk.
    """
    from mael_domain.task_table import InMemoryTaskTable

    worktree = tmp_path / "northwind-alpha"
    worktree.mkdir()
    harness = Harness(InMemoryTaskTable())
    harness.worktrees.worktrees[0]["path"] = str(worktree)
    harness.daemon.rows["ag1"] = agent_row(cwd=str(worktree))
    harness.worktree = worktree
    return harness


def write_draft(harness, name: str, title: str, **fields) -> None:
    (harness.worktree / name).write_text(model.draft_markdown(title=title, **fields))


def tasks_tag(*filenames: str, title: str = "Iteration 1") -> str:
    """One `<doc-file>` tag naming the whole chain, asking for a verdict on it."""
    names = ", ".join(filenames)
    return (
        "Here is the plan.\n\n"
        f'<doc-file kind="tasks" filename="{names}" title="{title}" review="true">'
    )


async def approve_tasks(
    api, stream, harness, *filenames: str, title="Iteration 1", click: int = 0
):
    """Tag the drafts as one task set, approve member ``click``, and return the reply."""
    harness.daemon.push("ag1", tag_event(tasks_tag(*filenames, title=title)))
    body = await settled(
        stream,
        api,
        "document",
        "/api/documents",
        lambda b: len(b["documents"]) == len(filenames),
    )
    row = body["documents"][click]
    reply = await api.post(
        f"/api/documents/{row['id']}/approve", {"version": row["version"]}
    )
    return row, reply


def notebook_titles(harness) -> list[str]:
    """The titles in the notebook, read as the server reads it.

    One query against the table, which is the whole truth now: a rolled-back
    promote leaves no row behind, and the world is built from this same read.
    """
    return [t.title for t in run(model.list_tasks(harness.store, project=PROJECT))]


def test_approving_a_task_set_creates_the_tasks_and_consumes_the_drafts(
    notebook_harness,
):
    harness = notebook_harness
    write_draft(harness, "draft-one.md", "First step", mode="auto")
    write_draft(harness, "draft-two.md", "Second step", command="plan-next-step")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row, reply = await approve_tasks(
                    api, stream, harness, "draft-one.md", "draft-two.md"
                )
                return (
                    reply,
                    await api.get_json(f"/api/documents/{row['id']}"),
                    await api.get_json("/api/desk"),
                )

    reply, doc, desk = run(scenario())
    assert reply.status == 200, reply.body
    assert notebook_titles(harness) == ["First step", "Second step"]
    # An approve that reports nothing reads as an approve that did nothing.
    assert len(reply.body["taskIds"]) == 2
    assert doc["status"] == "approved"
    # What the user approved is on the canvas at once, beside the free agent.
    assert [e["id"] for e in desk["desk"]] == [
        "agent:ag1",
        *(f"task:{t}" for t in reply.body["taskIds"]),
    ]
    # A promoted draft that stays on disk gets promoted twice.
    assert not (harness.worktree / "draft-one.md").exists()
    assert not (harness.worktree / "draft-two.md").exists()


def test_the_agent_is_told_its_drafts_became_tasks(notebook_harness):
    """The approval consumed the agent's files, so the agent has to hear of it.

    Without this the planning session waits on a plan it cannot see was
    approved, and may promote the drafts a second time.
    """
    harness = notebook_harness
    write_draft(harness, "draft-one.md", "First step")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                _, reply = await approve_tasks(api, stream, harness, "draft-one.md")
                return reply

    reply = run(scenario())
    [said] = [c for c in harness.daemon.calls if c["cmd"] == "say"]
    assert said["id"] == "ag1"
    for expected in (*reply.body["taskIds"], "Iteration 1", "not promote them again"):
        assert expected in said["text"]


def test_the_chain_is_wired_in_document_order(notebook_harness):
    """The head is actionable; the second waits behind it.

    The user approves from the last member: the order is the tag's, not the
    click's.
    """
    harness = notebook_harness
    write_draft(harness, "draft-one.md", "First step")
    write_draft(harness, "draft-two.md", "Second step")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await approve_tasks(
                    api, stream, harness, "draft-one.md", "draft-two.md", click=1
                )

    run(scenario())
    tasks = {t.title: t for t in run(model.list_tasks(harness.store, project=PROJECT))}
    first, second = tasks["First step"], tasks["Second step"]
    assert second.follows == [first.id]
    assert first.follows == []
    # Asserted through the model's own listing, as `mael task next` reads it.
    assert run(model.is_actionable(first, harness.store))
    assert not run(model.is_actionable(second, harness.store))


def test_a_re_presented_task_set_promotes_its_current_members_in_their_new_order(
    notebook_harness,
):
    """The tag's latest order is the chain, and a dropped draft is not promoted."""
    harness = notebook_harness
    write_draft(harness, "draft-one.md", "First step")
    write_draft(harness, "draft-two.md", "Second step")
    write_draft(harness, "draft-three.md", "Third step")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1",
                    tag_event(
                        tasks_tag("draft-one.md", "draft-two.md", "draft-three.md")
                    ),
                )
                await settled(
                    stream,
                    api,
                    "document",
                    "/api/documents",
                    lambda b: len(b["documents"]) == 3,
                )
                harness.daemon.push(
                    "ag1", tag_event(tasks_tag("draft-three.md", "draft-one.md"))
                )
                body = await settled(
                    stream,
                    api,
                    "document",
                    "/api/documents",
                    lambda b: any(d["status"] == "superseded" for d in b["documents"]),
                )
                head = next(d for d in body["documents"] if d["status"] != "superseded")
                return await api.post(
                    f"/api/documents/{head['id']}/approve", {"version": head["version"]}
                )

    reply = run(scenario())
    assert reply.status == 200, reply.body
    tasks = {t.title: t for t in run(model.list_tasks(harness.store, project=PROJECT))}
    assert set(tasks) == {"Third step", "First step"}
    assert tasks["First step"].follows == [tasks["Third step"].id]
    # A dropped draft is the agent's to delete, not the approve's.
    assert (harness.worktree / "draft-two.md").exists()


def test_the_chain_joins_the_planning_task_s_parent(notebook_harness):
    """One chain, one branch, one PR — as ``$MAEL_TASK_PARENT`` decides it."""
    harness = notebook_harness
    harness.add_task(
        "linear.NORT-9.1",
        session=session_of("linear.NORT-9.1"),
        parent="linear.NORT-9",
        title="Plan the work",
    )
    harness.daemon.rows["ag1"] = agent_row(
        cwd=str(harness.worktree),
        session=session_of("linear.NORT-9.1"),
    )
    write_draft(harness, "draft-one.md", "First step")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await until(api, "/api/agents", lambda b: b["agents"][0]["taskId"])
                await approve_tasks(api, stream, harness, "draft-one.md")

    run(scenario())
    created = [
        t
        for t in run(model.list_tasks(harness.store, project=PROJECT))
        if t.title == "First step"
    ]
    assert [t.parent for t in created] == ["linear.NORT-9"]
    # The door names the planner's task as the one the Chain goes after.
    assert [t.follows for t in created] == [["linear.NORT-9.1"]]


def test_a_draft_that_names_its_own_parent_keeps_it(notebook_harness):
    """A planning session that named a parent meant it, as through the CLI."""
    harness = notebook_harness
    write_draft(harness, "draft-one.md", "First step", parent="linear.NORT-42")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await approve_tasks(api, stream, harness, "draft-one.md")

    run(scenario())
    [created] = run(model.list_tasks(harness.store, project=PROJECT))
    assert created.parent == "linear.NORT-42"


def test_a_draft_that_will_not_parse_creates_nothing_and_names_itself(
    notebook_harness,
):
    """One transaction: an invalid draft leaves the notebook untouched."""
    harness = notebook_harness
    write_draft(harness, "draft-one.md", "First step")
    (harness.worktree / "draft-two.md").write_text('---\ntitle: "unclosed\n---\n\nB.\n')

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row, reply = await approve_tasks(
                    api, stream, harness, "draft-one.md", "draft-two.md"
                )
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    # The user is looking at the document and needs to know which one to fix.
    assert "draft-two.md" in reply.body["error"]["message"]
    assert notebook_titles(harness) == []
    # Half-deleted drafts would leave the user with no plan to fix.
    assert (harness.worktree / "draft-one.md").exists()
    assert (harness.worktree / "draft-two.md").exists()
    assert doc["status"] == "awaiting-review"


def test_a_draft_path_that_escapes_the_worktree_is_refused(notebook_harness):
    harness = notebook_harness

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row, reply = await approve_tasks(api, stream, harness, "../escape.md")
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert reply.status == 400
    assert "escape.md" in reply.body["error"]["message"]
    assert notebook_titles(harness) == []
    assert doc["status"] == "awaiting-review"


def test_approving_a_document_of_another_kind_writes_no_task(notebook_harness):
    """Only a task set promotes; every other kind writes no task."""
    harness = notebook_harness
    write_draft(harness, "notes.md", "Not a task set")
    tag = (
        "Here are the notes.\n\n"
        '<doc-file kind="other" filename="notes.md" title="Notes" review="true">'
    )

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(tag))
                body = await settled(
                    stream, api, "document", "/api/documents", lambda b: b["documents"]
                )
                row = body["documents"][0]
                reply = await api.post(
                    f"/api/documents/{row['id']}/approve", {"version": row["version"]}
                )
                return reply, await api.get_json(f"/api/documents/{row['id']}")

    reply, doc = run(scenario())
    assert reply.status == 200
    assert doc["status"] == "approved"
    assert notebook_titles(harness) == []
    # The file was only ever read, so it stays where the agent wrote it.
    assert (harness.worktree / "notes.md").exists()


# ---------------------------------------------------------------------------
# operations
# ---------------------------------------------------------------------------


def two_step_close(ran: list[str], *, refuse: list[str] | None = None, gate=None):
    """A close that runs two real steps through ``run_sequence``.

    ``refuse`` holds refusals ``git_close`` answers with, one per run, until it
    is empty. ``gate`` is an event ``stop_agents`` waits on, so a test can read
    the operation while a step runs.
    """
    refusals = list(refuse or [])

    async def stop_agents() -> StepOutcome:
        ran.append("stop_agents")
        if gate is not None:
            await gate.wait()
        return StepOutcome(messages=["Stopped 1 agent."])

    def git_close() -> StepOutcome:
        ran.append("git_close")
        if refusals:
            return StepOutcome(messages=["Closing alpha..."], blocked=refusals.pop(0))
        return StepOutcome(messages=["Closing alpha...", "Closed."])

    async def close(project: str, nato: str, path: str, *, hook) -> None:
        result = await run_sequence(
            [
                Step(name="stop_agents", run=stop_agents),
                Step(name="git_close", run=git_close),
            ],
            announce=lambda line: None,
            hook=hook,
        )
        if not result.ok:
            raise CloseBlocked(result.blocked or "")

    return close


def test_a_close_answers_at_once_and_its_steps_reach_the_operation(harness):
    ran: list[str] = []
    gate = asyncio.Event()
    harness.worktrees.close = two_step_close(ran, gate=gate)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                reply = await api.post("/api/worktrees/northwind-alpha/close")
                operation_id = reply.body["operationId"]
                await stream.change("operation", operation_id)
                running = await until(
                    api,
                    "/api/operations",
                    lambda b: (
                        b["operations"][0]["steps"][:1]
                        and b["operations"][0]["steps"][0]["state"] == "running"
                    ),
                )
                early = await api.post(f"/api/operations/{operation_id}/seen")
                gate.set()
                return (
                    reply,
                    running["operations"][0],
                    early,
                    await ended(api, operation_id),
                )

    reply, running, early, op = run(scenario())
    assert reply.status == 202
    # A running operation has nothing to see yet.
    assert early.status == 400
    assert running["state"] == "running"
    assert running["words"] == "Closing alpha"
    assert [(s["name"], s["state"]) for s in running["steps"]] == [
        ("stop_agents", "running"),
        ("git_close", "pending"),
    ]
    assert op["state"] == "done"
    assert op["words"] == "Closed alpha"
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("stop_agents", "done"),
        ("git_close", "done"),
    ]
    assert (op["kind"], op["worktreeId"], op["endedAt"]) == (
        "close",
        "northwind-alpha",
        NOW,
    )


def test_an_operation_s_log_reads_back_by_step(harness):
    harness.worktrees.close = two_step_close([])

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/close")
            return await api.get_json(f"/api/operations/{op['id']}/log")

    assert run(scenario()) == {
        "operationId": "op1",
        "steps": [
            {"name": "stop_agents", "lines": ["Stopped 1 agent."]},
            {"name": "git_close", "lines": ["Closing alpha...", "Closed."]},
        ],
    }


def test_an_unknown_operation_s_log_is_unknown_id(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.get("/api/operations/op9/log")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (404, "unknown_id")


def test_a_fault_ends_the_operation_failed_with_its_error(harness):
    def close(project: str, nato: str, path: str, **_) -> None:
        raise RuntimeError("git exited 128")

    harness.worktrees.close = close

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/worktrees/northwind-alpha/close")

    op = run(scenario())
    assert op["state"] == "failed"
    assert op["words"] == "Could not close the worktree: git exited 128"


def test_marking_an_operation_seen_moves_it_and_notices_it(harness):
    harness.worktrees.close = two_step_close([], refuse=["no"])

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/close")
            async with api.events() as stream:
                await stream.next("reset")
                reply = await api.post(f"/api/operations/{op['id']}/seen")
                await stream.change("operation", op["id"])
            return reply, await api.get_json("/api/operations")

    reply, body = run(scenario())
    assert reply.status == 200
    assert body["operations"][0]["seen"] is True


def test_marking_an_unknown_operation_seen_is_unknown_id(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/operations/op9/seen")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (404, "unknown_id")


def test_a_retry_runs_again_from_the_step_that_refused(harness):
    ran: list[str] = []
    harness.worktrees.close = two_step_close(ran, refuse=["2 unmerged commits"])

    async def scenario():
        async with harness.client() as api:
            first = await operated(api, "/api/worktrees/northwind-alpha/close")
            reply = await api.post(f"/api/operations/{first['id']}/retry")
            assert reply.status == 202, reply.body
            return reply.body, await ended(api, first["id"])

    body, op = run(scenario())
    assert body == {"operationId": "op1"}
    # stop_agents was done, so only the step that refused ran again.
    assert ran == ["stop_agents", "git_close", "git_close"]
    assert op["state"] == "done"
    assert [s["state"] for s in op["steps"]] == ["done", "done"]


def test_a_done_operation_is_not_retried(harness):
    harness.worktrees.close = two_step_close([])

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/close")
            return await api.post(f"/api/operations/{op['id']}/retry")

    reply = run(scenario())
    assert reply.status == 400
    assert "is done" in reply.body["error"]["message"]


def test_a_second_operation_on_a_busy_worktree_is_refused_with_the_first_s_id(
    harness,
):
    gate = asyncio.Event()
    harness.worktrees.close = two_step_close([], gate=gate)
    harness.worktrees.sync = lambda p, n, path, mode, **_: None

    async def scenario():
        async with harness.client() as api:
            first = await api.post("/api/worktrees/northwind-alpha/close")
            second = await api.post(
                "/api/worktrees/northwind-alpha/sync", {"mode": "plain"}
            )
            gate.set()
            await ended(api, first.body["operationId"])
            return first, second

    first, second = run(scenario())
    assert second.status == 400
    assert second.body["error"]["code"] == "invalid"
    assert second.body["error"]["operationId"] == first.body["operationId"]


def test_operations_list_newest_first_up_to_the_limit(harness):
    harness.worktrees.sync = lambda p, n, path, mode, **_: None

    async def scenario():
        async with harness.client() as api:
            for _ in range(3):
                await operated(
                    api, "/api/worktrees/northwind-alpha/sync", {"mode": "plain"}
                )
            return await api.get_json("/api/operations?limit=2")

    body = run(scenario())
    assert [op["id"] for op in body["operations"]] == ["op3", "op2"]


def test_an_operation_running_when_the_server_stopped_fails_at_the_next_start(
    store,
):
    """And what ended before the stop stays as it was, seen flag included."""
    operations = InMemoryOperationStore()
    gate = asyncio.Event()
    first = Harness(store, operations=operations)
    first.worktrees.sync = lambda p, n, path, mode, **_: None
    first.worktrees.close = two_step_close([], gate=gate)

    async def stopped_mid_close():
        async with first.client() as api:
            synced = await operated(
                api, "/api/worktrees/northwind-alpha/sync", {"mode": "plain"}
            )
            await api.post(f"/api/operations/{synced['id']}/seen")
            await api.post("/api/worktrees/northwind-alpha/close")
            await until(
                api,
                "/api/operations",
                lambda b: (
                    b["operations"][0]["steps"][:1]
                    and b["operations"][0]["steps"][0]["state"] == "running"
                ),
            )

    run(stopped_mid_close())

    async def restarted():
        async with Harness(store, operations=operations).client() as api:
            return await api.get_json("/api/operations")

    interrupted, synced = run(restarted())["operations"]
    assert (synced["state"], synced["seen"]) == ("done", True)
    assert interrupted["state"] == "failed"
    assert interrupted["words"] == "Server stopped during the operation"
    assert [s["state"] for s in interrupted["steps"]] == ["failed", "pending"]


def test_an_operation_failed_by_a_restart_is_retried_from_its_stored_command(store):
    """The next server life has only the row, so the command must be in it."""
    operations = InMemoryOperationStore()
    gate = asyncio.Event()
    first = Harness(store, operations=operations)
    first.worktrees.close = two_step_close([], gate=gate)

    async def stopped_mid_close():
        async with first.client() as api:
            await api.post("/api/worktrees/northwind-alpha/close")
            await until(
                api,
                "/api/operations",
                lambda b: (
                    b["operations"][0]["steps"][:1]
                    and b["operations"][0]["steps"][0]["state"] == "running"
                ),
            )

    run(stopped_mid_close())
    ran: list[str] = []
    second = Harness(store, operations=operations)
    second.worktrees.close = two_step_close(ran)

    async def retried():
        async with second.client() as api:
            reply = await api.post("/api/operations/op1/retry")
            assert reply.status == 202, reply.body
            return await ended(api, "op1")

    op = run(retried())
    # stop_agents never finished, so the retry runs it again.
    assert ran == ["stop_agents", "git_close"]
    assert op["state"] == "done"


def test_a_server_given_a_host_name_mints_prefixed_ids_after_its_bare_ones(store):
    """The counter goes on past the ids it stored before it had a prefix.

    The list sorts by start: ``op5`` started later, though its number is lower.
    """
    later = "2026-09-02T00:00:00Z"
    operations = InMemoryOperationStore()
    old = operations_model.new_operation("op5", "close", None, "Closed alpha", later)
    run(
        operations.save(
            OperationRecord(operations_model.finish(old, "done", "", later))
        )
    )
    harness = Harness(store, operations=operations, ids=IdSpace("cobalt"))
    harness.worktrees.close = two_step_close([])

    async def scenario():
        async with harness.client() as api:
            reply = await api.post("/api/worktrees/northwind-alpha/close")
            await ended(api, reply.body["operationId"])
            return reply.body, await api.get_json("/api/operations")

    reply, listed = run(scenario())
    assert reply == {"operationId": "cobalt:op6"}
    assert [o["id"] for o in listed["operations"]] == ["op5", "cobalt:op6"]


def test_a_retry_is_judged_against_the_world_as_it_is_now(harness):
    harness.worktrees.close = two_step_close([], refuse=["2 unmerged commits"])

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/close")
            harness.worktrees.worktrees[0] = {
                **harness.worktrees.worktrees[0],
                "isClosed": True,
            }
            await api.post("/api/worktrees/refresh")
            await harness.orch._event_read
            return await api.post(f"/api/operations/{op['id']}/retry")

    reply = run(scenario())
    assert reply.status == 400
    assert "is closed already" in reply.body["error"]["message"]


# -- the gate watch --


def gate_job(job_id: int, state: str, worktree: str, **over) -> dict:
    """One job as ``tangier gate status --watch --json --all`` prints it."""
    return {
        "id": job_id,
        "state": state,
        "pid": 3839,
        "head": "a2fc5ee2257e85a8afff0ed902e90ce9ca3accd2",
        "dirty": False,
        "started": "2026-09-01T00:00:00+00:00",
        "log": f"/Users/me/.tangier/jobs/{job_id}/output.log",
        "worktree": worktree,
        "queue_position": None,
        "usage": {"cpu_percent": 94.4, "rss_bytes": 112197632, "processes": 3},
        "gates": [{"name": "lint", "key": "9cdb", "state": "running", "code": None}],
        **over,
    }


def gate_status(*running: dict, recent: tuple[dict, ...] = ()) -> dict:
    return {
        "type": "status",
        "running": list(running),
        "queued": [],
        "recent": list(recent),
    }


def job_line(job: dict, previous: str | None = "running") -> dict:
    return {"type": "job", "previous": previous, "job": job}


class ScriptedGateWatch:
    """Stands in for ``watch_gates``: each start reads the lines put on ``lines``.

    An exception put on the queue ends that start with it. The suite must not
    reach tangier.
    """

    def __init__(self) -> None:
        self.lines: asyncio.Queue[dict | Exception] = asyncio.Queue()
        self.starts = 0

    async def __call__(self):
        self.starts += 1
        while True:
            line = await self.lines.get()
            if isinstance(line, Exception):
                raise line
            yield line


@pytest.fixture
def gates(store):
    watch = ScriptedGateWatch()
    return watch, Harness(store, gate_watch=watch, gate_backoff=0.01)


def test_the_watch_lists_the_gate_jobs_with_no_client_watching(gates):
    """Nothing subscribes: the watch runs for the agents as much as the UI."""
    watch, harness = gates
    watch.lines.put_nowait(
        gate_status(
            gate_job(898, "running", WORKTREE_PATH),
            gate_job(
                899,
                "queued",
                "/elsewhere/repo-bravo",
                queue_position=1,
                # A malformed sample reads as no sample, not as zero.
                usage={"cpu_percent": None, "rss_bytes": "n/a", "processes": 1},
            ),
        )
    )

    async def scenario():
        async with harness.client() as api:
            await wait_until(lambda: len(harness.orch.world["gateJobs"]) == 2)
            return await api.get_json("/api/gate-jobs")

    body = run(scenario())
    assert body["gateJobs"] == [
        {
            "id": "898",
            "state": "running",
            "queuePosition": None,
            "worktree": "northwind-alpha",
            "path": WORKTREE_PATH,
            "head": "a2fc5ee2257e85a8afff0ed902e90ce9ca3accd2",
            "dirty": False,
            "started": "2026-09-01T00:00:00+00:00",
            "usage": {"cpuPercent": 94.4, "rssBytes": 112197632, "processes": 3},
            "gates": [{"name": "lint", "state": "running"}],
        },
        {
            "id": "899",
            "state": "queued",
            "queuePosition": 1,
            # Not a worktree this server knows: the path stands in for it.
            "worktree": None,
            "path": "/elsewhere/repo-bravo",
            "head": "a2fc5ee2257e85a8afff0ed902e90ce9ca3accd2",
            "dirty": False,
            "started": "2026-09-01T00:00:00+00:00",
            "usage": None,
            "gates": [{"name": "lint", "state": "running"}],
        },
    ]


def test_a_usage_line_moves_the_jobs_usage(gates):
    """A line that ends nothing still publishes: usage moves between job changes."""
    watch, harness = gates
    watch.lines.put_nowait(gate_status(gate_job(898, "running", WORKTREE_PATH)))
    watch.lines.put_nowait(
        {
            "type": "usage",
            "time": "2026-09-01T00:00:05+00:00",
            "job_id": 898,
            "usage": {"cpu_percent": 3.1, "rss_bytes": 1234, "processes": 2},
        }
    )

    def usage():
        job = harness.orch.world["gateJobs"].get("898")
        return job and job["usage"]

    moved = {"cpuPercent": 3.1, "rssBytes": 1234, "processes": 2}

    async def scenario():
        async with harness.client():
            await wait_until(lambda: usage() == moved)

    run(scenario())


def test_a_failed_job_tells_its_worktree_once(gates):
    watch, harness = gates
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag2"] = agent_row("ag2", cwd="/elsewhere/repo-bravo")
    failed = gate_job(
        898,
        "failed",
        WORKTREE_PATH,
        gates=[{"name": "lint", "state": "failed", "code": 1}],
    )

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/agents/ag1", lambda b: b["worktreeId"])
            watch.lines.put_nowait(gate_status(gate_job(898, "running", WORKTREE_PATH)))
            await wait_until(lambda: "898" in harness.orch.world["gateJobs"])
            watch.lines.put_nowait(job_line(failed))
            await wait_until(lambda: events_said(harness) == ["gate.failed"])
            # A repeated end, as a restarted watch can give, is old news.
            watch.lines.put_nowait(job_line(failed))
            watch.lines.put_nowait(
                job_line(gate_job(899, "passed", WORKTREE_PATH), None)
            )
            await wait_until(lambda: len(events_said(harness)) == 2)
            return harness.orch.world["gateJobs"]

    assert run(scenario()) == {}
    assert events_said(harness) == ["gate.failed", "gate.passed"]
    assert {c["id"] for c in said(harness)} == {"ag1"}
    told = parse_external_event(said(harness)[0]["text"])
    assert told is not None
    assert told.attrs == {"job": "898", "head": "a2fc5ee"}


def test_a_gate_event_the_host_refused_is_sent_again_once(gates):
    """A refused tell leaves the job due, not told, and the next answered poll
    sends it once.
    """
    watch, harness = gates
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.replies["say"] = [{"error": "agent daemon not reachable"}]

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/agents/ag1", lambda b: b["worktreeId"])
            watch.lines.put_nowait(gate_status())
            watch.lines.put_nowait(
                job_line(gate_job(898, "passed", WORKTREE_PATH), None)
            )
            await wait_until(lambda: len(said(harness)) == 2)
            # More polls: an event that an agent took is not sent again.
            await asyncio.sleep(0.1)

    run(scenario())
    # The refused tell, then the one the agent took.
    assert events_said(harness) == ["gate.passed", "gate.passed"]


def test_a_job_in_an_unknown_worktree_tells_nobody(gates):
    watch, harness = gates
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/agents/ag1", lambda b: b["worktreeId"])
            watch.lines.put_nowait(gate_status())
            watch.lines.put_nowait(
                job_line(gate_job(898, "failed", "/elsewhere/repo-bravo"), None)
            )
            watch.lines.put_nowait(
                job_line(gate_job(899, "passed", WORKTREE_PATH), None)
            )
            await wait_until(lambda: events_said(harness) != [])

    run(scenario())
    assert events_said(harness) == ["gate.passed"]


def worktree_gate(body: dict, worktree_id: str = "northwind-alpha"):
    return next(w["gate"] for w in body["worktrees"] if w["id"] == worktree_id)


def test_a_live_job_is_its_worktrees_gate_until_it_ends(gates):
    watch, harness = gates
    running = gate_job(
        898,
        "running",
        WORKTREE_PATH,
        gates=[
            {"name": "lint", "state": "passed", "code": 0},
            {"name": "test", "state": "running", "code": None},
        ],
    )

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/worktrees", lambda b: b["worktrees"])
            watch.lines.put_nowait(gate_status(running))
            watching = worktree_gate(await until(api, "/api/worktrees", worktree_gate))
            # A poll reads ``list-all``, which knows nothing of gates.
            await harness.orch.refresh_worktrees()
            polled = worktree_gate(await api.get_json("/api/worktrees"))
            watch.lines.put_nowait(job_line({**running, "state": "passed"}))
            await until(api, "/api/worktrees", lambda b: worktree_gate(b) is None)
            return watching, polled

    watching, polled = run(scenario())
    assert watching == {
        "jobId": "898",
        "state": "running",
        "gate": "test",
        "queuePosition": None,
    }
    assert polled == watching


def test_a_job_whose_worktree_appears_later_gets_linked(gates):
    watch, harness = gates
    bravo = "/Users/dev/Projects/northwind/northwind-bravo"

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/worktrees", lambda b: b["worktrees"])
            watch.lines.put_nowait(gate_status(gate_job(898, "running", bravo)))
            await wait_until(lambda: "898" in harness.orch.world["gateJobs"])
            harness.worktrees.worktrees.append(
                {
                    **harness.worktrees.worktrees[0],
                    "id": "northwind-bravo",
                    "nato": "bravo",
                    "path": bravo,
                }
            )
            await harness.orch.refresh_worktrees()
            worktrees = await api.get_json("/api/worktrees")
            jobs = await api.get_json("/api/gate-jobs")
            return worktree_gate(worktrees, "northwind-bravo"), jobs["gateJobs"]

    gate, jobs = run(scenario())
    assert gate == {
        "jobId": "898",
        "state": "running",
        "gate": "lint",
        "queuePosition": None,
    }
    assert [job["worktree"] for job in jobs] == ["northwind-bravo"]


def test_a_failed_watch_keeps_the_jobs_logs_once_and_restarts(gates, caplog):
    watch, harness = gates

    def warnings() -> int:
        return sum("gate watch" in r.getMessage() for r in caplog.records)

    async def scenario():
        async with harness.client():
            watch.lines.put_nowait(gate_status(gate_job(898, "running", WORKTREE_PATH)))
            await wait_until(lambda: "898" in harness.orch.world["gateJobs"])
            # A line tangier should not print fails the watch as a missing
            # tangier does.
            watch.lines.put_nowait({"type": "job"})
            watch.lines.put_nowait(GateSourceError("tangier is not on PATH"))
            await wait_until(lambda: watch.starts == 3)
            kept = list(harness.orch.world["gateJobs"])
            # A snapshot alone does not end the outage: tangier can print one
            # and exit.
            watch.lines.put_nowait(gate_status())
            watch.lines.put_nowait(GateSourceError("tangier is not on PATH"))
            await wait_until(lambda: watch.starts == 4)
            logged = warnings()
            # A change ends the outage, so the next failure is news.
            watch.lines.put_nowait(
                job_line(gate_job(899, "queued", WORKTREE_PATH), None)
            )
            await wait_until(lambda: "899" in harness.orch.world["gateJobs"])
            watch.lines.put_nowait(GateSourceError("tangier is not on PATH"))
            await wait_until(lambda: watch.starts == 5)
            return kept, logged, warnings(), list(harness.orch.world["gateJobs"])

    kept, logged, logged_after, after = run(scenario())
    assert kept == ["898"]
    assert logged == 1
    assert logged_after == 2
    assert after == ["899"]


# -- dismiss --


def desk_ids(harness) -> list[str]:
    return list(harness.orch.world["desk"])


def put_on_desk(harness, desk_id: str = "task:northwind/NORT-7") -> None:
    harness.add_task("NORT-7")
    run(harness.orch._add_to_desk(desk_id))


@pytest.mark.parametrize(
    ("chain", "attr", "kind"),
    [
        ("close", "close", "close"),
        ("shelve", "force_close", "shelve"),
        ("trash", "trash", "trash"),
        ("delete", "remove", "delete"),
    ],
)
def test_a_worktree_dismiss_ends_the_worktree_then_takes_the_node_off_the_desk(
    harness, chain, attr, kind
):
    ran: list[str] = []
    end = two_step_close(ran)

    async def ending(*args, hook, **_):
        # Off the desk only after the worktree has ended.
        await end(*args, hook=hook)
        ran.append(f"on desk: {desk_ids(harness)}")

    setattr(harness.worktrees, attr, ending)
    put_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api,
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": chain, "worktreeId": "northwind-alpha"},
            )
            return op, await api.get_json("/api/desk")

    op, desk = run(scenario())
    assert op["state"] == "done", op
    assert (op["kind"], op["worktreeId"], op["taskId"]) == (
        "dismiss",
        "northwind-alpha",
        "northwind/NORT-7",
    )
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("stop_agents", "done"),
        ("git_close", "done"),
        ("off_desk", "done"),
    ]
    assert ran == ["stop_agents", "git_close", "on desk: ['task:northwind/NORT-7']"]
    assert desk == {"desk": []}
    # A worktree chain sends no stop of its own: the teardown stops the agents.
    assert not any(c.get("cmd") == "stop" for c in harness.daemon.calls)


def test_a_terminate_dismiss_stops_the_agent_then_takes_it_off_the_desk(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/desk", lambda b: b["desk"])
            op = await operated(
                api, "/api/desk/agent%3Aag1/dismiss", {"chain": "terminate"}
            )
            return (
                op,
                await api.get_json("/api/agents/ag1"),
                await api.get_json("/api/desk"),
            )

    op, agent, desk = run(scenario())
    assert op["state"] == "done", op
    assert (op["kind"], op["agentId"]) == ("dismiss", "ag1")
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("stop_agent", "done"),
        ("off_desk", "done"),
    ]
    assert {"cmd": "stop", "id": "ag1"} in harness.daemon.calls
    assert agent["state"] == "exited"
    assert desk == {"desk": []}


def test_a_terminate_dismiss_the_host_refuses_leaves_the_node_on_the_desk(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.replies["stop"] = [{"error": "no such agent: ag1"}]

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/desk", lambda b: b["desk"])
            op = await operated(
                api, "/api/desk/agent%3Aag1/dismiss", {"chain": "terminate"}
            )
            return op, await api.get_json("/api/desk")

    op, desk = run(scenario())
    assert (op["state"], op["words"]) == ("refused", "no such agent: ag1")
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("stop_agent", "refused"),
        ("off_desk", "pending"),
    ]
    assert [e["id"] for e in desk["desk"]] == ["agent:ag1"]


def test_a_terminate_dismiss_and_a_terminate_of_one_agent_are_busy(harness):
    harness.daemon.rows["ag1"] = agent_row()
    gate = asyncio.Event()
    real_request = harness.daemon.request

    async def held_stop(payload):
        if payload.get("cmd") == "stop":
            await gate.wait()
        return await real_request(payload)

    harness.daemon.request = held_stop

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/desk", lambda b: b["desk"])
            first = await api.post(
                "/api/desk/agent%3Aag1/dismiss", {"chain": "terminate"}
            )
            second = await api.post("/api/agents/ag1/stop")
            gate.set()
            await ended(api, first.body["operationId"])
            return first, second

    first, second = run(scenario())
    assert first.status == 202, first.body
    assert second.status == 400
    assert second.body["error"]["operationId"] == first.body["operationId"]


def test_a_dismiss_whose_close_refuses_leaves_the_node_on_the_desk(harness):
    harness.worktrees.close = two_step_close([], refuse=["2 unmerged commits"])
    put_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api,
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": "close", "worktreeId": "northwind-alpha"},
            )
            return op, await api.get_json("/api/desk")

    op, desk = run(scenario())
    assert (op["state"], op["words"]) == ("refused", "2 unmerged commits")
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("stop_agents", "done"),
        ("git_close", "refused"),
        ("off_desk", "pending"),
    ]
    assert [e["id"] for e in desk["desk"]] == ["task:northwind/NORT-7"]


def test_a_retried_dismiss_runs_on_from_the_close_that_refused(harness):
    ran: list[str] = []
    harness.worktrees.close = two_step_close(ran, refuse=["2 unmerged commits"])
    put_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            first = await operated(
                api,
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": "close", "worktreeId": "northwind-alpha"},
            )
            reply = await api.post(f"/api/operations/{first['id']}/retry")
            assert reply.status == 202, reply.body
            return await ended(api, first["id"]), await api.get_json("/api/desk")

    op, desk = run(scenario())
    assert ran == ["stop_agents", "git_close", "git_close"]
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("stop_agents", "done"),
        ("git_close", "done"),
        ("off_desk", "done"),
    ]
    assert desk == {"desk": []}


def test_a_dismiss_of_a_node_with_no_desk_entry_still_ends(harness):
    """A live node draws with no entry, so off_desk has nothing to take."""
    harness.worktrees.close = two_step_close([])
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api,
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": "close", "worktreeId": "northwind-alpha"},
            )
            return op, await api.get_json(f"/api/operations/{op['id']}/log")

    op, log = run(scenario())
    assert op["state"] == "done"
    assert log["steps"][-1] == {"name": "off_desk", "lines": ["Not on the desk."]}


def test_a_dismiss_and_a_close_of_one_worktree_are_busy(harness):
    gate = asyncio.Event()
    harness.worktrees.close = two_step_close([], gate=gate)
    put_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            first = await api.post(
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": "close", "worktreeId": "northwind-alpha"},
            )
            second = await api.post("/api/worktrees/northwind-alpha/close")
            gate.set()
            await ended(api, first.body["operationId"])
            return first, second

    first, second = run(scenario())
    assert first.status == 202
    assert second.status == 400
    assert second.body["error"]["operationId"] == first.body["operationId"]


@pytest.mark.parametrize(
    ("desk_id", "body", "status", "code"),
    [
        ("task%3Anorthwind%2FNORT-9", {"chain": "terminate"}, 404, "unknown_id"),
        ("task%3Anorthwind%2FNORT-7", {"chain": "explode"}, 400, "invalid"),
        ("task%3Anorthwind%2FNORT-7", {"chain": "close"}, 404, "unknown_id"),
        # No live agent to terminate.
        ("task%3Anorthwind%2FNORT-7", {"chain": "terminate"}, 409, "agent_exited"),
    ],
)
def test_a_dismiss_the_world_cannot_take_is_refused_before_it_starts(
    harness, desk_id, body, status, code
):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return await api.post(f"/api/desk/{desk_id}/dismiss", body)

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (status, code)


def test_closing_a_worktree_asks_the_source_and_refreshes_the_world(harness):
    """The operation ends after the world holds the close, so a GET is current."""
    closed: list[str] = []

    def close(project: str, nato: str, path: str, **_) -> None:
        closed.append(f"{project}/{nato}")
        harness.worktrees.worktrees[0] = {
            **harness.worktrees.worktrees[0],
            "isClosed": True,
            "branch": "",
        }

    harness.worktrees.close = close

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/close")
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == ("done", "close", "Closed alpha")
    assert closed == ["northwind/alpha"]
    assert worktrees["worktrees"][0]["isClosed"] is True


def test_posting_a_refresh_reads_the_worktrees_again(harness):
    """`mael gh create-pr` posts here so the PR it opened reaches the canvas
    at once. The route must not be swallowed by the `{id}/close` wildcard."""

    async def scenario():
        async with harness.client() as api:
            settled = harness.worktrees.reads
            reply = await api.post("/api/worktrees/refresh")
            assert harness.orch._event_read is not None
            await harness.orch._event_read
            return reply, harness.worktrees.reads - settled

    reply, reads = run(scenario())
    assert reply.status == 200
    assert reads == 1


def test_a_refresh_that_names_a_branch_reads_its_pr_again(harness):
    """`mael git merge` names the PR it changed; the read before it is stale."""

    async def scenario():
        async with harness.client() as api:
            settled = harness.worktrees.reads
            reply = await api.post(
                "/api/worktrees/refresh",
                {"project": PROJECT, "branch": "feat/orders"},
            )
            assert harness.orch._event_read is not None
            await harness.orch._event_read
            return reply, harness.worktrees.reads - settled

    reply, reads = run(scenario())
    assert reply.status == 200
    assert harness.worktrees.prs_refreshed == [(PROJECT, "feat/orders")]
    assert reads == 1


def test_a_one_shot_list_reads_every_branch_first(harness):
    """`mael list` asks with ``max_age``. The read asks GitHub about every
    branch, not only the desk's, or a branch off the desk has no PR state."""

    async def scenario():
        async with harness.client() as api:
            settled = harness.worktrees.reads
            body = await api.get_json("/api/worktrees?max_age=10")
            return body, harness.worktrees.reads - settled

    body, reads = run(scenario())
    assert reads == 1
    # ``None`` asks the source about every branch on disk.
    assert harness.worktrees.asked is None
    assert [p["id"] for p in body["projects"]] == [PROJECT]
    assert [w["id"] for w in body["worktrees"]] == ["northwind-alpha"]


def test_a_one_shot_list_inside_max_age_of_the_last_does_not_read(harness):
    """A poll's desk-only read does not count; a list's every-branch read does."""

    async def scenario():
        async with harness.client() as api:
            await api.get_json("/api/worktrees?max_age=600")
            settled = harness.worktrees.reads
            await api.get_json("/api/worktrees?max_age=600")
            return harness.worktrees.reads - settled

    assert run(scenario()) == 0


def test_two_one_shot_lists_together_cost_one_read(harness):
    async def scenario():
        async with harness.client() as api:
            gate = asyncio.Event()
            harness.worktrees.blocked_on = gate
            _use_slow_read(harness)
            settled = harness.worktrees.reads
            first = asyncio.create_task(api.get_json("/api/worktrees?max_age=600"))
            second = asyncio.create_task(api.get_json("/api/worktrees?max_age=600"))
            await asyncio.sleep(0.05)
            gate.set()
            await asyncio.gather(first, second)
            return harness.worktrees.reads - settled

    assert run(scenario()) == 1


@pytest.mark.parametrize("max_age", ["soon", "-1", "nan"])
def test_a_max_age_that_is_not_a_number_of_seconds_is_refused(harness, max_age):
    async def scenario():
        async with harness.client() as api:
            return await api.get(f"/api/worktrees?max_age={max_age}")

    reply = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"


def test_a_refresh_answers_without_waiting_for_the_read(harness):
    """The read shells out per worktree across every project and takes seconds.
    The caller is a command holding the user's terminal open, so it hears that
    the server got the message and leaves; the UI is told on its own notice
    stream when the answer lands.

    The reply carries no result, which is what says the caller was not waiting
    on one. The read itself is a task, so it outlives the request — with the
    in-memory source it finishes instantly, and only a slow source shows the
    gap. Measured against the real server, an awaited read timed out a 2s
    client while this answers at once.
    """

    async def scenario():
        async with harness.client() as api:
            reply = await api.post("/api/worktrees/refresh")
            read = harness.orch._event_read
            if read is not None:
                await read
            return reply, read

    reply, read = run(scenario())
    assert reply.status == 200
    assert reply.body == {}
    assert read is not None


def test_a_refused_close_says_what_the_model_said_and_changes_nothing(harness):
    harness.worktrees.close = two_step_close(
        [], refuse=["Worktree has 2 commit(s) not merged to origin/main"]
    )

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/close")
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert (op["state"], op["words"], op["seen"]) == (
        "refused",
        "Worktree has 2 commit(s) not merged to origin/main",
        False,
    )
    assert [(s["name"], s["state"], s["words"]) for s in op["steps"]] == [
        ("stop_agents", "done", ""),
        ("git_close", "refused", op["words"]),
    ]
    assert worktrees["worktrees"][0]["isClosed"] is False


def test_closing_a_worktree_the_world_does_not_hold_is_unknown_id(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-zulu/close")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (404, "unknown_id")


def test_a_server_that_cannot_close_worktrees_says_so(harness):
    """No closer injected: the refusal names the server, not the worktree."""

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/close")

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot close worktrees" in reply.body["error"]["message"]


# --- files -------------------------------------------------------------------


IMAGE_BYTES = b"\x89PNG\r\n\x1a\n" + b"fake png body"


def image_tag(src: str) -> str:
    return f'Look at this.\n\n<image src="{src}" alt="A shot">'


def served_file_id(markdown: str) -> str:
    """The file id out of the ref an ``<image>`` tag left in the message."""
    return markdown.split("/api/files/", 1)[1].split(")", 1)[0]


async def shown_file_id(api: Api) -> str:
    """The id of the file ``ag1``'s last message showed.

    A transcript raises no change notice — it travels on its own stream — so
    this polls rather than waiting on one.
    """
    body = await until(
        api,
        "/api/agents/ag1/transcript",
        lambda b: any("/api/files/" in i.get("markdown", "") for i in b["items"]),
    )
    return served_file_id(
        next(
            i["markdown"]
            for i in body["items"]
            if "/api/files/" in i.get("markdown", "")
        )
    )


def test_an_id_a_tag_minted_serves_the_file(harness, tmp_path):
    """The one route to a file's bytes, keyed by what the agent showed."""
    (tmp_path / "shot.png").write_bytes(IMAGE_BYTES)
    harness.daemon.rows["ag1"] = agent_row(cwd=str(tmp_path))

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(image_tag("shot.png")))
                file_id = await shown_file_id(api)
                # Read the raw bytes: the shared reply helper decodes text,
                # and a PNG is not text.
                async with api.session.get(f"/api/files/{file_id}") as response:
                    return (
                        response.status,
                        response.headers["Content-Type"],
                        (await response.read()),
                    )

    status, content_type, body = run(scenario())
    assert status == 200
    assert content_type == "image/png"
    assert body == IMAGE_BYTES


def test_an_id_that_was_never_minted_is_unknown(harness, tmp_path):
    """The route authorises by lookup, so a well-shaped id reaches nothing."""
    harness.daemon.rows["ag1"] = agent_row(cwd=str(tmp_path))

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                return await api.get("/api/files/ag1-2-shot.png")

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


def test_a_registered_file_that_is_gone_is_unknown(harness, tmp_path):
    """The id was real; the bytes are not."""
    (tmp_path / "shot.png").write_bytes(IMAGE_BYTES)
    harness.daemon.rows["ag1"] = agent_row(cwd=str(tmp_path))

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(image_tag("shot.png")))
                file_id = await shown_file_id(api)
                (tmp_path / "shot.png").unlink()
                return await api.get(f"/api/files/{file_id}")

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


def test_a_socket_for_an_unknown_agent_is_not_left_registered(harness):
    """The unknown-id path closes itself, so it must leave nothing behind.

    A socket left in the shutdown set outlives the request, and the UI
    reconnects on every drop — so a stale agent id leaks one per attempt.
    """
    harness.daemon.rows["ag1"] = agent_row()
    app = harness.app()

    async def scenario():
        async with serving(app, [("127.0.0.1", None)], 0) as port:
            async with aiohttp.ClientSession(
                base_url=f"http://127.0.0.1:{port}", headers=HOST_AUTH
            ) as session:
                for _ in range(3):
                    async with session.ws_connect("/api/agents/nobody/stream") as ws:
                        await ws.receive()
                return len(app[SOCKETS])

    assert run(scenario()) == 0


def test_a_same_origin_read_of_the_change_stream_is_offered_no_origin(harness):
    """The orchestrator serving its own page needs no cross-origin header.

    A reply naming an origin nobody asked about would be a claim the server
    cannot make: there is no request origin to echo.
    """

    async def scenario():
        async with harness.client() as client:
            async with client.session.get("/api/events") as response:
                assert response.status == 200
                return [
                    name
                    for name in ("Access-Control-Allow-Origin", "Vary")
                    if name in response.headers
                ]

    assert asyncio.run(scenario()) == []


def test_the_worktree_poll_is_idle_while_no_client_watches(harness):
    """Nobody is reading, so the read is worth nothing.

    The worktree read is the one that calls GitHub, and GitHub charges for it
    by the hour. Polling it into an empty room is what spends the budget the
    user needs to raise a PR.
    """

    async def scenario():
        await harness.orch.start()
        # `start` builds the world once before serving anyone, and that read
        # stands. What must not happen is the poll repeating it into an empty
        # room, so count from after start rather than from zero.
        settled = harness.worktrees.reads
        await asyncio.sleep(0.1)
        await harness.orch.stop()
        return harness.worktrees.reads - settled

    assert asyncio.run(scenario()) == 0


def test_a_client_arriving_is_read_for_at_once(harness_factory):
    """The first client must not wait a whole interval to see the world.

    Gating on readers only pays if arriving is what triggers the read, so the
    interval never shows through as a stale first paint.

    The interval is long here so that only the arrival can read: a subscriber
    ungates the poller too, and awaiting the catch-up yields, so a short
    interval lets a tick land in the same window and counts two reads.
    """
    harness = harness_factory(worktree_poll=30.0)

    async def scenario():
        await harness.orch.start()
        before = harness.worktrees.reads
        with harness.orch.notices.subscribe():
            assert harness.orch._catch_up is not None
            await harness.orch._catch_up
        after = harness.worktrees.reads
        await harness.orch.stop()
        return after - before

    assert asyncio.run(scenario()) == 1


def test_a_client_reconnecting_inside_the_interval_does_not_read_again(harness_factory):
    """A stream that drops and returns must not read on every arrival.

    The interval is the floor between reads whatever triggered them. Contrast
    ``test_a_client_arriving_is_read_for_at_once``: the first arrival reads
    because the world sat unwatched, and these do not because it did not sit
    long enough to go stale.
    """
    harness = harness_factory(worktree_poll=30.0)

    async def scenario():
        await harness.orch.start()
        # The arrival that legitimately reads, so what follows is the
        # returning client's cost alone.
        with harness.orch.notices.subscribe():
            assert harness.orch._catch_up is not None
            await harness.orch._catch_up
        settled = harness.worktrees.reads
        catch_up = harness.orch._catch_up
        for _ in range(5):
            with harness.orch.notices.subscribe():
                # The room empties between these, so each is a first
                # subscriber — the reconnect this test is about. An
                # unguarded arrival replaces this task with a fresh read, so
                # awaiting drains that read rather than sampling the count
                # while it is still in flight.
                await harness.orch._catch_up
        # The guard held: no arrival scheduled a read of its own.
        assert harness.orch._catch_up is catch_up
        read = harness.worktrees.reads - settled
        await harness.orch.stop()
        return read

    assert asyncio.run(scenario()) == 0


def test_a_stand_off_keeps_the_local_poll_and_skips_the_landing_sync(
    harness_factory,
):
    """A stand-off costs PR freshness, not the local rows.

    The rows read no GitHub budget, so the poll keeps reading them. The landing
    sync spends the same GraphQL budget as the PR read, so it waits.
    """
    signals = _CountingSignals()
    landings = Landings(signals=signals, tracked=_one_built_task)
    harness = harness_factory(landings=landings, landing_poll=0.02)
    harness.worktrees.rate_limited = True

    async def scenario():
        await harness.orch.start()
        settled = harness.worktrees.reads
        with harness.orch.notices.subscribe():
            await asyncio.sleep(0.15)
        await harness.orch.stop()
        return harness.worktrees.reads - settled

    assert asyncio.run(scenario()) > 0
    assert signals.asked == 0


class _SpentSignals(NoLandingSignals):
    async def merges(self, project, numbers):
        raise RateLimited("spent")


class _CountingSignals(NoLandingSignals):
    def __init__(self) -> None:
        self.asked = 0

    async def merges(self, project, numbers):
        self.asked += 1
        return {}


async def _one_built_task():
    return [TrackedTask(PROJECT, "t1", "built", (7,))]


def test_the_landing_sync_runs_while_no_client_watches(harness_factory):
    """A built task on the desk reaches its next step with no UI open.

    The landing poll does not wake the worktree read, which keeps its watcher gate.
    """
    signals = _MergeLater()
    landings = Landings(signals=signals, tracked=_one_built_task)
    harness = harness_factory(landings=landings, landing_poll=0.02)
    harness.add_task("t1", status="built")
    run(model.register_pr(harness.store, PROJECT, "t1", 7, "u/7"))

    async def scenario():
        await harness.orch.start()
        await harness.orch._add_to_desk(f"task:{PROJECT}/t1")
        settled = harness.worktrees.reads
        signals.merged = True
        await asyncio.sleep(0.1)
        await harness.orch.stop()
        steps = [(e.step, e.at) for e in await landings.steps.list()]
        return steps, harness.worktrees.reads - settled

    steps, reads = asyncio.run(scenario())
    assert steps == [("done", NOW), ("merged", MERGED_AT)]
    assert reads == 0


def test_with_no_desk_task_waiting_the_landing_sync_waits_for_the_idle_interval(
    harness_factory,
):
    """The fast poll is for a task the user waits on; the rest wait for the idle tick."""

    async def asked(landing_idle: float) -> int:
        signals = _CountingSignals()
        landings = Landings(signals=signals, tracked=_one_built_task)
        harness = harness_factory(
            landings=landings, landing_poll=0.02, landing_idle=landing_idle
        )
        await harness.orch.start()
        await asyncio.sleep(0.15)
        await harness.orch.stop()
        return signals.asked

    assert asyncio.run(asked(3600.0)) == 1
    assert asyncio.run(asked(0.05)) > 1


def test_a_pr_merge_runs_the_landing_sync_at_once(harness_factory):
    """The merge moves the task to ``merged`` now, not at the next landing tick."""
    signals = _MergeLater()
    landings = Landings(signals=signals, tracked=_one_built_task)
    harness = harness_factory(landings=landings)

    async def scenario():
        signals.merged = True
        harness.orch._pr_changed(
            PROJECT, "feat/orders", a_pr("open"), a_pr("merged", number=7)
        )
        await asyncio.gather(*harness.orch._pr_watches)
        return [e.step for e in await landings.steps.list()]

    assert asyncio.run(scenario()) == ["done", "merged"]


def test_a_rate_limited_landing_read_stands_the_pr_reads_off(harness_factory):
    """The merge read spends the same GraphQL budget as the PR read."""
    landings = Landings(signals=_SpentSignals(), tracked=_one_built_task)
    harness = harness_factory(landings=landings)

    asyncio.run(harness.orch.refresh_landings())

    assert harness.worktrees.rate_limited is True


def test_an_event_reads_though_the_interval_has_not_passed(harness_factory):
    """A pull request that was just raised is news, not a poll tick.

    The freshness floor exists to stop a flapping stream reading once per
    reconnect. An event says the world has actually changed, so it must not be
    held behind that floor — otherwise the chip waits up to a minute for a PR
    the user is watching for right now.
    """
    harness = harness_factory(worktree_poll=30.0)

    async def scenario():
        await harness.orch.start()
        # An arrival read, so the freshness floor is holding.
        with harness.orch.notices.subscribe():
            assert harness.orch._catch_up is not None
            await harness.orch._catch_up
        settled = harness.worktrees.reads
        await harness.orch.refresh_now()
        await harness.orch.stop()
        return harness.worktrees.reads - settled

    assert asyncio.run(scenario()) == 1


def _use_slow_read(harness):
    """Hold the source's read open until the test releases it.

    The real read shells out per worktree and takes seconds; this one answers
    at once, so a test about two reads overlapping has no window without this.
    Swapped onto the source itself rather than onto the orchestrator, so the
    server reaches it through the same attribute it always reads.
    """
    source = harness.worktrees
    plain = source.read

    async def read(active_branches=None):
        if source.blocked_on is not None:
            await source.blocked_on.wait()
        return plain(active_branches)

    source.read = read


def test_an_event_waits_out_a_read_that_started_before_it(harness_factory):
    """A read in flight chose its branches, and may have asked GitHub, before
    the pull request existed. Letting the event return there would drop the
    news it carries in exactly the case it exists for — a poll tick landing
    while `create-pr` finishes."""
    harness = harness_factory(worktree_poll=30.0)

    async def scenario():
        await harness.orch.start()
        gate = asyncio.Event()
        harness.worktrees.blocked_on = gate
        _use_slow_read(harness)
        # A read that is under way and cannot finish yet.
        in_flight = asyncio.create_task(harness.orch.refresh_worktrees())
        await asyncio.sleep(0)
        settled = harness.worktrees.reads
        event = asyncio.create_task(harness.orch.refresh_now())
        await asyncio.sleep(0)
        gate.set()
        await in_flight
        await event
        await harness.orch.stop()
        return harness.worktrees.reads - settled

    # Two: the one already going, and the one the event asked for after it.
    assert asyncio.run(scenario()) == 2


def test_a_read_for_a_moved_branch_waits_out_a_read_already_running(
    harness_factory,
):
    """The read in flight chose its branches before the sync moved this one.
    Returning there would keep the old PR head off the desk for good."""
    harness = harness_factory(worktree_poll=30.0)

    async def scenario():
        await harness.orch.start()
        gate = asyncio.Event()
        harness.worktrees.blocked_on = gate
        _use_slow_read(harness)
        in_flight = asyncio.create_task(harness.orch.refresh_worktrees())
        await asyncio.sleep(0)
        moved = asyncio.create_task(
            harness.orch.refresh_worktrees(extra_branches={"feat/orders"})
        )
        await asyncio.sleep(0)
        gate.set()
        await in_flight
        await moved
        await harness.orch.stop()
        return harness.worktrees.asked

    assert asyncio.run(scenario()) == {"feat/orders"}


def test_a_second_event_does_not_orphan_the_first_read(harness_factory):
    """Replacing the task would drop the reference to the first, leaving a
    coroutine `stop` cannot cancel. Two agents finishing a PR together is the
    case this feature exists for, so the burst is the normal one."""
    harness = harness_factory(worktree_poll=30.0)

    async def scenario():
        await harness.orch.start()
        gate = asyncio.Event()
        harness.worktrees.blocked_on = gate
        _use_slow_read(harness)
        first = await harness.orch.handle_command({"type": "worktree.refresh"})
        held = harness.orch._event_read
        second = await harness.orch.handle_command({"type": "worktree.refresh"})
        same = harness.orch._event_read is held
        gate.set()
        if harness.orch._event_read is not None:
            await harness.orch._event_read
        await harness.orch.stop()
        return first["ok"], second["ok"], same

    first_ok, second_ok, same = asyncio.run(scenario())
    assert first_ok and second_ok
    # The second is absorbed by the first rather than replacing it.
    assert same


def test_an_event_naming_a_branch_is_not_absorbed_by_one_in_flight(harness_factory):
    """The read in flight began before the write, so it cannot hold its result."""
    harness = harness_factory(worktree_poll=30.0)

    async def scenario():
        await harness.orch.start()
        gate = asyncio.Event()
        harness.worktrees.blocked_on = gate
        _use_slow_read(harness)
        settled = harness.worktrees.reads
        await harness.orch.handle_command({"type": "worktree.refresh"})
        held = harness.orch._event_read
        await harness.orch.handle_command(
            {"type": "worktree.refresh", "project": PROJECT, "branch": "feat/orders"}
        )
        replaced = harness.orch._event_read is not held
        gate.set()
        assert harness.orch._event_read is not None
        await harness.orch._event_read
        await harness.orch.stop()
        return replaced, held.done(), harness.worktrees.reads - settled

    replaced, held_done, reads = asyncio.run(scenario())
    assert replaced and held_done
    assert harness.worktrees.prs_refreshed == [(PROJECT, "feat/orders")]
    assert reads == 2


def test_a_failed_pr_read_still_reads_the_worktrees(harness_factory):
    harness = harness_factory(worktree_poll=30.0)

    def refresh_prs(project, branch):
        raise RuntimeError("gh is broken")

    harness.worktrees.refresh_prs = refresh_prs

    async def scenario():
        await harness.orch.start()
        settled = harness.worktrees.reads
        await harness.orch.handle_command(
            {"type": "worktree.refresh", "project": PROJECT, "branch": "feat/orders"}
        )
        assert harness.orch._event_read is not None
        await harness.orch._event_read
        await harness.orch.stop()
        return harness.worktrees.reads - settled

    assert asyncio.run(scenario()) == 1


def test_a_stop_cancels_the_event_read_a_named_one_replaced(harness_factory):
    """Nothing but the named read holds the one it replaced. The stop lands
    during the PR read, before the named read awaits the one it replaced."""
    harness = harness_factory(worktree_poll=30.0)

    async def refresh_prs(project, branch):
        await asyncio.Event().wait()  # never set

    harness.worktrees.refresh_prs = refresh_prs

    async def scenario():
        await harness.orch.start()
        harness.worktrees.blocked_on = asyncio.Event()  # never set
        _use_slow_read(harness)
        await harness.orch.handle_command({"type": "worktree.refresh"})
        held = harness.orch._event_read
        await harness.orch.handle_command(
            {"type": "worktree.refresh", "project": PROJECT, "branch": "feat/orders"}
        )
        await asyncio.sleep(0)
        await harness.orch.stop()
        await asyncio.sleep(0)
        # Checked inside the loop: ``asyncio.run`` cancels what is left anyway.
        return held is not None and held.cancelled()

    assert asyncio.run(scenario())


def test_the_poll_asks_only_about_the_branches_on_the_desk(harness):
    """The read is narrowed to what the desk names.

    GitHub charges by node count, so asking about every branch in every project
    is what spends the budget. The desk is the set the user is working on.
    """
    harness.add_task("NORT-7", branch="feat/orders")

    async def scenario():
        await harness.orch.start()
        await harness.orch._add_to_desk("task:northwind/NORT-7")
        with harness.orch.notices.subscribe():
            await asyncio.sleep(0.05)
        await harness.orch.stop()
        return harness.worktrees.asked

    assert asyncio.run(scenario()) == {"feat/orders"}


def test_the_desk_survives_a_restart_on_the_state_database(store, tmp_path):
    """The PoC, end to end: the desk is a table and a restart reads it back."""
    from mael_domain.desk_store import SqliteDeskStore
    from mael_domain.state_db.migrate import open_state_db

    db = open_state_db(tmp_path / "state.db")
    run(db.migrate())
    desk = SqliteDeskStore(db)

    async def scenario(harness):
        async with harness.client() as api:
            await api.post("/api/desk", {"id": "task:northwind/NORT-7"})

    first = Harness(store, desk=desk)
    first.add_task("NORT-7")
    run(scenario(first))

    # A restart reads the table, not the world it no longer has.
    second = Harness(store, desk=desk)

    async def read_back():
        async with second.client() as api:
            return await api.get_json("/api/desk")

    assert [e["id"] for e in run(read_back())["desk"]] == ["task:northwind/NORT-7"]
    db.close()


# --- the milestone ledger ----------------------------------------------------


def end_turn(cost: float = 0.0, tokens: int = 0) -> dict:
    """The ``result`` that closes a turn, as the host streams one."""
    return {
        "type": "result",
        "total_cost_usd": cost,
        "usage": {"input_tokens": tokens, "output_tokens": 0},
    }


async def recorded(harness, count: int, timeout: float = 2.0) -> list[dict]:
    """The ledger once it holds ``count`` rows.

    The write happens after the normaliser's events are published, so a test
    that waited on a world notice could read the ledger a beat too early. It
    waits on the ledger itself instead.
    """
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        rows = await harness.orch.milestones.list()
        if len(rows) >= count:
            return rows
        if asyncio.get_running_loop().time() > deadline:
            raise TimeoutError(f"ledger never reached {count} rows; held {rows!r}")
        await asyncio.sleep(0.01)


def test_a_milestone_tag_writes_a_ledger_row_with_the_agents_totals(harness):
    """The write the normaliser cannot do itself: it is a pure function.

    The figures come off the world, where the poll and the stream have both
    put them, so the snapshot says what the agent had spent when it wrote the
    marker.
    """
    harness.daemon.rows["ag1"] = agent_row(
        cost="1.2500",
        tokens=40_000,
        subagent_tokens={"total": 15_000},
    )

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>built</milestone>"))
                # The snapshot waits for the declaring turn to end.
                harness.daemon.push("ag1", end_turn(cost=1.25))
                return await recorded(harness, 1)

    [row] = run(scenario())
    assert row["name"] == "built"
    assert row["recognised"] is True
    assert row["own_total"] == 40_000
    assert row["sub_total"] == 15_000
    assert row["cost_usd"] == 1.25


def test_a_second_milestone_records_what_the_stage_between_them_cost(harness):
    """The question the ledger exists to answer: where did the burn go."""
    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>planned</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=1.0))
                await recorded(harness, 1)
                harness.daemon.rows["ag1"] = agent_row(cost="3.5000", tokens=90_000)
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda b: b["totalTokens"] == 90_000,
                )
                harness.daemon.push("ag1", tag_event("<milestone>built</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=3.5))
                return await recorded(harness, 2)

    rows = run(scenario())
    assert [r["name"] for r in rows] == ["planned", "built"]
    assert rows[1]["own_delta"] == 80_000
    assert rows[1]["cost_delta"] == 2.5


def test_a_milestone_counts_the_turn_that_declared_it(harness):
    """The stage's own turn is usually its most expensive one.

    An agent writes `<milestone>built</milestone>` at the end of the work, on
    an ``assistant`` event. The turn's tokens only land on the world when its
    ``result`` arrives, a moment later — so a snapshot taken when the tag is
    read would miss the whole turn and push it onto the next stage.
    """
    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>built</milestone>"))
                harness.daemon.push(
                    "ag1",
                    {
                        "type": "result",
                        "total_cost_usd": 2.5,
                        "usage": {"input_tokens": 30_000, "output_tokens": 0},
                    },
                )
                return await recorded(harness, 1)

    [row] = run(scenario())
    # 10,000 from the row the world was seeded with, plus the 30,000 this
    # turn spent. A snapshot taken at the tag would read 10,000.
    assert row["own_total"] == 40_000
    assert row["cost_usd"] == 2.5


def test_a_milestone_from_an_agent_the_world_does_not_know_writes_nothing(harness):
    """There are no totals to snapshot, so the guard is silence, not a crash.

    Without a test the failure is invisible: if the world lookup ever changed
    shape, milestones would stop being recorded and the ledger would simply
    stay empty, which reads the same as "nobody wrote one".
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                # A stream for an agent the world never adopted.
                harness.daemon.push("ghost", tag_event("<milestone>built</milestone>"))
                harness.daemon.push("ghost", end_turn(cost=1.0))
                harness.daemon.push("ag1", tag_event("Working."))
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda b: b["lastMessage"] == "Working.",
                )
                return await harness.orch.milestones.list()

    assert run(scenario()) == []


def test_a_message_with_no_milestone_writes_nothing(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("Just working."))
                # The message lands as a transcript item; the ledger stays empty.
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda b: b["lastMessage"] == "Just working.",
                )
                return await harness.orch.milestones.list()

    assert run(scenario()) == []


PR_URL = "https://github.com/o/r/pull/118"


def prs_of(harness, task_id: str = "NORT-7") -> list[tuple[int, str]]:
    """The task's Registered PRs as the world carries them to the card."""
    task = harness.orch.world["tasks"][f"{PROJECT}/{task_id}"]
    return [(pr["number"], pr["url"]) for pr in task["prs"]]


def an_agent_on_a_task(harness, *, backlog=(), **task_fields) -> None:
    harness.add_task("NORT-7", session=session_of("NORT-7"), **task_fields)
    session = session_of("NORT-7")
    harness.daemon.rows["ag1"] = agent_row(session=session)
    harness.daemon.backlog["ag1"] = list(backlog)


async def then_settled(harness, api, stream) -> None:
    """Push one more message and wait for it: ag1's stream runs in order."""
    harness.daemon.push("ag1", tag_event("Working."))
    await settled(
        stream,
        api,
        "agent",
        "/api/agents/ag1",
        lambda b: b["lastMessage"] == "Working.",
    )


def test_a_pr_link_tag_registers_the_pr_on_the_agents_task(harness):
    an_agent_on_a_task(harness)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1", tag_event(f'<link rel="gh-pr">{PR_URL}</link>')
                )
                await wait_until(lambda: prs_of(harness))
                await wait_until(lambda: harness.worktrees.prs_refreshed)

    run(scenario())
    assert prs_of(harness) == [(118, PR_URL)]
    # Read at once, so the PR watch's first event lands within a read.
    assert harness.worktrees.prs_refreshed == [(PROJECT, "feat/orders")]


def test_a_replayed_pr_link_registers_on_a_task_with_none(harness):
    """A tag written while the server was down arrives only in the backlog."""
    an_agent_on_a_task(
        harness, backlog=[tag_event(f'<link rel="gh-pr">{PR_URL}</link>')]
    )

    async def scenario():
        async with harness.client():
            await wait_until(lambda: prs_of(harness))

    run(scenario())
    assert prs_of(harness) == [(118, PR_URL)]
    # A replayed tag is history: the poll reads it, not an after-write read.
    assert harness.worktrees.prs_refreshed == []


def test_a_replayed_pr_link_does_not_add_to_a_registration(harness):
    """A later `link-pr` must survive a restart that re-reads an older tag."""
    an_agent_on_a_task(
        harness,
        backlog=[tag_event(f'<link rel="gh-pr">{PR_URL}</link>')],
    )
    run(
        model.register_pr(
            harness.store, PROJECT, "NORT-7", 120, "https://github.com/o/r/pull/120"
        )
    )

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await then_settled(harness, api, stream)

    run(scenario())
    assert prs_of(harness) == [(120, "https://github.com/o/r/pull/120")]


def test_a_live_pr_link_adds_to_an_earlier_registration(harness):
    an_agent_on_a_task(harness)
    run(model.register_pr(harness.store, PROJECT, "NORT-7", 99, "u99"))

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1", tag_event(f'<link rel="gh-pr">{PR_URL}</link>')
                )
                await wait_until(lambda: len(prs_of(harness)) == 2)

    run(scenario())
    assert prs_of(harness) == [(99, "u99"), (118, PR_URL)]


def test_a_free_agents_pr_link_registers_nothing(harness):
    harness.add_task("NORT-7")
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event('<link rel="gh-pr">118</link>'))
                await then_settled(harness, api, stream)

    run(scenario())
    assert prs_of(harness) == []


def test_a_withdrawn_pr_link_unlinks_the_registered_pr(harness):
    an_agent_on_a_task(harness)
    run(model.register_pr(harness.store, PROJECT, "NORT-7", 118, PR_URL))

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1", tag_event('<link rel="gh-pr" withdrawn>118</link>')
                )
                await wait_until(lambda: not prs_of(harness))

    run(scenario())


def test_a_replayed_withdrawn_pr_link_withdraws_nothing(harness):
    """A replayed tag is history: a later push may have made the PR ready."""
    an_agent_on_a_task(
        harness, backlog=[tag_event('<link rel="gh-pr" withdrawn>118</link>')]
    )
    run(model.register_pr(harness.store, PROJECT, "NORT-7", 118, PR_URL))

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await then_settled(harness, api, stream)

    run(scenario())
    assert prs_of(harness) == [(118, PR_URL)]


def test_a_withdrawn_link_to_another_pr_withdraws_nothing(harness):
    an_agent_on_a_task(harness)
    run(model.register_pr(harness.store, PROJECT, "NORT-7", 120, "u120"))

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1", tag_event('<link rel="gh-pr" withdrawn>118</link>')
                )
                await then_settled(harness, api, stream)

    run(scenario())
    assert prs_of(harness) == [(120, "u120")]


def test_a_free_agents_withdrawn_pr_link_withdraws_nothing(harness):
    harness.add_task("NORT-7")
    run(model.register_pr(harness.store, PROJECT, "NORT-7", 118, PR_URL))
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1", tag_event('<link rel="gh-pr" withdrawn>118</link>')
                )
                await then_settled(harness, api, stream)

    run(scenario())
    assert prs_of(harness) == [(118, PR_URL)]


def milestone_items(harness) -> list[dict]:
    """Every milestone bar in ag1's transcript."""
    return [
        item
        for item in harness.orch.transcript_log("ag1").items
        if item["type"] == "milestone"
    ]


def test_a_milestone_also_appends_a_transcript_bar_carrying_the_stages_delta(harness):
    """The reading the ledger exists to give, on the surface that shows the run.

    The bar says what the *stage* cost, not the running total: the delta is
    the figure that answers "where did the burn go". It comes off the ledger
    write, so one arithmetic feeds both the CLI and the UI.
    """
    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>planned</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=1.0))
                await recorded(harness, 1)
                harness.daemon.rows["ag1"] = agent_row(
                    cost="3.5000", tokens=90_000, subagent_tokens={"total": 5_000}
                )
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda b: b["totalTokens"] == 90_000,
                )
                harness.daemon.push("ag1", tag_event("<milestone>built</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=3.5))
                await recorded(harness, 2)
                return milestone_items(harness)

    first, second = run(scenario())
    assert first["name"] == "planned"
    assert first["recognised"] is True
    assert second["name"] == "built"
    assert second["deltaTokens"] == 85_000
    assert second["costDelta"] == 2.5


def test_the_milestone_bar_lands_after_the_turn_that_declared_it(harness):
    """A bar drawn at the tag would sit before the work it prices.

    The tag rides an ``assistant`` event; the turn's tokens only reach the
    world on its ``result``. So the bar appends on the result, which puts it
    below the message that carried the marker.
    """
    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1", tag_event("Done.\n\n<milestone>built</milestone>")
                )
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda b: b["lastMessage"] == "Done.",
                )
                # The tag alone must not draw a bar: the result has not landed.
                before = milestone_items(harness)
                harness.daemon.push("ag1", end_turn(cost=1.0))
                await recorded(harness, 1)
                types = [i["type"] for i in harness.orch.transcript_log("ag1").items]
                return before, types

    before, types = run(scenario())
    assert before == []
    assert types.index("milestone") > types.index("message")


def test_an_unrecognised_milestone_name_draws_a_bar_that_says_so(harness):
    """Never dropped, never lit: a name the flow does not declare is shown flagged."""
    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>deployed</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=1.0))
                await recorded(harness, 1)
                return milestone_items(harness)

    [item] = run(scenario())
    assert item["name"] == "deployed"
    assert item["recognised"] is False


def test_the_milestones_route_serves_the_agents_stages(harness):
    """The card must still report once the transcript window has rolled.

    The route reads the ledger through ``build_cost_report``, the same pure
    function ``mael agent cost`` prints, so the two readers cannot disagree.
    """
    harness.daemon.rows["ag1"] = agent_row(cost="1.2500", tokens=40_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>built</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=1.25))
                await recorded(harness, 1)
                return await api.get_json("/api/agents/ag1/milestones")

    body = run(scenario())
    [stage] = body["stages"]
    assert stage["name"] == "built"
    assert stage["delta_tokens"] == 40_000
    assert stage["cost_delta"] == 1.25


def test_the_milestones_route_serves_an_empty_ledger_as_no_stages(harness):
    """Most agents reach no stage. The card draws nothing, so the route must
    say "none" rather than 404: an absent ledger is not an unknown agent.

    An id the world does not know reads the same way, because the route asks
    the ledger rather than the world. The fake server matches it.
    """
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                return (
                    await api.get_json("/api/agents/ag1/milestones"),
                    await api.get_json("/api/agents/nobody/milestones"),
                )

    known, unknown = run(scenario())
    assert known["stages"] == []
    assert unknown["stages"] == []
    assert unknown["agent_id"] == "nobody"


def test_a_replayed_milestone_is_not_recorded_twice(harness):
    """A restart re-reads the host's window from the start.

    The marker was recorded by the run that first read it. The ledger keys on
    an ordinal rather than on the marker, so recording it again appends a
    second row whose delta is 0 — and the card, which shows the last stage,
    would then report a stage that cost nothing.
    """
    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)
    harness.daemon.backlog["ag1"] = [
        tag_event("<milestone>built</milestone>"),
        end_turn(cost=1.0),
    ]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                # The marker's own message lands as an item, so the backlog is
                # replayed by the time the transcript holds it.
                await wait_until(
                    lambda: any(
                        i["type"] == "message"
                        for i in harness.orch.transcript_log("ag1").items
                    )
                )
                return await harness.orch.milestones.list(), milestone_items(harness)

    rows, items = run(scenario())
    assert rows == []
    assert items == []


# --- the PR watch ------------------------------------------------------------


def a_pr(state: str, head: str = "aaa1111", **over) -> PrStatus:
    fields = {
        "number": 118,
        "commits": 1,
        "url": PR_URL,
        "state": state,
        "is_draft": False,
        "head_oid": head,
        "checks_seen": True,
    }
    fields.update(over)
    return PrStatus(**fields)


class ScriptedPrs:
    """A ``get_open_prs`` stand-in: ``answer`` is GitHub's current word."""

    def __init__(self, answer: dict[str, PrStatus]) -> None:
        self.answer = answer
        self.reads = 0

    async def __call__(self, _path: Path, branches: set[str]):
        self.reads += 1
        return {b: pr for b, pr in self.answer.items() if b in branches}


def a_watched_pr(harness, state: str = "ci-running", **task_fields) -> ScriptedPrs:
    """ag1 on NORT-7, whose Registered PR is #118 on the worktree's branch."""
    an_agent_on_a_task(harness, **task_fields)
    run(model.register_pr(harness.store, PROJECT, "NORT-7", 118, PR_URL))
    prs = ScriptedPrs({"feat/orders": a_pr(state)})
    harness.worktrees.prs = PrStateCache(read=prs)
    return prs


def events_said(harness, agent_id: str = "ag1") -> list[str]:
    """The External event types said to ``agent_id``, in order."""
    return [
        event.type
        for c in said(harness)
        if c["id"] == agent_id and (event := parse_external_event(c["text"]))
    ]


def test_a_moving_pr_tells_the_agent_on_its_task(harness):
    """No client watches, so this also proves the poll ticks for a recipient."""
    prs = a_watched_pr(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            prs.answer = {"feat/orders": a_pr("ci-failed")}
            await wait_until(lambda: len(events_said(harness)) == 2)
            reads = prs.reads
            await wait_until(lambda: prs.reads >= reads + 3)

    run(scenario())
    assert events_said(harness) == ["pr.watching", "pr.checks_failed"]
    failed = parse_external_event(said(harness)[-1]["text"])
    assert failed is not None
    assert failed.attrs == {"pr": "118", "head": "aaa1111"}


def test_a_pr_event_the_host_refused_is_sent_again_once(harness):
    """A refused tell leaves the PR due, and the next answered poll sends the
    news once.
    """
    prs = a_watched_pr(harness)
    harness.daemon.replies["say"] = [{"error": "agent daemon not reachable"}]

    async def scenario():
        async with harness.client():
            await wait_until(lambda: len(said(harness)) == 2)
            # More polls: an event that an agent took is not sent again.
            await asyncio.sleep(0.1)
            prs.answer = {"feat/orders": a_pr("ci-failed")}
            await wait_until(lambda: len(said(harness)) == 3)

    run(scenario())
    # The refused tell, the one the agent took, then the next news.
    assert events_said(harness) == ["pr.watching", "pr.watching", "pr.checks_failed"]


def test_a_refused_pr_event_does_not_send_the_event_before_it_again(harness):
    """One read can be two events. The ledger moves past the one an agent took."""
    a_watched_pr(harness, "ci-failed")
    harness.daemon.replies["say"] = [{"ok": True}, {"error": "not reachable"}]

    async def scenario():
        async with harness.client():
            await wait_until(lambda: len(said(harness)) == 3)
            await asyncio.sleep(0.1)

    run(scenario())
    assert events_said(harness) == [
        "pr.watching",
        "pr.checks_failed",
        "pr.checks_failed",
    ]


def test_a_free_agent_and_another_tasks_agent_hear_nothing(harness):
    prs = a_watched_pr(harness)
    harness.add_task("NORT-8", session=session_of("NORT-8"))
    harness.daemon.rows["ag2"] = agent_row("ag2", session=session_of("NORT-8"))
    harness.daemon.rows["ag3"] = agent_row("ag3")
    nort7 = session_of("NORT-7")
    harness.daemon.rows["ag1.1"] = agent_row("ag1.1", parent="ag1", session=nort7)
    harness.daemon.rows["ag4"] = agent_row("ag4", state="exited", session=nort7)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(lambda: len(events_said(harness)) == 2)

    run(scenario())
    assert {c["id"] for c in said(harness)} == {"ag1"}


@pytest.mark.parametrize("ending", ["merged", "closed"])
def test_the_poll_stops_for_a_pr_that_is_done(harness, ending):
    """With no browser, only an agent waiting on PR news keeps the poll
    reading. A merged or closed PR has no more news, and every read spends
    GitHub quota."""
    prs = a_watched_pr(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            prs.answer = {"feat/orders": a_pr("merged")} if ending == "merged" else {}
            reads = prs.reads
            await wait_until(lambda: prs.reads > reads)
            settled = prs.reads
            await asyncio.sleep(0.2)
            return prs.reads - settled

    assert run(scenario()) == 0


def test_a_pr_registered_after_its_read_is_told_from_the_cache(harness_factory):
    """create-pr reads the PR before the notebook names it, so the task's
    agent gains a recipient with nothing left to read."""
    harness = harness_factory(worktree_poll=60.0)
    an_agent_on_a_task(harness)
    prs = ScriptedPrs({"feat/orders": a_pr("ci-running")})
    harness.worktrees.prs = PrStateCache(read=prs)

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/agents/ag1", lambda b: b["taskId"])
            await api.post(
                "/api/worktrees/refresh", {"project": PROJECT, "branch": "feat/orders"}
            )
            await wait_until(lambda: harness.worktrees.prs.get(PROJECT, "feat/orders"))
            await asyncio.sleep(0.1)  # the refresh's own worktree read
            reads = prs.reads
            await model.register_pr(harness.store, PROJECT, "NORT-7", 118, PR_URL)
            harness.version += 1
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            return prs.reads - reads

    assert run(scenario()) == 0


def test_a_refresh_after_a_write_tells_without_waiting_for_the_poll(harness_factory):
    harness = harness_factory(worktree_poll=60.0)
    a_watched_pr(harness, state="ci-failed")

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/agents/ag1", lambda b: b["taskId"])
            assert events_said(harness) == []
            await api.post(
                "/api/worktrees/refresh", {"project": PROJECT, "branch": "feat/orders"}
            )
            await wait_until(lambda: len(events_said(harness)) == 2)

    run(scenario())
    assert events_said(harness) == ["pr.watching", "pr.checks_failed"]


def test_the_ledger_outlives_the_server(store, tmp_path):
    """A restart repeats no transition, and tells one made while it was down."""
    from mael_domain.state_db.migrate import open_state_db

    db = open_state_db(tmp_path / "state.db")
    run(db.migrate())

    first = Harness(store, pr_ledger=SqlitePrLedgerStore(db))
    prs = a_watched_pr(first, state="ci-failed")

    async def told(harness, count: int):
        async with harness.client():
            await wait_until(lambda: len(events_said(harness)) >= count)
            await asyncio.sleep(0.1)  # five polls: room for a repeat to show

    try:
        run(told(first, 2))
        assert events_said(first) == ["pr.watching", "pr.checks_failed"]

        # The PR merges while no server runs.
        prs.answer = {"feat/orders": a_pr("merged")}
        second = Harness(store, pr_ledger=SqlitePrLedgerStore(db))
        second.daemon.rows["ag1"] = first.daemon.rows["ag1"]
        second.worktrees.prs = PrStateCache(read=prs)
        run(told(second, 1))
        assert events_said(second) == ["pr.merged"]
    finally:
        db.close()


# --- the compaction request ---------------------------------------------------


COMPACT_TAG = 'Gates pass.\n\n<compact-session min-tokens="200k">'


def compact_boundary(pre: int, post: int) -> dict:
    """The event that says a compact finished, as the host streams one."""
    return {
        "type": "system",
        "subtype": "compact_boundary",
        "compact_metadata": {
            "trigger": "manual",
            "pre_tokens": pre,
            "post_tokens": post,
        },
    }


def compact_failed(error: str) -> dict:
    """The status event that says the harness refused a compact."""
    return {
        "type": "system",
        "subtype": "status",
        "status": None,
        "compact_result": "failed",
        "compact_error": error,
    }


def said_texts(harness) -> list[str | ExternalEvent]:
    """Each turn said to ag1: an External event, or ``/compact`` as written."""
    return [
        parse_external_event(c["text"]) or c["text"]
        for c in harness.daemon.calls
        if c["cmd"] == "say"
    ]


COMPACTED = ExternalEvent(
    ORCHESTRATOR,
    SESSION_COMPACTED,
    {"pre": "312k", "post": "41k"},
    "Session compacted from 312k to 41k tokens. Continue.",
)


def not_compacted(reason: str, body: str) -> ExternalEvent:
    return ExternalEvent(ORCHESTRATOR, SESSION_NOT_COMPACTED, {"reason": reason}, body)


async def after_message(harness, text: str) -> None:
    """Push one more message and wait for it: what came before is handled."""
    harness.daemon.push("ag1", tag_event(text))
    await wait_until(
        lambda: any(
            i["type"] == "message" and i["markdown"] == text
            for i in harness.orch.transcript_log("ag1").items
        )
    )


def ask_to_compact(harness, tag: str, *after: dict) -> list[str]:
    """The agent writes ``tag`` and ends its turn; what the orchestrator said."""

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(tag))
                harness.daemon.push("ag1", end_turn())
                for event in after:
                    harness.daemon.push("ag1", event)
                await after_message(harness, "Continuing.")
                return said_texts(harness)

    return run(scenario())


def test_a_session_below_the_threshold_is_not_compacted(harness):
    harness.daemon.rows["ag1"] = agent_row(context_tokens=123_400)

    assert ask_to_compact(harness, COMPACT_TAG) == [
        not_compacted(
            "below-threshold",
            "Session only 123k tokens (minimum 200k), no compaction occurred. "
            "Continue.",
        )
    ]


def test_a_session_over_the_threshold_compacts_once_its_turn_ends(harness):
    """Not on the marker: the turn's last reading and an idle agent come at
    ``result``."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(COMPACT_TAG))
                await after_message(harness, "Still in the turn.")
                before = said_texts(harness)
                harness.daemon.push("ag1", end_turn())
                await wait_until(lambda: said_texts(harness) != [])
                return before, said_texts(harness)

    before, after = run(scenario())
    assert before == []
    assert after == ["/compact"]


def test_a_request_with_no_threshold_compacts_whatever_the_size(harness):
    harness.daemon.rows["ag1"] = agent_row(context_tokens=5_000)

    assert ask_to_compact(harness, "<compact-session>") == ["/compact"]


def test_a_request_body_focuses_the_compact(harness):
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)
    tag = '<compact-session min-tokens="200k">Keep the PR number</compact-session>'

    assert ask_to_compact(harness, tag) == ["/compact Keep the PR number"]


def test_an_unreadable_threshold_says_so_and_does_not_compact(harness):
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    assert ask_to_compact(harness, '<compact-session min-tokens="lots">') == [
        not_compacted(
            "invalid-threshold",
            'Could not read min-tokens="lots", no compaction occurred. Continue.',
        )
    ]


@pytest.mark.parametrize(
    ("after", "reply"),
    [
        (
            [compact_boundary(312_400, 41_000), end_turn()],
            COMPACTED,
        ),
        # Too short a conversation: the harness says so, and no boundary comes.
        (
            [compact_failed("Not enough messages to compact."), end_turn()],
            not_compacted(
                "refused",
                "Compaction did not occur: Not enough messages to compact. Continue.",
            ),
        ),
    ],
    ids=["compacted", "refused"],
)
def test_the_agent_is_told_how_the_compact_went(harness, after, reply):
    """The reply always comes, so an unattended agent carries on."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    assert ask_to_compact(harness, COMPACT_TAG, *after) == ["/compact", reply]


def test_a_turn_queued_ahead_of_the_compact_does_not_settle_it(harness):
    """Its `result` lands while the compact waits, and says nothing about it."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    assert ask_to_compact(
        harness, COMPACT_TAG, end_turn(), compact_boundary(312_000, 41_000)
    ) == [
        "/compact",
        COMPACTED,
    ]


def test_a_compact_nobody_asked_for_gets_no_reply(harness):
    """An autocompact, or one from the UI's button: the agent did not ask."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", compact_boundary(312_000, 41_000))
                harness.daemon.push("ag1", end_turn())
                await after_message(harness, "Continuing.")
                return said_texts(harness)

    assert run(scenario()) == []


@pytest.mark.parametrize(
    ("tokens", "compacts"), [(199_999, False), (200_000, True)], ids=["under", "at"]
)
def test_the_threshold_is_the_least_a_session_compacts_at(harness, tokens, compacts):
    harness.daemon.rows["ag1"] = agent_row(context_tokens=tokens)

    said = ask_to_compact(harness, COMPACT_TAG)
    assert (said == ["/compact"]) is compacts


def test_a_request_whose_turn_ends_after_a_restart_is_answered(harness):
    """The marker is in the backlog, but the turn ends live: the agent waits."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)
    harness.daemon.backlog["ag1"] = [tag_event(COMPACT_TAG)]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await after_message(harness, "Still in the turn.")
                harness.daemon.push("ag1", end_turn())
                await wait_until(lambda: said_texts(harness) != [])
                return said_texts(harness)

    assert run(scenario()) == ["/compact"]


def test_a_replayed_compaction_request_does_nothing(harness):
    """The run that first read it acted on it, so the next live turn end
    does not act on it again."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)
    harness.daemon.backlog["ag1"] = [tag_event(COMPACT_TAG), end_turn()]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", end_turn())
                await after_message(harness, "Continuing.")
                return said_texts(harness)

    assert run(scenario()) == []


# --- the compaction hold ------------------------------------------------------


async def comment(api) -> dict:
    """Tell the worktree an External event; the reply's ``agentIds`` and ``refused``."""
    reply = await api.post(
        "/api/worktrees/northwind-alpha/comments", {"comments": [CHANGE_COMMENT]}
    )
    assert reply.status == 200, reply.body
    return reply.body


def commented() -> ExternalEvent:
    event = parse_external_event(COMMENT_TEXT)
    assert event is not None
    return event


def test_an_event_told_while_a_request_waits_follows_the_compact(harness):
    """Told between the marker and the turn end, it would take the turn first."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(COMPACT_TAG))
                await after_message(harness, "Still in the turn.")
                told = await comment(api)
                held = said_texts(harness)
                harness.daemon.push("ag1", end_turn())
                harness.daemon.push("ag1", compact_boundary(312_000, 41_000))
                await wait_until(lambda: len(said_texts(harness)) == 3)
                return told, held, said_texts(harness)

    told, held, after = run(scenario())
    # Held counts as delivered: the release delivers it.
    assert told == {"agentIds": ["ag1"], "refused": []}
    assert held == []
    assert after == ["/compact", COMPACTED, commented()]


def test_an_event_told_after_a_replayed_request_follows_the_compact(harness):
    """The marker is in the backlog and the turn ends live: the window is the same."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)
    harness.daemon.backlog["ag1"] = [tag_event(COMPACT_TAG)]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await after_message(harness, "Still in the turn.")
                await comment(api)
                held = said_texts(harness)
                harness.daemon.push("ag1", end_turn())
                harness.daemon.push("ag1", compact_boundary(312_000, 41_000))
                await wait_until(lambda: len(said_texts(harness)) == 3)
                return held, said_texts(harness)

    held, after = run(scenario())
    assert held == []
    assert after == ["/compact", COMPACTED, commented()]


def test_a_request_below_the_threshold_releases_what_it_held(harness):
    harness.daemon.rows["ag1"] = agent_row(context_tokens=123_400)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(COMPACT_TAG))
                await after_message(harness, "Still in the turn.")
                await comment(api)
                harness.daemon.push("ag1", end_turn())
                await wait_until(lambda: len(said_texts(harness)) == 2)
                return said_texts(harness)

    [reply, event] = run(scenario())
    assert reply.attrs == {"reason": "below-threshold"}
    assert event == commented()


def test_resume_and_compact_holds_events_until_the_agent_is_told(harness):
    harness.daemon.rows["ag1"] = agent_row(state="exited(1)", context_tokens=312_000)

    async def scenario():
        async with harness.client() as api:
            assert (await api.get_json("/api/agents/ag1"))["state"] == "exited"
            # Replayed by the new life's attach: once read, the watch is live.
            harness.daemon.backlog["ag1"] = [tag_event("Before the exit.")]
            op = await operated(api, "/api/agents/ag1/resume", {"compact": True})
            await replayed(api, "Before the exit.")
            await comment(api)
            held = said_texts(harness)
            harness.daemon.push("ag1", compact_boundary(312_000, 41_000))
            harness.daemon.push("ag1", end_turn())
            await wait_until(lambda: len(said_texts(harness)) == 2)
            return op, held, said_texts(harness)

    op, held, after = run(scenario())
    assert op["state"] == "done"
    (sent,) = [c for c in harness.daemon.calls if c["cmd"] == "resume"]
    assert sent["text"] == "/compact"
    assert held == []
    assert after == [COMPACTED, commented()]


def test_a_compact_the_user_asked_for_holds_events_and_gets_no_reply(harness):
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    async def scenario():
        async with harness.client() as api:
            await transcript_of(api)
            await api.post("/api/agents/ag1/say", {"text": "/compact Keep the PR"})
            await comment(api)
            held = said_texts(harness)
            harness.daemon.push("ag1", compact_boundary(312_000, 41_000))
            harness.daemon.push("ag1", end_turn())
            await wait_until(lambda: len(said_texts(harness)) == 2)
            return held, said_texts(harness)

    held, after = run(scenario())
    assert held == ["/compact Keep the PR"]
    assert after == ["/compact Keep the PR", commented()]


def test_a_say_that_compacts_first_sends_the_message_after_the_compact(harness):
    """**Compact first**: the message is the first turn after the compaction,
    and an event told meanwhile waits behind it."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)

    async def scenario():
        async with harness.client() as api:
            await transcript_of(api)
            reply = await api.post(
                "/api/agents/ag1/say", {"text": "Next part.", "compact": True}
            )
            await comment(api)
            held = said_texts(harness)
            harness.daemon.push("ag1", compact_boundary(312_000, 41_000))
            harness.daemon.push("ag1", end_turn())
            await wait_until(lambda: len(said_texts(harness)) == 3)
            return reply, held, said_texts(harness)

    reply, held, after = run(scenario())
    assert reply.status == 200
    assert held == ["/compact"]
    assert after == ["/compact", "Next part.", commented()]


def test_a_say_whose_compact_is_refused_still_sends_the_message_once(harness):
    """The reply is the message's: a refusal would make the user send it again."""
    harness.daemon.rows["ag1"] = agent_row(context_tokens=312_000)
    harness.daemon.replies["say"] = [{"error": "agent daemon not reachable"}]

    async def scenario():
        async with harness.client() as api:
            await transcript_of(api)
            return await api.post(
                "/api/agents/ag1/say", {"text": "Next part.", "compact": True}
            )

    assert run(scenario()).status == 200
    assert said_texts(harness) == ["/compact", "Next part."]


def test_a_resume_that_compacts_gives_its_text_after_the_compact(harness):
    harness.daemon.rows["ag1"] = agent_row(state="exited(1)", context_tokens=312_000)

    async def scenario():
        async with harness.client() as api:
            await api.get_json("/api/agents/ag1")
            harness.daemon.backlog["ag1"] = [tag_event("Before the exit.")]
            op = await operated(
                api, "/api/agents/ag1/resume", {"compact": True, "text": "Go on."}
            )
            await replayed(api, "Before the exit.")
            held = said_texts(harness)
            harness.daemon.push("ag1", compact_boundary(312_000, 41_000))
            harness.daemon.push("ag1", end_turn())
            await wait_until(lambda: len(said_texts(harness)) == 1)
            return op, held, said_texts(harness)

    op, held, after = run(scenario())
    assert op["state"] == "done"
    (sent,) = [c for c in harness.daemon.calls if c["cmd"] == "resume"]
    assert sent["text"] == "/compact"
    # The message is the turn: no "compacted, continue" turn ahead of it.
    assert (held, after) == ([], ["Go on."])


def test_a_resume_with_an_image_says_the_text_and_the_image(harness, images):
    """A spawn takes text only, so the message goes as a say after it."""
    harness.daemon.rows["ag1"] = agent_row(state="exited(1)")

    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/attachments", data=_upload()) as raw:
                url = (await raw.json())["url"]
            await api.get_json("/api/agents/ag1")
            op = await operated(
                api,
                "/api/agents/ag1/resume",
                {
                    "text": "See [File: a.json, 8 B]({{MAEL_TASK_DIR}}/images/t1/a.json)",
                    "attachments": [{"url": url}],
                },
            )
            await wait_until(lambda: len(said(harness)) == 1)
            return op

    assert run(scenario())["state"] == "done"
    (sent,) = [c for c in harness.daemon.calls if c["cmd"] == "resume"]
    [say] = said(harness)
    assert "text" not in sent
    # A ref expands to a path the agent can read, as a say's does.
    assert (
        say["text"] == f"See [File: a.json, 8 B]({images}/{PROJECT}/images/t1/a.json)"
    )
    assert [Path(a["path"]).name for a in say["attachments"]] == ["shot.png"]


def test_an_exit_drops_the_hold_and_what_it_held(harness):
    """A held event for an exited agent would be refused; the next life hears
    events at once."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            await transcript_of(api)
            await api.post("/api/agents/ag1/say", {"text": "/compact"})
            await comment(api)
            harness.daemon.rows["ag1"]["state"] = "exited(1)"
            await harness.orch.refresh_agents()
            after_exit = said_texts(harness)
            harness.daemon.rows["ag1"]["state"] = "idle"
            await harness.orch.refresh_agents()
            await comment(api)
            return after_exit, said_texts(harness)

    after_exit, after_revive = run(scenario())
    assert after_exit == ["/compact"]
    assert after_revive == ["/compact", commented()]


@pytest.mark.parametrize(
    "refuse",
    ["resume", "say"],
    ids=["resume-and-compact", "user-compact"],
)
def test_a_host_that_refuses_the_compact_releases_the_hold(harness, refuse):
    """Else every event waits for the backstop, reported as delivered."""
    state = "exited(1)" if refuse == "resume" else "idle"
    harness.daemon.rows["ag1"] = agent_row(state=state)
    harness.daemon.replies[refuse] = [{"error": "agent ag1 is gone"}]

    async def scenario():
        async with harness.client() as api:
            if refuse == "resume":
                await api.get_json("/api/agents/ag1")
                op = await operated(api, "/api/agents/ag1/resume", {"compact": True})
                assert op["state"] == "refused"
                # The world still says exited, so make it live to hear a tell.
                harness.daemon.rows["ag1"]["state"] = "idle"
                await harness.orch.refresh_agents()
            else:
                await transcript_of(api)
                await api.post("/api/agents/ag1/say", {"text": "/compact"})
            await comment(api)
            return said_texts(harness)

    assert run(scenario())[-1] == commented()


# --- the end-session request --------------------------------------------------


def stopped(harness) -> bool:
    return {"cmd": "stop", "id": "ag1"} in harness.daemon.calls


def test_an_end_session_request_terminates_the_agent_once_its_turn_ends(harness):
    """Not on the marker: the agent may still be writing the turn."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("Done.\n\n<end-session>"))
                await after_message(harness, "Still in the turn.")
                before = stopped(harness)
                harness.daemon.push("ag1", end_turn())
                await wait_until(lambda: stopped(harness))
                operations = await until(
                    api,
                    "/api/operations",
                    lambda b: any(o["state"] == "done" for o in b["operations"]),
                )
                return before, operations["operations"]

    before, operations = run(scenario())
    assert before is False
    # A Terminate operation, as the UI's button runs: not a bare host stop.
    assert [(o["kind"], o["agentId"]) for o in operations] == [("terminate", "ag1")]


def test_an_end_session_request_whose_turn_ends_after_a_restart_terminates(harness):
    """The marker is in the backlog, but the turn ends live."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = [tag_event("<end-session>")]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await after_message(harness, "Still in the turn.")
                harness.daemon.push("ag1", end_turn())
                await wait_until(lambda: stopped(harness))

    run(scenario())


def test_an_end_session_request_outlives_a_lost_stream(harness):
    """A daemon restart ends the stream between the marker and the turn end.

    The server holds the request, so the next watch still terminates the
    agent at the turn end.
    """
    harness.daemon.rows["ag1"] = agent_row()

    def attaches() -> int:
        return len([c for c in harness.daemon.calls if c["cmd"] == "attach"])

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("Done.\n\n<end-session>"))
                await after_message(harness, "Still in the turn.")
                harness.daemon.end_stream("ag1")
                await wait_until(lambda: attaches() == 2)
                harness.daemon.push("ag1", end_turn())
                await wait_until(lambda: stopped(harness))

    run(scenario())


def codex_event(method: str, **params) -> dict:
    """One Codex notification, as the Codex adapter frames it."""
    return {"type": "codex_raw", "method": method, "params": params}


def test_a_codex_turn_end_acts_on_the_markers_its_turn_wrote(harness):
    """The turn end is one signal for both harnesses, not a Claude ``result``."""
    harness.daemon.rows["ag1"] = agent_row(tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push(
                    "ag1",
                    codex_event(
                        "item/completed",
                        threadId="ag1",
                        item={
                            "id": "msg-1",
                            "type": "agentMessage",
                            "text": "Done.\n<milestone>built</milestone>\n<end-session>",
                        },
                    ),
                )
                await after_message(harness, "Still in the turn.")
                before = stopped(harness)
                harness.daemon.push(
                    "ag1",
                    codex_event(
                        "turn/completed",
                        threadId="ag1",
                        turn={"id": "turn-1", "status": "completed"},
                    ),
                )
                [row] = await recorded(harness, 1)
                await wait_until(lambda: stopped(harness))
                return before, row

    before, row = run(scenario())
    assert before is False
    assert row["name"] == "built"


# --- the conditional end -----------------------------------------------------


END_ON_MERGE = 'Pushed.\n\n<end-session on="pr.merged">'
#: The merge body, as `external_event` words it. An armed agent gets none.
[_MERGED], _ = pr_events(a_pr("merged"), None)
NEUTRAL = _MERGED.body


def merged_bodies(harness, agent_id: str = "ag1") -> list[str]:
    """The bodies of each ``pr.merged`` said to ``agent_id``."""
    return [
        event.body
        for c in said(harness)
        if c["id"] == agent_id
        and (event := parse_external_event(c["text"]))
        and event.type == "pr.merged"
    ]


async def stored_end(harness, agent_id: str = "ag1") -> str | None:
    return (await harness.orch.orchestrator_data.read(agent_id)).end_on


async def armed(harness) -> None:
    """ag1 writes a Conditional end live, and the server stores it."""
    harness.daemon.push("ag1", tag_event(END_ON_MERGE))
    harness.daemon.push("ag1", end_turn())
    await after_message(harness, "Waiting.")
    assert (await harness.orch.orchestrator_data.read("ag1")).end_on == "pr.merged"


async def end_cleared(store, agent_id: str = "ag1") -> None:
    """Wait until the merge has taken the agent's Conditional end."""
    async with asyncio.timeout(2):
        while (await store.read(agent_id)).end_on is not None:
            await asyncio.sleep(0.01)


async def idle(harness) -> None:
    """ag1 ends its turn, and the world reads it idle."""
    harness.daemon.push("ag1", end_turn())
    await wait_until(lambda: harness.orch.world["agents"]["ag1"]["state"] == "idle")


def test_a_merge_ends_an_idle_armed_agent_at_once_and_does_not_tell_it(harness):
    prs = a_watched_pr(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            await armed(harness)
            await idle(harness)
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(lambda: stopped(harness))
            return await stored_end(harness)

    assert run(scenario()) is None
    assert merged_bodies(harness) == []


def test_a_merge_ends_an_armed_agent_mid_turn_when_the_turn_ends(harness):
    prs = a_watched_pr(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            await armed(harness)
            await wait_until(
                lambda: harness.orch.world["agents"]["ag1"]["state"] == "processing"
            )
            prs.answer = {"feat/orders": a_pr("merged")}
            await end_cleared(harness.orch.orchestrator_data)
            await asyncio.sleep(0.05)
            before = stopped(harness)
            harness.daemon.push("ag1", end_turn())
            await wait_until(lambda: stopped(harness))
            return before

    assert run(scenario()) is False
    assert merged_bodies(harness) == []


def test_an_older_pr_the_cache_does_not_hold_does_not_hold_back_the_end(harness):
    """The cache holds one PR per branch: an older PR of the task is not open."""
    prs = a_watched_pr(harness)
    run(model.register_pr(harness.store, PROJECT, "NORT-7", 117, PR_URL + "-old"))

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            await armed(harness)
            await idle(harness)
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(lambda: stopped(harness))

    run(scenario())
    assert merged_bodies(harness) == []


def test_a_merge_does_not_end_an_agent_that_did_not_ask(harness):
    """The resumed-agent case: the merge is news, not an instruction."""
    a_watched_pr(harness, state="merged")

    async def scenario():
        async with harness.client():
            await wait_until(lambda: len(merged_bodies(harness)) == 1)
            harness.daemon.push("ag1", end_turn())
            await after_message(harness, "Continuing.")
            return stopped(harness)

    assert run(scenario()) is False
    assert merged_bodies(harness) == [NEUTRAL]


def test_a_user_message_clears_the_conditional_end(harness):
    prs = a_watched_pr(harness)

    async def scenario():
        async with harness.client() as api:
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            await armed(harness)
            await api.post("/api/agents/ag1/say", {"text": "One more thing."})
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(lambda: len(merged_bodies(harness)) == 1)
            harness.daemon.push("ag1", end_turn())
            await after_message(harness, "Continuing.")
            return stopped(harness)

    assert run(scenario()) is False
    assert merged_bodies(harness) == [NEUTRAL]


# --- the idle stop -------------------------------------------------------------


#: 12 h before ``NOW``: past the 6 h idle limit.
LONG_AGO = "2026-08-31T12:00:00Z"
#: 4 h before ``NOW``: under it.
LATELY = "2026-08-31T20:00:00Z"


def idle_stopping(harness_factory, **over):
    """A harness whose idle limit is 6 h; the test runs each pass itself."""
    return harness_factory(idle_stop=timedelta(hours=6), idle_sweep=3600.0, **over)


async def one_idle_pass(harness, agent_id: str = "ag1") -> bool:
    """Wait for ``agent_id`` in the world, run one pass; whether it queued a stop.

    The pass queues the stop before it returns, so no wait decides the answer.
    The operation test follows the stop to the host.
    """
    await wait_until(lambda: agent_id in harness.orch.world["agents"])
    await wait_until(lambda: agent_id not in harness.orch._queues)
    await harness.orch.stop_idle_agents()
    queue = harness.orch._queues.get(agent_id)
    return queue is not None and any(
        isinstance(step, Stop) and step.idle for step in queue.steps
    )


def test_an_agent_idle_past_the_limit_is_stopped(harness_factory):
    harness = idle_stopping(harness_factory)
    harness.daemon.rows["ag1"] = agent_row(
        last_request_at=LONG_AGO, last_message_at=LONG_AGO, started_at=LONG_AGO
    )

    async def scenario():
        async with harness.client():
            return await one_idle_pass(harness)

    assert run(scenario()) is True


@pytest.mark.parametrize("recent", ["last_request_at", "last_message_at", "started_at"])
def test_an_agent_idle_under_the_limit_keeps_running(harness_factory, recent):
    """The newest of the three times counts."""
    harness = idle_stopping(harness_factory)
    times = {"last_request_at": LONG_AGO, "last_message_at": LONG_AGO}
    times["started_at"] = LONG_AGO
    times[recent] = LATELY
    harness.daemon.rows["ag1"] = agent_row(**times)

    async def scenario():
        async with harness.client():
            return await one_idle_pass(harness)

    assert run(scenario()) is False


def test_an_agent_with_no_request_time_counts_idle_from_its_start(harness_factory):
    harness = idle_stopping(harness_factory)
    harness.daemon.rows["ag1"] = agent_row(started_at=LONG_AGO)

    async def scenario():
        async with harness.client():
            return await one_idle_pass(harness)

    assert run(scenario()) is True


async def _open_attention(harness) -> None:
    reply = await harness.orch.handle_command(login_raise())
    assert reply["ok"], reply


async def _gate_job(harness) -> None:
    harness.orch._gate_watch.lines.put_nowait(  # the fixture's scripted watch
        gate_status(gate_job(898, "running", WORKTREE_PATH))
    )
    await wait_until(
        lambda: harness.orch.world["worktrees"]["northwind-alpha"].get("gate")
    )


async def _armed_end(harness) -> None:
    await harness.orch.orchestrator_data.update("ag1", end_on="pr.merged")


async def _open_pr(harness) -> None:
    await wait_until(lambda: events_said(harness) == ["pr.watching"])


@pytest.mark.parametrize(
    "wake",
    [
        pytest.param(_open_attention, id="attention-item"),
        pytest.param(_gate_job, id="gate-job"),
        pytest.param(_armed_end, id="armed-end"),
        pytest.param(_open_pr, id="open-pr"),
    ],
)
def test_an_idle_agent_that_something_will_wake_is_not_stopped(harness_factory, wake):
    harness = idle_stopping(
        harness_factory, gate_watch=ScriptedGateWatch(), gate_backoff=0.01
    )
    if wake is _open_pr:
        a_watched_pr(harness)
    row = agent_row(session=LOGIN_SESSION, started_at=LONG_AGO)
    if wake is _open_pr:
        row = {**harness.daemon.rows["ag1"], "started_at": LONG_AGO}
    harness.daemon.rows["ag1"] = row

    async def scenario():
        async with harness.client():
            await wait_until(lambda: "ag1" in harness.orch.world["agents"])
            await wake(harness)
            return await one_idle_pass(harness)

    assert run(scenario()) is False


@pytest.mark.parametrize(
    ("agent_id", "over"),
    [
        # The fake host's transcript makes a live row idle; an exit stays.
        pytest.param("ag1", {"state": "exited(0)"}, id="not-idle"),
        pytest.param("ag1.1", {"parent": "ag1"}, id="subagent"),
        pytest.param("ag1", {"cwd": str(foreman_dir())}, id="foreman"),
        pytest.param("ag1", {"parentUrl": "https://parent:3220"}, id="delegated"),
        pytest.param("cobalt:ag1", {}, id="remote"),
    ],
)
def test_an_agent_that_is_not_an_idle_top_level_one_of_this_host_is_never_idle_stopped(
    harness_factory, agent_id, over
):
    harness = idle_stopping(harness_factory)
    harness.daemon.rows[agent_id] = agent_row(agent_id, started_at=LONG_AGO, **over)

    async def scenario():
        async with harness.client():
            return await one_idle_pass(harness, agent_id)

    assert run(scenario()) is False


def test_an_agent_resumed_with_no_turn_counts_idle_from_its_resume(harness_factory):
    """A resume with no turn moves none of the row's times."""
    harness = idle_stopping(harness_factory)
    harness.daemon.rows["ag1"] = agent_row(
        state="exited(0)", last_request_at=LONG_AGO, started_at=LONG_AGO
    )

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/agents/ag1/resume")
            assert op["state"] == "done", op
            await wait_until(
                lambda: harness.orch.world["agents"]["ag1"]["state"] == "idle"
            )
            return await one_idle_pass(harness)

    assert run(scenario()) is False


def test_an_idle_stop_names_itself_in_its_operation(harness_factory):
    harness = idle_stopping(harness_factory)
    harness.daemon.rows["ag1"] = agent_row(started_at=LONG_AGO)

    async def scenario():
        async with harness.client() as api:
            await one_idle_pass(harness)
            body = await until(
                api,
                "/api/operations",
                lambda b: any(o["state"] == "done" for o in b["operations"]),
            )
            return body["operations"]

    [operation] = run(scenario())
    assert operation["kind"] == "terminate"
    assert operation["words"] == "Idle stop after 6 h: ag1"


# --- the merged sync ---------------------------------------------------------


def merged_syncs(harness, conflict: str | None = None) -> list[tuple]:
    """Record each merged sync the server asks for; each reports ``conflict``."""
    calls: list[tuple] = []

    def merged_sync(project, nato, path, merged_head):
        calls.append((project, nato, path, merged_head))
        return SyncReport("feat/orders", "ccc3333", conflict)

    harness.worktrees.merged_sync = merged_sync
    return calls


def told_events(harness, prefix: str, agent_id: str = "ag1") -> list:
    """The External events of one family, ``prefix``, that ``agent_id`` heard."""
    return [
        event
        for c in said(harness)
        if c["id"] == agent_id
        and (event := parse_external_event(c["text"]))
        and event.type.startswith(prefix)
    ]


def sync_events(harness, agent_id: str = "ag1") -> list:
    return told_events(harness, "sync.", agent_id)


def started_prompts(harness) -> list[str]:
    return [c["prompt"] for c in harness.daemon.calls if c["cmd"] == "start"]


def test_a_merge_syncs_the_worktree_and_tells_each_agent_in_it(harness):
    """A free agent hears it too: the sync goes by the worktree, not the task."""
    prs = a_watched_pr(harness)
    harness.daemon.rows["ag3"] = agent_row("ag3")
    synced = merged_syncs(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            prs.answer = {"feat/orders": a_pr("merged", head="bbb2222")}
            await wait_until(lambda: sync_events(harness, "ag3"))
            await wait_until(lambda: sync_events(harness))

    run(scenario())
    assert synced == [(PROJECT, "alpha", WORKTREE_PATH, "bbb2222")]
    for agent_id in ("ag1", "ag3"):
        [event] = sync_events(harness, agent_id)
        assert (event.type, event.attrs) == (
            "sync.succeeded",
            {
                "worktree": "alpha",
                "branch": "feat/orders",
                "trigger": "merge",
                "pr": "118",
                "head": "ccc3333",
            },
        )


def test_a_merge_syncs_no_worktree_on_another_branch(harness):
    prs = a_watched_pr(harness)
    other = dict(harness.worktrees.worktrees[0])
    other.update(id="northwind-bravo", nato="bravo", branch="feat/other")
    harness.worktrees.worktrees.append(other)
    synced = merged_syncs(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(lambda: sync_events(harness))

    run(scenario())
    assert [call[1] for call in synced] == ["alpha"]


def test_the_merged_sync_waits_for_a_working_agent_s_turn_end(harness):
    prs = a_watched_pr(harness)
    synced = merged_syncs(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            harness.daemon.push("ag1", tag_event("Working."))
            await wait_until(
                lambda: harness.orch.world["agents"]["ag1"]["state"] == "processing"
            )
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(
                lambda: (
                    "ag1" in harness.orch._queues
                    and any(s.kind == "sync" for s in harness.orch._queues["ag1"].steps)
                )
            )
            before = list(synced)
            harness.daemon.push("ag1", end_turn())
            await wait_until(lambda: sync_events(harness))
            return before

    assert run(scenario()) == []
    assert len(synced) == 1


def test_a_failed_merged_sync_tells_the_live_agent_to_resolve_it(harness):
    prs = a_watched_pr(harness)
    merged_syncs(harness, conflict="CONFLICT (content): Merge conflict in a.py")

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(lambda: sync_events(harness))

    run(scenario())
    assert [event.type for event in sync_events(harness)] == ["sync.failed"]
    assert started_prompts(harness) == []


def test_a_failed_merged_sync_after_an_armed_stop_starts_a_free_agent(harness):
    """The armed agent stops at the merge, so it is not live for the sync,
    even when the host has not yet ended it.
    """
    prs = a_watched_pr(harness)
    synced = merged_syncs(harness, conflict="CONFLICT in a.py")
    request = harness.daemon.request

    async def slow_stop(payload):
        if payload.get("cmd") == "stop":
            await wait_until(lambda: started_prompts(harness) or sync_events(harness))
        return await request(payload)

    harness.daemon.request = slow_stop

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            await armed(harness)
            await idle(harness)
            prs.answer = {"feat/orders": a_pr("merged")}
            await wait_until(lambda: started_prompts(harness))

            await wait_until(lambda: stopped(harness))

    run(scenario())
    assert len(synced) == 1
    assert sync_events(harness) == []
    [prompt] = started_prompts(harness)
    event = parse_external_event(prompt)
    assert event is not None and event.type == "sync.failed"
    start = next(c for c in harness.daemon.calls if c["cmd"] == "start")
    assert start["cwd"] == WORKTREE_PATH


def test_an_armed_agent_s_exit_during_its_merged_sync_loses_no_outcome(harness):
    """The armed agent works at the merge: its stop runs at the turn end, then
    the sync, and the exit comes while the git work runs.
    """
    from mael_agent.agent_wire import AGENT_EXITED

    prs = a_watched_pr(harness)
    calls = merged_syncs(harness, conflict="CONFLICT in a.py")
    refresh = harness.orch.refresh_worktrees

    async def exit_mid_sync():
        """The sync's own await: the agent's exit lands here."""
        if calls and harness.orch.world["agents"]["ag1"]["state"] != "exited":
            harness.daemon.push("ag1", {"type": AGENT_EXITED, "exit_code": 0})
            harness.daemon.end_stream("ag1")
            await wait_until(
                lambda: harness.orch.world["agents"]["ag1"]["state"] == "exited"
            )
        await refresh()

    harness.orch.refresh_worktrees = exit_mid_sync

    async def scenario():
        async with harness.client():
            await wait_until(lambda: events_said(harness) == ["pr.watching"])
            await armed(harness)
            harness.daemon.push("ag1", tag_event("Working."))
            await wait_until(
                lambda: harness.orch.world["agents"]["ag1"]["state"] == "processing"
            )
            prs.answer = {"feat/orders": a_pr("merged")}
            await end_cleared(harness.orch.orchestrator_data)
            harness.daemon.push("ag1", end_turn())
            await wait_until(lambda: started_prompts(harness))

    run(scenario())
    assert stopped(harness)
    assert len(calls) == 1
    [prompt] = started_prompts(harness)
    event = parse_external_event(prompt)
    assert event is not None and event.type == "sync.failed"


def test_a_pr_first_read_as_merged_syncs_nothing(harness):
    """At a server start, a merged PR is not news."""
    a_watched_pr(harness, state="merged")
    synced = merged_syncs(harness)

    async def scenario():
        async with harness.client():
            await wait_until(lambda: "pr.merged" in events_said(harness))
            await wait_until(lambda: not harness.orch._pr_watches)

    run(scenario())
    assert synced == []


def user_turn(text: str) -> dict:
    """A user message, as the host echoes one sent from any path."""
    return {
        "type": "user",
        "message": {"role": "user", "content": [{"type": "text", "text": text}]},
        "isReplay": True,
    }


def test_a_user_message_from_the_terminal_clears_the_conditional_end(harness):
    """The TUI and `mael agent say` reach the agent past the server's `_say`."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client():
            await armed(harness)
            harness.daemon.push("ag1", user_turn("One more thing."))
            await after_message(harness, "On it.")
            return await stored_end(harness)

    assert run(scenario()) is None


def test_a_user_message_cancels_the_end_a_merge_parked(harness_factory):
    """The user writes while the turn runs: the session must stay."""
    ends = InMemoryOrchestratorDataStore()
    run(ends.update("ag1", end_on="pr.merged"))
    harness = harness_factory(orchestrator_data=ends)
    a_watched_pr(harness, state="merged")
    harness.daemon.rows["ag1"]["state"] = "processing"

    async def scenario():
        async with harness.client() as api:
            await end_cleared(ends)
            await api.post("/api/agents/ag1/say", {"text": "Wait, one more thing."})
            harness.daemon.push("ag1", end_turn())
            await after_message(harness, "On it.")
            return stopped(harness)

    assert run(scenario()) is False


def test_an_exit_clears_the_conditional_end(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await armed(harness)
                harness.daemon.rows["ag1"]["state"] = "exited(0)"
                await until(api, "/api/agents/ag1", lambda a: a["state"] == "exited")
                return (await harness.orch.orchestrator_data.read("ag1")).end_on

    assert run(scenario()) is None


def test_a_replayed_conditional_end_does_not_arm(harness):
    """A stop or a user message may have cleared it since it was written."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = [tag_event(END_ON_MERGE), end_turn()]

    async def scenario():
        async with harness.client():
            await after_message(harness, "Continuing.")
            return (await harness.orch.orchestrator_data.read("ag1")).end_on

    assert run(scenario()) is None


def test_an_arm_stored_before_the_start_is_honoured(harness_factory):
    """The store's own suite proves the SQLite backend persists it."""
    ends = InMemoryOrchestratorDataStore()
    run(ends.update("ag1", end_on="pr.merged"))
    harness = harness_factory(orchestrator_data=ends)
    a_watched_pr(harness, state="merged")

    async def scenario():
        async with harness.client():
            await wait_until(lambda: stopped(harness))
            return (await ends.read("ag1")).end_on

    assert run(scenario()) is None
    assert merged_bodies(harness) == []


def test_a_merge_ends_only_the_armed_agent_of_a_pr(harness_factory):
    ends = InMemoryOrchestratorDataStore()
    run(ends.update("ag1", end_on="pr.merged"))
    harness = harness_factory(orchestrator_data=ends)
    a_watched_pr(harness, state="merged")
    harness.daemon.rows["ag2"] = agent_row("ag2", session=session_of("NORT-7"))

    async def scenario():
        async with harness.client():
            await wait_until(lambda: merged_bodies(harness, "ag2"))
            harness.daemon.push("ag2", end_turn())
            await wait_until(lambda: stopped(harness))
            await asyncio.sleep(0.05)
            return {c["id"] for c in harness.daemon.calls if c["cmd"] == "stop"}

    assert run(scenario()) == {"ag1"}
    assert (merged_bodies(harness), merged_bodies(harness, "ag2")) == ([], [NEUTRAL])


def test_the_start_clears_the_conditional_end_of_an_exited_agent(harness_factory):
    """An exit while the server was down cleared nothing."""
    ends = InMemoryOrchestratorDataStore()
    run(ends.update("ag1", end_on="pr.merged"))
    run(ends.update("gone", end_on="pr.merged"))
    harness = harness_factory(orchestrator_data=ends)
    harness.daemon.rows["ag1"] = agent_row(state="exited(0)")

    async def scenario():
        async with harness.client():
            return {k: v.end_on for k, v in (await ends.list()).items()}

    # An agent the world does not hold keeps its end: the agent read may have
    # failed at start.
    assert run(scenario()) == {"gone": "pr.merged"}


# ---------------------------------------------------------------------------
# worktree.forceClose, worktree.remove, worktree.sync, worktree.env
# ---------------------------------------------------------------------------


def test_force_closing_a_worktree_asks_the_source_and_refreshes_the_world(harness):
    forced: list[str] = []

    def force_close(project: str, nato: str, path: str, **_) -> None:
        forced.append(f"{project}/{nato}")
        harness.worktrees.worktrees[0] = {
            **harness.worktrees.worktrees[0],
            "isClosed": True,
            "branch": "",
        }

    harness.worktrees.force_close = force_close

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/force-close")
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == ("done", "shelve", "Shelved alpha")
    assert forced == ["northwind/alpha"]
    assert worktrees["worktrees"][0]["isClosed"] is True


def test_a_force_close_reads_the_tasks_again(harness):
    """A forced close can write a reopen task, so the client must see one."""

    async def force_close(project: str, nato: str, path: str, *, home, **_) -> None:
        # A direct worktree's task home is this server's notebook.
        await home.create(project, {"title": "Reopen feat/orders"})

    harness.worktrees.force_close = force_close

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/force-close")
            return op, await api.get_json("/api/tasks")

    op, tasks = run(scenario())
    assert op["state"] == "done"
    assert [task["title"] for task in tasks["tasks"]] == ["Reopen feat/orders"]


def test_a_refused_force_close_says_what_the_model_said(harness):
    def force_close(project: str, nato: str, path: str, **_) -> None:
        raise CloseBlocked("Could not commit the work in progress")

    harness.worktrees.force_close = force_close

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/worktrees/northwind-alpha/force-close")

    op = run(scenario())
    assert op["state"] == "refused"
    assert "work in progress" in op["words"]


def test_a_server_that_cannot_force_close_says_so(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/force-close")

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot close worktrees" in reply.body["error"]["message"]


def test_force_closing_main_is_refused(harness):
    harness.worktrees.force_close = lambda p, n, path, **_: None
    harness.worktrees.worktrees.append(
        {**harness.worktrees.worktrees[0], "id": "_main", "nato": "_main"}
    )

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/worktrees/refresh")
            return await api.post("/api/worktrees/_main/force-close")

    reply = run(scenario())
    assert reply.status == 400
    assert "main checkout" in reply.body["error"]["message"]


def test_trashing_a_worktree_asks_the_source_and_refreshes_the_world(harness):
    trashed: list[str] = []

    def trash(project: str, nato: str, path: str, **_) -> None:
        trashed.append(f"{project}/{nato}")
        harness.worktrees.worktrees[0] = {
            **harness.worktrees.worktrees[0],
            "isClosed": True,
            "branch": "",
        }

    harness.worktrees.trash = trash

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/trash")
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == ("done", "trash", "Trashed alpha")
    assert trashed == ["northwind/alpha"]
    assert worktrees["worktrees"][0]["isClosed"] is True


def test_a_refused_trash_says_what_the_model_said_and_still_refreshes(harness):
    def trash(project: str, nato: str, path: str, **_) -> None:
        # A trash that stops partway has already committed the dirty files.
        harness.worktrees.worktrees[0] = {
            **harness.worktrees.worktrees[0],
            "dirtyFiles": 0,
            "localCommits": 9,
        }
        raise CloseBlocked("Could not move feature/x on origin")

    harness.worktrees.trash = trash

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha/trash")
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert op["state"] == "refused"
    assert "on origin" in op["words"]
    assert worktrees["worktrees"][0]["localCommits"] == 9


def test_a_server_that_cannot_trash_says_so(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/trash")

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot trash worktrees" in reply.body["error"]["message"]


def test_removing_a_worktree_asks_the_source_and_refreshes_the_world(harness):
    removed: list[str] = []

    def remove(project: str, nato: str, path: str, **_) -> None:
        removed.append(f"{project}/{nato}")
        harness.worktrees.worktrees.clear()

    harness.worktrees.remove = remove

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha", delete=True)
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == ("done", "delete", "Deleted alpha")
    assert removed == ["northwind/alpha"]
    assert worktrees["worktrees"] == []


def test_a_refused_removal_says_what_the_model_said_and_changes_nothing(harness):
    def remove(project: str, nato: str, path: str, **_) -> None:
        raise CloseBlocked("Could not remove 'alpha': git refused")

    harness.worktrees.remove = remove

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/worktrees/northwind-alpha", delete=True)
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert op["state"] == "refused"
    assert "git refused" in op["words"]
    assert len(worktrees["worktrees"]) == 1


def test_removing_a_worktree_the_world_does_not_hold_is_unknown_id(harness):
    harness.worktrees.remove = lambda p, n, path, **_: None

    async def scenario():
        async with harness.client() as api:
            return await api.delete("/api/worktrees/northwind-zulu")

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


def test_a_server_that_cannot_remove_worktrees_says_so(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.delete("/api/worktrees/northwind-alpha")

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot remove worktrees" in reply.body["error"]["message"]


def test_syncing_a_worktree_passes_the_mode_and_refreshes_the_world(harness):
    """One operation, two settings: the mode reaches the model verbatim."""
    synced: list[tuple[str, str]] = []

    def sync(project: str, nato: str, path: str, mode: str, **_) -> None:
        synced.append((nato, mode))

    harness.worktrees.sync = sync

    async def scenario():
        async with harness.client() as api:
            settled = harness.worktrees.reads
            op = await operated(
                api, "/api/worktrees/northwind-alpha/sync", {"mode": "squash"}
            )
            return op, harness.worktrees.reads > settled

    op, reread = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == ("done", "sync", "Synced alpha")
    assert synced == [("alpha", "squash")]
    assert reread
    # The desk is empty, so only the sync puts the branch in the read.
    assert harness.worktrees.asked == {"feat/orders"}
    # The sync pushed, so the PR is read after the write, as create-pr's is.
    assert harness.worktrees.prs_refreshed == [(PROJECT, "feat/orders")]


def test_a_sync_with_no_mode_is_plain(harness):
    synced: list[str] = []
    harness.worktrees.sync = lambda p, n, path, mode, **_: synced.append(mode)

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/worktrees/northwind-alpha/sync")

    op = run(scenario())
    assert op["state"] == "done"
    assert synced == ["plain"]


@pytest.mark.parametrize(
    ("conflict", "told"), [(None, "sync.succeeded"), ("CONFLICT", "sync.failed")]
)
def test_a_sync_tells_the_worktree_s_agent_how_it_ended(harness, conflict, told):
    """A conflict is not a refusal: the operation is done, and the agent resolves it."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.worktrees.sync = lambda p, n, path, mode, **_: SyncReport(
        "feat/orders", "ccc3333", conflict
    )

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api, "/api/worktrees/northwind-alpha/sync", {"mode": "plain"}
            )
            await wait_until(lambda: sync_events(harness))
            return op

    op = run(scenario())
    assert op["state"] == "done"
    [event] = sync_events(harness)
    assert (event.type, event.attrs["trigger"]) == (told, "user")
    assert "pr" not in event.attrs


def test_a_sync_conflict_with_no_agent_starts_a_free_agent(harness):
    harness.worktrees.sync = lambda p, n, path, mode, **_: SyncReport(
        "feat/orders", "ccc3333", "CONFLICT"
    )

    async def scenario():
        async with harness.client() as api:
            await operated(
                api, "/api/worktrees/northwind-alpha/sync", {"mode": "plain"}
            )
            await wait_until(lambda: started_prompts(harness))

    run(scenario())
    [prompt] = started_prompts(harness)
    event = parse_external_event(prompt)
    assert event is not None and event.type == "sync.failed"


def test_an_unknown_sync_mode_is_refused_before_the_model_runs(harness):
    synced: list[str] = []
    harness.worktrees.sync = lambda p, n, path, mode, **_: synced.append(mode)

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/worktrees/northwind-alpha/sync", {"mode": "rewrite"}
            )

    reply = run(scenario())
    assert reply.status == 400
    assert "rewrite" in reply.body["error"]["message"]
    assert synced == []


def test_a_refused_sync_says_what_the_model_said(harness):
    def sync(project: str, nato: str, path: str, mode: str, **_) -> None:
        raise CloseBlocked("Rebased. Push failed: denied")

    harness.worktrees.sync = sync

    async def scenario():
        async with harness.client() as api:
            return await operated(
                api, "/api/worktrees/northwind-alpha/sync", {"mode": "plain"}
            )

    op = run(scenario())
    assert op["state"] == "refused"
    assert "Push failed: denied" in op["words"]


def test_a_server_that_cannot_sync_worktrees_says_so(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/worktrees/northwind-alpha/sync", {"mode": "plain"}
            )

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot sync worktrees" in reply.body["error"]["message"]


def _use_stale_read(harness) -> asyncio.Event:
    """Make each read take its rows at once, then hold them on ``blocked_on``.

    A read in flight when a write lands so carries the state from before the
    write, as the real read does with a PR snapshot taken before it. Returns
    an event set each time a read has taken its rows.
    """
    source = harness.worktrees
    plain = source.read
    source.blocked_on = asyncio.Event()
    taken = asyncio.Event()

    async def read(active_branches=None):
        projects, rows = plain(active_branches)
        rows = [dict(row) for row in rows]
        taken.set()
        assert source.blocked_on is not None
        await source.blocked_on.wait()
        return projects, rows

    source.read = read
    return taken


def _alpha(harness) -> dict:
    return harness.orch.world["worktrees"]["northwind-alpha"]


def _give_alpha_a_pr(harness, **over) -> None:
    """Put a ready pull request on the alpha row. Override per case."""
    harness.worktrees.worktrees[0].update(
        {"prNumber": 118, "prState": "ready", "prDraft": False, **over}
    )


def test_merging_a_ready_pr_asks_the_source_and_refreshes_the_world(harness):
    merged: list[tuple[str, str, str]] = []

    async def merge(project: str, branch: str, path: str) -> None:
        merged.append((project, branch, path))

    harness.worktrees.merge = merge
    _give_alpha_a_pr(harness)

    async def scenario():
        async with harness.client() as api:
            settled = harness.worktrees.reads
            op = await operated(api, "/api/worktrees/northwind-alpha/merge-pr")
            return op, harness.worktrees.reads > settled

    op, reread = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == (
        "done",
        "merge",
        "Merged the pull request of alpha",
    )
    assert merged == [(PROJECT, "feat/orders", WORKTREE_PATH)]
    assert [step["name"] for step in op["steps"]] == ["merge_pr"]
    assert reread


@pytest.mark.parametrize(
    ("pr", "said"),
    [
        ({"prState": "ci-running"}, "not ready to merge (ci-running)"),
        ({"prDraft": True}, "not ready to merge (draft)"),
        ({"prNumber": None}, "no pull request"),
        ({"prMatch": "differ"}, "The local branch differs from PR #118. Sync it"),
    ],
)
def test_a_pr_that_is_not_ready_is_refused_before_the_model_runs(harness, pr, said):
    merged: list[str] = []

    async def merge(project: str, branch: str, path: str) -> None:
        merged.append(branch)

    harness.worktrees.merge = merge
    _give_alpha_a_pr(harness, **pr)

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/merge-pr")

    reply = run(scenario())
    assert reply.status == 400
    assert said in reply.body["error"]["message"]
    assert merged == []


def test_a_refused_merge_says_what_github_said_and_still_refreshes(harness):
    async def merge(project: str, branch: str, path: str) -> None:
        raise CloseBlocked("Head branch was modified. Review and try again.")

    harness.worktrees.merge = merge
    _give_alpha_a_pr(harness)

    async def scenario():
        async with harness.client() as api:
            settled = harness.worktrees.reads
            op = await operated(api, "/api/worktrees/northwind-alpha/merge-pr")
            return op, harness.worktrees.reads > settled

    op, reread = run(scenario())
    assert op["state"] == "refused"
    assert "Head branch was modified" in op["words"]
    assert reread


def test_a_merge_waits_out_a_read_that_took_its_rows_before_the_merge(harness):
    merged = asyncio.Event()

    async def merge(project: str, branch: str, path: str) -> None:
        harness.worktrees.worktrees[0]["prState"] = "merged"
        merged.set()

    harness.worktrees.merge = merge
    _give_alpha_a_pr(harness)

    async def scenario():
        async with harness.client() as api:
            taken = _use_stale_read(harness)
            in_flight = asyncio.create_task(harness.orch.refresh_worktrees())
            await taken.wait()
            op = asyncio.create_task(
                operated(api, "/api/worktrees/northwind-alpha/merge-pr")
            )
            await merged.wait()
            harness.worktrees.blocked_on.set()
            await in_flight
            return await op, _alpha(harness)["prState"]

    op, state = run(scenario())
    assert op["state"] == "done"
    assert state == "merged"


def test_a_server_that_cannot_merge_pull_requests_says_so(harness):
    _give_alpha_a_pr(harness)

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/merge-pr")

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot merge pull requests" in reply.body["error"]["message"]


def _give_alpha_a_waiting_pr(harness, **over) -> None:
    """Put a pull request whose checks still run on the alpha row."""
    _give_alpha_a_pr(
        harness, **{"prState": "ci-running", "prAutoMergeAllowed": True, **over}
    )


def _record_auto_merge(
    harness, written: asyncio.Event | None = None
) -> list[tuple[str, str, str, bool]]:
    """Give the source an auto-merge that records what it was asked.

    It writes the new state on the source's row, as GitHub holds it once the
    call returns, so the next read carries it. ``written`` is set after.
    """
    asked: list[tuple[str, str, str, bool]] = []

    async def auto_merge(project: str, branch: str, path: str, on: bool) -> None:
        asked.append((project, branch, path, on))
        harness.worktrees.worktrees[0]["prAutoMerge"] = on
        if written is not None:
            written.set()

    harness.worktrees.auto_merge = auto_merge
    return asked


@pytest.mark.parametrize("on", [True, False])
def test_auto_merge_answers_once_the_world_holds_the_new_state(harness, on):
    asked = _record_auto_merge(harness)
    _give_alpha_a_waiting_pr(harness, prAutoMerge=not on)

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/worktrees/northwind-alpha/auto-merge", {"on": on}
            )
            operations = await api.get_json("/api/operations")
            return reply, _alpha(harness)["prAutoMerge"], operations

    reply, held, operations = run(scenario())
    assert (reply.status, reply.body) == (200, {"on": on})
    assert held is on
    assert asked == [(PROJECT, "feat/orders", WORKTREE_PATH, on)]
    # A plain command: nothing for the console to list.
    assert operations["operations"] == []


def test_auto_merge_waits_out_a_read_that_took_its_rows_before_the_write(harness):
    """The poll read in flight saw the PR before the write. Answering when it
    lands would leave the switch showing the old state until the next poll."""
    written = asyncio.Event()
    _record_auto_merge(harness, written)
    _give_alpha_a_waiting_pr(harness, prAutoMerge=False)

    async def scenario():
        async with harness.client() as api:
            taken = _use_stale_read(harness)
            in_flight = asyncio.create_task(harness.orch.refresh_worktrees())
            await taken.wait()
            command = asyncio.create_task(
                api.post("/api/worktrees/northwind-alpha/auto-merge", {"on": True})
            )
            await written.wait()
            waited = not command.done()
            harness.worktrees.blocked_on.set()
            await in_flight
            reply = await command
            return reply, waited, _alpha(harness)["prAutoMerge"]

    reply, waited, held = run(scenario())
    assert waited
    assert (reply.status, reply.body) == (200, {"on": True})
    assert held is True


@pytest.mark.parametrize(
    ("pr", "body", "said"),
    [
        ({"prNumber": None}, {"on": True}, "no pull request"),
        ({"prDraft": True}, {"on": True}, "is a draft"),
        ({"prAutoMergeAllowed": False}, {"on": True}, "does not allow auto-merge"),
        ({}, {"on": "yes"}, "on must be true or false"),
        ({}, {}, "on must be true or false"),
        ({"prState": "ready"}, {"on": True}, "Merge it instead"),
        ({"prState": "ci-failed"}, {"on": True}, "not waiting (ci-failed)"),
        ({"prMatch": "differ"}, {"on": True}, "differs from PR #118. Sync it"),
    ],
)
def test_auto_merge_the_pr_does_not_support_is_refused(harness, pr, body, said):
    asked = _record_auto_merge(harness)
    _give_alpha_a_waiting_pr(harness, **pr)

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/auto-merge", body)

    reply = run(scenario())
    assert reply.status == 400
    assert said in reply.body["error"]["message"]
    assert asked == []


@pytest.mark.parametrize(
    "pr",
    [
        {"prState": "ci-failed"},
        {"prState": "conflict"},
        {"prState": "ready"},
        {"prMatch": "differ"},
    ],
)
def test_auto_merge_turns_off_in_any_open_state(harness, pr):
    """Off is the way out of a PR that will not reach ready by itself."""
    asked = _record_auto_merge(harness)
    _give_alpha_a_waiting_pr(harness, prAutoMerge=True, **pr)

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/worktrees/northwind-alpha/auto-merge", {"on": False}
            )

    assert run(scenario()).status == 200
    assert [on for *_, on in asked] == [False]


@pytest.mark.parametrize(
    ("raised", "said"),
    [
        (
            CloseBlocked("Auto merge is not allowed for this repository"),
            "Auto merge is not allowed for this repository",
        ),
        (
            RuntimeError("gh timed out"),
            "Could not change auto-merge on the pull request: gh timed out",
        ),
    ],
)
def test_a_refused_auto_merge_says_why_and_still_refreshes(harness, raised, said):
    async def auto_merge(project: str, branch: str, path: str, on: bool) -> None:
        raise raised

    harness.worktrees.auto_merge = auto_merge
    _give_alpha_a_waiting_pr(harness)

    async def scenario():
        async with harness.client() as api:
            settled = harness.worktrees.reads
            reply = await api.post(
                "/api/worktrees/northwind-alpha/auto-merge", {"on": True}
            )
            return reply, harness.worktrees.reads > settled

    reply, reread = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["message"] == said
    assert reread


def test_a_stored_auto_merge_operation_is_not_retried(store):
    """Auto-merge ran as an operation once; `state.db` still holds those."""
    operations = InMemoryOperationStore()
    op = operations_model.finish(
        operations_model.new_operation(
            "op1", "autoMerge", "northwind-alpha", "Turning on auto-merge", NOW
        ),
        "refused",
        "Auto merge is not allowed",
        NOW,
    )
    command = {
        "type": "worktree.autoMerge",
        "worktreeId": "northwind-alpha",
        "on": True,
    }
    run(operations.save(OperationRecord(op, {}, command)))
    harness = Harness(store, operations=operations)
    _record_auto_merge(harness)
    _give_alpha_a_waiting_pr(harness)

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/operations/op1/retry")

    reply = run(scenario())
    assert reply.status == 400
    assert "no longer runs as an operation" in reply.body["error"]["message"]


def test_a_server_that_cannot_auto_merge_says_so(harness):
    _give_alpha_a_waiting_pr(harness)

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/worktrees/northwind-alpha/auto-merge", {"on": True}
            )

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot auto-merge pull requests" in reply.body["error"]["message"]


def _point_alpha_at_a_repo(harness, path: Path) -> str:
    """Give the alpha row a real repo with one dirty file and one commit ahead.

    The changes routes read git in the row's path, so an in-memory row alone
    has nothing to read. Returns the sha of the commit ahead.
    """
    setup_git_repo(path)
    git(path, "checkout", "-b", "main")
    create_commit(path, "readme.md", "one\n", "chore: start")
    setup_origin_main(path)
    git(path, "checkout", "-b", "feat/orders")
    sha = create_commit(path, "orders.py", "print(1)\n", "feat: orders")
    (path / "readme.md").write_text("two\n")
    harness.worktrees.worktrees[0] = {
        **harness.worktrees.worktrees[0],
        "path": str(path),
    }
    return sha


def test_the_changes_route_lists_dirty_files_and_commits(harness, tmp_path):
    sha = _point_alpha_at_a_repo(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/worktrees/northwind-alpha/changes")

    changes = run(scenario())
    assert changes["dirtyFiles"] == [{"path": "readme.md", "status": "M"}]
    assert [(c["sha"], c["subject"]) for c in changes["commits"]] == [
        (sha, "feat: orders")
    ]


def test_the_diff_route_serves_each_rev(harness, tmp_path):
    sha = _point_alpha_at_a_repo(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            base = "/api/worktrees/northwind-alpha/diff?rev="
            return [
                await api.get_json(base + rev) for rev in ("uncommitted", "branch", sha)
            ]

    uncommitted, branch, commit = run(scenario())
    # The parse is the domain suite's; this pins which diff each rev names.
    assert [
        (r["rev"], [f["path"] for f in r["files"]])
        for r in (uncommitted, branch, commit)
    ] == [
        ("uncommitted", ["readme.md"]),
        ("branch", ["orders.py"]),
        (sha, ["orders.py"]),
    ]


@pytest.mark.parametrize(
    ("config", "groups"),
    [
        (None, [("Other", False, ["orders.py", "readme.md"])]),
        (
            "diff_groups:\n  - {name: Docs, paths: ['*.md'], collapsed: true}\n",
            [("Docs", True, ["readme.md"]), ("Other", False, ["orders.py"])],
        ),
    ],
)
def test_the_diff_route_groups_files_by_the_worktree_config(
    harness, tmp_path, config, groups
):
    _point_alpha_at_a_repo(harness, tmp_path)
    git(tmp_path, "commit", "-am", "docs: readme")
    if config is not None:
        (tmp_path / ".maelstrom.yaml").write_text(config)

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/worktrees/northwind-alpha/diff?rev=branch")

    # The grouping and a broken config are the domain suite's; this pins the wiring.
    assert [
        (g["name"], g["collapsed"], g["paths"]) for g in run(scenario())["groups"]
    ] == groups


def test_the_file_route_serves_both_sides_of_a_rev(harness, tmp_path):
    _point_alpha_at_a_repo(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            base = "/api/worktrees/northwind-alpha/file?rev="
            return [
                await api.get_json(base + "uncommitted&path=readme.md"),
                await api.get_json(base + "branch&path=orders.py&oldPath=readme.md"),
            ]

    # The rev rules are the domain suite's; this pins the query and the shape.
    assert run(scenario()) == [
        {
            "rev": "uncommitted",
            "path": "readme.md",
            "old": "one\n",
            "new": "two\n",
            "truncated": False,
        },
        {
            "rev": "branch",
            "path": "orders.py",
            "old": "one\n",
            "new": "print(1)\n",
            "truncated": False,
        },
    ]


def test_the_tree_route_lists_the_files_of_each_rev(harness, tmp_path):
    _point_alpha_at_a_repo(harness, tmp_path)
    (tmp_path / "new.txt").write_text("fresh\n")

    async def scenario():
        async with harness.client() as api:
            base = "/api/worktrees/northwind-alpha/tree?rev="
            lists = [
                await api.get_json(base + rev) for rev in ("uncommitted", "branch")
            ]
            return lists, await api.get(base + "nope")

    # The rev rules are the domain suite's; this pins the query and the shape.
    lists, unknown_rev = run(scenario())
    assert lists == [
        {"rev": "uncommitted", "paths": ["new.txt", "orders.py", "readme.md"]},
        {"rev": "branch", "paths": ["orders.py", "readme.md"]},
    ]
    assert (unknown_rev.status, unknown_rev.body["error"]["code"]) == (
        404,
        "unknown_id",
    )


def _give_northwind_a_main(harness, path: Path) -> None:
    """A ``_main`` repo in the projects folder, with a README and an image committed."""
    main = path / "northwind" / "_main"
    main.mkdir(parents=True)
    setup_git_repo(main)
    create_commit(main, "README.md", "# Northwind\n", "chore: start")
    create_commit(main, "flow.png", "png\0data", "docs: flow")
    harness.orch.projects_dir = path


def test_the_docs_routes_list_and_serve_the_docs_of_main(harness, tmp_path):
    _give_northwind_a_main(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            base = "/api/projects/northwind/docs"
            raw = await api.get(base + "/raw?path=flow.png")
            return (
                await api.get_json(base),
                await api.get_json(base + "/file?path=README.md"),
                await api.get_json(base + "/file?path=flow.png"),
                (raw.status, raw.headers["Content-Type"]),
            )

    # The section rules are the domain suite's; this pins the wiring and the shape.
    docs, file, binary, raw = run(scenario())
    assert docs == {
        "sections": [
            {
                "label": "Docs",
                "layout": "tree",
                "docs": [{"path": "README.md", "title": "README.md"}],
            }
        ]
    }
    assert file == {"path": "README.md", "text": "# Northwind\n", "truncated": False}
    assert binary == {"path": "flow.png", "text": None, "truncated": False}
    assert raw == (200, "image/png")


def test_the_docs_routes_refuse_an_unknown_project_and_a_missing_file(
    harness, tmp_path
):
    _give_northwind_a_main(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            return [
                await api.get("/api/projects/nowhere/docs"),
                await api.get("/api/projects/northwind/docs/file?path=missing.md"),
                await api.get("/api/projects/northwind/docs/raw?path=missing.png"),
            ]

    replies = run(scenario())
    assert [(r.status, r.body["error"]["code"]) for r in replies] == [
        (404, "unknown_id")
    ] * 3


def test_the_excerpt_route_serves_lines_of_the_new_side(harness, tmp_path):
    _point_alpha_at_a_repo(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            base = "/api/worktrees/northwind-alpha/excerpt?rev="
            return [
                await api.get_json(base + "uncommitted&path=readme.md&start=1&end=1"),
                await api.get(base + "branch&path=missing.py"),
                await api.get(base + "nope&path=readme.md"),
                await api.get(base + "branch&path=orders.py&start=x"),
            ]

    excerpt, missing, unknown_rev, bad_start = run(scenario())
    assert excerpt == {
        "rev": "uncommitted",
        "path": "readme.md",
        "navigable": False,
        "total": 1,
        "truncated": False,
        "span": {
            "range": {"start": 1, "end": 1},
            "lines": [{"kind": "context", "text": "two", "oldLine": 1, "newLine": 1}],
        },
    }
    assert [
        (r.status, r.body["error"]["code"]) for r in (missing, unknown_rev, bad_start)
    ] == [(404, "unknown_id"), (404, "unknown_id"), (400, "invalid")]


FAKE_LSP_SERVER = Path(__file__).parent / "fixtures" / "fake_lsp_server.py"


class FakeLanguageServer:
    """A language server list that names the fake, and what the fake logged.

    ``sleep`` is the idle timer: each call waits until :meth:`go_idle` fires.
    """

    def __init__(
        self,
        folder: Path,
        definition=None,
        command=None,
        crash_on=None,
        references=None,
        document_symbol=None,
        symbol_error=(),
        references_error=False,
        load_secs=0.0,
    ) -> None:
        folder.mkdir()
        self.log = folder / "log.jsonl"
        replies = self.replies = folder / "replies.json"
        replies.write_text(
            json.dumps(
                {
                    "definition": definition or [],
                    "crash_on": crash_on,
                    "references": references or [],
                    "document_symbol": document_symbol or {},
                    "symbol_error": list(symbol_error),
                    "references_error": references_error,
                    "load_secs": load_secs,
                }
            )
        )
        self.command = command or (
            sys.executable,
            str(FAKE_LSP_SERVER),
            str(self.log),
            str(replies),
        )
        self.idle = asyncio.Event()
        # A second server, shaped as the TypeScript one is. Both run the same
        # fake, which logs to the same file.
        self.servers = LanguageServers(
            [
                LanguageServer("fake", self.command, ("**/*.py",)),
                LanguageServer(
                    "fake-ts",
                    self.command,
                    ("**/*.ts", "**/*.tsx"),
                    top_level_kinds=frozenset({13, 14}),
                    waits_for_load=True,
                    local_runtime=LocalRuntime("sdk/server.js", ("sdk", "path")),
                ),
            ],
            sleep=self._sleep,
        )

    async def _sleep(self, _secs: float) -> None:
        await self.idle.wait()

    def messages(self) -> list[dict]:
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def methods(self) -> list[str]:
        return [m.get("method", "") for m in self.messages()]

    def reply(self, **replies) -> None:
        """Change the fake's answers: it reads them again for each request."""
        self.replies.write_text(
            json.dumps({**json.loads(self.replies.read_text()), **replies})
        )

    def asked(self, method: str) -> list[dict]:
        """The params of each request for ``method``."""
        return [m["params"] for m in self.messages() if m.get("method") == method]

    def documents(self) -> list[tuple[str, str, str | None]]:
        """Each didOpen and didClose: the method, the file name, and the text opened."""
        return [
            (
                m["method"].removeprefix("textDocument/"),
                Path(m["params"]["textDocument"]["uri"]).name,
                m["params"]["textDocument"].get("text"),
            )
            for m in self.messages()
            if m.get("method") in ("textDocument/didOpen", "textDocument/didClose")
        ]

    async def stopped(self, timeout: float = 5.0, count: int = 1) -> None:
        deadline = asyncio.get_running_loop().time() + timeout
        while self.methods().count("exit") < count:
            assert asyncio.get_running_loop().time() < deadline, self.methods()
            await asyncio.sleep(0.02)


def _repo_dir(tmp_path: Path) -> Path:
    """A folder for the repo, beside the fake's own files."""
    repo = tmp_path / "repo"
    repo.mkdir()
    return repo


def _definition_query(rev: str, path: str, line: int = 1, character: int = 0) -> str:
    return (
        f"/api/worktrees/northwind-alpha/definition?rev={rev}&path={path}"
        f"&line={line}&character={character}"
    )


def _fake_range(line: int) -> dict:
    """An LSP range on one 0-based line."""
    return {
        "start": {"line": line, "character": 0},
        "end": {"line": line, "character": 3},
    }


def test_the_definition_route_maps_each_target_to_a_path_in_the_worktree(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition=[
            {"uri": "{root}/models.py", "range": _fake_range(2)},
            {
                "targetUri": "file:///opt/typeshed/builtins.pyi",
                "targetRange": _fake_range(9),
                "targetSelectionRange": _fake_range(10),
            },
        ],
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    create_commit(repo, "models.py", "\n\nclass Order: ...\n", "feat: models")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "orders.py", 1, 6))

    # No symbol holds line 3, so the pin is the window, clipped at line 1.
    assert run(scenario()) == {
        "rev": "branch",
        "reason": "ok",
        "references": None,
        "targets": [
            {
                "path": "models.py",
                "range": {"start": 1, "end": 28},
                "anchor": 3,
                "inRev": True,
            },
            {
                "path": "/opt/typeshed/builtins.pyi",
                "range": {"start": 11, "end": 11},
                "inRev": False,
            },
        ],
    }
    assert fake.asked("textDocument/definition") == [
        {
            "textDocument": {"uri": (repo / "orders.py").as_uri()},
            "position": {"line": 0, "character": 6},
        }
    ]
    # The click is on a use, so no references; typeshed is in no rev, so no symbols.
    assert fake.asked("textDocument/references") == []
    assert fake.asked("textDocument/documentSymbol") == [
        {"textDocument": {"uri": (repo / "models.py").as_uri()}}
    ]


def test_the_definition_route_puts_a_file_the_rev_does_not_track_outside_the_rev(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition={"uri": "{root}/.venv/lib/site.py", "range": _fake_range(0)},
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    (repo / ".venv/lib").mkdir(parents=True)
    (repo / ".venv/lib/site.py").write_text("x = 1\n")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "orders.py"))

    # Out of the rev: the name's own lines, and no symbol request.
    assert run(scenario()) == {
        "rev": "branch",
        "reason": "ok",
        "references": None,
        "targets": [
            {
                "path": ".venv/lib/site.py",
                "range": {"start": 1, "end": 1},
                "inRev": False,
            }
        ],
    }
    assert fake.asked("textDocument/documentSymbol") == []


def _lsp_range(start: int, end: int) -> dict:
    """An LSP range over 0-based lines ``start`` to ``end``."""
    return {
        "start": {"line": start, "character": 0},
        "end": {"line": end, "character": 10},
    }


def _symbol(name: str, kind: int, start: int, end: int, children=()) -> dict:
    """A hierarchical ``DocumentSymbol``."""
    return {
        "name": name,
        "kind": kind,
        "range": _lsp_range(start, end),
        "selectionRange": _lsp_range(start, start),
        "children": list(children),
    }


def _flat_symbol(name: str, kind: int, start: int, end: int, container=None) -> dict:
    """A flat ``SymbolInformation``."""
    symbol = {
        "name": name,
        "kind": kind,
        "location": {"uri": "file:///ignored.py", "range": _lsp_range(start, end)},
    }
    if container:
        symbol["containerName"] = container
    return symbol


# A method on 1-based lines 95-125 in a class on 90-131, with a variable in the
# method that also holds line 100, and a function elsewhere.
_HIERARCHICAL = [
    _symbol(
        "Order",
        5,
        89,
        130,
        [
            _symbol("total", 6, 94, 124, [_symbol("subtotal", 13, 98, 101)]),
        ],
    ),
    _symbol("helper", 12, 140, 150),
]
_FLAT = [
    _flat_symbol("Order", 5, 89, 130),
    _flat_symbol("total", 6, 94, 124, "Order"),
    _flat_symbol("subtotal", 13, 98, 101, "total"),
    _flat_symbol("helper", 12, 140, 150),
]


@pytest.mark.parametrize("symbols", [_HIERARCHICAL, _FLAT], ids=["tree", "flat"])
def test_a_definition_in_a_method_pins_the_method_and_lands_on_the_name(
    harness_factory, tmp_path, symbols
):
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition={"uri": "{root}/models.py", "range": _fake_range(99)},
        document_symbol={"models.py": symbols},
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    create_commit(repo, "models.py", "class Order: ...\n", "feat: models")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "orders.py", 1, 6))

    # The innermost function or class: the method, not the class or the variable.
    assert run(scenario()) == {
        "rev": "branch",
        "reason": "ok",
        "references": None,
        "targets": [
            {
                "path": "models.py",
                "range": {"start": 95, "end": 125},
                "anchor": 100,
                "symbol": "Order.total",
                "inRev": True,
            }
        ],
    }
    assert fake.asked("textDocument/documentSymbol") == [
        {"textDocument": {"uri": (repo / "models.py").as_uri()}}
    ]


@pytest.mark.parametrize("failure", ["no_fragment", "symbol_error"])
def test_a_definition_no_function_holds_pins_the_window_around_it(
    harness_factory, tmp_path, failure
):
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition={"uri": "{root}/models.py", "range": _fake_range(39)},
        # A constant on line 40 that only a variable holds; or a server error.
        document_symbol={
            "models.py": [_symbol("LIMIT", 14, 39, 39), _symbol("f", 12, 0, 9)]
        },
        symbol_error=["models.py"] if failure == "symbol_error" else [],
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    create_commit(repo, "models.py", "LIMIT = 3\n", "feat: models")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "orders.py"))

    assert run(scenario())["targets"] == [
        {
            "path": "models.py",
            "range": {"start": 35, "end": 65},
            "anchor": 40,
            "inRev": True,
        }
    ]


# A top-level const arrow function on 1-based lines 1-10, with a const in it on
# line 4, and a top-level constant on line 21.
_TS_HIERARCHICAL = [
    _symbol("Foo", 13, 0, 9, [_symbol("inner", 14, 3, 3)]),
    _symbol("LIMIT", 14, 20, 20),
]
_TS_FLAT = [
    _flat_symbol("Foo", 13, 0, 9),
    _flat_symbol("inner", 14, 3, 3, "Foo"),
    _flat_symbol("LIMIT", 14, 20, 20),
]


@pytest.mark.parametrize("symbols", [_TS_HIERARCHICAL, _TS_FLAT], ids=["tree", "flat"])
def test_a_top_level_const_is_a_fragment_and_a_nested_one_is_not(
    harness_factory, tmp_path, symbols
):
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition=[
            {"uri": "{root}/ui/a.ts", "range": _fake_range(3)},
            {"uri": "{root}/ui/a.ts", "range": _fake_range(20)},
        ],
        document_symbol={"a.ts": symbols},
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    (repo / "ui").mkdir()
    create_commit(repo, "ui/tsconfig.json", "{}\n", "feat: ui")
    create_commit(repo, "ui/a.ts", "export const Foo = () => 1;\n", "feat: a")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "ui/a.ts", 30, 0))

    # The nested const would pin line 4 alone: the whole of Foo is the Fragment.
    assert run(scenario())["targets"] == [
        {
            "path": "ui/a.ts",
            "range": {"start": 1, "end": 10},
            "anchor": 4,
            "symbol": "Foo",
            "inRev": True,
        },
        {
            "path": "ui/a.ts",
            "range": {"start": 21, "end": 21},
            "symbol": "LIMIT",
            "inRev": True,
        },
    ]


def test_a_cold_first_click_waits_for_the_project_load_to_list_uses(
    harness_factory, tmp_path
):
    # tsserver answers references with [] until its project load ends.
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition={"uri": "{root}/ui/a.ts", "range": _fake_range(0)},
        references=[{"uri": "{root}/ui/b.ts", "range": _fake_range(2)}],
        load_secs=0.3,
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    (repo / "ui").mkdir()
    create_commit(repo, "ui/tsconfig.json", "{}\n", "feat: ui")
    create_commit(repo, "ui/a.ts", "export const a = 1;\n", "feat: a")
    create_commit(repo, "ui/b.ts", "\n\na;\n", "feat: b")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "ui/a.ts", 1, 1))

    answer = run(scenario())
    assert answer["reason"] == "ok"
    assert [r["path"] for r in answer["references"]] == ["ui/b.ts"]


def test_one_server_per_language_reads_every_folder_of_the_worktree(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(tmp_path / "lsp")
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    for name in ("ui/a.ts", "ui/b.tsx", "jig/c.ts", "models.py"):
        (repo / name).parent.mkdir(exist_ok=True)
        (repo / name).write_text("// new\n")
    git(repo, "add", ".")
    git(repo, "commit", "-m", "feat: two folders")
    sha = git(repo, "rev-parse", "HEAD").stdout.strip()
    # Each differs from the sha. ui/ imports from jig/, so the TypeScript
    # server needs jig/c.ts at the sha too.
    for name in ("ui/a.ts", "jig/c.ts", "models.py"):
        (repo / name).write_text("// moved\n")
    # The nearest runtime above the file of the first click.
    (repo / "sdk").mkdir()
    (repo / "sdk/server.js").write_text("")
    (repo / "ui/sdk").mkdir()
    runtime = repo / "ui/sdk/server.js"
    runtime.write_text("")

    async def scenario():
        async with harness.client() as api:
            await api.get_json(_definition_query(sha, "ui/b.tsx"))
            await api.get_json(_definition_query(sha, "orders.py"))
            await api.get_json(_definition_query(sha, "jig/c.ts"))
            harness.worktrees.worktrees[0] = {
                **harness.worktrees.worktrees[0],
                "isClosed": True,
            }
            assert (await api.post("/api/worktrees/refresh")).status < 300
            await fake.stopped(count=2)

    run(scenario())
    assert [
        (p["rootUri"], p.get("initializationOptions")) for p in fake.asked("initialize")
    ] == [
        (repo.as_uri(), {"sdk": {"path": str(runtime)}}),
        (repo.as_uri(), None),
    ]
    opened = [
        (
            p["textDocument"]["uri"].removeprefix(repo.as_uri() + "/"),
            p["textDocument"]["languageId"],
        )
        for p in fake.asked("textDocument/didOpen")
    ]
    # The click on jig/c.ts opens nothing: its server holds it already.
    assert opened == [
        ("jig/c.ts", "typescript"),
        ("ui/a.ts", "typescript"),
        ("ui/b.tsx", "typescriptreact"),
        ("models.py", "python"),
        ("orders.py", "python"),
    ]


def test_a_click_on_a_definition_lists_its_uses_in_the_rev(harness_factory, tmp_path):
    # `total` is defined on orders.py line 1, characters 4-9.
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition={
            "uri": "{root}/orders.py",
            "range": {
                "start": {"line": 0, "character": 4},
                "end": {"line": 0, "character": 9},
            },
        },
        references=[
            {"uri": "{root}/orders.py", "range": _fake_range(20)},
            # A second use on the same line.
            {
                "uri": "{root}/orders.py",
                "range": {
                    "start": {"line": 20, "character": 12},
                    "end": {"line": 20, "character": 17},
                },
            },
            {"uri": "{root}/.venv/lib/site.py", "range": _fake_range(2)},
            {"uri": "{root}/models.py", "range": _fake_range(4)},
            {"uri": "{root}/orders.py", "range": _fake_range(0)},
        ],
        document_symbol={"models.py": [_symbol("use", 12, 3, 6)]},
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    create_commit(repo, "models.py", "use = 1\n", "feat: models")
    (repo / ".venv/lib").mkdir(parents=True)
    (repo / ".venv/lib/site.py").write_text("x = 1\n")

    async def scenario():
        async with harness.client() as api:
            on_name = await api.get_json(_definition_query("branch", "orders.py", 1, 6))
            # Line 1 still, but character 12 is past the name: a use, not the definition.
            past_name = await api.get_json(
                _definition_query("branch", "orders.py", 1, 12)
            )
            fake.reply(references=[])
            no_uses = await api.get_json(_definition_query("branch", "orders.py", 1, 4))
            return on_name, past_name, no_uses

    on_name, past_name, no_uses = run(scenario())
    # By path then line, one per line; the .venv use is in no rev, so it drops out.
    assert on_name == {
        "rev": "branch",
        "reason": "ok",
        "targets": [
            {"path": "orders.py", "range": {"start": 1, "end": 26}, "inRev": True}
        ],
        "references": [
            {
                "path": "models.py",
                "range": {"start": 4, "end": 7},
                "anchor": 5,
                "symbol": "use",
                "inRev": True,
            },
            {"path": "orders.py", "range": {"start": 1, "end": 26}, "inRev": True},
            {
                "path": "orders.py",
                "range": {"start": 16, "end": 46},
                "anchor": 21,
                "inRev": True,
            },
        ],
    }
    assert past_name["references"] is None
    assert (no_uses["reason"], no_uses["references"]) == ("no_references", [])
    uri = (repo / "orders.py").as_uri()
    assert fake.asked("textDocument/references") == [
        {
            "textDocument": {"uri": uri},
            "position": {"line": 0, "character": c},
            "context": {"includeDeclaration": False},
        }
        for c in (6, 4)
    ]
    # One symbol request per path in a click, for its target and its uses.
    assert [
        Path(p["textDocument"]["uri"]).name
        for p in fake.asked("textDocument/documentSymbol")
    ] == ["orders.py", "models.py", "orders.py", "orders.py"]


def test_a_failed_references_request_fails_the_route(harness_factory, tmp_path):
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition={"uri": "{root}/orders.py", "range": _fake_range(0)},
        references_error=True,
    )
    harness = harness_factory(language_servers=fake.servers)
    _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            return await api.get(_definition_query("branch", "orders.py", 1, 1))

    # Unlike a symbol error, no answer stands without the uses.
    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (
        502,
        "language_server_failed",
    )


def test_the_uses_past_the_cap_are_counted_not_listed(harness_factory, tmp_path):
    lines = [("orders.py", n) for n in range(60)] + [
        ("models.py", n) for n in range(43)
    ]
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        definition={"uri": "{root}/orders.py", "range": _fake_range(0)},
        references=[
            {"uri": "{root}/" + name, "range": _fake_range(n)}
            for name, n in reversed(lines)
        ],
    )
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    create_commit(repo, "models.py", "use = 1\n", "feat: models")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "orders.py", 1, 1))

    answer = run(scenario())
    listed = [
        (r["path"], r.get("anchor", r["range"]["start"])) for r in answer["references"]
    ]
    assert listed == [("models.py", n) for n in range(1, 44)] + [
        ("orders.py", n) for n in range(1, 58)
    ]
    assert answer["moreReferences"] == 3


def test_the_definition_route_keeps_the_rev_overlay_in_step(harness_factory, tmp_path):
    fake = FakeLanguageServer(tmp_path / "lsp")
    harness = harness_factory(language_servers=fake.servers)
    repo = _repo_dir(tmp_path)
    _point_alpha_at_a_repo(harness, repo)
    first = create_commit(repo, "models.py", "A = 1\n", "feat: models")
    (repo / "models.py").write_text("B = 2\n")
    (repo / "orders.py").write_text("print(2)\n")

    async def scenario():
        steps = []

        async def ask(rev, file):
            seen = len(fake.documents())
            await api.get_json(_definition_query(rev, file))
            steps.append(fake.documents()[seen:])

        async with harness.client() as api:
            await ask(first, "orders.py")
            await ask(first, "models.py")
            (repo / "models.py").write_text("A = 1\n")
            await ask(first, "orders.py")
            create_commit(repo, "models.py", "C = 3\n", "feat: more models")
            await ask("branch", "orders.py")
            await ask("uncommitted", "orders.py")
        return steps

    at_sha, again, one_stops, new_commit, switched = run(scenario())
    # Each differing Python file at the sha's text, and the clicked file;
    # readme.md differs too, but no server reads it.
    assert sorted(at_sha) == [
        ("didOpen", "models.py", "A = 1\n"),
        ("didOpen", "orders.py", "print(1)\n"),
    ]
    # The same sha needs the same files: nothing reopens.
    assert again == []
    # models.py matches the sha again, so the server reads it from disk.
    assert one_stops == [("didClose", "models.py", None)]
    # `branch` now resolves to a new commit: the set closes and reopens.
    assert new_commit == [
        ("didClose", "orders.py", None),
        ("didOpen", "orders.py", "print(1)\n"),
    ]
    # The working tree: only the clicked file, at its disk text.
    assert switched == [
        ("didClose", "orders.py", None),
        ("didOpen", "orders.py", "print(2)\n"),
    ]


def test_the_definition_route_says_no_server_for_a_file_no_server_reads(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(tmp_path / "lsp")
    harness = harness_factory(language_servers=fake.servers)
    _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            return await api.get_json(_definition_query("branch", "readme.md"))

    assert run(scenario()) == {
        "rev": "branch",
        "reason": "no_server",
        "targets": [],
        "references": None,
    }
    assert fake.messages() == []


def test_the_definition_route_reports_a_server_that_does_not_start(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(
        tmp_path / "lsp",
        command=(
            sys.executable,
            "-c",
            "import sys; sys.stderr.write('no node runtime'); sys.exit(1)",
        ),
    )
    harness = harness_factory(language_servers=fake.servers)
    _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            return await api.get(_definition_query("branch", "orders.py"))

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (
        502,
        "language_server_failed",
    )
    assert "no node runtime" in reply.body["error"]["message"]


def test_a_crashed_language_server_starts_again_and_reopens_the_overlay(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(tmp_path / "lsp", crash_on=2)
    harness = harness_factory(language_servers=fake.servers)
    sha = _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            await api.get_json(_definition_query(sha, "orders.py"))
            crashed = await api.get(_definition_query(sha, "orders.py"))
            seen = len(fake.documents())
            again = await api.get_json(_definition_query(sha, "orders.py"))
            return crashed, again, fake.documents()[seen:]

    crashed, again, reopened = run(scenario())
    assert (crashed.status, crashed.body["error"]["code"]) == (
        502,
        "language_server_failed",
    )
    assert "the fake server fell over" in crashed.body["error"]["message"]
    assert again["reason"] == "no_definition"
    # The new process knows no open file, so the overlay opens again.
    assert reopened == [("didOpen", "orders.py", "print(1)\n")]


@pytest.mark.parametrize("change", ["closes", "goes"])
def test_a_worktree_row_that_closes_or_goes_stops_its_language_server(
    harness_factory, tmp_path, change
):
    fake = FakeLanguageServer(tmp_path / "lsp")
    harness = harness_factory(language_servers=fake.servers)
    _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            await api.get_json(_definition_query("branch", "orders.py"))
            assert "exit" not in fake.methods()
            if change == "closes":
                harness.worktrees.worktrees[0] = {
                    **harness.worktrees.worktrees[0],
                    "isClosed": True,
                }
            else:
                del harness.worktrees.worktrees[0]
            assert (await api.post("/api/worktrees/refresh")).status < 300
            await fake.stopped()

    run(scenario())


def test_stopping_the_orchestrator_stops_its_language_servers(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(tmp_path / "lsp")
    harness = harness_factory(language_servers=fake.servers)
    _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            await api.get_json(_definition_query("branch", "orders.py"))
            assert "exit" not in fake.methods()
        await fake.stopped()

    run(scenario())


def test_an_idle_language_server_stops_and_the_next_request_starts_it_again(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(tmp_path / "lsp")
    harness = harness_factory(language_servers=fake.servers)
    _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            await api.get_json(_definition_query("branch", "orders.py"))
            fake.idle.set()
            await fake.stopped()
            fake.idle.clear()
            return await api.get_json(_definition_query("branch", "orders.py"))

    assert run(scenario())["reason"] == "no_definition"
    assert fake.methods().count("initialize") == 2


def test_the_diff_and_excerpt_routes_mark_the_files_a_server_reads(
    harness_factory, tmp_path
):
    fake = FakeLanguageServer(tmp_path / "lsp")
    harness = harness_factory(language_servers=fake.servers)
    _point_alpha_at_a_repo(harness, _repo_dir(tmp_path))

    async def scenario():
        async with harness.client() as api:
            base = "/api/worktrees/northwind-alpha/"
            uncommitted = await api.get_json(base + "diff?rev=uncommitted")
            branch = await api.get_json(base + "diff?rev=branch")
            excerpts = [
                await api.get_json(f"{base}excerpt?rev=branch&path={file}")
                for file in ("orders.py", "readme.md")
            ]
            return uncommitted, branch, excerpts

    uncommitted, branch, excerpts = run(scenario())
    assert [(f["path"], f["navigable"]) for f in uncommitted["files"]] == [
        ("readme.md", False)
    ]
    assert [(f["path"], f["navigable"]) for f in branch["files"]] == [
        ("orders.py", True)
    ]
    assert [(e["path"], e["navigable"]) for e in excerpts] == [
        ("orders.py", True),
        ("readme.md", False),
    ]


@pytest.mark.parametrize(
    "query",
    [
        f"{route}?{query}"
        for route in ("file", "excerpt")
        for query in ("path=readme.md", "rev=branch", "rev=branch&path=../escape")
    ]
    + ["tree"]
    + [
        f"definition?{query}"
        for query in (
            "path=orders.py&line=1&character=0",
            "rev=branch&line=1&character=0",
            "rev=branch&path=../escape.py&line=1&character=0",
            "rev=branch&path=orders.py&line=x&character=0",
            "rev=branch&path=orders.py&line=1",
            "rev=branch&path=orders.py&line=0&character=0",
            "rev=branch&path=orders.py&line=1&character=-1",
        )
    ],
)
def test_the_file_routes_refuse_a_query_without_a_rev_or_a_safe_path(
    harness, tmp_path, query
):
    _point_alpha_at_a_repo(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            return await api.get(f"/api/worktrees/northwind-alpha/{query}")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")


def test_the_raw_route_serves_one_side_as_bytes_that_cannot_run_script(
    harness, tmp_path
):
    _point_alpha_at_a_repo(harness, tmp_path)
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    (tmp_path / "logo.svg").write_bytes(svg)

    async def scenario():
        async with harness.client() as api:
            base = "/api/worktrees/northwind-alpha/raw?rev="
            replies = []
            for query in (
                "uncommitted&path=logo.svg&side=new",
                "branch&path=orders.py&side=new",
                "branch&path=orders.py&side=old&oldPath=readme.md",
            ):
                # The shared reply helper decodes text; read the bytes as they are.
                async with api.session.get(base + query) as response:
                    replies.append((response.headers, await response.read()))
            return replies

    (svg_headers, svg_body), (_, py_body), (_, renamed_body) = run(scenario())
    # The rev rules are the domain suite's; this pins the query, the bytes and the headers.
    assert (svg_body, svg_headers["Content-Type"]) == (svg, "image/svg+xml")
    assert py_body == b"print(1)\n"
    assert renamed_body == b"one\n"
    assert svg_headers["X-Content-Type-Options"] == "nosniff"
    assert svg_headers["Content-Security-Policy"].startswith(
        "sandbox; default-src 'none'"
    )


@pytest.mark.parametrize(
    ("query", "status", "code"),
    [
        ("rev=branch&path=orders.py&side=old", 404, "unknown_id"),
        ("rev=branch&path=../escape&side=new", 400, "invalid"),
        ("rev=branch&path=orders.py&side=both", 400, "invalid"),
        ("rev=branch&path=orders.py", 400, "invalid"),
    ],
)
def test_the_raw_route_refuses_a_missing_side_or_a_bad_query(
    harness, tmp_path, query, status, code
):
    _point_alpha_at_a_repo(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            return await api.get(f"/api/worktrees/northwind-alpha/raw?{query}")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (status, code)


def test_the_raw_route_refuses_a_side_past_the_cap_as_invalid(
    harness, tmp_path, monkeypatch
):
    _point_alpha_at_a_repo(harness, tmp_path)
    monkeypatch.setattr("mael_domain.worktree_changes.MAX_RAW_BYTES", 2)

    async def scenario():
        async with harness.client() as api:
            return await api.get(
                "/api/worktrees/northwind-alpha/raw?rev=branch&path=orders.py&side=new"
            )

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")


def test_the_changes_routes_refuse_an_unknown_or_closed_worktree(harness, tmp_path):
    _point_alpha_at_a_repo(harness, tmp_path)
    harness.worktrees.worktrees.append(
        {**harness.worktrees.worktrees[0], "id": "northwind-bravo", "isClosed": True}
    )

    async def scenario():
        async with harness.client() as api:
            return [
                await api.get(f"/api/worktrees/{worktree}/{route}")
                for worktree in ("northwind-zulu", "northwind-bravo")
                for route in (
                    "changes",
                    "diff?rev=branch",
                    "file?rev=branch&path=a",
                    "raw?rev=branch&path=a&side=new",
                    "tree?rev=branch",
                    "excerpt?rev=branch&path=a",
                    "definition?rev=branch&path=a.py&line=1&character=0",
                )
            ]

    replies = run(scenario())
    assert [(r.status, r.body["error"]["code"]) for r in replies] == [
        (404, "unknown_id")
    ] * 14


def test_the_diff_route_refuses_a_request_that_names_no_rev(harness, tmp_path):
    _point_alpha_at_a_repo(harness, tmp_path)

    async def scenario():
        async with harness.client() as api:
            return await api.get("/api/worktrees/northwind-alpha/diff")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")


@pytest.mark.parametrize(
    "route",
    ["diff?", "file?path=readme.md&", "definition?path=orders.py&line=1&character=0&"],
)
def test_the_diff_and_file_routes_refuse_a_sha_outside_the_branch(
    harness, tmp_path, route
):
    _point_alpha_at_a_repo(harness, tmp_path)
    on_main = git(tmp_path, "rev-parse", "main").stdout.strip()

    async def scenario():
        async with harness.client() as api:
            return await api.get(f"/api/worktrees/northwind-alpha/{route}rev={on_main}")

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (404, "unknown_id")


def env_events(harness, agent_id: str = "ag1") -> list:
    return told_events(harness, "env.", agent_id)


def test_starting_an_environment_passes_the_action_and_refreshes_the_world(harness):
    harness.daemon.rows["ag1"] = agent_row()
    acted: list[tuple[str, str, str | None]] = []

    def env(
        project: str, nato: str, path: str, action: str, service: str | None, **_
    ) -> None:
        acted.append((nato, action, service))
        harness.worktrees.worktrees[0] = {
            **harness.worktrees.worktrees[0],
            "env": {"state": "running", "services": []},
        }

    harness.worktrees.env = env

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api, "/api/worktrees/northwind-alpha/env", {"action": "start"}
            )
            await wait_until(lambda: env_events(harness))
            return op, await api.get_json("/api/worktrees")

    op, worktrees = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == (
        "done",
        "env",
        "Started the environment of alpha",
    )
    assert acted == [("alpha", "start", None)]
    assert worktrees["worktrees"][0]["env"]["state"] == "running"
    [event] = env_events(harness)
    assert (event.type, event.attrs) == (
        "env.started",
        {"worktree": "alpha", "action": "start"},
    )


def test_an_env_operation_does_not_tell_the_agent_that_asked_for_it(harness):
    asker, other = str(uuid.uuid4()), str(uuid.uuid4())
    harness.daemon.rows["ag1"] = agent_row("ag1", session=asker)
    harness.daemon.rows["ag2"] = agent_row("ag2", session=other)
    harness.worktrees.env = lambda *_, **__: None

    async def scenario():
        async with harness.client() as api:
            await operated(
                api,
                "/api/worktrees/northwind-alpha/env",
                {"action": "stop", "service": "ladle", "session": asker},
            )
            await wait_until(lambda: env_events(harness, "ag2"))

    run(scenario())
    assert env_events(harness, "ag1") == []
    [event] = env_events(harness, "ag2")
    assert (event.type, event.attrs["service"]) == ("env.stopped", "ladle")


@pytest.mark.parametrize(
    ("refusal", "state"),
    [
        (RuntimeError("port 3470 is taken"), "failed"),
        (CloseBlocked("Missing secrets: API_KEY."), "refused"),
    ],
    ids=["error", "missing-secrets"],
)
def test_a_failed_env_operation_tells_the_agent_the_error(harness, refusal, state):
    harness.daemon.rows["ag1"] = agent_row()
    _refusing_env(harness, refusal)

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api, "/api/worktrees/northwind-alpha/env", {"action": "start"}
            )
            await wait_until(lambda: env_events(harness))
            return op

    op = run(scenario())
    assert op["state"] == state
    [event] = env_events(harness)
    assert event.type == "env.failed"
    assert str(refusal) in event.body


def test_an_env_start_refused_for_a_locked_store_tells_no_agent(harness):
    harness.daemon.rows["ag1"] = agent_row()
    _refusing_env(harness, EnvNeedsUnlock("The Secret store is locked."))

    async def scenario():
        async with harness.client() as api:
            env = "/api/worktrees/northwind-alpha/env"
            op = await operated(api, env, {"action": "start"})
            # A later stop's tell is the sync point: a start tell would land first.
            harness.worktrees.env = lambda *_, **__: None
            await operated(api, env, {"action": "stop"})
            await wait_until(lambda: env_events(harness))
            return op

    op = run(scenario())
    assert op["state"] == "refused"
    assert [event.type for event in env_events(harness)] == ["env.stopped"]


def _refusing_env(harness, refusal):
    def env(project, nato, path, action, service, **_):
        raise refusal

    harness.worktrees.env = env


def _unlock_prompts(harness) -> list[dict]:
    return [
        a
        for a in harness.orch.world["attention"].values()
        if a["kind"] == "secret_unlock"
    ]


def test_a_start_refused_by_a_locked_store_raises_one_unlock_prompt_of_each_start(
    harness,
):
    _refusing_env(harness, EnvNeedsUnlock("The Secret store is locked."))
    env = "/api/worktrees/northwind-alpha/env"

    async def scenario():
        async with harness.client() as api:
            ops = [
                await operated(api, env, {"action": "start"}),
                await operated(api, env, {"action": "restart", "service": "ladle"}),
                await operated(api, env, {"action": "start"}),
            ]
            return ops, _unlock_prompts(harness)

    ops, prompts = run(scenario())
    assert [op["state"] for op in ops] == ["refused"] * 3
    (item,) = prompts
    assert (item["agentId"], item["taskId"], item["clearedAt"]) == (None, None, None)
    assert item["prompt"] == {
        "kind": "secret_unlock",
        "starts": [
            {
                "worktreeId": "northwind-alpha",
                "project": "northwind",
                "nato": "alpha",
                "action": "start",
                "service": None,
            },
            {
                "worktreeId": "northwind-alpha",
                "project": "northwind",
                "nato": "alpha",
                "action": "restart",
                "service": "ladle",
            },
        ],
    }


@pytest.mark.parametrize(
    ("refusal", "locked"),
    [
        (CloseBlocked("Missing secrets: API_KEY."), True),
        (EnvNeedsUnlock("The Secret store is locked."), False),
    ],
    ids=["missing-secrets", "unlocked-since"],
)
def test_a_refused_start_raises_no_unlock_prompt_when_the_lock_is_not_why(
    harness_factory, refusal, locked
):
    harness = harness_factory(store_locked=lambda: locked)
    _refusing_env(harness, refusal)

    async def scenario():
        async with harness.client() as api:
            op = await operated(
                api, "/api/worktrees/northwind-alpha/env", {"action": "start"}
            )
            return op, _unlock_prompts(harness)

    op, prompts = run(scenario())
    assert op["state"] == "refused"
    assert prompts == []


def test_starting_one_service_passes_its_name_to_the_model(harness):
    acted: list[tuple[str, str | None]] = []
    harness.worktrees.env = lambda p, n, path, action, service, **_: acted.append(
        (action, service)
    )

    async def scenario():
        async with harness.client() as api:
            return await operated(
                api,
                "/api/worktrees/northwind-alpha/env",
                {"action": "start", "service": "ladle"},
            )

    op = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == (
        "done",
        "env",
        "Started ladle in alpha",
    )
    assert acted == [("start", "ladle")]


def test_an_install_in_the_body_reaches_the_start(harness):
    asked: list[bool | None] = []
    harness.worktrees.env = lambda p, n, path, action, service, **kw: asked.append(
        kw["install"]
    )

    async def scenario():
        async with harness.client() as api:
            await operated(
                api, "/api/worktrees/northwind-alpha/env", {"action": "start"}
            )
            return await operated(
                api,
                "/api/worktrees/northwind-alpha/env",
                {"action": "start", "install": True},
            )

    assert run(scenario())["state"] == "done"
    assert asked == [None, True]


def test_an_env_call_with_no_action_starts(harness):
    acted: list[str] = []
    harness.worktrees.env = lambda p, n, path, action, service, **_: acted.append(
        action
    )

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/worktrees/northwind-alpha/env")

    op = run(scenario())
    assert op["state"] == "done"
    assert acted == ["start"]


def test_an_unknown_env_action_is_refused_before_the_model_runs(harness):
    acted: list[str] = []
    harness.worktrees.env = lambda p, n, path, action, service, **_: acted.append(
        action
    )

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/worktrees/northwind-alpha/env", {"action": "bounce"}
            )

    reply = run(scenario())
    assert reply.status == 400
    assert "bounce" in reply.body["error"]["message"]
    assert acted == []


def test_a_server_that_cannot_change_environments_says_so(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/worktrees/northwind-alpha/env", {"action": "stop"}
            )

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot start or stop environments" in reply.body["error"]["message"]


def test_creating_a_terminal_puts_its_link_on_the_row_without_a_re_read(harness):
    asked: list[tuple[str, str, str]] = []
    url = "cmux://workspace/W/pane/P"

    def ensure_terminal(project: str, nato: str, path: str) -> str:
        asked.append((project, nato, path))
        return url

    harness.worktrees.ensure_terminal = ensure_terminal

    async def scenario():
        async with harness.client() as api:
            reads = harness.worktrees.reads
            reply = await api.post("/api/worktrees/northwind-alpha/terminal")
            reads_after = harness.worktrees.reads
            return reply, await api.get_json("/api/worktrees"), reads_after - reads

    reply, worktrees, reads = run(scenario())
    assert reply.status == 200
    assert reply.body == {"shellUrl": url}
    assert asked == [(PROJECT, "alpha", WORKTREE_PATH)]
    # The source was not asked: the link was written into the row itself.
    assert worktrees["worktrees"][0]["shellUrl"] == url
    assert reads == 0


def test_a_terminal_that_fails_says_why(harness):
    def ensure_terminal(project: str, nato: str, path: str) -> str:
        raise RuntimeError("split refused")

    harness.worktrees.ensure_terminal = ensure_terminal

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/terminal")

    reply = run(scenario())
    assert reply.status == 400
    assert (
        reply.body["error"]["message"] == "Could not create the terminal: split refused"
    )


def test_a_terminal_cmux_refuses_is_invalid(harness):
    def ensure_terminal(project: str, nato: str, path: str) -> str:
        raise CloseBlocked("cmux could not make the terminal")

    harness.worktrees.ensure_terminal = ensure_terminal

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/terminal")

    reply = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert reply.body["error"]["message"] == "cmux could not make the terminal"


def test_a_server_that_cannot_ensure_terminals_says_so(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/worktrees/northwind-alpha/terminal")

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot create terminals" in reply.body["error"]["message"]


# --- the cmux terminal of a remote client -----------------------------------
#
# A terminal command names the host the browser is on and the host that owns
# the worktree. One host: that host's local terminal. Two: an SSH shell from
# the browser's host to the worktree's SSH target.

SSH_TARGET = f"sam@monolith.ts.net:{WORKTREE_PATH}"
LAPTOP_TARGET = "sam@laptop.ts.net:/Users/sam/northwind-alpha"
REMOTE_LINK = "cmux://workspace/LAPTOP-W/pane/LAPTOP-P"
LOCAL_LINK = "cmux://workspace/HERE/pane/P"
CREATE_TERMINAL = {"type": "worktree.createTerminal", "worktreeId": "northwind-alpha"}
LAPTOP_WORKTREE = "laptop:northwind-alpha"


def with_target(
    harness: "Harness", ssh_target: str = SSH_TARGET, link: str = LOCAL_LINK
) -> "Harness":
    harness.worktrees.worktrees[0]["sshTarget"] = ssh_target
    harness.worktrees.ensure_terminal = lambda *_: link
    return harness


class Terminals:
    """What one machine's cmux was asked for: each SSH workspace, by name and target."""

    def __init__(self, link: str, fail: bool = False) -> None:
        self.made: list[tuple[str, str]] = []
        self.link = link
        self.fail = fail

    def __call__(self, name, target) -> str:
        if self.fail:
            raise CloseBlocked("cmux could not make the terminal")
        self.made.append((name, str(target)))
        return self.link


@asynccontextmanager
async def laptop_and_server(store, laptop_cmux: Terminals, server_cmux=None):
    """A served ``laptop`` remote host, and a served server that names it in ``hosts:``.

    Yields the server's harness and API client once the laptop's worktree
    has merged into the server's world.
    """
    laptop = with_target(
        Harness(InMemoryTaskTable(), ids=IdSpace("laptop")),
        LAPTOP_TARGET,
        REMOTE_LINK,
    )
    laptop.worktrees.ssh_terminal = laptop_cmux
    async with laptop.serving() as port:
        link = RemoteHost(
            "laptop", f"http://127.0.0.1:{port}", token=HOST_KEY, backoff=0.02
        )
        server = with_target(Harness(store, remote_hosts={"laptop": link}))
        server.worktrees.ssh_terminal = server_cmux
        async with server.client() as api:
            await until(
                api,
                "/api/worktrees",
                lambda b: LAPTOP_WORKTREE in [w["id"] for w in b["worktrees"]],
            )
            yield server, api


def test_a_browser_on_the_laptop_gets_an_ssh_shell_on_the_servers_worktree(store):
    laptop_cmux = Terminals(REMOTE_LINK)

    async def scenario():
        async with laptop_and_server(store, laptop_cmux) as (server, _api):
            reply = await server.orch.handle_command(
                {**CREATE_TERMINAL, "clientHost": "laptop", "worktreeHost": ""}
            )
            return reply, server.orch.world["worktrees"]["northwind-alpha"]

    reply, row = run(scenario())
    assert reply == {"ok": True, "result": {"shellUrl": REMOTE_LINK}}
    assert laptop_cmux.made == [("northwind-alpha@monolith", SSH_TARGET)]
    # The link names a pane on the laptop: it stays out of the shared world.
    assert row.get("shellUrl", "") == ""


def test_a_browser_on_the_laptop_hears_why_its_cmux_failed(store):
    async def scenario():
        async with laptop_and_server(store, Terminals("", fail=True)) as (server, _):
            return await server.orch.handle_command(
                {**CREATE_TERMINAL, "clientHost": "laptop", "worktreeHost": ""}
            )

    reply = run(scenario())
    assert reply["error"]["code"] == "unreachable"
    assert "cmux could not make the terminal" in reply["error"]["message"]


def test_a_browser_on_the_laptop_gets_the_laptops_own_terminal_for_its_worktree(
    store,
):
    """Not forwarded: the laptop would see the server, not the browser, as its client."""
    laptop_cmux = Terminals(REMOTE_LINK)

    async def scenario():
        async with laptop_and_server(store, laptop_cmux) as (server, _api):
            return await server.orch.handle_command(
                {
                    "type": "worktree.createTerminal",
                    "worktreeId": LAPTOP_WORKTREE,
                    "clientHost": "laptop",
                    "worktreeHost": "laptop",
                }
            )

    reply = run(scenario())
    assert reply == {"ok": True, "result": {"shellUrl": REMOTE_LINK}}
    assert laptop_cmux.made == []


def test_a_browser_here_gets_an_ssh_shell_on_the_laptops_worktree(store):
    """Through the route: a local browser, and a worktree the server does not forward."""
    server_cmux = Terminals(LOCAL_LINK)

    async def scenario():
        laptop = Terminals(REMOTE_LINK)
        async with laptop_and_server(store, laptop, server_cmux) as (server, api):
            reply = await api.post(f"/api/worktrees/{LAPTOP_WORKTREE}/terminal")
            return reply, laptop.made

    reply, laptop_made = run(scenario())
    assert reply.status == 200
    assert reply.body == {"shellUrl": LOCAL_LINK}
    assert server_cmux.made == [("northwind-alpha@laptop", LAPTOP_TARGET)]
    assert laptop_made == []


def refusal_of(harness: "Harness", **client) -> dict:
    """The refusal of a terminal command from ``client``, with no laptop online."""

    async def scenario():
        await harness.orch.start()
        try:
            return await harness.orch.handle_command({**CREATE_TERMINAL, **client})
        finally:
            await harness.orch.stop()

    return run(scenario())["error"]


def offline_laptop(harness_factory, ssh_target: str = SSH_TARGET) -> "Harness":
    # Nothing listens on port 9, so the link never comes up.
    laptop = RemoteHost("laptop", "http://127.0.0.1:9", backoff=10.0)
    return with_target(harness_factory(remote_hosts={"laptop": laptop}), ssh_target)


def test_a_remote_client_whose_host_is_offline_hears_unreachable(harness_factory):
    harness = offline_laptop(harness_factory)
    error = refusal_of(harness, clientHost="laptop", worktreeHost="")
    assert error["code"] == "unreachable"


@pytest.mark.parametrize(
    ("ssh_target", "words"),
    [
        ("", "Set dev_host"),
        ("DOMAIN\\sam@monolith:/p", "is not user@host:/path"),
    ],
)
def test_a_worktree_with_no_usable_ssh_target_says_why(
    harness_factory, ssh_target, words
):
    harness = offline_laptop(harness_factory, ssh_target)
    harness.worktrees.ssh_terminal = Terminals(LOCAL_LINK)
    error = refusal_of(harness, clientHost="laptop", worktreeHost="")
    assert words in error["message"]


@pytest.mark.parametrize("client_host", [None, "cobalt"])
def test_a_client_on_no_remote_host_is_refused(harness_factory, client_host):
    harness = offline_laptop(harness_factory)
    error = refusal_of(harness, clientHost=client_host, worktreeHost="")
    assert error["message"] == (
        "Open cmux from this machine, or from a remote host of this server."
    )


def test_a_local_client_still_gets_this_machines_terminal(harness_factory):
    harness = offline_laptop(harness_factory)

    async def scenario():
        await harness.orch.start()
        try:
            reply = await harness.orch.handle_command(
                {**CREATE_TERMINAL, "clientHost": "", "worktreeHost": ""}
            )
            return reply, harness.orch.world["worktrees"]["northwind-alpha"]
        finally:
            await harness.orch.stop()

    reply, row = run(scenario())
    assert reply["result"] == {"shellUrl": LOCAL_LINK}
    assert row["shellUrl"] == LOCAL_LINK


async def _addresses_of(table: dict[str, set[str]], host: str) -> set[str]:
    return table.get(host, set())


@pytest.mark.parametrize(
    ("peer", "online", "expected"),
    [
        ("100.64.0.7", True, "laptop"),
        ("::ffff:100.64.0.7", True, "laptop"),
        ("100.64.0.9", True, None),
        # An offline host gets no terminal request, so it is no match.
        ("100.64.0.7", False, None),
        (None, True, None),
    ],
)
def test_a_client_is_on_the_remote_host_whose_address_it_has(
    harness_factory, peer, online, expected
):
    resolve = functools.partial(_addresses_of, {"laptop.ts.net": {"100.64.0.7"}})
    laptop = RemoteHost(
        "laptop", "http://laptop.ts.net:3000", online=online, resolve=resolve
    )
    harness = harness_factory(remote_hosts={"laptop": laptop})
    found = run(harness.orch.client_host(peer))
    assert (found.name if found else None) == expected


def test_the_client_route_says_a_loopback_browser_is_local(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/client")

    assert run(scenario()) == {"local": True, "host": ""}


@pytest.mark.parametrize(
    ("body", "words"),
    [
        ({"name": "northwind-alpha", "sshTarget": "sam@h:rel"}, "user@host"),
        ({"name": "x; rm -rf ~", "sshTarget": SSH_TARGET}, "workspace name"),
    ],
)
def test_a_terminal_request_that_does_not_parse_is_refused(harness, body, words):
    made: list[str] = []
    harness.worktrees.ssh_terminal = lambda name, target: made.append(name) or ""

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/terminals", body)

    reply = run(scenario())
    assert reply.status == 400
    assert words in reply.body["error"]["message"]
    assert made == []


# --- the milestone Maelstrom writes when the user approves a plan ------------


def plan_request(request_id: str = "req-plan") -> dict:
    """The agent asking for its plan to be reviewed, as the host streams one."""
    return {
        "type": "control_request",
        "request_id": request_id,
        "request": {
            "subtype": "can_use_tool",
            "tool_name": "ExitPlanMode",
            "input": {"plan": "# The plan", "planFilePath": "/p.md"},
            "tool_use_id": "toolu_plan",
        },
    }


def plan_decision(*, allow: bool, request_id: str = "req-plan") -> dict:
    """The verdict on that plan, echoed back on the stream."""
    return {
        "type": "control_response",
        "response": {
            "request_id": request_id,
            "response": {"behavior": "allow" if allow else "deny"},
        },
    }


def test_approving_a_plan_records_the_planned_milestone(harness):
    """The stage the agent cannot mark for itself.

    An approval interrupts the agent and clears its context, so there is no
    turn in which it could write the marker. Maelstrom writes it instead, off
    the same world the agent's own markers are priced against.

    No `result` is pushed here, and the row is still written: the approval
    interrupts the planning turn, so no `result` for it is ever coming. A
    marker parked for the flush that agent-written markers use would wait for
    the build turn's `result` and be priced at the build turn's tokens.
    """
    harness.daemon.rows["ag1"] = agent_row(cost="0.5000", tokens=12_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", plan_request())
                harness.daemon.push("ag1", plan_decision(allow=True))
                return await recorded(harness, 1)

    [row] = run(scenario())
    assert row["name"] == "planned"
    assert row["recognised"] is True
    assert row["own_total"] == 12_000
    assert row["cost_usd"] == 0.5


def test_denying_a_plan_records_nothing(harness):
    """The agent goes back to planning: no stage was reached."""
    harness.daemon.rows["ag1"] = agent_row(cost="0.5000", tokens=12_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", plan_request())
                harness.daemon.push("ag1", plan_decision(allow=False))
                harness.daemon.push("ag1", tag_event("Reworking the plan."))
                await wait_until(
                    lambda: any(
                        i["type"] == "message"
                        for i in harness.orch.transcript_log("ag1").items
                    )
                )
                return await harness.orch.milestones.list()

    assert run(scenario()) == []


def test_approving_a_plan_appends_the_transcript_bar(harness):
    """Maelstrom's marker reads on the transcript as an agent's own does."""
    harness.daemon.rows["ag1"] = agent_row(cost="0.5000", tokens=12_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", plan_request())
                harness.daemon.push("ag1", plan_decision(allow=True))
                await recorded(harness, 1)
                return milestone_items(harness)

    [item] = run(scenario())
    assert item["name"] == "planned"
    assert item["recognised"] is True


def test_a_replayed_plan_approval_is_not_recorded_twice(harness):
    """A re-attach replays the `control_response` verbatim.

    Without the `caught_up` guard every reconnect would append a second
    `planned` row, whose delta would be 0.
    """
    harness.daemon.rows["ag1"] = agent_row(cost="0.5000", tokens=12_000)
    harness.daemon.backlog["ag1"] = [
        plan_request(),
        plan_decision(allow=True),
        tag_event("Starting the build."),
    ]

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await wait_until(
                    lambda: any(
                        i["type"] == "message"
                        for i in harness.orch.transcript_log("ag1").items
                    )
                )
                return await harness.orch.milestones.list(), milestone_items(harness)

    rows, items = run(scenario())
    assert rows == []
    assert items == []


# --- the row that closes an agent's ledger -----------------------------------


def test_an_exit_records_what_was_spent_after_the_last_stage(harness):
    """The stages account for the work up to the last marker, and an agent
    goes on spending after it — `/present`, the PR push, the CI watch.

    Without a closing row that spend is invisible: the deltas would no longer
    sum to the total, and the report's question is where the burn went.
    """
    from mael_agent.agent_wire import AGENT_EXITED

    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>built</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=1.0, tokens=10_000))
                await recorded(harness, 1)
                # Spend after the marker, which no stage has claimed. The
                # world has to hold it before the exit, or the closing row is
                # measured against figures the poll has not caught up with.
                harness.daemon.rows["ag1"] = agent_row(cost="1.7500", tokens=28_000)
                await settled(
                    stream,
                    api,
                    "agent",
                    "/api/agents/ag1",
                    lambda b: b["totalTokens"] == 28_000,
                )
                harness.daemon.rows["ag1"]["state"] = "exited(0)"
                harness.daemon.push("ag1", {"type": AGENT_EXITED, "exit_code": 0})
                harness.daemon.end_stream("ag1")
                return await recorded(harness, 2)

    rows = run(scenario())
    assert [row["name"] for row in rows] == ["built", "<final>"]
    assert rows[1]["own_delta"] == 8_000
    assert round(rows[1]["cost_delta"], 4) == 0.75


def test_an_exit_that_spent_nothing_since_the_last_stage_closes_no_row(harness):
    """A marker written on the way out leaves nothing for a closing row to say.

    An empty row would report a stage that cost nothing, which is the same
    false reading a replayed marker would give.
    """
    from mael_agent.agent_wire import AGENT_EXITED

    harness.daemon.rows["ag1"] = agent_row(cost="1.0000", tokens=10_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event("<milestone>built</milestone>"))
                harness.daemon.push("ag1", end_turn(cost=1.0, tokens=10_000))
                await recorded(harness, 1)
                harness.daemon.rows["ag1"]["state"] = "exited(0)"
                harness.daemon.push("ag1", {"type": AGENT_EXITED, "exit_code": 0})
                harness.daemon.end_stream("ag1")
                await wait_until(
                    lambda: harness.orch.world["agents"]["ag1"]["state"] == "exited"
                )
                return await harness.orch.milestones.list()

    rows = run(scenario())
    assert [row["name"] for row in rows] == ["built"]


def test_an_agent_that_reached_no_stage_still_closes_its_ledger(harness):
    """Most agents reach no marker at all, and their spend is the whole run.

    Measured from zero, so the one row carries the lot.
    """
    from mael_agent.agent_wire import AGENT_EXITED

    harness.daemon.rows["ag1"] = agent_row(cost="0.4000", tokens=5_000)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.rows["ag1"]["state"] = "exited(0)"
                harness.daemon.push("ag1", {"type": AGENT_EXITED, "exit_code": 0})
                harness.daemon.end_stream("ag1")
                return await recorded(harness, 1)

    rows = run(scenario())
    assert [row["name"] for row in rows] == ["<final>"]
    assert rows[0]["own_delta"] == 5_000


def test_the_ledger_closes_only_after_the_exit_is_applied(harness):
    """`_exit` has four callers, and the stream and the poll run concurrently.

    The guard that makes an exit idempotent reads the agent's state, so the
    ledger must close after that state is set. Closing first leaves a window
    where two callers both pass the guard and both write a closing row — the
    same duplicate the replay guard exists to prevent.

    The order is what the test can observe: a real race needs two schedulers
    and would flake. This asserts the world already reports the agent exited
    by the time the row is written, which is the property the window needs.
    """
    from mael_agent.agent_wire import AGENT_EXITED

    harness.daemon.rows["ag1"] = agent_row(cost="0.4000", tokens=5_000)
    seen: list[str] = []
    record = harness.orch.milestones.record

    async def watched(milestone):
        seen.append(harness.orch.world["agents"]["ag1"]["state"])
        return await record(milestone)

    harness.orch.milestones.record = watched

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.rows["ag1"]["state"] = "exited(0)"
                harness.daemon.push("ag1", {"type": AGENT_EXITED, "exit_code": 0})
                harness.daemon.end_stream("ag1")
                return await recorded(harness, 1)

    rows = run(scenario())
    assert [row["name"] for row in rows] == ["<final>"]
    assert seen == ["exited"]


# --- attached documents ----------------------------------------------------------

WEBM_BYTES = b"\x1a\x45\xdf\xa3\x00\x00fakewebmdata"
VERIFICATION_PATH = ".drafts/verification.md"
VERIFICATION_TAG = (
    "The login flow works.\n\n"
    f'<doc-file kind="verification" filename="{VERIFICATION_PATH}" title="Login flow">'
)
VERIFICATION_BODY = (
    "# Login flow\n\n![The dashboard](docs/shot.png)\n\n![The flow](docs/flow.webm)\n"
)


#: The bucket names of the two media files: the stem, then a digest of the bytes.
ATTACHED_SHOT = "shot-ae4a7e43881f.png"
ATTACHED_FLOW = "flow-440431cef497.webm"


def is_verification(row: dict) -> bool:
    return row["source"].get("filename") == VERIFICATION_PATH


async def attach_settled(api: Api, harness, marker: str = "Marker.") -> None:
    """Wait until the server has finished with every event pushed so far.

    The stream is read one event at a time, and an event's attach is awaited
    before the next event is read. So a later message showing on the agent
    proves that every earlier attach has finished, or was never started.
    """
    harness.daemon.push("ag1", tag_event(marker))
    await until(api, "/api/agents/ag1", lambda a: a["lastMessage"] == marker)


async def stored(table: InMemoryTaskAttachmentTable) -> list:
    """Each stored Task document with its latest version."""
    return [
        (row, (await table.versions(row.id))[-1]) for row in await table.all_documents()
    ]


@pytest.fixture
def attach_harness(store, tmp_path, images):
    """Builds harnesses over one task-attachment table and one real worktree.

    Each harness is a server life: building a second one over the same table is
    a restart. ``agent`` says whether the host still runs ``ag1``, which works
    on task ``NORT-7`` unless ``linked`` says otherwise.
    """
    worktree = tmp_path / "northwind-alpha"
    (worktree / ".drafts").mkdir(parents=True)
    (worktree / "docs").mkdir()
    (worktree / VERIFICATION_PATH).write_text(VERIFICATION_BODY)
    (worktree / "docs" / "shot.png").write_bytes(PNG_BYTES)
    (worktree / "docs" / "flow.webm").write_bytes(WEBM_BYTES)
    table = InMemoryTaskAttachmentTable()
    seeded = []

    def build(*, agent: bool = True, linked: bool = True) -> Harness:
        harness = Harness(store, document_store=table)
        if not seeded:
            harness.add_task("NORT-7", session=session_of("NORT-7"))
            seeded.append(True)
        if agent:
            session = session_of("NORT-7") if linked else ""
            harness.daemon.rows["ag1"] = agent_row(cwd=str(worktree), session=session)
        return harness

    build.table = table
    build.worktree = worktree
    return build


async def present_verification(stream: EventStream, api: Api, harness) -> dict:
    """Push the verification tag, and return its row once the server attached it."""
    harness.daemon.push("ag1", tag_event(VERIFICATION_TAG))
    body = await settled(
        stream,
        api,
        "document",
        "/api/documents",
        lambda b: any(is_verification(d) and d["version"] == 1 for d in b["documents"]),
    )
    [row] = [d for d in body["documents"] if is_verification(d)]
    await until(
        api,
        f"/api/documents/{row['id']}",
        lambda d: "/api/attachments/" in d["markdown"],
    )
    return row


def test_a_presented_verification_is_attached_with_its_media(attach_harness):
    harness = attach_harness()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                row = await present_verification(stream, api, harness)
                doc = await api.get_json(f"/api/documents/{row['id']}")
                return doc, await stored(attach_harness.table)

    doc, rows = run(scenario())

    [(attached, version)] = rows
    assert (attached.task_key, attached.kind, attached.name, version.version) == (
        f"{PROJECT}/NORT-7",
        "markdown",
        VERIFICATION_PATH,
        1,
    )
    # The document reads from the notebook, so it outlives the worktree.
    assert doc["markdown"] == (
        "# Login flow\n\n"
        f"![The dashboard](/api/attachments/{PROJECT}/NORT-7/{ATTACHED_SHOT})\n\n"
        f"![The flow](/api/attachments/{PROJECT}/NORT-7/{ATTACHED_FLOW})\n"
    )


def test_a_free_agents_verification_is_not_attached(attach_harness):
    harness = attach_harness(linked=False)

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(VERIFICATION_TAG))
                body = await settled(
                    stream, api, "document", "/api/documents", lambda b: b["documents"]
                )
                [row] = body["documents"]
                await attach_settled(api, harness)
                doc = await api.get_json(f"/api/documents/{row['id']}")
                earlier = await api.get(f"/api/documents/{row['id']}?version=1")
                return doc, earlier.status, await stored(attach_harness.table)

    doc, earlier, rows = run(scenario())

    assert rows == []
    assert "/api/files/" in doc["markdown"]
    assert (doc["ref"], doc["versions"], doc["fragments"]) == (None, [], [])
    assert earlier == 404


def test_a_document_of_any_kind_is_stored_under_its_role(attach_harness):
    harness = attach_harness()
    tag = f'<doc-file kind="review" filename="{VERIFICATION_PATH}" title="Notes">'

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(tag))
                await settled(
                    stream, api, "document", "/api/documents", lambda b: b["documents"]
                )
                await attach_settled(api, harness)
                return await stored(attach_harness.table)

    [(row, version)] = run(scenario())
    assert (row.name, row.role, version.title, version.agent_id) == (
        VERIFICATION_PATH,
        "review",
        "Notes",
        "ag1",
    )


def test_a_keep_that_fails_leaves_the_document_and_the_stream_standing(attach_harness):
    """The notebook refusing a write must not stop the agent's stream."""
    harness = attach_harness()

    async def refuse(*args, **fields):
        raise OSError("the notebook is read-only")

    attach_harness.table.put = refuse

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                harness.daemon.push("ag1", tag_event(VERIFICATION_TAG))
                body = await settled(
                    stream, api, "document", "/api/documents", lambda b: b["documents"]
                )
                # A later event still arrives: the stream outlived the failure.
                await attach_settled(api, harness)
                [row] = body["documents"]
                return await api.get_json(f"/api/documents/{row['id']}")

    doc = run(scenario())

    assert (doc["kind"], doc["version"]) == ("verification", 1)
    assert "/api/files/" in doc["markdown"]


def test_a_restarted_server_lists_the_attached_document_and_plays_its_video(
    attach_harness,
):
    """The agent is gone and so is the first server; the notebook still answers."""
    first = attach_harness()

    async def present():
        async with first.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await present_verification(stream, api, first)

    run(present())
    second = attach_harness(agent=False)

    async def scenario():
        async with second.client() as api:
            [row] = (await api.get_json("/api/documents"))["documents"]
            doc = await api.get_json(f"/api/documents/{row['id']}")
            url = f"/api/attachments/{PROJECT}/NORT-7/{ATTACHED_FLOW}"
            async with api.session.get(url, headers={"Range": "bytes=0-3"}) as got:
                return row, doc, got.status, await got.read()

    row, doc, status, body = run(scenario())

    assert (row["kind"], row["title"], row["version"], row["status"]) == (
        "verification",
        "Login flow",
        1,
        "draft",
    )
    stored_id = attachment_id(f"{PROJECT}/NORT-7", VERIFICATION_PATH)
    assert (row["id"], row["taskId"], row["agentId"]) == (
        stored_id,
        f"{PROJECT}/NORT-7",
        "ag1",
    )
    assert row["source"] == {"type": "stored", "name": VERIFICATION_PATH}
    assert row["group"] == {
        "id": row["group"]["id"],
        "title": "Login flow",
        "position": 0,
    }
    assert f"/api/attachments/{PROJECT}/NORT-7/{ATTACHED_SHOT}" in doc["markdown"]
    # A browser seeks a video by range request.
    assert (status, body) == (206, WEBM_BYTES[:4])


def test_a_live_agent_after_a_restart_gives_one_document_per_path(attach_harness):
    """The attach replays the tag; it is the attached document, not a second one."""
    first = attach_harness()

    async def present():
        async with first.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await present_verification(stream, api, first)

    run(present())
    second = attach_harness()
    second.daemon.backlog["ag1"] = [tag_event(VERIFICATION_TAG)]

    async def scenario():
        async with second.client() as api:
            await until(
                api,
                "/api/documents",
                lambda b: any(d["agentId"] == "ag1" for d in b["documents"]),
            )
            await attach_settled(api, second)
            body = await api.get_json("/api/documents")
            return body["documents"], await stored(attach_harness.table)

    documents, rows = run(scenario())

    assert [(d["source"]["filename"], d["version"]) for d in documents] == [
        (VERIFICATION_PATH, 1)
    ]
    assert [version.version for _, version in rows] == [1]


def test_a_replay_does_not_keep_what_the_agent_never_showed(attach_harness):
    """The file changed after the agent showed it, and the agent did not show it again.

    A replay reads the worktree as it stands now, so it must not replace the row.
    """
    first = attach_harness()

    async def present():
        async with first.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await present_verification(stream, api, first)

    run(present())
    (attach_harness.worktree / VERIFICATION_PATH).write_text("Unfinished edit.\n")
    second = attach_harness()
    second.daemon.backlog["ag1"] = [tag_event(VERIFICATION_TAG)]

    async def scenario():
        async with second.client() as api:
            await until(
                api,
                "/api/documents",
                lambda b: any(d["agentId"] == "ag1" for d in b["documents"]),
            )
            await attach_settled(api, second)
            return await stored(attach_harness.table)

    [(_, attached)] = run(scenario())

    assert attached.version == 1
    assert "Unfinished edit." not in attached.body


def test_a_revised_verification_is_the_next_version_of_the_attached_document(
    attach_harness,
):
    harness = attach_harness()

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                first = await present_verification(stream, api, harness)
                (attach_harness.worktree / VERIFICATION_PATH).write_text("Reworked.\n")
                harness.daemon.push("ag1", tag_event(VERIFICATION_TAG))
                await attach_settled(api, harness)
                return await api.get_json(f"/api/documents/{first['id']}")

    doc = run(scenario())

    assert (doc["version"], doc["markdown"]) == (2, "Reworked.\n")


REVIEW_TAG = VERIFICATION_TAG.replace(">", ' review="true">')


async def open_reviews(api: Api) -> list[str]:
    """The document ids of the open review items."""
    items = (await api.get_json("/api/attention?open=1"))["attention"]
    return [i["documentId"] for i in items if i["kind"] == "document_review"]


def test_a_verdict_after_a_restart_reaches_the_agent_and_the_store(attach_harness):
    """The rebuilt document keeps its agent and its group."""
    first = attach_harness()

    async def present():
        async with first.client() as api:
            first.daemon.push("ag1", tag_event(REVIEW_TAG))
            await attach_settled(api, first)
            [row] = (await api.get_json("/api/documents"))["documents"]
            return row

    shown = run(present())
    second = attach_harness()

    async def scenario():
        async with second.client() as api:
            [row] = (await api.get_json("/api/documents"))["documents"]
            reply = await api.post(
                f"/api/documents/{row['id']}/approve", {"version": row["version"]}
            )
            return row, reply

    row, reply = run(scenario())

    assert reply.status == 200
    assert (row["source"]["type"], row["group"]) == ("stored", shown["group"])
    assert [c["id"] for c in said(second)] == ["ag1"]
    [(_, version)] = run(stored(attach_harness.table))
    assert version.review_status == "approved"


@pytest.mark.parametrize(
    ("verdict", "status"), [("approve", "approved"), ("dismiss-review", "stale")]
)
def test_a_settled_review_raises_no_item_after_a_restart(
    attach_harness, verdict, status
):
    """The replayed tag asks for a review the store already holds as settled.

    A dismissed review is settled as ``stale``.
    """
    first = attach_harness()

    async def settle():
        async with first.client() as api:
            first.daemon.push("ag1", tag_event(REVIEW_TAG))
            await attach_settled(api, first)
            [row] = (await api.get_json("/api/documents"))["documents"]
            reply = await api.post(
                f"/api/documents/{row['id']}/{verdict}", {"version": row["version"]}
            )
            return reply, await open_reviews(api)

    reply, reviews = run(settle())
    assert reply.status == 200
    assert reviews == []
    second = attach_harness()
    second.daemon.backlog["ag1"] = [tag_event(REVIEW_TAG)]

    async def scenario():
        async with second.client() as api:
            await attach_settled(api, second)
            documents = (await api.get_json("/api/documents"))["documents"]
            return documents, await open_reviews(api)

    documents, reviews = run(scenario())

    assert [d["status"] for d in documents] == [status]
    assert reviews == []


def test_a_dismiss_the_store_refuses_still_clears_the_review(
    attach_harness, monkeypatch
):
    harness = attach_harness()

    async def refuse(self, presented, **kwargs):
        raise ValueError("the table is read-only")

    async def scenario():
        async with harness.client() as api:
            harness.daemon.push("ag1", tag_event(REVIEW_TAG))
            await attach_settled(api, harness)
            [row] = (await api.get_json("/api/documents"))["documents"]
            monkeypatch.setattr(NotebookTaskSource, "store_document", refuse)
            reply = await api.post(f"/api/documents/{row['id']}/dismiss-review", {})
            shown = await api.get_json(f"/api/documents/{row['id']}")
            return reply, shown, await open_reviews(api)

    reply, shown, reviews = run(scenario())

    assert reply.status == 200
    assert shown["status"] == "stale"
    assert reviews == []
    assert said(harness) == []


@pytest.mark.parametrize(
    ("verdict", "body"),
    [("approve", {}), ("request-changes", {"summary": "Fix the title."})],
)
def test_a_verdict_the_store_refuses_changes_nothing(
    attach_harness, monkeypatch, verdict, body
):
    harness = attach_harness()

    async def refuse(self, presented, **kwargs):
        raise ValueError("the table is read-only")

    async def scenario():
        async with harness.client() as api:
            harness.daemon.push("ag1", tag_event(REVIEW_TAG))
            await attach_settled(api, harness)
            [row] = (await api.get_json("/api/documents"))["documents"]
            monkeypatch.setattr(NotebookTaskSource, "store_document", refuse)
            reply = await api.post(
                f"/api/documents/{row['id']}/{verdict}",
                {"version": row["version"], **body},
            )
            shown = await api.get_json(f"/api/documents/{row['id']}")
            return reply, shown

    reply, shown = run(scenario())

    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert "read-only" in reply.body["error"]["message"]
    assert shown["status"] == "awaiting-review"
    [(_, version)] = run(stored(attach_harness.table))
    assert version.review_status == "awaiting-review"


def test_approving_a_file_that_could_not_be_read_stores_nothing(attach_harness):
    """The user saw the placeholder, so the file's text is not stored as approved."""
    harness = attach_harness()
    tag = '<doc-file kind="verification" filename="later.md" review="true">'

    async def scenario():
        async with harness.client() as api:
            harness.daemon.push("ag1", tag_event(tag))
            await attach_settled(api, harness, "Shown.")
            (attach_harness.worktree / "later.md").write_text("# Written later\n")
            [row] = (await api.get_json("/api/documents"))["documents"]
            reply = await api.post(
                f"/api/documents/{row['id']}/approve", {"version": row["version"]}
            )
            await attach_settled(api, harness)
            return reply

    assert run(scenario()).status == 200
    assert run(stored(attach_harness.table)) == []


def test_a_plan_the_server_missed_is_stored_on_replay(store, images):
    """The agent submitted a new plan while the server was down."""
    table = InMemoryTaskAttachmentTable()
    run(
        task_documents.add(
            table,
            project=PROJECT,
            task_id="NORT-7",
            name="plan",
            kind="markdown",
            title="Old plan",
            body="Old.",
            now="2026-10-02T00:00:00Z",
            review_status="approved",
            role="plan",
        )
    )
    harness = Harness(store, document_store=table)
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    waiting_on(
        harness,
        "plan-review-with-plan.jsonl",
        session=session_of("NORT-7"),
    )

    async def scenario():
        async with harness.client() as api:
            await until(
                api,
                "/api/documents",
                lambda b: any(
                    d["source"]["type"] == "plan_review" for d in b["documents"]
                ),
            )
            await attach_settled(api, harness)
            [row] = (await api.get_json("/api/documents"))["documents"]
            return row, await api.get_json(f"/api/documents/{row['id']}")

    row, doc = run(scenario())

    assert (row["version"], row["status"]) == (2, "awaiting-review")
    assert doc["markdown"].startswith("# Create hello.txt")
    assert [v.review_status for v in run(table.versions(row["id"]))] == [
        "approved",
        "awaiting-review",
    ]


def test_a_submitted_plan_is_stored_and_its_approval_survives_a_restart(store, images):
    table = InMemoryTaskAttachmentTable()
    first = Harness(store, document_store=table)
    first.add_task("NORT-7", session=session_of("NORT-7"))
    waiting_on(
        first,
        "plan-review-with-plan.jsonl",
        session=session_of("NORT-7"),
    )

    async def approve():
        async with first.client() as api:
            body = await until(api, "/api/documents", lambda b: b["documents"])
            [row] = body["documents"]
            await attach_settled(api, first)
            before = [v.review_status for _, v in await stored(table)]
            request_id = row["source"]["requestId"]
            await api.post("/api/agents/ag1/approve", {"requestId": request_id})
            await until(
                api, f"/api/documents/{row['id']}", lambda d: d["status"] == "approved"
            )
            plan = await api.get_json(f"/api/documents/{row['id']}")
            while [v.review_status for _, v in await stored(table)] != ["approved"]:
                await asyncio.sleep(0.02)
            return before, plan

    before, plan = run(asyncio.wait_for(approve(), 5))
    second = Harness(store, document_store=table)

    async def scenario():
        async with second.client() as api:
            [row] = (await api.get_json("/api/documents"))["documents"]
            return row, await api.get_json(f"/api/documents/{row['id']}")

    row, doc = run(scenario())

    # A plan under review is stored at once; its verdict is its status.
    assert before == ["awaiting-review"]
    assert (row["kind"], row["status"], row["source"]["type"]) == (
        "plan",
        "approved",
        "stored",
    )
    assert (row["id"], row["taskId"]) == (
        attachment_id(f"{PROJECT}/NORT-7", "plan"),
        f"{PROJECT}/NORT-7",
    )
    assert doc["markdown"] == plan["markdown"]


def test_a_replayed_plan_review_leaves_one_plan_after_a_restart(store, images):
    """The replay finds the stored plan under its id, and the store wins."""
    table = InMemoryTaskAttachmentTable()
    session = session_of("NORT-7")
    first = Harness(store, document_store=table)
    first.add_task("NORT-7", session=session)
    backlog, _ = waiting_on(first, "plan-review-with-plan.jsonl", session=session)

    async def approve():
        async with first.client() as api:
            body = await until(api, "/api/documents", lambda b: b["documents"])
            [row] = body["documents"]
            request_id = row["source"]["requestId"]
            await api.post("/api/agents/ag1/approve", {"requestId": request_id})
            await until(
                api, f"/api/documents/{row['id']}", lambda d: d["status"] == "approved"
            )
            await attach_settled(api, first)

    run(approve())
    # A later plan the store holds and the backlog does not: before the
    # migration, a re-plan to the same plan file replaced the earlier row.
    run(
        task_documents.add(
            table,
            project=PROJECT,
            task_id="NORT-7",
            name="plan",
            kind="markdown",
            title="Later plan",
            body="Later.",
            now="2026-10-02T00:00:00Z",
            review_status="approved",
        )
    )
    approval = reply_for_approval(pending_from(backlog))
    second = Harness(store, document_store=table)
    second.daemon.rows["ag1"] = agent_row(session=session)
    second.daemon.backlog["ag1"] = [*backlog, approval]

    async def scenario():
        async with second.client() as api:
            await until(
                api,
                "/api/documents",
                lambda b: any(
                    d["source"]["type"] == "plan_review" for d in b["documents"]
                ),
            )
            await attach_settled(api, second)
            return (await api.get_json("/api/documents"))["documents"]

    documents = run(scenario())

    assert [(d["kind"], d["title"], d["version"], d["status"]) for d in documents] == [
        ("plan", "Later plan", 2, "approved")
    ]
    # The replayed plan is the earlier one, so it adds no version.
    [(_, latest)] = run(stored(table))
    assert (latest.version, latest.title) == (2, "Later plan")


def task_set_harness(attach_harness, *names: str):
    """A task agent in a real worktree, with a draft task file for each name."""
    harness = attach_harness()
    harness.worktrees.worktrees[0]["path"] = str(attach_harness.worktree)
    for name in names:
        (attach_harness.worktree / name).write_text(
            model.draft_markdown(title=f"Do {name}")
        )
    return harness


def test_an_approved_task_set_stores_each_member_in_its_group(attach_harness):
    harness = task_set_harness(attach_harness, "a.md", "b.md")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                _, reply = await approve_tasks(api, stream, harness, "a.md", "b.md")
                await attach_settled(api, harness)
                return reply, await stored(attach_harness.table)

    reply, rows = run(scenario())

    assert (reply.status, len(reply.body["taskIds"])) == (200, 2)
    assert sorted(
        (
            row.name,
            row.role,
            v.version,
            v.review_status,
            v.group_title,
            v.group_position,
        )
        for row, v in rows
    ) == [
        ("a.md", "tasks", 1, "approved", "Iteration 1", 0),
        ("b.md", "tasks", 1, "approved", "Iteration 1", 1),
    ]
    assert len({v.group_id for _, v in rows}) == 1


def test_a_re_present_stores_a_dropped_member_as_superseded(attach_harness):
    """The member kept has the same text: no new version, and the new status."""
    harness = task_set_harness(attach_harness, "a.md", "b.md")

    async def scenario():
        async with harness.client() as api:
            harness.daemon.push(
                "ag1",
                tag_event('<doc-file kind="tasks" filename="a.md, b.md" title="One">'),
            )
            await attach_settled(api, harness, "First.")
            harness.daemon.push("ag1", tag_event(tasks_tag("a.md", title="Two")))
            await attach_settled(api, harness, "Second.")
            documents = (await api.get_json("/api/documents"))["documents"]
            return documents, await stored(attach_harness.table)

    documents, rows = run(scenario())

    assert sorted((row.name, v.version, v.review_status) for row, v in rows) == [
        ("a.md", 1, "awaiting-review"),
        ("b.md", 1, "superseded"),
    ]
    assert sorted((d["title"], d["version"], d["status"]) for d in documents) == [
        ("Do a.md", 1, "awaiting-review"),
        ("Do b.md", 1, "superseded"),
    ]


def test_a_denied_plan_submitted_again_is_its_next_version(store, images):
    table = InMemoryTaskAttachmentTable()
    harness = Harness(store, document_store=table)
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    backlog, _ = waiting_on(
        harness,
        "plan-review-with-plan.jsonl",
        session=session_of("NORT-7"),
    )
    [ask] = [e for e in backlog if e["type"] == "control_request"][-1:]
    again = {
        **ask,
        "request_id": "req-again",
        "request": {
            **ask["request"],
            "tool_use_id": "toolu_again",
            "input": {**ask["request"]["input"], "plan": "# Revised plan\n"},
        },
    }

    async def scenario():
        async with harness.client() as api:
            [row] = (await until(api, "/api/documents", lambda b: b["documents"]))[
                "documents"
            ]
            await api.post(
                "/api/agents/ag1/deny",
                {"requestId": row["source"]["requestId"], "reason": "Smaller."},
            )
            await until(
                api,
                f"/api/documents/{row['id']}",
                lambda d: d["status"] == "changes-requested",
            )
            harness.daemon.push("ag1", again)
            doc = await until(
                api, f"/api/documents/{row['id']}", lambda d: d["version"] == 2
            )
            await attach_settled(api, harness)
            return row, doc, await table.versions(row["id"])

    row, doc, versions = run(scenario())

    assert row["id"] == attachment_id(f"{PROJECT}/NORT-7", "plan")
    assert [(v.version, v.review_status) for v in versions] == [
        (1, "changes-requested"),
        (2, "awaiting-review"),
    ]
    assert doc["markdown"] == "# Revised plan\n"


def test_a_replayed_old_denial_leaves_a_later_approved_plan_approved(store, images):
    """The store holds v2 approved; the backlog still ends in v1's denial."""
    table = InMemoryTaskAttachmentTable()
    session = session_of("NORT-7")
    first = pending_from(read_fixture("plan-review-with-plan.jsonl")).input["plan"]
    for title, body, status in (
        ("First plan", first, "changes-requested"),
        ("Later", "Later", "approved"),
    ):
        run(
            task_documents.add(
                table,
                project=PROJECT,
                task_id="NORT-7",
                name="plan",
                kind="markdown",
                title=title,
                body=body,
                now="2026-10-02T00:00:00Z",
                review_status=status,
                role="plan",
            )
        )
    harness = Harness(store, document_store=table)
    harness.add_task("NORT-7", session=session)
    backlog, _ = waiting_on(harness, "plan-review-with-plan.jsonl", session=session)
    harness.daemon.backlog["ag1"] = [
        *backlog,
        reply_for_denial(pending_from(backlog), "No."),
    ]
    harness.daemon.pending.pop("ag1")
    harness.daemon.rows["ag1"] = agent_row(session=session)

    async def scenario():
        async with harness.client() as api:
            await until(
                api,
                "/api/documents",
                lambda b: any(
                    d["source"]["type"] == "plan_review" for d in b["documents"]
                ),
            )
            await attach_settled(api, harness)
            return (await api.get_json("/api/documents"))["documents"]

    documents = run(scenario())

    assert [(d["title"], d["version"], d["status"]) for d in documents] == [
        ("Later", 2, "approved")
    ]
    assert [v.review_status for v in run(table.versions(documents[0]["id"]))] == [
        "changes-requested",
        "approved",
    ]


def test_the_id_routes_link_unlink_and_archive_a_stored_document(attach_harness):
    harness = attach_harness(agent=False)
    harness.add_task("NORT-8")
    nort8 = f"{PROJECT}/NORT-8"
    doc_id = attachment_id(f"{PROJECT}/NORT-7", "notes.md")
    route = f"/api/documents/{doc_id}"

    async def scenario():
        async with harness.client() as api:
            await api.post(
                f"/api/tasks/{PROJECT}/NORT-7/documents",
                {
                    "name": "notes.md",
                    "body": "# Notes\n\n## Install\n",
                    "role": "review",
                },
            )
            await api.post(f"{route}/link", {"taskId": nort8, "fragment": "install"})
            await api.post(f"{route}/link", {"taskId": nort8})
            bad = await api.post(f"{route}/link", {"taskId": nort8, "fragment": "nope"})
            await api.post(f"{route}/unlink", {"taskId": nort8})
            await api.post(f"{route}/archive", {})
            archived = (await api.get_json("/api/documents"))["documents"]
            await api.post(f"{route}/unarchive", {})
            as_plan = await api.post(
                f"/api/tasks/{PROJECT}/NORT-7/documents",
                {"name": "mine.md", "body": "# Mine\n", "role": "plan"},
            )
            return bad, as_plan, archived, await api.get_json(route)

    bad, as_plan, [archived], doc = run(scenario())

    assert (archived["id"], archived["kind"], archived["archived"]) == (
        doc_id,
        "review",
        True,
    )
    assert doc["archived"] is False
    assert doc["links"] == [{"taskId": nort8, "fragment": "install"}]
    # The latest version has no such heading.
    assert bad.status == 400
    # Only an agent's submission is the task's plan.
    assert as_plan.status == 400


def test_a_stored_document_reads_at_an_earlier_version(attach_harness):
    harness = attach_harness(agent=False)
    doc_id = attachment_id(f"{PROJECT}/NORT-7", "notes.md")
    for body, status in (
        ("# Notes\n\n![Shot]({{MAEL_TASK_DIR}}/images/a.png)\n", "changes-requested"),
        ("# Notes\n\n## Set up\n\n## Set up\n", "awaiting-review"),
    ):
        run(
            task_documents.add(
                attach_harness.table,
                project=PROJECT,
                task_id="NORT-7",
                name="notes.md",
                kind="markdown",
                title="Notes",
                body=body,
                now="2026-10-02T00:00:00Z",
                review_status=status,
            )
        )

    async def scenario():
        async with harness.client() as api:
            route = f"/api/documents/{doc_id}"
            return (
                await api.get_json(route),
                await api.get_json(f"{route}?version=1"),
                await api.get(f"{route}?version=3"),
            )

    latest, first, missing = run(scenario())

    assert (latest["version"], latest["status"]) == (2, "awaiting-review")
    assert (first["version"], first["status"]) == (1, "changes-requested")
    assert first["markdown"] == (
        f"# Notes\n\n![Shot](/api/attachments/{PROJECT}/a.png)\n"
    )
    assert first["ref"] == latest["ref"] == f"{PROJECT}:NORT-7:notes.md"
    assert [(v["version"], v["reviewStatus"]) for v in first["versions"]] == [
        (1, "changes-requested"),
        (2, "awaiting-review"),
    ]
    # The fragments are the latest version's, whichever version is read.
    assert first["fragments"] == ["notes", "set-up", "set-up-1"]
    assert missing.status == 404


@pytest.mark.parametrize(
    ("method", "path", "body", "status"),
    [
        ("GET", "/api/documents/{doc}?version=x", None, 400),
        ("GET", "/api/documents/{doc}?version=²", None, 400),
        ("POST", "/api/documents/nope/archive", {}, 404),
        ("POST", "/api/documents/{doc}/link", {"ref": "a:b:c", "taskId": "x"}, 404),
    ],
)
def test_a_document_request_that_names_nothing_is_refused(
    attach_harness, method, path, body, status
):
    """A bad version, a document with no store row, or a task that is not there."""
    harness = attach_harness(agent=False)
    path = path.format(doc=attachment_id(f"{PROJECT}/NORT-7", "notes.md"))

    async def scenario():
        async with harness.client() as api:
            await api.post(
                f"/api/tasks/{PROJECT}/NORT-7/documents",
                {"name": "notes.md", "body": "# Notes\n", "role": "review"},
            )
            if method == "GET":
                return await api.get(path)
            return await api.post(path, body)

    assert run(scenario()).status == status


def test_a_stored_document_takes_the_server_s_id_prefix(store, images):
    """A parent routes a document request to its host by the id's prefix."""
    table = InMemoryTaskAttachmentTable()
    run(
        task_documents.add(
            table,
            project=PROJECT,
            task_id="NORT-7",
            name="notes.md",
            kind="markdown",
            title="Notes",
            body="# Notes\n",
            now="2026-10-02T00:00:00Z",
        )
    )
    harness = Harness(store, document_store=table, ids=IdSpace("cobalt"))
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            [row] = (await api.get_json("/api/documents"))["documents"]
            route = f"/api/documents/{row['id']}"
            await api.post(f"{route}/archive", {})
            return row, await api.get_json(f"{route}?version=1")

    row, detail = run(scenario())

    stored_id = attachment_id(f"{PROJECT}/NORT-7", "notes.md")
    assert row["id"] == f"cobalt:{stored_id}"
    assert (detail["id"], detail["archived"]) == (row["id"], True)


def test_a_sarif_document_is_not_seeded_as_a_world_document(store, images):
    """A SARIF document is not a world document yet."""
    table = InMemoryTaskAttachmentTable()
    run(
        task_documents.add(
            table,
            project=PROJECT,
            task_id="NORT-7",
            name="zap.sarif.json",
            kind="sarif",
            title="ZAP",
            body=ZAP_SARIF,
            now="2026-10-02T00:00:00Z",
        )
    )
    harness = Harness(store, document_store=table)
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return (await api.get_json("/api/documents"))["documents"]

    assert run(scenario()) == []


# --- change comments ---------------------------------------------------------

CHANGE_COMMENT = make_change_comment(body="close the file")

COMMENT_TEXT = (
    '<external-event source="orchestrator-ui" type="changes.commented" '
    'branch="feat/orders">\n'
    f"{format_change_comments([CHANGE_COMMENT])}\n"
    "</external-event>"
)


def post_comments(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post(
                "/api/worktrees/northwind-alpha/comments",
                {"comments": [CHANGE_COMMENT]},
            )

    return run(scenario())


def said(harness) -> list[dict]:
    return [c for c in harness.daemon.calls if c["cmd"] == "say"]


def test_change_comments_reach_every_top_level_agent_in_the_worktree(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag2"] = agent_row("ag2")
    harness.daemon.rows["ag1.1"] = agent_row("ag1.1", parent="ag1")
    harness.daemon.rows["gone"] = agent_row("gone", state="exited")
    harness.daemon.rows["far"] = agent_row("far", cwd="/Users/dev/elsewhere")

    reply = post_comments(harness)

    assert reply.status == 200
    assert reply.body == {"agentIds": ["ag1", "ag2"], "refused": []}
    assert said(harness) == [
        {"cmd": "say", "id": "ag1", "text": COMMENT_TEXT},
        {"cmd": "say", "id": "ag2", "text": COMMENT_TEXT},
    ]


def test_one_refusal_still_answers_ok_and_names_the_agent(harness):
    """A retry would post twice to the agent that has the message."""
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag2"] = agent_row("ag2")
    harness.daemon.replies["say"] = [{"error": "agent ag1 has exited"}]

    reply = post_comments(harness)

    assert reply.status == 200
    assert reply.body == {
        "agentIds": ["ag2"],
        "refused": [{"agentId": "ag1", "message": "agent ag1 has exited"}],
    }


def test_comments_every_agent_refuses_answer_the_first_refusal(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag2"] = agent_row("ag2")
    harness.daemon.replies["say"] = [
        {"error": "agent ag1 has exited"},
        {"error": "agent ag2 has exited"},
    ]

    reply = post_comments(harness)

    assert reply.status == 409
    assert reply.body["error"]["message"] == "agent ag1 has exited"


# --- live feedback --------------------------------------------------------------

JIG = {"jig": {"label": "Jig", "type": "boolean", "description": "Show the jig"}}


@asynccontextmanager
async def live_feedback_socket(
    api: Api,
    path: str | None = WORKTREE_PATH,
    service: str | None = "web",
    params: dict | None = JIG,
    sig: str | None = None,
):
    """A client's socket at its URL, past its ``exposeParams`` when it sends one.

    The URL is signed as ``mael env start`` signs it, unless ``sig`` is given.
    """
    if sig is None:
        sig = sign(path or "", service or "")
    query = {
        k: v for k, v in {"path": path, "service": service, "sig": sig}.items() if v
    }
    async with api.session.ws_connect("/api/live-feedback", params=query) as ws:
        if params is not None:
            await ws.send_json({"type": "exposeParams", "params": params})
        yield ws


async def live_feedback_of(api: Api) -> list:
    worktrees = (await api.get_json("/api/worktrees"))["worktrees"]
    return next(w for w in worktrees if w["id"] == "northwind-alpha")["liveFeedback"]


def jig_values(live_feedback: list) -> dict[str, bool]:
    """Each service's ``jig`` value, from the world's ``liveFeedback``."""
    return {s["service"]: s["params"]["jig"]["value"] for s in live_feedback}


async def set_params(api: Api, service: str = "web", **params):
    return await api.post(
        f"/api/worktrees/northwind-alpha/live-feedback/{service}/params",
        {"params": params},
    )


async def next_params(ws) -> dict:
    return (await ws_next(ws, lambda m: m["type"] == "setParams"))["params"]


async def re_exposed(ws) -> dict:
    """The values a socket holds now: an ``exposeParams`` answers with them.

    The next ``setParams`` it hears is that answer only when nothing else was
    sent it first, so this also proves a change did not reach it.
    """
    await ws.send_json({"type": "exposeParams", "params": JIG})
    return await next_params(ws)


def jig_feedback(harness, feedback: dict) -> dict:
    """Send one feedback frame, and return the reply frame."""

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            await ws.send_json({"type": "feedback", "id": "f1", "feedback": feedback})
            return await ws_next(ws, lambda m: m["type"] == "reply")

    return run(scenario())


def monkeypatch(css: str = ".chip{padding:20px}", **over) -> dict:
    return {"type": "monkeypatch", "css": css, **over}


def test_an_exposing_client_lists_its_params_in_the_world_until_it_closes(harness):
    """A declaration of a type the server does not take is left out."""
    params = {**JIG, "size": {"label": "Size", "type": "number"}}

    async def scenario():
        async with harness.client() as api, api.events() as stream:
            await stream.next("reset")
            before = await live_feedback_of(api)
            async with live_feedback_socket(api, params=params) as ws:
                first = await next_params(ws)
                await stream.change("worktree", "northwind-alpha")
                during = await live_feedback_of(api)
            await stream.change("worktree", "northwind-alpha")
            return before, first, during, await live_feedback_of(api)

    before, first, during, after = run(scenario())
    assert before == []
    assert first == {"jig": False}
    assert during == [
        {
            "service": "web",
            "params": {
                "jig": {
                    "label": "Jig",
                    "type": "boolean",
                    "description": "Show the jig",
                    "value": False,
                }
            },
        }
    ]
    assert after == []


@pytest.mark.parametrize(
    ("path", "service"),
    [("/elsewhere", "web"), (WORKTREE_PATH, None), (None, "web")],
    ids=["unknown-path", "no-service", "no-path"],
)
def test_a_client_url_naming_no_known_worktree_and_service_is_closed_4404(
    harness, path, service
):
    async def scenario():
        async with (
            harness.client() as api,
            live_feedback_socket(api, path, service, params=None) as ws,
        ):
            message = await asyncio.wait_for(ws.receive(), 2.0)
            return message.type, ws.close_code

    assert run(scenario()) == (aiohttp.WSMsgType.CLOSE, 4404)


@pytest.mark.parametrize(
    ("path", "signed_for"),
    [(WORKTREE_PATH, None), (WORKTREE_PATH, "ladle"), ("/elsewhere", None)],
    # An unknown path is 4403 too, so an unsigned caller learns no real path.
    ids=["unsigned", "other-service", "unsigned-unknown-path"],
)
def test_a_client_url_without_its_own_signature_is_closed_4403(
    harness, path, signed_for
):
    sig = sign(path, signed_for) if signed_for else ""

    async def scenario():
        async with (
            harness.client() as api,
            live_feedback_socket(api, path, sig=sig, params=None) as ws,
        ):
            message = await asyncio.wait_for(ws.receive(), 2.0)
            return message.type, ws.close_code

    assert run(scenario()) == (aiohttp.WSMsgType.CLOSE, 4403)


def test_the_user_sets_a_param_on_one_service_and_every_agent_hears(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag2"] = agent_row("ag2")

    async def scenario():
        async with (
            harness.client() as api,
            live_feedback_socket(api, service="web") as web,
            live_feedback_socket(api, service="ladle") as ladle,
        ):
            await next_params(web)
            await next_params(ladle)
            reply = await set_params(api, "web", jig=True)
            return (
                reply,
                await next_params(web),
                await re_exposed(ladle),
                jig_values(await live_feedback_of(api)),
            )

    reply, web, ladle, world = run(scenario())
    assert reply.status == 200
    assert web == {"jig": True}
    assert ladle == {"jig": False}
    assert world == {"ladle": False, "web": True}
    text = (
        '<external-event source="jig" type="jig.param_set" branch="feat/orders" '
        'service="web">\n'
        "The user turned Jig on for web on feat/orders.\n"
        "</external-event>"
    )
    assert said(harness) == [
        {"cmd": "say", "id": "ag1", "text": text},
        {"cmd": "say", "id": "ag2", "text": text},
    ]


def test_a_param_change_with_no_agent_is_refused_and_tells_nobody(harness):
    """The other refusals are ``validate.py``'s; see ``TestSetFeedbackParams``."""

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            return await set_params(api, jig=False)

    reply = run(scenario())
    assert reply.status == 400
    assert reply.body["error"]["message"] == "No agent is running in northwind-alpha"
    assert said(harness) == []


def test_setting_a_param_to_its_value_tells_the_agents_nothing(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            await set_params(api, jig=True)
            return await set_params(api, jig=True)

    assert run(scenario()).status == 200
    assert len(said(harness)) == 1


def test_a_change_no_agent_takes_is_undone(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.replies["say"] = [{"error": "agent ag1 has exited"}]

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            reply = await set_params(api, jig=True)
            return reply, jig_values(await live_feedback_of(api))

    reply, world = run(scenario())
    assert reply.status == 409
    assert world == {"web": False}


def test_the_page_turns_a_param_off_and_the_agents_hear(harness):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            await set_params(api, jig=True)
            await next_params(ws)
            await ws.send_json({"type": "setParams", "params": {"jig": False}})
            heard = await next_params(ws)
            await wait_until(lambda: len(said(harness)) >= 2)
            return heard, jig_values(await live_feedback_of(api))

    heard, world = run(scenario())
    assert heard == {"jig": False}
    assert world == {"web": False}
    assert said(harness)[-1] == {
        "cmd": "say",
        "id": "ag1",
        "text": (
            '<external-event source="jig" type="jig.param_set" branch="feat/orders" '
            'service="web">\n'
            "The user turned Jig off for web on feat/orders.\n"
            "</external-event>"
        ),
    }


def test_a_page_change_with_no_agent_gets_the_stored_values_back(harness):
    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            harness.orch.live_feedback.set("northwind-alpha", "web", {"jig": True})
            assert await next_params(ws) == {"jig": True}
            await ws.send_json({"type": "setParams", "params": {"jig": False}})
            return await next_params(ws)

    assert run(scenario()) == {"jig": True}
    assert said(harness) == []


@pytest.mark.parametrize(
    ("marker", "expected"),
    [
        ('<live-feedback jig="on">', {"web": True, "ladle": True}),
        ('<live-feedback service="web" jig="on">', {"web": True, "ladle": False}),
    ],
    ids=["every-service", "one-service"],
)
def test_a_live_feedback_marker_sets_the_param_and_leaves_the_transcript(
    harness, marker, expected
):
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with (
                api.transcript_stream("ag1") as transcript,
                live_feedback_socket(api, service="web") as web,
                live_feedback_socket(api, service="ladle") as ladle,
            ):
                await ws_next(transcript)
                await next_params(web)
                await next_params(ladle)
                harness.daemon.push("ag1", tag_event(f"Look at the chip.\n\n{marker}"))
                message = await ws_next(transcript, is_event("transcript.append"))
                heard = {
                    "web": (await next_params(web))["jig"],
                    "ladle": (await re_exposed(ladle))["jig"],
                }
                return heard, message["event"]["item"]

    heard, item = run(scenario())
    assert heard == expected
    assert item["markdown"] == "Look at the chip."
    assert said(harness) == []


async def replayed(api: Api, markdown: str) -> None:
    """Wait until ag1's transcript holds a message reading ``markdown``."""
    for _ in range(200):
        items = (await transcript_of(api))["items"]
        if any(i.get("markdown") == markdown for i in items):
            return
        await asyncio.sleep(0.01)
    raise TimeoutError(f"no message {markdown!r}")


def test_a_live_feedback_marker_in_the_replayed_backlog_sets_nothing(harness):
    """A restart turns every param off, and re-reading the backlog must not undo that.

    The socket is open before the replay, so a marker the guard let through
    would reach it.
    """
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.backlog["ag1"] = []

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            await transcript_of(api)
            # The agent dies and is resumed: the host replays its window,
            # which now holds the marker, to the re-attach.
            harness.daemon.backlog["ag1"] = [
                tag_event('Replayed.\n\n<live-feedback jig="on">')
            ]
            harness.daemon.rows["ag1"]["state"] = "exited(1)"
            await harness.orch.refresh_agents()
            harness.daemon.rows["ag1"]["state"] = "idle"
            await harness.orch.refresh_agents()
            await replayed(api, "Replayed.")
            attaches = len([c for c in harness.daemon.calls if c["cmd"] == "attach"])
            return attaches, await re_exposed(ws)

    attaches, values = run(scenario())
    # The revive really did re-attach and replay, or this proves nothing.
    assert attaches == 2
    assert values == {"jig": False}


def test_the_last_agent_leaving_turns_every_param_off(harness):
    """Else a param stays on with no agent to hear it, and no change may turn it off.

    The ladle client is down when the last agent leaves, so it hears nothing
    then, and must still come back off.
    """
    from mael_agent.agent_wire import AGENT_EXITED

    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag2"] = agent_row("ag2")

    async def exit_agent(api, agent_id):
        harness.daemon.rows[agent_id]["state"] = "exited(0)"
        harness.daemon.push(agent_id, {"type": AGENT_EXITED, "exit_code": 0})
        harness.daemon.end_stream(agent_id)
        await wait_until(
            lambda: harness.orch.world["agents"][agent_id]["state"] == "exited"
        )

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as web:
            await next_params(web)
            async with live_feedback_socket(api, service="ladle") as ladle:
                await next_params(ladle)
                await set_params(api, "ladle", jig=True)
                await next_params(ladle)
            await set_params(api, jig=True)
            await next_params(web)
            await exit_agent(api, "ag1")
            one_left = jig_values(await live_feedback_of(api))
            await exit_agent(api, "ag2")
            heard = await next_params(web)
            async with live_feedback_socket(api, service="ladle") as ladle:
                return one_left, heard, await next_params(ladle)

    one_left, heard, ladle = run(scenario())
    assert one_left == {"web": True}
    assert heard == {"jig": False}
    assert ladle == {"jig": False}


def test_a_reconnecting_client_gets_its_stored_values(harness):
    """A dev server reconnects on each restart, and must not lose its params."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            async with live_feedback_socket(api) as ws:
                await next_params(ws)
                await set_params(api, jig=True)
                await next_params(ws)
            async with live_feedback_socket(api) as again:
                return await next_params(again)

    assert run(scenario()) == {"jig": True}


def test_a_service_is_listed_until_its_last_socket_closes():
    hub = LiveFeedbackHub(on_change=lambda _w: None)

    with hub.subscribe("w", "web"):
        hub.expose("w", "web", JIG)
        with hub.subscribe("w", "web"):
            pass
        held = hub.state("w")

    assert [s["service"] for s in held] == ["web"]
    assert hub.state("w") == []


def test_a_refused_change_is_undone_after_its_service_closed():
    """The say can outlast the socket; the next connect must not get the change back."""
    hub = LiveFeedbackHub(on_change=lambda _w: None)
    with hub.subscribe("w", "web"):
        hub.expose("w", "web", JIG)
        hub.set("w", "web", {"jig": True})

    hub.revert("w", "web", {"jig": False}, {"jig": True})

    with hub.subscribe("w", "web") as queue:
        hub.expose("w", "web", JIG)
        assert queue.get_nowait() == {"jig": False}


def test_a_worktree_read_keeps_the_live_feedback_state(harness):
    """``list-all`` knows nothing of live feedback, so a read must not reset it."""
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api, live_feedback_socket(api) as ws:
            await next_params(ws)
            await set_params(api, jig=True)
            await next_params(ws)
            await api.post("/api/worktrees/refresh")
            return jig_values(await live_feedback_of(api))

    assert run(scenario()) == {"web": True}


def test_a_monkeypatch_reaches_every_top_level_agent_in_the_worktree(harness):
    harness.daemon.rows["ag1"] = agent_row()
    harness.daemon.rows["ag1.1"] = agent_row("ag1.1", parent="ag1")

    reply = jig_feedback(
        harness,
        monkeypatch(
            ".chip { padding: 14px; }\n\n.row { gap: 4px; }\n", note=" tighter "
        ),
    )

    assert reply == {
        "type": "reply",
        "id": "f1",
        "ok": True,
        "body": {"agentIds": ["ag1"], "refused": []},
    }
    assert said(harness) == [
        {
            "cmd": "say",
            "id": "ag1",
            "text": (
                '<external-event source="jig" type="jig.monkeypatch" '
                'branch="feat/orders">\n'
                "Monkeypatch from .drafts/monkeypatch.css:\n"
                "\n"
                "    .chip { padding: 14px; }\n"
                "\n"
                "    .row { gap: 4px; }\n"
                "\n"
                "Note: tighter\n"
                "Apply it in source, then delete .drafts/monkeypatch.css.\n"
                "</external-event>"
            ),
        }
    ]


def test_an_instruction_reaches_the_agents_with_its_picked_element(harness):
    """The text itself is the formatter's; see ``test_feedback.py``."""
    harness.daemon.rows["ag1"] = agent_row()
    element = {"selector": "#toolbar > button", "tag": "button"}

    reply = jig_feedback(
        harness, {"type": "instruction", "text": "Bigger.", "element": element}
    )

    assert reply["body"] == {"agentIds": ["ag1"], "refused": []}
    text = said(harness)[0]["text"]
    assert text.startswith("From the jig for feat/orders, about this element:\n")
    assert "    selector: #toolbar > button\n" in text
    assert text.endswith("\n\nBigger.")


def test_a_pick_and_controls_reach_the_agents_with_each_field(harness):
    """The text itself is the formatter's; see ``test_feedback.py``."""
    harness.daemon.rows["ag1"] = agent_row()
    element = {"selector": "main", "tag": "main"}
    pick = {"type": "pick", "scope": "area", "element": element, "note": "roomier"}
    changes = [{"var": "--jig-pad", "label": "Pad", "from": "4px", "to": "8px"}]
    controls = {
        "type": "controls",
        "title": "Chips",
        "changes": changes,
        "css": ".chip { padding: var(--jig-pad); }",
        "note": "tight",
    }

    assert jig_feedback(harness, pick)["body"]["agentIds"] == ["ag1"]
    assert jig_feedback(harness, controls)["body"]["agentIds"] == ["ag1"]
    branch = {"branch": "feat/orders"}
    assert [parse_external_event(sent["text"]) for sent in said(harness)] == [
        ExternalEvent(
            "jig",
            "jig.pick",
            branch,
            format_pick("feat/orders", "area", element, "roomier"),
        ),
        ExternalEvent(
            "jig",
            "jig.controls",
            branch,
            format_controls(
                "feat/orders",
                "Chips",
                changes,
                ".chip { padding: var(--jig-pad); }",
                "tight",
            ),
        ),
    ]


JPEG = bytes([0xFF, 0xD8, 0xFF, 0xE0]) + b"jpeg"


def screenshot_feedback(harness, tmp_path, shot: str) -> dict:
    """An instruction naming ``shot``, sent by a jig in a worktree at ``tmp_path``."""
    harness.worktrees.worktrees[0]["path"] = str(tmp_path)
    harness.daemon.rows["ag1"] = agent_row(cwd=str(tmp_path))

    async def scenario():
        async with (
            harness.client() as api,
            live_feedback_socket(api, str(tmp_path)) as ws,
        ):
            await next_params(ws)
            feedback = {"type": "instruction", "text": "Bigger.", "screenshot": shot}
            await ws.send_json({"type": "feedback", "id": "f1", "feedback": feedback})
            return await ws_next(ws, lambda m: m["type"] == "reply")

    return run(scenario())


def test_feedback_with_a_screenshot_attaches_it_from_the_jig_drafts(harness, tmp_path):
    shots = tmp_path / ".drafts" / "jig"
    shots.mkdir(parents=True)
    (shots / "shot-7.jpg").write_bytes(JPEG)

    reply = screenshot_feedback(harness, tmp_path, "shot-7.jpg")

    assert reply["ok"] is True
    assert said(harness) == [
        {
            "cmd": "say",
            "id": "ag1",
            "text": "From the jig for feat/orders:\n\nBigger.\n\n"
            "A screenshot of the viewport is attached.",
            "attachments": [{"path": str(shots / "shot-7.jpg")}],
        }
    ]


@pytest.mark.parametrize(
    "content", [None, b"not an image"], ids=["gone", "not an image"]
)
def test_a_screenshot_the_agent_could_not_read_is_left_off(harness, tmp_path, content):
    """The daemon refuses a whole turn over one bad attachment; the words must still go."""
    shots = tmp_path / ".drafts" / "jig"
    shots.mkdir(parents=True)
    if content is not None:
        (shots / "shot-7.jpg").write_bytes(content)

    reply = screenshot_feedback(harness, tmp_path, "shot-7.jpg")

    assert reply["ok"] is True
    assert said(harness) == [
        {"cmd": "say", "id": "ag1", "text": "From the jig for feat/orders:\n\nBigger."}
    ]


def test_feedback_with_no_agent_in_the_worktree_is_refused(harness):
    reply = jig_feedback(harness, monkeypatch())

    assert reply["ok"] is False
    assert reply["body"]["error"]["message"] == "No agent is running in northwind-alpha"
    assert said(harness) == []


def _first_public_ipv4() -> str | None:
    """This host's address on its default route, or ``None`` without one.

    A UDP connect sends nothing; it only picks the route.
    """
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("10.255.255.255", 1))
        except OSError:
            return None
        address = probe.getsockname()[0]
    return None if ipaddress.ip_address(address).is_loopback else address


@pytest.mark.binds_socket
def test_the_server_serves_http_on_loopback_and_tls_on_the_public_address(
    harness, tls_server_context
):
    """One port, two addresses: the Vite proxy dials loopback in plain HTTP,
    and a tailnet page under ``dev_https:`` dials the public address in TLS."""
    public = _first_public_ipv4()
    if public is None:
        pytest.skip("this host has no non-loopback IPv4 address")

    async def status(session, url):
        async with session.get(url, ssl=False) as response:
            return response.status

    async def scenario():
        app = harness.app()
        binds = [("127.0.0.1", None), (public, tls_server_context)]
        async with serving(app, binds, 0) as port:
            async with aiohttp.ClientSession(headers=HOST_AUTH) as session:
                served = (
                    await status(session, f"http://127.0.0.1:{port}/api/desk"),
                    await status(session, f"https://{public}:{port}/api/desk"),
                )
        closed = []
        for address in ("127.0.0.1", public):
            with socket.socket() as probe:
                closed.append(probe.connect_ex((address, port)) != 0)
        return served, closed

    assert run(scenario()) == ((200, 200), [True, True])


# --- landings and comms ------------------------------------------------------


class _MergeLater(NoLandingSignals):
    """GitHub knows nothing about PR 7 until a test says it merged."""

    def __init__(self) -> None:
        self.merged = False

    async def merges(self, project, numbers):
        if not self.merged:
            return {}
        return {7: Merge(url="u/7", title="Add x", merged_at=MERGED_AT, merge_sha="m7")}


#: When PR 7 merged.
MERGED_AT = "2026-10-01T00:00:00Z"


def test_a_sync_that_writes_a_step_pushes_the_task_with_its_new_status(
    harness_factory,
):
    signals = _MergeLater()
    landings = Landings(signals=signals)
    harness = harness_factory(landings=landings)
    landings.tracked = lambda: tracked_tasks(harness.store, [PROJECT])
    harness.add_task("t1", status="built")
    run(model.register_pr(harness.store, PROJECT, "t1", 7, "u/7"))

    async def scenario():
        async with harness.client() as api:
            before = await api.get_json("/api/tasks/northwind/t1")
            async with api.events() as stream:
                await stream.next("reset")
                signals.merged = True
                await harness.orch.refresh_landings()
                ids = await stream.change("task", "northwind/t1")
                return before, ids, await api.get_json("/api/tasks/northwind/t1")

    before, ids, after = run(scenario())
    assert before["landing"] == {"status": "done", "envs": {}}
    assert "northwind/t1" in ids
    assert after["landing"] == {"status": "merged", "envs": {}}


class _UatLater(_MergeLater):
    """PR 7 is merged; the UAT deploy read fails until a test says it answers.

    The deploy it answers started before the merge.
    """

    def __init__(self) -> None:
        super().__init__()
        self.merged = True
        self.deploy_answers = False

    async def deploy(self, project, environment):
        if not self.deploy_answers:
            return None
        return Deploy(
            sha="d1",
            created_at="2026-09-30T00:00:00Z",
            succeeded_at="2026-09-30T00:10:00Z",
        )


def test_an_env_change_that_writes_no_step_still_reaches_the_task(harness_factory):
    """``unknown`` to ``not_yet`` records no step, and must still go out."""
    signals = _UatLater()
    uat = MaelstromConfig(deploy_environments={"uat": "uat"})
    landings = Landings(signals=signals, config_for=lambda project: uat)
    harness = harness_factory(landings=landings)
    landings.tracked = lambda: tracked_tasks(harness.store, [PROJECT])
    harness.add_task("t1", status="built")
    run(model.register_pr(harness.store, PROJECT, "t1", 7, "u/7"))

    async def scenario():
        async with harness.client() as api:
            before = await api.get_json("/api/tasks/northwind/t1")
            signals.deploy_answers = True
            await harness.orch.refresh_landings()
            return before, await api.get_json("/api/tasks/northwind/t1")

    before, after = run(scenario())
    assert before["landing"] == {"status": "merged", "envs": {"uat": "unknown"}}
    assert after["landing"] == {"status": "merged", "envs": {"uat": "not_yet"}}


def _comm_news_harness(harness_factory, **over):
    """Task t1, built on merged PR 7, feeds comm c1. GitHub answers when told."""
    signals = _MergeLater()
    landings = over.pop("landings", None) or Landings()
    landings.signals = signals
    harness = harness_factory(landings=landings, **over)
    landings.tracked = lambda: tracked_tasks(harness.store, [PROJECT])
    harness.add_task("t1", title="Ship the export", status="built", comms=["c1"])
    run(model.register_pr(harness.store, PROJECT, "t1", 7, "u/7"))
    return harness, signals


DONE = {"taskId": "northwind/t1", "step": "done"}
MERGED = {"taskId": "northwind/t1", "step": "merged"}


def test_a_landing_sync_that_records_a_step_publishes_the_comm_s_queue(
    harness_factory,
):
    harness, signals = _comm_news_harness(harness_factory)

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            before = await api.get_json("/api/comms/c1")
            async with api.events() as stream:
                await stream.next("reset")
                signals.merged = True
                await harness.orch.refresh_landings()
                await stream.change("comm", "c1")
            return before, await api.get_json("/api/comms/c1")

    before, after = run(scenario())
    # The server's own start recorded done; GitHub had not answered about the merge.
    assert (before["queued"], before["updates"]) == ([DONE], [])
    assert (after["queued"], after["updates"]) == ([DONE, MERGED], [])


def test_a_drafted_update_is_edited_then_sent_with_its_last_edit(harness_factory):
    harness, signals = _comm_news_harness(harness_factory)
    signals.merged = True

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            async with api.events() as stream:
                await stream.next("reset")
                drafted = await api.post("/api/comms/updates", {})
                await stream.change("comm", "c1")
                draft = await api.get_json("/api/comms/c1")
            edited = await api.patch("/api/comms/c1/updates/c1.1", {"content": "x"})
            sent = await api.patch(
                "/api/comms/c1/updates/c1.1",
                {"content": "The export shipped.", "sent": True},
            )
            return drafted, draft, edited, sent, await api.get_json("/api/comms/c1")

    drafted, draft, edited, sent, after = run(scenario())
    assert drafted.status == 200 and drafted.body == {"ids": ["c1.1"]}
    update = {
        "id": "c1.1",
        "commId": "c1",
        "createdAt": NOW,
        "items": [DONE, MERGED],
        "content": "- Ship the export — merged",
        "state": "draft",
        "sentAt": "",
    }
    assert (draft["queued"], draft["updates"]) == ([], [update])
    assert edited.status == 200 and sent.status == 200, (edited.body, sent.body)
    assert after["updates"] == [
        {**update, "content": "The export shipped.", "state": "sent", "sentAt": NOW}
    ]


def test_a_restarted_server_queues_no_step_a_stored_update_holds(harness_factory):
    """The first comm read is the one way a server learns what was reported."""
    landings = Landings()
    updates = InMemoryCommUpdateStore()
    harness, signals = _comm_news_harness(
        harness_factory, landings=landings, comm_updates=updates
    )
    signals.merged = True
    run(comms_model.new(harness.comms, "Invoice export", now=NOW))
    for step in ("done", "merged"):
        run(landings.steps.add(StepEvent(PROJECT, "t1", step, 7, NOW, NOW)))
    held = [CommItem(PROJECT, "t1", "done"), CommItem(PROJECT, "t1", "merged")]
    run(updates.save(CommUpdate("c1.1", "c1", NOW, held, "Shipped.", "sent", NOW)))

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/comms/c1")

    comm = run(scenario())
    assert comm["queued"] == []
    assert [(u["id"], u["items"]) for u in comm["updates"]] == [
        ("c1.1", [DONE, MERGED])
    ]


class _StepStoreThatFailsOnMerged(InMemoryTaskStepStore):
    """Writes each step, then fails the sync once it has written ``merged``."""

    async def add(self, event):
        await super().add(event)
        if event.step == "merged":
            raise RuntimeError("the disk is full")


def test_a_sync_that_fails_after_writing_a_step_still_queues_it(harness_factory):
    landings = Landings(steps=_StepStoreThatFailsOnMerged())
    harness, signals = _comm_news_harness(harness_factory, landings=landings)

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            signals.merged = True
            await harness.orch.refresh_landings()
            return await api.get_json("/api/comms/c1")

    assert run(scenario())["queued"] == [DONE, MERGED]


def test_linking_a_task_with_steps_queues_them_for_the_comm(harness_factory):
    harness, signals = _comm_news_harness(harness_factory)
    signals.merged = True
    run(model.update(harness.store, PROJECT, "t1", comms=[]))

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            await harness.orch.refresh_landings()
            unlinked = (await api.get_json("/api/comms/c1"))["queued"]
            await api.patch("/api/tasks/northwind/t1", {"comms": ["c1"]})
            return unlinked, (await api.get_json("/api/comms/c1"))["queued"]

    unlinked, linked = run(scenario())
    assert unlinked == []
    assert [q["step"] for q in linked] == ["done", "merged"]


@pytest.mark.parametrize(
    ("path", "body", "code"),
    [
        ("/api/comms/c9/updates/c9.1", {"content": "x"}, "unknown_id"),
        ("/api/comms/c1/updates/c2.1", {"content": "x"}, "unknown_id"),
        ("/api/comms/c2/updates/c2.1", {}, "invalid"),
        ("/api/comms/c2/updates/c2.1", {"content": 3}, "invalid"),
        ("/api/comms/c2/updates/c2.1", {"sent": "yes"}, "invalid"),
        ("/api/comms/c1/updates/c1.1", {"content": "x"}, "invalid"),
        ("/api/comms/c1/updates/c1.1", {"sent": True}, "invalid"),
    ],
)
def test_the_comm_update_route_refuses_what_it_cannot_do(
    harness_factory, path, body, code
):
    """c1.1 is sent and c2.1 is a draft."""
    harness, signals = _comm_news_harness(harness_factory)
    signals.merged = True

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            await api.post("/api/comms", {"title": "Release notes"})
            await api.patch("/api/tasks/northwind/t1", {"comms": ["c1", "c2"]})
            await harness.orch.refresh_landings()
            await api.post("/api/comms/updates", {})
            await api.patch("/api/comms/c1/updates/c1.1", {"sent": True})
            reply = await api.patch(path, body)
            listed = await api.get_json("/api/comms")
            updates = [u for c in listed["comms"] for u in c["updates"]]
            return reply, [(u["id"], u["state"]) for u in updates]

    reply, updates = run(scenario())
    assert reply.body["error"]["code"] == code
    assert updates == [("c1.1", "sent"), ("c2.1", "draft")]


def test_unlinking_or_deleting_a_task_leaves_the_comm_s_task_ids(harness):
    """The old side of a link: both the edit and the delete re-derive ``taskIds``."""
    harness.add_task("t1")
    harness.add_task("t2")

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            await api.patch("/api/tasks/northwind/t1", {"comms": ["c1"]})
            await api.patch("/api/tasks/northwind/t2", {"comms": ["c1"]})
            linked = (await api.get_json("/api/comms/c1"))["taskIds"]
            await api.patch("/api/tasks/northwind/t1", {"comms": []})
            unlinked = (await api.get_json("/api/comms/c1"))["taskIds"]
            await api.delete("/api/tasks/northwind/t2")
            deleted = (await api.get_json("/api/comms/c1"))["taskIds"]
            return linked, unlinked, deleted

    linked, unlinked, deleted = run(scenario())
    assert linked == ["northwind/t1", "northwind/t2"]
    assert unlinked == ["northwind/t2"]
    assert deleted == []


def test_an_update_keeps_a_comm_id_the_task_already_holds(harness):
    """A dangling id written by a load-many block must not lock the task's links."""
    harness.add_task("t1", comms=["c99"])

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            reply = await api.patch("/api/tasks/northwind/t1", {"comms": ["c99", "c1"]})
            return reply, await api.get_json("/api/tasks/northwind/t1")

    reply, task = run(scenario())
    assert reply.status == 200, reply.body
    assert task["comms"] == ["c99", "c1"]


def test_a_comm_is_created_edited_linked_and_closed_over_the_routes(harness):
    harness.add_task("t1")

    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                made = await api.post(
                    "/api/comms", {"title": "Invoice export", "recipients": ["#cs"]}
                )
                created = await stream.change("comm", "c1")
                edited = await api.patch("/api/comms/c1", {"recipients": ["#ops"]})
                await stream.change("comm", "c1")
                linked = await api.patch("/api/tasks/northwind/t1", {"comms": ["c1"]})
                await stream.change("comm", "c1")
                after_link = await api.get_json("/api/comms/c1")
                task = await api.get_json("/api/tasks/northwind/t1")
                closed = await api.patch("/api/comms/c1", {"closed": True})
                await stream.change("comm", "c1")
                listed = await api.get("/api/comms")
                again = await api.get(
                    "/api/comms", **{"If-None-Match": listed.headers["ETag"]}
                )
                return (
                    made,
                    created,
                    edited,
                    linked,
                    after_link,
                    task,
                    closed,
                    listed,
                    again,
                )

    made, created, edited, linked, after_link, task, closed, listed, again = run(
        scenario()
    )
    assert made.status == 200 and made.body == {"id": "c1", "codename": ""}
    assert created == ["c1"]
    assert edited.status == 200 and linked.status == 200, (edited.body, linked.body)
    assert after_link["recipients"] == ["#ops"]
    assert after_link["taskIds"] == ["northwind/t1"]
    assert task["comms"] == ["c1"]
    assert closed.status == 200
    (comm,) = listed.body["comms"]
    assert comm["closedAt"] == NOW
    assert again.status == 304


def test_a_comm_s_category_and_project_round_trip_over_the_routes(harness):
    async def scenario():
        async with harness.client() as api:
            await api.post(
                "/api/comms",
                {"title": "Release", "category": " release ", "project": PROJECT},
            )
            made = await api.get_json("/api/comms/c1")
            await api.patch("/api/comms/c1", {"category": "support", "project": ""})
            return made, await api.get_json("/api/comms/c1")

    made, edited = run(scenario())
    assert (made["category"], made["project"]) == ("release", PROJECT)
    assert (edited["category"], edited["project"]) == ("support", "")


def test_a_comm_s_codename_is_set_over_the_routes(harness):
    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "One"})
            set_ = await api.patch("/api/comms/c1", {"codename": "Night Owl"})
            return set_, await api.get_json("/api/comms/c1")

    set_, comm = run(scenario())
    assert set_.status == 200, set_.body
    assert comm["codename"] == "Night Owl"


def test_the_server_start_names_a_comm_with_a_blank_codename(harness, monkeypatch):
    from mael_domain import task_metadata_generator

    class Namer:
        def complete(self, prompt: str, system: str) -> str:
            return "Kestrel"

    run(comms_model.new(harness.comms, "Invoice export", now=NOW))
    monkeypatch.setattr(task_metadata_generator, "default_generator", Namer)

    async def scenario():
        await harness.orch.start()
        try:
            for _ in range(200):
                comm = harness.orch.world["comms"].get("c1")
                if comm and comm["codename"]:
                    return comm
                await asyncio.sleep(0.01)
            return harness.orch.world["comms"].get("c1")
        finally:
            await harness.orch.stop()

    assert run(scenario())["codename"] == "Kestrel"


def test_a_task_created_with_comms_is_in_the_comm_s_task_ids_at_the_reply(harness):
    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            made = await api.post(
                "/api/tasks",
                {
                    "project": PROJECT,
                    "title": "Do it",
                    "branch": "feat/do-it",
                    "comms": ["c1"],
                },
            )
            return made, await api.get_json("/api/comms/c1")

    made, comm = run(scenario())
    assert made.status == 200, made.body
    assert comm["taskIds"] == [made.body["taskId"]]


@pytest.mark.parametrize(
    ("method", "path", "body", "code"),
    [
        ("post", "/api/comms", {"title": " "}, "invalid"),
        ("post", "/api/comms", {"title": "x", "project": "nope"}, "unknown_id"),
        ("post", "/api/comms", {"title": "x", "category": 3}, "invalid"),
        ("patch", "/api/comms/c1", {"project": "nope"}, "unknown_id"),
        ("post", "/api/comms", {"title": "x", "recipients": "#cs"}, "invalid"),
        ("patch", "/api/comms/c9", {"title": "x"}, "unknown_id"),
        ("patch", "/api/comms/c1", {}, "invalid"),
        ("patch", "/api/comms/c1", {"closed": "yes"}, "invalid"),
        ("patch", "/api/comms/c1", {"content": 3}, "invalid"),
        ("patch", "/api/tasks/northwind/t1", {"comms": "c1"}, "invalid"),
    ],
)
def test_the_comm_routes_refuse_what_they_cannot_do(harness, method, path, body, code):
    harness.add_task("t1")

    async def scenario():
        async with harness.client() as api:
            await api.post("/api/comms", {"title": "Invoice export"})
            reply = await getattr(api, method)(path, body)
            return reply, await api.get_json("/api/tasks/northwind/t1")

    reply, task = run(scenario())
    assert reply.body["error"]["code"] == code
    assert task["comms"] == []


def test_a_create_that_links_an_unknown_comm_is_refused(harness):
    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks", {"project": PROJECT, "title": "x", "comms": ["c9"]}
            )
            return reply, await api.get_json("/api/tasks")

    reply, tasks = run(scenario())
    assert reply.body["error"]["code"] == "unknown_id"
    assert tasks["tasks"] == []


def test_an_update_that_links_an_unknown_comm_is_refused(harness):
    harness.add_task("t1")

    async def scenario():
        async with harness.client() as api:
            reply = await api.patch("/api/tasks/northwind/t1", {"comms": ["c9"]})
            return reply, await api.get_json("/api/tasks/northwind/t1")

    reply, task = run(scenario())
    assert reply.body["error"]["code"] == "unknown_id"
    assert task["comms"] == []


def test_an_unknown_comm_is_a_404(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.get("/api/comms/c9")

    assert run(scenario()).status == 404


def test_a_comm_written_elsewhere_reaches_the_world_on_the_poll(harness):
    async def scenario():
        async with harness.client() as api:
            async with api.events() as stream:
                await stream.next("reset")
                await comms_model.new(harness.comms, "From the CLI", now=NOW)
                ids = await stream.change("comm", "c1")
                return ids, await api.get_json("/api/comms")

    ids, listed = run(scenario())
    assert ids == ["c1"]
    assert [c["title"] for c in listed["comms"]] == ["From the CLI"]


# -- compression --


def _seed_a_large_task_list(harness) -> None:
    """Enough tasks that ``/api/tasks`` passes ``COMPRESS_MIN_BYTES``."""
    for n in range(1, 31):
        harness.add_task(f"t{n}", title=f"Export the orders, part {n}")


def test_a_large_json_response_is_compressed(harness):
    _seed_a_large_task_list(harness)

    async def scenario():
        async with harness.client() as api:
            # aiohttp's client offers `gzip, deflate` and decodes the body.
            return (
                await api.get("/api/tasks"),
                await api.get("/api/tasks", **{"Accept-Encoding": "identity"}),
            )

    coded, raw = run(scenario())
    # aiohttp picks the coding; this pins only that the middleware turned it on.
    assert coded.headers["Content-Encoding"] in {"deflate", "gzip"}
    assert "Content-Encoding" not in raw.headers
    for reply in (coded, raw):
        assert reply.headers["Vary"] == "Accept-Encoding"
        assert len(reply.body["tasks"]) == 30


def test_a_small_json_response_is_not_compressed(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.get("/api/projects"), await api.get("/api/nope")

    for reply in run(scenario()):
        assert "Content-Encoding" not in reply.headers
        assert "Vary" not in reply.headers


def test_a_large_reply_that_is_not_json_is_not_compressed(harness, tmp_path):
    """A raw file goes out as its bytes, so a range or a sniff sees the file."""
    _point_alpha_at_a_repo(harness, tmp_path)
    (tmp_path / "big.svg").write_bytes(b"<svg>" + b" " * 2048 + b"</svg>")

    async def scenario():
        async with harness.client() as api:
            async with api.session.get(
                "/api/worktrees/northwind-alpha/raw"
                "?rev=uncommitted&path=big.svg&side=new"
            ) as response:
                return response.status, response.headers

    status, headers = run(scenario())
    assert status == 200
    assert "Content-Encoding" not in headers


# -- the built UI --


@pytest.fixture
def web_root(tmp_path):
    """A built UI: its index, one asset, a root file, and a file beside the root."""
    root = tmp_path / "web"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<div id=root></div>")
    (root / "manifest.webmanifest").write_text("{}")
    (root / "assets" / "x.js").write_text("console.log(1)")
    # The build's compressed siblings. The client can decode gzip, not brotli.
    (root / "assets" / "x.js.gz").write_bytes(gzip.compress(b"console.log(1)"))
    (root / "assets" / "x.js.br").write_bytes(b"brotli bytes")
    (tmp_path / "secret.txt").write_text("outside the web root")
    return root


def test_the_ui_and_its_deep_links_are_served_beside_the_api(harness, web_root):
    """The router keeps the path in history, so a reload asks for it by name."""

    async def scenario():
        async with harness.client(web_root) as api:
            return [
                await api.get("/"),
                await api.get("/desk/maelstrom/2026-09-22.1"),
                await api.get("/index.html"),
                await api.get("/manifest.webmanifest"),
                await api.get("/assets/x.js"),
                await api.get("/api/projects"),
            ]

    index, deep, by_name, manifest, asset, projects = run(scenario())
    assert (index.status, index.body) == (200, "<div id=root></div>")
    assert (deep.status, deep.body) == (200, "<div id=root></div>")
    assert (by_name.status, by_name.body) == (200, "<div id=root></div>")
    assert manifest.status == 200
    # A browser revalidates each file whose name has no content hash.
    assert [
        r.headers["Cache-Control"] for r in (index, deep, by_name, manifest, asset)
    ] == ["no-cache"] * 4 + ["public, max-age=31536000, immutable"]
    assert (asset.status, asset.body) == (200, "console.log(1)")
    assert projects.status == 200
    assert isinstance(projects.body, dict)
    # A file can go out as its compressed sibling, so a cache keys on the coding.
    assert [r.headers["Vary"] for r in (index, deep, by_name, manifest, asset)] == [
        "Accept-Encoding"
    ] * 5


def test_an_asset_goes_out_as_its_compressed_sibling(harness, web_root):
    """The build writes the siblings; aiohttp sends one when the browser accepts it."""

    async def scenario():
        async with harness.client(web_root) as api:
            async with api.session.get(
                "/assets/x.js",
                headers={"Accept-Encoding": "br, gzip"},
                auto_decompress=False,
            ) as response:
                return response.headers, await response.read()

    headers, body = run(scenario())
    assert (headers.get("Content-Encoding"), body) == ("br", b"brotli bytes")


def test_an_unknown_api_path_stays_a_json_404(harness, web_root):
    async def scenario():
        async with harness.client(web_root) as api:
            return await api.get("/api/nope")

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


def test_an_asset_of_another_release_is_a_404(harness, web_root):
    """An open tab of the old release asks for its chunk: HTML would break it."""

    async def scenario():
        async with harness.client(web_root) as api:
            return await api.get("/assets/old-chunk.js")

    assert run(scenario()).status == 404


def test_a_path_cannot_leave_the_web_root(harness, web_root):
    paths = ("/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt")

    async def scenario():
        bodies = []
        async with harness.client(web_root) as api:
            for path in paths:
                async with api.session.get(URL(path, encoded=True)) as response:
                    bodies.append((response.status, await response.text()))
        return bodies

    for path, (status, body) in zip(paths, run(scenario())):
        assert status == 404 or (status, body) == (200, "<div id=root></div>"), path


def test_without_a_web_root_no_ui_is_served(harness):
    """A worktree runs the Vite dev server for its UI."""

    async def scenario():
        async with harness.client() as api:
            return await api.get("/")

    reply = run(scenario())
    assert reply.status == 404
    assert reply.body["error"]["code"] == "unknown_id"


# ---------------------------------------------------------------------------
# project.add
# ---------------------------------------------------------------------------


def _clone_into(harness, projects_dir: Path):
    """The production clone, and the project row the next read would build."""

    def add(git_url: str) -> None:
        clone_project(projects_dir, git_url)
        name = extract_project_name(git_url)
        harness.worktrees.projects.append(project_entity({"name": name}))

    return add


def test_adding_a_project_clones_it_and_the_world_holds_it_at_the_end(
    harness, tmp_path
):
    projects_dir = tmp_path / "Projects"
    harness.worktrees.add_project = _clone_into(harness, projects_dir)
    remote = bare_remote(tmp_path)

    async def scenario():
        async with harness.client() as api:
            op = await operated(api, "/api/projects", {"gitUrl": str(remote)})
            return op, await api.get_json("/api/projects")

    op, projects = run(scenario())
    assert (op["state"], op["kind"], op["words"]) == (
        "done",
        "addProject",
        "Added demo",
    )
    assert "demo" in [p["id"] for p in projects["projects"]]
    assert (projects_dir / "demo").is_dir()


def test_a_project_added_while_a_read_runs_is_in_the_world_when_it_ends(
    harness_factory, tmp_path
):
    """The read in flight listed the projects before the clone. Ending on it
    would leave the new row off the Projects tab until the next poll."""
    harness = harness_factory(worktree_poll=30.0)
    harness.worktrees.add_project = _clone_into(harness, tmp_path / "Projects")
    remote = bare_remote(tmp_path)
    source = harness.worktrees
    plain = source.read
    gate = asyncio.Event()

    async def stale_read(active_branches=None):
        rows = plain(active_branches)
        await gate.wait()
        return rows

    async def scenario():
        async with harness.client() as api:
            source.read = stale_read
            in_flight = asyncio.create_task(harness.orch.refresh_worktrees())
            reply = await api.post("/api/projects", {"gitUrl": str(remote)})
            op_id = reply.body["operationId"]

            def cloned() -> bool:
                steps = harness.orch.world["operations"][op_id]["steps"]
                return any(s["name"] == "clone" and s["state"] == "done" for s in steps)

            # The clone is done and the refresh has begun: a refresh that does
            # not wait out the read in flight ends the operation here.
            await wait_until(cloned)
            await asyncio.sleep(0.05)
            assert harness.orch.world["operations"][op_id]["state"] == "running"
            gate.set()
            await in_flight
            source.read = plain
            op = await ended(api, op_id)
            return op, list(harness.orch.world["projects"])

    op, projects = run(scenario())
    assert op["state"] == "done"
    assert "demo" in projects


def test_a_clone_that_fails_says_what_git_said(harness, tmp_path):
    harness.worktrees.add_project = _clone_into(harness, tmp_path / "Projects")
    missing = tmp_path / "missing.git"

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/projects", {"gitUrl": str(missing)})

    op = run(scenario())
    assert op["state"] == "refused"
    assert op["steps"][0]["state"] == "refused"
    assert "does not exist" in op["words"]


class _AsksForAPassword(BaseHTTPRequestHandler):
    """An HTTPS remote's answer to a client with no credentials."""

    def do_GET(self):
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="git"')
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *args):
        pass


def test_a_clone_with_no_credentials_names_the_repair(tmp_path, monkeypatch):
    """A gh sign-in reaches git only through gh's credential helper."""
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    server = HTTPServer(("127.0.0.1", 0), _AsksForAPassword)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/x/askastro.git"
    try:
        with pytest.raises(CloseBlocked) as caught:
            clone_project(tmp_path, url)
    finally:
        server.shutdown()
    assert "terminal prompts disabled" in str(caught.value)
    assert "gh auth setup-git" in str(caught.value)


def test_a_folder_the_world_does_not_hold_refuses_the_clone(harness, tmp_path):
    """Validation passes a name the world lacks; the folder on disk still refuses."""
    projects_dir = tmp_path / "Projects"
    (projects_dir / "demo").mkdir(parents=True)
    harness.worktrees.add_project = _clone_into(harness, projects_dir)
    remote = bare_remote(tmp_path)

    async def scenario():
        async with harness.client() as api:
            return await operated(api, "/api/projects", {"gitUrl": str(remote)})

    op = run(scenario())
    assert op["state"] == "refused"
    assert "already exists" in op["words"]


def test_a_server_that_cannot_add_projects_says_so(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/projects", {"gitUrl": "git@x:acme/demo.git"})

    reply = run(scenario())
    assert reply.status == 400
    assert "cannot add projects" in reply.body["error"]["message"]


# --- system ------------------------------------------------------------------


def test_the_system_route_names_the_installs_paths(harness_factory, tmp_path):
    """A run from a checkout has no release manifest, so the version is null."""
    skills = tmp_path / "shared" / "plugins" / "maelstrom" / "skills"
    (skills / "mael").mkdir(parents=True)
    (skills / "mael" / "SKILL.md").write_text("---\nname: mael\n---\n")
    system = SystemPaths(
        home=tmp_path,
        config_dir=tmp_path / ".maelstrom",
        projects_dir=tmp_path / "Projects",
        core_skills_dir=skills,
        claude_plugins_dir=tmp_path / ".claude" / "plugins",
        prefix=str(tmp_path / ".venv"),
        install_root=tmp_path / ".maelstrom" / "install",
    )
    harness = harness_factory(system=system)

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/system")

    assert run(scenario()) == {
        "version": None,
        "home": str(tmp_path),
        "configDir": str(tmp_path / ".maelstrom"),
        "projectsDir": str(tmp_path / "Projects"),
        "skillsDir": str(skills),
        "skills": ["mael"],
        "practices": False,
        "update": None,
        "updateChannel": "stable",
        "canUpdate": False,
    }


def _installed_system(tmp_path, *, production: bool) -> SystemPaths:
    """An installed release's paths: a manifest beside the venv."""
    venv = tmp_path / "releases" / "v1" / "venv"
    venv.parent.mkdir(parents=True)
    Manifest(tag="v1", commit="abc", dirty=False).write(venv.parent / MANIFEST)
    return SystemPaths.for_home(
        tmp_path, tmp_path / "Projects", str(venv), production=production
    )


class FakeUpdateStart:
    """Stands in for ``mael self update --detach``."""

    def __init__(self, returncode: int = 0, stderr: str = ""):
        self.calls = 0
        self.returncode = returncode
        self.stderr = stderr

    async def __call__(self):
        self.calls += 1
        return subprocess.CompletedProcess([], self.returncode, "", self.stderr)


def _post_update(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/self/update")

    return run(scenario())


def test_a_development_build_refuses_to_update(harness_factory, tmp_path):
    """``canUpdate`` false never runs the CLI. ``test_system_info`` owns the rule."""
    start = FakeUpdateStart()
    system = _installed_system(tmp_path, production=False)
    harness = harness_factory(system=system, start_update=start)

    reply = _post_update(harness)

    assert reply.status == 409
    assert "development build" in reply.body["error"]["message"]
    assert start.calls == 0


def test_an_installed_server_starts_the_update_job(harness_factory, tmp_path):
    start = FakeUpdateStart()
    harness = harness_factory(
        system=_installed_system(tmp_path, production=True), start_update=start
    )

    reply = _post_update(harness)

    assert reply.status == 202
    assert start.calls == 1


def test_a_refused_update_detach_is_refused_with_its_message(harness_factory, tmp_path):
    start = FakeUpdateStart(1, "Error: An update is running (pid 7).\n")
    harness = harness_factory(
        system=_installed_system(tmp_path, production=True), start_update=start
    )

    reply = _post_update(harness)

    assert reply.status == 409
    assert reply.body["error"]["message"] == "Error: An update is running (pid 7)."


# -- Task documents --


def task_document_harness(harness):
    harness.add_task("NORT-7")
    harness.add_task("NORT-8")
    return harness


def test_a_task_document_added_is_listed_and_shown_with_its_links(harness):
    task_document_harness(harness)
    owner, other = f"{PROJECT}/NORT-7", f"{PROJECT}/NORT-8"
    uri = f"{PROJECT}:NORT-7:notes/setup.md"

    async def scenario():
        async with harness.client() as api:
            added = []
            for body in ("# Setup\n", "# Setup\n\n## Install\n"):
                reply = await api.post(
                    f"/api/tasks/{owner}/documents",
                    {"name": "notes/setup.md", "title": "Setup", "body": body},
                )
                added.append((reply.status, reply.body))
            await api.post(
                "/api/task-documents/link", {"ref": f"{uri}#install", "taskId": other}
            )
            owned = await api.get_json(f"/api/tasks/{owner}/documents")
            linked = await api.get_json(f"/api/tasks/{other}/documents")
            shown = await api.get_json(f"/api/task-documents?ref={quote(uri + '@v1')}")
            return added, owned, linked, shown

    added, owned, linked, shown = run(scenario())

    assert added == [
        (200, {"uri": f"{uri}@v1", "version": 1}),
        (200, {"uri": f"{uri}@v2", "version": 2}),
    ]
    [document] = owned["owned"]
    assert document == {
        "id": document["id"],
        "uri": uri,
        "taskId": owner,
        "name": "notes/setup.md",
        "kind": "markdown",
        "archived": False,
        "title": "Setup",
        "version": 2,
        "updatedAt": NOW,
    }
    assert (owned["linked"], linked["owned"], linked["linked"]) == ([], [], [document])
    version = {"title": "Setup", "createdAt": NOW, "reviewStatus": "draft"}
    assert shown == {
        "document": document,
        "versions": [{**version, "version": 1}, {**version, "version": 2}],
        "version": {**version, "version": 1, "body": "# Setup\n"},
        "links": {"install": [other]},
        "findings": [],
    }


def test_a_sarif_task_document_shows_its_findings(harness):
    task_document_harness(harness)
    ref = f"{PROJECT}:NORT-7:zap.sarif.json"

    async def scenario():
        async with harness.client() as api:
            await api.post(
                f"/api/tasks/{PROJECT}/NORT-7/documents",
                {"name": "zap.sarif.json", "kind": "sarif", "body": ZAP_SARIF},
            )
            return await api.get_json(f"/api/task-documents?ref={quote(ref)}")

    findings = run(scenario())["findings"]

    assert findings[1] == {
        "key": findings[1]["key"],
        "label": "F2",
        "level": "error",
        "rule": "40012",
        "cwe": "CWE-79",
        "title": "Cross Site Scripting (Reflected)",
        "file": "https://localhost:3560/search?q=x",
        "line": 1,
        "symbol": "",
    }


def test_the_plan_name_is_refused_to_a_hand_add(harness):
    """Only an approved plan writes the task's `plan` document."""
    task_document_harness(harness)

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                f"/api/tasks/{PROJECT}/NORT-7/documents",
                {"name": "plan", "body": "# My plan\n"},
            )

    assert run(scenario()).status == 400


def test_a_link_to_a_fragment_the_document_lacks_is_refused(harness):
    task_document_harness(harness)

    async def scenario():
        async with harness.client() as api:
            await api.post(
                f"/api/tasks/{PROJECT}/NORT-7/documents",
                {"name": "a.md", "body": "# A\n"},
            )
            return await api.post(
                "/api/task-documents/link",
                {"ref": f"{PROJECT}:NORT-7:a.md#b", "taskId": f"{PROJECT}/NORT-8"},
            )

    reply = run(scenario())

    assert reply.status == 400
    assert "#b" in reply.body["error"]["message"]


def test_only_the_owner_archives_a_task_document(harness):
    task_document_harness(harness)
    ref = f"{PROJECT}:NORT-7:a.md"

    async def scenario():
        async with harness.client() as api:
            await api.post(
                f"/api/tasks/{PROJECT}/NORT-7/documents", {"name": "a.md", "body": "x"}
            )
            refused = await api.post(
                "/api/task-documents/archive", {"ref": ref, "by": f"{PROJECT}/NORT-8"}
            )
            archived = await api.post(
                "/api/task-documents/archive", {"ref": ref, "by": f"{PROJECT}/NORT-7"}
            )
            shown = await api.get_json(f"/api/task-documents?ref={quote(ref)}")
            return refused, archived, shown

    refused, archived, shown = run(scenario())

    assert refused.status == 400
    assert (archived.status, shown["document"]["archived"]) == (200, True)


def test_an_unknown_task_document_is_not_found(harness):
    task_document_harness(harness)

    async def scenario():
        async with harness.client() as api:
            return await api.get(
                f"/api/task-documents?ref={quote(PROJECT + ':NORT-7:nope.md')}"
            )

    assert run(scenario()).status == 404


# --- remote hosts ------------------------------------------------------------


class Cobalt:
    """A child orchestrator named ``cobalt``: a router over scripted daemons.

    Its worktrees open at ``path``. Its tasks are its own table's. ``serve``
    serves it on loopback, at ``port`` when given, so a test can stop it and
    bring it back where the parent's link expects it.
    """

    def __init__(self, path: Path, agents: SqliteAgentStore) -> None:
        self.claude = ScriptedAsyncDaemonClient()
        self.codex = ScriptedAsyncDaemonClient(next_start_id="thread-1")
        self.store = InMemoryTaskTable()
        self.router = DaemonRouter(
            self.claude, self.codex, agents, ids=IdSpace("cobalt")
        )
        self.path = path
        self.harness = self.build()

    def build(self) -> Harness:
        harness = Harness(self.store, daemon=self.router, ids=IdSpace("cobalt"))
        harness.opener.open_worktree = lambda project, branch: WorktreeSetup(
            path=self.path, name="bravo", action="created"
        )
        harness.opener.has_transcript = lambda path, session: True
        return harness

    def serve(self, port: int = 0):
        return serving(self.harness.app(), [("127.0.0.1", None)], port)


@asynccontextmanager
async def cobalt_and_parent(store, cobalt_path: Path, **parent_over):
    """``cobalt`` served on loopback, and a served parent that lists it in ``hosts:``.

    Yields the child, the parent's harness, the parent's API client, and the
    child's port. The parent's URL is the ``parentUrl`` it sends.
    ``child.served`` stops the child, as a host that goes to sleep.
    ``parent_over`` goes to the parent's :class:`Harness`.
    """
    db = open_state_db(":memory:")
    await db.migrate()
    child = Cobalt(cobalt_path, SqliteAgentStore(db))
    async with AsyncExitStack() as served, AsyncExitStack() as stack:
        port = await served.enter_async_context(child.serve())
        child.served = served
        link = RemoteHost(
            "cobalt", f"http://127.0.0.1:{port}", token=HOST_KEY, backoff=0.02
        )
        parent = Harness(store, remote_hosts={"cobalt": link}, **parent_over)
        api = await stack.enter_async_context(parent.client())
        parent.orch.own_url = str(api.session._base_url).rstrip("/")
        await until(api, "/api/host", online)
        yield child, parent, api, port
    db.close()


def test_a_start_drops_each_delegate_key_whose_work_is_gone(store):
    """A key that nothing revoked must not open the parent for ever."""
    link = RemoteHost("cobalt", "http://127.0.0.1:9", token=HOST_KEY, backoff=10.0)
    parent = Harness(store, remote_hosts={"cobalt": link})
    parent.add_task("NORT-7")

    def key(
        name, host="cobalt", task="northwind/NORT-7", agent="cobalt:a1", created=NOW
    ):
        return ApiKey(name, DELEGATE, created, task, host, agent)

    async def scenario():
        for k in (
            key("live"),
            key("host-gone", host="zinc"),
            key("task-gone", task="northwind/NORT-404"),
            # A launch the server stopped in the middle of, and one under way.
            key("unstarted", agent="", created="2026-08-31T22:00:00Z"),
            key("starting", agent=""),
        ):
            await parent.auth.save_api_key(k)
        async with parent.client():
            pass
        return {k.hash for k in await parent.auth.list_api_keys(DELEGATE)}

    assert run(scenario()) == {"live", "starting"}


def delegate_key_of(child: Cobalt) -> str:
    """The **Delegate key** the parent sent with ``child``'s first start."""
    start = next(c for c in child.claude.calls if c["cmd"] == "start")
    return start["env"]["MAEL_PARENT_KEY"]


def has_task(task_id: str):
    return lambda body: task_id in [t["id"] for t in body["tasks"]]


def online(body) -> bool:
    return [(h["name"], h["online"]) for h in body["host"]["remoteHosts"]] == [
        ("cobalt", True)
    ]


def merged(api, agent_id: str, predicate=lambda a: True):
    """The parent's own world reading of ``agent_id``, not the child's.

    ``/api/agents/{id}`` is forwarded to the child, so the list is what says
    what the parent merged.
    """
    return until(
        api,
        "/api/agents",
        lambda b: any(a["id"] == agent_id and predicate(a) for a in b["agents"]),
    )


def test_a_delegated_agents_documents_are_stored_on_its_parent(store, tmp_path, images):
    """The parent stores each version, verdict and final file.

    It shows the host's live copy while the agent lives, then its stored copy.
    The parent already holds a version, so the host must show the parent's
    numbers, not its own.
    """
    (tmp_path / ".drafts").mkdir()
    (tmp_path / VERIFICATION_PATH).write_text("# Login flow\n\n![shot](shot.png)\n")
    (tmp_path / "shot.png").write_bytes(PNG_BYTES)
    table = InMemoryTaskAttachmentTable()
    run(
        task_documents.add(
            table,
            project=PROJECT,
            task_id="NORT-7",
            name=VERIFICATION_PATH,
            kind="markdown",
            title="Earlier",
            body="# Earlier\n",
            now=NOW,
            role="verification",
        )
    )
    backlog, _rest = split_at_control_response(
        read_fixture("plan-review-with-plan.jsonl")
    )
    seen: dict = {}

    def is_iteration(document) -> bool:
        return document["title"] == "Login flow"

    def has_iteration(body) -> bool:
        return any(is_iteration(d) for d in body["documents"])

    async def stored_until(predicate):
        async with asyncio.timeout(5):
            while not predicate(found := await stored(table)):
                await asyncio.sleep(0.02)
        return found

    async def scenario():
        async with cobalt_and_parent(store, tmp_path, document_store=table) as (
            child,
            parent,
            api,
            _,
        ):
            await parent.add_task_async("NORT-7", session=session_of("NORT-7"))
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"}
            )
            await merged(api, "cobalt:new1", lambda a: a["taskId"])

            async with api.transcript_stream("cobalt:new1") as ws:
                await ws_next(ws)
                child.claude.push("new1", tag_event(REVIEW_TAG))
                seen["stored"] = await stored_until(
                    lambda rows: rows[0][1].agent_id == "cobalt:new1"
                )
            listed = await until(api, "/api/documents", has_iteration)
            seen["listed"] = [d for d in listed["documents"] if is_iteration(d)]
            [document] = seen["listed"]
            seen["approve"] = await api.post(
                f"/api/documents/{document['id']}/approve",
                {"version": document["version"]},
            )
            seen["approved"] = await stored_until(
                lambda rows: rows[0][1].review_status == "approved"
            )
            # A version added by hand has no agent: the live copy still wins.
            added = await api.post(
                "/api/tasks/northwind/NORT-7/documents",
                {"name": VERIFICATION_PATH, "body": "# By hand\n"},
            )
            assert added.status == 200, added.body
            listed = await api.get_json("/api/documents")
            seen["by_hand"] = [d["id"] for d in listed["documents"]]

            pending = pending_from(backlog)
            child.claude.pending["new1"] = pending
            child.claude.rows["new1"]["state"] = pending.wait_kind
            for event in backlog:
                child.claude.push("new1", event)
            seen["plan"] = await stored_until(lambda rows: len(rows) == 2)

            # The agent edits its file after the approve, then stops.
            (tmp_path / VERIFICATION_PATH).write_text("# Login flow\n\nEdited.\n")
            child.claude.rows["new1"]["state"] = "exited(0)"
            await child.harness.orch.refresh_agents()
            shown = await until(
                api,
                "/api/documents",
                lambda b: any(
                    is_iteration(d) and d["version"] == 4 for d in b["documents"]
                ),
            )
            seen["gone"] = [d for d in shown["documents"] if is_iteration(d)]
            seen["versions"] = await table.versions(seen["stored"][0][0].id)
        seen["child"] = await stored(child.harness.orch.document_store)

    run(scenario())

    # (1) The host's document lands in the parent's store, its media as prose.
    [(row, version)] = seen["stored"]
    assert (
        row.task_key,
        row.name,
        row.role,
        version.body,
        version.agent_id,
        version.review_status,
    ) == (
        "northwind/NORT-7",
        VERIFICATION_PATH,
        "verification",
        "# Login flow\n\n_`shot.png` could not be shown._\n",
        "cobalt:new1",
        "awaiting-review",
    )
    assert seen["child"] == []
    # (2) The parent's world shows the host's copy only, at the parent's number.
    assert [(d["id"], d["version"]) for d in seen["listed"]] == [
        (f"cobalt:{attachment_id('northwind/NORT-7', VERIFICATION_PATH)}", 2)
    ]
    # (3) An approve on the host writes the parent's status.
    assert seen["approve"].status == 200, seen["approve"].body
    assert [v.review_status for _, v in seen["approved"]] == ["approved"]
    assert attachment_id("northwind/NORT-7", VERIFICATION_PATH) not in seen["by_hand"]
    # (4) A plan the delegated agent submits is stored on the parent too.
    names = sorted(r.name for r, _ in seen["plan"])
    assert names == [VERIFICATION_PATH, "plan"]
    # (5) Once the agent is gone, the parent shows its stored copy only. The
    # file it edited after the approve is a draft: the user never saw it.
    assert [(d["id"], d["source"]["type"], d["status"]) for d in seen["gone"]] == [
        (attachment_id("northwind/NORT-7", VERIFICATION_PATH), "stored", "draft")
    ]
    assert [(v.version, v.agent_id, v.review_status) for v in seen["versions"]] == [
        (1, "", "draft"),
        (2, "cobalt:new1", "approved"),
        (3, "", "draft"),  # by hand
        (4, "", "draft"),  # the file the agent left
    ]


def test_a_parent_that_does_not_store_a_delegated_document_is_not_silent(
    store, tmp_path, images, monkeypatch
):
    """A presentation the parent missed is told; a verdict it missed is refused."""
    (tmp_path / ".drafts").mkdir()
    (tmp_path / VERIFICATION_PATH).write_text("# Login flow\n")
    table = InMemoryTaskAttachmentTable()
    real = RemoteTaskSource.store_document
    away = [True]

    async def store_document(self, presented, **kwargs):
        if away[0]:
            raise TaskSourceRemote(self.base_url)
        return await real(self, presented, **kwargs)

    monkeypatch.setattr(RemoteTaskSource, "store_document", store_document)
    seen: dict = {}

    def told(calls) -> list[str]:
        return [c["text"] for c in calls if "document.not_stored" in c.get("text", "")]

    async def scenario():
        async with cobalt_and_parent(store, tmp_path, document_store=table) as (
            child,
            parent,
            api,
            _,
        ):
            await parent.add_task_async("NORT-7", session=session_of("NORT-7"))
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"}
            )
            await merged(api, "cobalt:new1", lambda a: a["taskId"])
            async with api.transcript_stream("cobalt:new1") as ws:
                await ws_next(ws)
                child.claude.push("new1", tag_event(REVIEW_TAG))
                async with asyncio.timeout(5):
                    while not told(child.claude.calls):
                        await asyncio.sleep(0.02)
                seen["told"] = told(child.claude.calls)

                away[0] = False
                child.claude.push("new1", tag_event(REVIEW_TAG))
                async with asyncio.timeout(5):
                    while not await stored(table):
                        await asyncio.sleep(0.02)
            listed = await until(
                api,
                "/api/documents",
                lambda b: any(d["title"] == "Login flow" for d in b["documents"]),
            )
            [document] = [d for d in listed["documents"] if d["title"] == "Login flow"]
            away[0] = True
            seen["approve"] = await api.post(
                f"/api/documents/{document['id']}/approve",
                {"version": document["version"]},
            )
            seen["stored"] = await stored(table)

    run(scenario())

    [text] = seen["told"]
    assert "Login flow was not stored on the parent" in text
    assert seen["approve"].status == 502
    assert "not stored" in seen["approve"].body["error"]["message"]
    assert [v.review_status for _, v in seen["stored"]] == ["awaiting-review"]


@pytest.mark.parametrize(
    ("path", "body", "code"),
    [
        ("NORT-8", {}, "unknown_id"),
        # A host may store only on the task it names in the path.
        ("NORT-7", {"taskId": "NORT-9"}, "invalid"),
        ("NORT-7", {"verdict": "false"}, "invalid"),
    ],
)
def test_the_presented_document_route_refuses_what_it_cannot_store(
    harness, path, body, code
):
    harness.add_task("NORT-7")
    wire = task_documents.Presented(
        PROJECT, "NORT-7", "a.md", "other", "A", "draft", 1
    ).to_json()

    async def scenario():
        async with harness.client() as api:
            return await api.post(
                f"/api/tasks/{PROJECT}/{path}/documents/presented", {**wire, **body}
            )

    reply = run(scenario())

    assert reply.body["error"]["code"] == code
    assert run(stored(harness.orch.document_store)) == []


def test_a_launch_delegated_to_a_remote_host_runs_there_and_is_driven_from_the_parent(
    store, tmp_path, monkeypatch
):
    """Delegation end to end: launch, merge, stream, drive, files, tasks, PRs."""
    after_clear = str(uuid.uuid4())
    sends = _count_calls(
        monkeypatch,
        RemoteTaskSource,
        "add_session",
        first_raises=TaskSourceRemote("the parent is down"),
    )
    (tmp_path / "note.md").write_text("Read this.\n")
    (tmp_path / "draft-one.md").write_text(model.draft_markdown(title="First step"))
    backlog, _rest = split_at_control_response(read_fixture("permission-request.jsonl"))
    seen: dict = {}

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            await parent.add_task_async(
                "NORT-7", content="Do it.", session=session_of("NORT-7")
            )
            await child.harness.add_task_async("NORT-1", title="Cobalt's own")
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            op = await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"}
            )
            seen["op"] = op
            seen["agents"] = await merged(api, "cobalt:new1", lambda a: a["taskId"])
            seen["desk"] = await api.get_json("/api/desk")
            seen["worktrees"] = await api.get_json("/api/worktrees")

            async with api.transcript_stream("cobalt:new1") as ws:
                seen["opening"] = await ws_next(ws)
                for event in read_fixture("normal-turn.jsonl"):
                    child.claude.push("new1", event)
                seen["frame"] = await ws_next(ws, is_event("transcript.append"))

            child.claude.push("new1", tag_event(DRAFT_TAG))
            docs = await until(api, "/api/documents", lambda b: b["documents"])
            document = await api.get_json(
                f"/api/documents/{docs['documents'][0]['id']}"
            )
            seen["file"] = await api.get(f"/api/files/{document['source']['fileId']}")

            child.claude.push("new1", tag_event(tasks_tag("draft-one.md")))
            sets = await until(
                api,
                "/api/documents",
                lambda b: any(d["kind"] == "tasks" for d in b["documents"]),
            )
            task_set = next(d for d in sets["documents"] if d["kind"] == "tasks")
            seen["approved"] = await api.post(
                f"/api/documents/{task_set['id']}/approve",
                {"version": task_set["version"]},
            )

            child.claude.push("new1", tag_event(f'<link rel="gh-pr">{PR_URL}</link>'))
            seen["pr"] = await until(
                api, "/api/tasks/northwind/NORT-7", lambda t: t["prs"]
            )

            pending = pending_from(backlog)
            child.claude.pending["new1"] = pending
            child.claude.rows["new1"]["state"] = pending.wait_kind
            for event in backlog:
                child.claude.push("new1", event)
            waiting = await merged(api, "cobalt:new1", lambda a: a["pendingRequestIds"])
            request_id = next(a for a in waiting["agents"] if a["id"] == "cobalt:new1")[
                "pendingRequestIds"
            ][0]
            seen["approve"] = await api.post(
                "/api/agents/cobalt:new1/approve", {"requestId": request_id}
            )
            seen["say"] = await api.post("/api/agents/cobalt:new1/say", {"text": "hi"})

            # A `/clear` on the child gives the parent's task a second session.
            # The first send fails, as with the parent down: the next poll
            # sends it again, and no poll after that does.
            child.claude.rows["new1"]["session"] = after_clear
            seen["cleared"] = await until(
                api,
                "/api/tasks/northwind/NORT-7",
                lambda t: len(t["sessions"]) > 1,
            )
            await asyncio.sleep(0.1)

            # A direct agent on cobalt works on cobalt's own tasks.
            child.claude.next_start_id = "own1"
            async with aiohttp.ClientSession(
                base_url=f"http://127.0.0.1:{port}", headers=HOST_AUTH
            ) as session:
                child_api = Api(session)
                await until(child_api, "/api/tasks", has_task("northwind/NORT-1"))
                await operated(child_api, "/api/tasks/northwind/NORT-1/launch")
                seen["direct"] = await merged(api, "cobalt:own1")

            # The child's operation is merged, so the stop is followed here.
            stopping = await api.post("/api/agents/cobalt:new1/stop")
            seen["stop"] = await ended(api, stopping.body["operationId"])
            # A resume, and a shelve's reopen task, still call the parent.
            seen["kept"] = await parent.auth.read_api_key(
                hash_secret(delegate_key_of(child))
            )
            listed = await api.get_json("/api/operations")
            seen["operations"] = {o["id"]: o for o in listed["operations"]}
            return child

    child = run(scenario())
    op = seen["op"]
    assert (op["state"], op["agentId"]) == ("done", "cobalt:new1")

    # (1) The child's daemon starts the task's session, told of its parent.
    start = next(c for c in child.claude.calls if c["cmd"] == "start")
    assert start["session"] == session_of("NORT-7")
    assert start["env"]["MAEL_TASK_ID"] == "NORT-7"
    assert start["env"]["MAEL_PARENT_URL"].startswith("http://127.0.0.1:")
    assert start["resume"] is True
    assert "parentUrl" not in start
    # The agent's `mael` carries a key of this launch alone, never the host key.
    key = start["env"]["MAEL_PARENT_KEY"]
    assert key.startswith("mael_") and key != HOST_KEY
    assert "parentKey" not in start

    # The key never reaches the world, which the parent and its UI read.
    assert key not in json.dumps(seen["agents"])
    # An agent that stops keeps its key: only its worktree's end revokes it.
    assert seen["kept"] is not None

    # (2) The parent's world holds the agent with its task, on its desk.
    agent = next(a for a in seen["agents"]["agents"] if a["id"] == "cobalt:new1")
    assert (agent["taskId"], agent["host"]) == ("northwind/NORT-7", "cobalt")
    assert "task:northwind/NORT-7" in [e["id"] for e in seen["desk"]["desk"]]
    assert "cobalt:northwind-alpha" in [w["id"] for w in seen["worktrees"]["worktrees"]]

    # (3) A pushed event reaches the parent's stream of the agent.
    assert seen["opening"]["type"] == "transcript.snapshot"
    assert seen["frame"]["event"]["item"]

    # (4) The session after the clear is on the parent's task, once.
    assert [s["id"] for s in seen["cleared"]["sessions"]] == [
        session_of("NORT-7"),
        after_clear,
    ]
    assert len(sends) == 2
    # (5) A remote file is the child's file.
    assert seen["file"].status == 200
    assert seen["file"].body == "Read this.\n"

    # (6) The task set lands on the parent's notebook, not the child's.
    assert seen["approved"].status == 200, seen["approved"].body
    parent_titles = [t.title for t in run(model.list_tasks(store, project=PROJECT))]
    assert "First step" in parent_titles
    child_titles = [
        t.title for t in run(model.list_tasks(child.store, project=PROJECT))
    ]
    assert child_titles == ["Cobalt's own"]

    # (7) The gh-pr link registers on the parent's task.
    assert [pr["number"] for pr in seen["pr"]["prs"]] == [118]

    # (4) Approve, say and stop reach the child's daemon with bare ids.
    assert seen["approve"].status == 200, seen["approve"].body
    assert seen["say"].status == 200, seen["say"].body
    assert (seen["stop"]["id"], seen["stop"]["state"]) == ("cobalt:op3", "done")
    # A merged operation keeps its task only when its agent was delegated here.
    assert seen["stop"]["taskId"] == "northwind/NORT-7"
    direct_launch = seen["operations"]["cobalt:op2"]
    assert (direct_launch["agentId"], direct_launch["taskId"]) == ("cobalt:own1", None)
    sent = [
        c
        for c in child.claude.calls
        if c["cmd"] in ("approve", "stop") or c.get("text") == "hi"
    ]
    assert [(c["cmd"], c["id"]) for c in sent] == [
        ("approve", "new1"),
        ("say", "new1"),
        ("stop", "new1"),
    ]

    # (8) A direct agent uses the child's own tasks; the parent shows it with
    # no task, since its task id names a task in another notebook.
    direct = next(a for a in seen["direct"]["agents"] if a["id"] == "cobalt:own1")
    assert direct["taskId"] == ""
    assert run(model.load(child.store, PROJECT, "NORT-1")).status == "in-progress"


def test_a_delegated_codex_launch_stores_its_thread_and_a_relaunch_resumes_it(
    store, tmp_path
):
    """The parent stores the thread id the remote host's router resumes."""

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            await parent.add_task_async("NORT-7", model="codex:sol")
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            path = "/api/tasks/northwind/NORT-7/launch"
            first = await operated(api, path, {"host": "cobalt"})
            stored = await model.load(store, PROJECT, "NORT-7")
            child.codex.rows["thread-1"]["state"] = "exited(0)"
            await child.harness.orch.refresh_agents()
            await parent.orch.refresh_agents()
            await model.move(store, PROJECT, "NORT-7", "todo")
            second = await operated(api, path, {"host": "cobalt"})
            return first, second, stored, child

    first, second, stored, child = run(scenario())
    assert (first["state"], second["state"]) == ("done", "done"), second["words"]
    assert [(s.id, s.harness) for s in stored.sessions] == [("thread-1", "codex")]
    sent = [c for c in child.codex.calls if c["cmd"] in ("start", "resume")]
    assert [c["cmd"] for c in sent] == ["start", "resume"]
    assert "session" not in sent[0]
    assert sent[1]["id"] == "thread-1"


@pytest.mark.parametrize(
    ("path", "body", "steps"),
    [
        (
            "/api/tasks",
            {"title": "Export the orders", "branch": "feat/order-export"},
            ["start_on_host"],
        ),
        (
            "/api/linear/tasks",
            {"issueId": "ME-1"},
            ["read_issue", "name_task", "write_task", "start_on_host"],
        ),
    ],
)
def test_a_create_or_plan_that_launches_on_a_remote_host_starts_the_agent_there(
    store, tmp_path, linear, path, body, steps
):
    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            reply = await api.post(
                path, {"project": PROJECT, **body, "launch": True, "host": "cobalt"}
            )
            assert reply.status == 202, reply.body
            op = await ended(api, reply.body["operationId"])
            seen = await merged(api, "cobalt:new1", lambda a: a["taskId"])
            return op, seen

    op, seen = run(scenario())
    assert op["state"] == "done", op["words"]
    assert [s["name"] for s in op["steps"]] == steps
    agent = next(a for a in seen["agents"] if a["id"] == "cobalt:new1")
    assert (agent["taskId"], agent["host"]) == (op["taskId"], "cobalt")


def test_a_delegated_launch_the_host_refuses_rolls_the_task_back(store, tmp_path):
    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            child.claude.replies["start"] = [{"error": "could not start claude"}]
            await parent.add_task_async("NORT-7")
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            op = await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"}
            )
            key = delegate_key_of(child)
            return op, await parent.auth.read_api_key(hash_secret(key))

    op, kept = run(scenario())
    assert op["state"] == "refused"
    assert "could not start claude" in op["words"]
    assert run(model.load(store, PROJECT, "NORT-7")).status == "todo"
    # No agent runs, so the key it was minted for is revoked.
    assert kept is None


def test_a_delegated_launch_whose_wait_is_lost_keeps_the_claim(store, tmp_path):
    """The host took the start, so it may still run the agent: the task stays."""

    async def lost(operation_id: str):
        raise HostUnreachable("cobalt is offline")

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            parent.orch.remote_hosts["cobalt"].await_operation = lost
            await parent.add_task_async("NORT-7")
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            return await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"}
            )

    op = run(scenario())
    assert op["state"] == "refused"
    assert op["words"].endswith("The task stays in progress.")
    assert run(model.load(store, PROJECT, "NORT-7")).status == "in-progress"


def test_a_delegated_launch_needs_the_parents_own_url(store, tmp_path):
    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            parent.orch.own_url = ""
            await parent.add_task_async("NORT-7")
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            op = await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"}
            )
            return op, child

    op, child = run(scenario())
    assert op["state"] == "refused"
    assert "orchestrator_url" in op["words"]
    assert run(model.load(store, PROJECT, "NORT-7")).status == "todo"
    assert not [c for c in child.claude.calls if c["cmd"] == "start"]


def test_a_remote_host_that_goes_away_is_offline_and_comes_back(store, tmp_path):
    """(9) The agent stays while its host is away, and the slice comes back."""

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            await parent.add_task_async("NORT-7")
            await until(api, "/api/tasks", has_task("northwind/NORT-7"))
            await operated(
                api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"}
            )
            await merged(api, "cobalt:new1")
            # Stop the child, as a host that goes to sleep.
            await child.served.aclose()
            away = await until(api, "/api/host", lambda b: not online(b))
            kept = await api.get_json("/api/agents")
            forwarded = await api.get("/api/agents/cobalt:new1")
            child.harness = child.build()
            async with child.serve(port):
                back = await until(api, "/api/host", online)
                again = await merged(api, "cobalt:new1")
            return away, kept, forwarded, back, again

    away, kept, forwarded, back, again = run(scenario())
    assert away["host"]["remoteHosts"][0]["online"] is False
    assert "cobalt:new1" in [a["id"] for a in kept["agents"]]
    # An offline host answers at once.
    assert forwarded.status == 502
    assert forwarded.body["error"]["code"] == "unreachable"
    assert online(back)
    assert "cobalt:new1" in [a["id"] for a in again["agents"]]


async def launched_on_cobalt(child, parent, api) -> dict:
    """Launch NORT-7 on cobalt's alpha from the parent, and return the merged agent."""
    row = child.harness.worktrees.worktrees[0]
    child.harness.worktrees.worktrees[0] = {**row, "path": str(child.path)}
    await child.harness.orch.refresh_worktrees(force=True)
    await parent.add_task_async("NORT-7")
    await until(api, "/api/tasks", has_task("northwind/NORT-7"))
    await operated(api, "/api/tasks/northwind/NORT-7/launch", {"host": "cobalt"})
    body = await merged(api, "cobalt:new1", lambda a: a["worktreeId"])
    return next(a for a in body["agents"] if a["id"] == "cobalt:new1")


def refuse_here(ran: list[str]):
    """A worktree port of the parent that must not run for a remote row."""

    async def port(*args, **_):
        ran.append("parent")
        raise CloseBlocked("ran on the parent")

    return port


def test_a_forwarded_close_shows_the_hosts_operation_in_the_parents_world(
    store, tmp_path
):
    ran: list[str] = []
    audit = tmp_path / "parent-audit.jsonl"

    async def scenario():
        async with cobalt_and_parent(store, tmp_path, audit=AuditLog(audit)) as (
            child,
            parent,
            api,
            port,
        ):
            child.harness.worktrees.close = two_step_close(ran)
            parent.worktrees.close = refuse_here(ran)
            await until(
                api,
                "/api/worktrees",
                lambda b: "cobalt:northwind-alpha" in [w["id"] for w in b["worktrees"]],
            )
            op = await operated(api, "/api/worktrees/cobalt:northwind-alpha/close")
            log = await api.get_json(f"/api/operations/{op['id']}/log")
            listed = await api.get_json("/api/operations")
            return op, log, listed

    op, log, listed = run(scenario())
    assert (op["id"], op["kind"], op["state"]) == ("cobalt:op1", "close", "done")
    assert op["worktreeId"] == "cobalt:northwind-alpha"
    assert ran == ["stop_agents", "git_close"]
    assert [s["name"] for s in log["steps"]] == ["stop_agents", "git_close"]
    assert "cobalt:op1" in [o["id"] for o in listed["operations"]]
    # The parent records the forward, and the status the host answered.
    (record,) = _audit_records(audit)
    assert (record["route"], record["forwardedTo"], record["status"]) == (
        "/api/worktrees/{id}/close",
        "cobalt",
        202,
    )


@pytest.mark.parametrize(
    ("chain", "attr", "kind"),
    [("close", "close", "close"), ("delete", "remove", "delete")],
)
def test_a_desk_dismiss_of_a_remote_worktree_ends_it_on_its_host(
    store, tmp_path, chain, attr, kind
):
    ran: list[str] = []

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            setattr(child.harness.worktrees, attr, two_step_close(ran))
            setattr(parent.worktrees, attr, refuse_here(ran))
            agent = await launched_on_cobalt(child, parent, api)
            key_hash = hash_secret(delegate_key_of(child))
            bound = await parent.auth.read_api_key(key_hash)
            op = await operated(
                api,
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": chain, "worktreeId": agent["worktreeId"]},
            )
            host_op = await ended(api, "cobalt:op2")
            kept = await parent.auth.read_api_key(key_hash)
            return op, host_op, await api.get_json("/api/desk"), bound, kept

    op, host_op, desk, bound, kept = run(scenario())
    # The key names the agent its launch started, and ending its worktree revokes it.
    assert bound is not None and (bound.host, bound.task, bound.agent) == (
        "cobalt",
        "northwind/NORT-7",
        "cobalt:new1",
    )
    assert kept is None
    assert op["state"] == "done", op
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("end_on_host", "done"),
        ("off_desk", "done"),
    ]
    assert ran == ["stop_agents", "git_close"]
    assert (host_op["kind"], host_op["state"]) == (kind, "done")
    assert desk == {"desk": []}


def test_a_dismiss_of_a_worktree_of_an_unknown_host_is_refused(harness):
    ran: list[str] = []
    harness.worktrees.close = refuse_here(ran)
    put_on_desk(harness)
    foreign = {**harness.worktrees.worktrees[0], "id": "zinc:northwind-alpha"}

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/worktrees", lambda b: b["worktrees"])
            harness.orch._apply(
                [{"type": "upsert", "kind": "worktree", "entity": foreign}]
            )
            return await api.post(
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": "close", "worktreeId": "zinc:northwind-alpha"},
            )

    reply = run(scenario())
    assert reply.body["error"] == {
        "code": "unknown_id",
        "message": "zinc:northwind-alpha is a worktree of zinc, not of this server",
    }
    assert ran == []


def test_a_terminate_of_a_remote_agent_ends_when_the_hosts_stop_ends(store, tmp_path):
    gate = asyncio.Event()

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            await launched_on_cobalt(child, parent, api)
            answer = child.claude.request

            async def held(payload):
                if payload.get("cmd") == "stop":
                    await gate.wait()
                return await answer(payload)

            child.claude.request = held
            reply = await api.post(
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss", {"chain": "terminate"}
            )
            op_id = reply.body["operationId"]
            # The host's stop runs, and the parent's step waits for it.
            await until(
                api,
                "/api/operations",
                lambda b: any(
                    o["kind"] == "terminate" and o["id"].startswith("cobalt:")
                    for o in b["operations"]
                ),
            )
            # Time enough for a step that did not wait to end.
            await asyncio.sleep(0.1)
            waiting = next(
                o
                for o in (await api.get_json("/api/operations"))["operations"]
                if o["id"] == op_id
            )
            gate.set()
            return waiting, await ended(api, op_id)

    waiting, op = run(scenario())
    assert (waiting["state"], waiting["steps"][0]["state"]) == ("running", "running")
    assert op["state"] == "done", op


@pytest.mark.parametrize("cause", ["refused", "lost"])
def test_a_remote_stop_that_does_not_end_done_refuses_the_parents_step(
    store, tmp_path, cause
):
    async def lost(operation_id: str):
        raise HostUnreachable("cobalt is offline")

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            await launched_on_cobalt(child, parent, api)
            if cause == "refused":
                child.claude.replies["stop"] = [{"error": "could not signal new1"}]
            else:
                parent.orch.remote_hosts["cobalt"].await_operation = lost
            return await operated(
                api,
                "/api/desk/task%3Anorthwind%2FNORT-7/dismiss",
                {"chain": "terminate"},
            )

    op = run(scenario())
    assert op["state"] == "refused", op
    assert [(s["name"], s["state"]) for s in op["steps"]] == [
        ("stop_agent", "refused"),
        ("off_desk", "pending"),
    ]
    said = "could not signal new1" if cause == "refused" else "cobalt is offline"
    assert said in op["words"]


def test_a_shelve_of_a_delegated_worktree_writes_its_reopen_task_on_the_parent(
    store, tmp_path
):
    async def force_close(project: str, nato: str, path: str, *, home, **_) -> None:
        closed = CloseResult(
            success=True, message="", branch="feat/x", had_unmerged_work=True
        )
        fields = reopen_task_fields(closed)
        assert fields is not None
        await home.create(project, fields)

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            child.harness.worktrees.force_close = force_close
            agent = await launched_on_cobalt(child, parent, api)
            op = await operated(
                api, f"/api/worktrees/{agent['worktreeId']}/force-close"
            )
            return op, child

    op, child = run(scenario())
    assert op["state"] == "done", op
    on_parent = run(model.list_tasks(store, project=PROJECT))
    assert ("Reopen feat/x", "reopen-branch", "feat/x") in [
        (t.title, t.command, t.branch) for t in on_parent
    ]
    assert run(model.list_tasks(child.store, project=PROJECT)) == []


def test_the_merge_takes_only_the_hosts_own_rows_for_projects_here(store):
    """A host serves what it holds: some rows are not its own work, or not ours."""
    row = Harness(store).worktrees.worktrees[0]
    worktrees = [
        {**row, "id": "cobalt:northwind-bravo"},
        # Another project: this server has no such project to show it under.
        {**row, "id": "cobalt:acme-alpha", "project": "acme"},
        # A third host's row, merged on cobalt: not cobalt's own work.
        {**row, "id": "zinc:northwind-charlie"},
        # A bare id: not made under the host's prefix.
        {**row, "id": "northwind-delta"},
        {k: v for k, v in row.items() if k != "id"},
    ]
    # doc1's agent is cobalt's own, and has exited. Only a delegated agent's
    # document leaves the merge when its agent exits.
    agents = [
        agent_entity(
            agent_row("cobalt:a1", state="exited(0)"),
            task_id="",
            project="",
            worktree_id="",
        )
    ]
    documents = [
        {"id": "doc1", "agentId": "cobalt:a1"},
        # Attached to a task, with no agent: the host's own world, not its work.
        {"id": "doc2", "agentId": ""},
    ]

    async def events(request: web.Request) -> web.StreamResponse:
        response = web.StreamResponse()
        await response.prepare(request)
        data = '{"epoch": "e1", "idPrefix": "cobalt"}'
        await response.write(f"event: reset\ndata: {data}\n\n".encode())
        await asyncio.Event().wait()
        return response

    def listing(key: str, rows: list):
        async def handler(request: web.Request) -> web.Response:
            return web.json_response({key: rows})

        return handler

    app = web.Application()
    app.router.add_get("/api/events", events)
    for kind, (path, key) in MERGED_KINDS.items():
        rows = {"worktree": worktrees, "document": documents, "agent": agents}.get(
            kind, []
        )
        app.router.add_get(path.partition("?")[0], listing(key, rows))

    async def scenario():
        async with serving(app, [("127.0.0.1", None)], 0) as port:
            link = RemoteHost("cobalt", f"http://127.0.0.1:{port}", backoff=0.02)
            parent = Harness(store, remote_hosts={"cobalt": link})
            async with parent.client() as api:
                body = await until(
                    api,
                    "/api/worktrees",
                    lambda b: (
                        "cobalt:northwind-bravo" in [w["id"] for w in b["worktrees"]]
                    ),
                )
                return body, dict(parent.orch.world["documents"])

    body, merged_documents = run(scenario())
    assert {w["id"] for w in body["worktrees"]} == {
        "northwind-alpha",
        "cobalt:northwind-bravo",
    }
    assert list(merged_documents) == ["doc1"]


def test_a_local_refresh_leaves_a_merged_row_alone(harness):
    """A reading of this server's own worktrees removes only its own."""
    merged_row = {**harness.worktrees.worktrees[0], "id": "cobalt:northwind-alpha"}

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/worktrees", lambda b: b["worktrees"])
            harness.orch._apply(
                [{"type": "upsert", "kind": "worktree", "entity": merged_row}]
            )
            await harness.orch.refresh_worktrees(force=True)
            return await api.get_json("/api/worktrees")

    body = run(scenario())
    assert {w["id"] for w in body["worktrees"]} == {
        "northwind-alpha",
        "cobalt:northwind-alpha",
    }


def test_a_host_scoped_route_answers_as_the_named_hosts_own_route(store, tmp_path):
    """System, update and metrics reach ``cobalt`` through ``/api/hosts/cobalt``."""
    start = FakeUpdateStart()

    async def scenario():
        async with cobalt_and_parent(store, tmp_path) as (child, parent, api, port):
            child.harness.orch.system = _installed_system(tmp_path, production=True)
            child.harness.orch.start_update = start
            child.harness.orch.metrics.add(SAMPLE)
            system = await api.get("/api/hosts/cobalt/system")
            update = await api.post("/api/hosts/cobalt/self/update")
            async with api.session.ws_connect(
                "/api/hosts/cobalt/machine/metrics/stream"
            ) as ws:
                opening = await ws_next(ws)
            return system, update, opening

    system, update, opening = run(scenario())
    assert {
        "system": (
            system.status,
            system.body["version"]["tag"],
            system.body["canUpdate"],
        ),
        "update": (update.status, start.calls),
        "metrics": opening,
    } == {
        "system": (200, "v1", True),
        "update": (202, 1),
        "metrics": {"type": "metrics.snapshot", "samples": [SAMPLE]},
    }


@pytest.mark.parametrize(
    ("method", "path", "status", "code"),
    [
        ("GET", "/api/hosts/nowhere/system", 404, "unknown_id"),
        ("GET", "/api/hosts/cobalt/tasks", 404, "unknown_id"),
        ("POST", "/api/hosts/cobalt/system", 404, "unknown_id"),
        ("GET", "/api/hosts/cobalt/system", 502, "unreachable"),
    ],
)
def test_a_host_scoped_route_refuses_what_it_cannot_send(
    harness_factory, method, path, status, code
):
    """An unknown host or a route not in the table; an offline host."""
    # Nothing listens on port 9, so the link never comes up.
    cobalt = RemoteHost("cobalt", "http://127.0.0.1:9", backoff=10.0)
    harness = harness_factory(remote_hosts={"cobalt": cobalt})

    async def scenario():
        async with harness.client() as api:
            if method == "GET":
                return await api.get(path)
            return await api.post(path)

    reply = run(scenario())
    assert (reply.status, reply.body["error"]["code"]) == (status, code)


def test_a_bare_worktree_id_resolves_to_the_servers_own_prefix(store):
    harness = Harness(store, ids=IdSpace("cobalt"))

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/worktrees", lambda b: b["worktrees"])
            return (
                await api.get("/api/worktrees/northwind-alpha/changes"),
                await api.get("/api/worktrees/zinc:northwind-alpha/changes"),
            )

    bare, other = run(scenario())
    # The handler found the worktree, and only git failed on its fake path.
    assert bare.status == 400, bare.body
    assert "git could not read the worktree" in bare.body["error"]["message"]
    # An owner this server has no link to names no worktree here.
    assert other.status == 404


def test_a_state_change_from_another_origin_is_refused(harness):
    async def scenario():
        async with harness.client() as api:
            own = str(api.session._base_url).rstrip("/")
            replies = {}
            for name, headers in (
                ("other", {"Origin": "https://example.com"}),
                ("same", {"Origin": own}),
                ("none", {}),
            ):
                async with api.session.post(
                    "/api/desk", json={"id": "task:northwind/x"}, headers=headers
                ) as response:
                    replies[name] = response.status
            return replies

    replies = run(scenario())
    assert replies["other"] == 403
    # Past the check, the desk route answers: it has no such task.
    assert replies["same"] == 404
    assert replies["none"] == 404


# --- the audit log -----------------------------------------------------------


def _audit_records(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines()]


def test_each_state_changing_request_writes_one_audit_record(store, tmp_path):
    audit = tmp_path / "audit.jsonl"
    harness = Harness(store, audit=AuditLog(audit))

    async def scenario():
        async with harness.client() as api:
            await api.get_json("/api/desk")
            refused = await api.session.post(
                "/api/desk",
                json={"id": "task:northwind/x"},
                headers={"Origin": "https://example.com", "User-Agent": "probe/1"},
            )
            refused.release()
            async with api.session.post(
                "/api/agents",
                json={"project": PROJECT, "branch": "feat/orders", "prompt": "Look."},
                headers={"User-Agent": "mael/1", "X-Forwarded-For": "10.0.0.9"},
            ) as response:
                assert response.status == 202
                operation_id = (await response.json())["operationId"]
            await ended(api, operation_id)
            return operation_id

    operation_id = run(scenario())
    records = _audit_records(audit)
    assert all(r.pop("ts") for r in records)
    # The GET writes none. The refusal is recorded, then the start, then the
    # agent the operation started.
    assert records == [
        {
            "source": "http",
            "method": "POST",
            "path": "/api/desk",
            "route": "/api/desk",
            "params": {},
            "peer": "127.0.0.1",
            "forwardedFor": None,
            "userAgent": "probe/1",
            "origin": "https://example.com",
            "status": 403,
        },
        {
            "source": "http",
            "method": "POST",
            "path": "/api/agents",
            "route": "/api/agents",
            "params": {},
            "peer": "127.0.0.1",
            "forwardedFor": "10.0.0.9",
            "userAgent": "mael/1",
            "origin": None,
            "status": 202,
            "operationId": operation_id,
        },
        {
            "source": "operation",
            "operationId": operation_id,
            "kind": "start",
            "agentId": "new1",
        },
    ]


def test_the_pr_routes_register_and_withdraw_a_tasks_prs(harness):
    harness.add_task("NORT-7")
    other = "https://github.com/o/r/pull/120"
    path = "/api/tasks/northwind/NORT-7/pr"

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/tasks", lambda b: b["tasks"])
            for number, url in ((118, PR_URL), (120, other)):
                async with api.session.put(
                    path, json={"number": number, "url": url}
                ) as response:
                    registered = (response.status, await response.json())
            named = await api.delete(path, {"number": 118})
            newest = await api.delete(path)
            return registered, named, newest

    (status, task), named, newest = run(scenario())
    assert status == 200, task
    assert task["prs"] == [
        {"number": 118, "url": PR_URL},
        {"number": 120, "url": other},
    ]
    assert named.status == 200, named.body
    assert named.body["prs"] == [{"number": 120, "url": other}]
    assert newest.body["prs"] == []


# --- machine metrics ---------------------------------------------------------


READING = MachineReading(
    cpu_percent=34.5,
    cpu_count=8,
    memory_used_bytes=12_000_000_000,
    memory_total_bytes=32_000_000_000,
    cpu_temperature_c=61.0,
)


class ScriptedMachine:
    """Stands in for ``read_machine``: each call takes the next result, then repeats the last.

    An exception in the list is raised by its call.
    """

    def __init__(self, *results: MachineReading | Exception) -> None:
        self.results = list(results)
        self.calls = 0

    def __call__(self) -> MachineReading:
        result = self.results[min(self.calls, len(self.results) - 1)]
        self.calls += 1
        if isinstance(result, Exception):
            raise result
        return result


#: The sample ``READING`` gives with no gate job running.
SAMPLE = {
    "at": NOW,
    "cpuPercent": 34.5,
    "cpuCount": 8,
    "memoryUsedBytes": 12_000_000_000,
    "memoryTotalBytes": 32_000_000_000,
    "cpuTemperatureC": 61.0,
    "gates": [],
}


def history_of(harness) -> list:
    with harness.orch.metrics.subscribe() as (samples, _):
        return samples


def test_a_sample_holds_the_machine_and_each_running_gate_job_with_a_usage(store):
    watch = ScriptedGateWatch()
    harness = Harness(
        store,
        gate_watch=watch,
        gate_backoff=0.01,
        read_machine=ScriptedMachine(READING),
        metrics_period=0.02,
    )
    watch.lines.put_nowait(
        gate_status(
            gate_job(898, "running", WORKTREE_PATH),
            gate_job(899, "queued", "/elsewhere/repo-bravo", queue_position=1),
            gate_job(900, "running", "/elsewhere/repo-charlie", usage=None),
        )
    )

    async def scenario():
        async with harness.client():
            await wait_until(lambda: len(harness.orch.world["gateJobs"]) == 3)
            await wait_until(lambda: any(s["gates"] for s in history_of(harness)))
            return [s for s in history_of(harness) if s["gates"]][-1]

    # The queued job uses nothing yet, and job 900 has no sample yet.
    assert run(scenario()) == {
        **SAMPLE,
        "gates": [
            {
                "jobId": "898",
                "worktree": "northwind-alpha",
                "path": WORKTREE_PATH,
                "usage": {"cpuPercent": 94.4, "rssBytes": 112197632, "processes": 3},
            }
        ],
    }


def test_a_failed_machine_read_does_not_stop_the_sampler(harness_factory):
    harness = harness_factory(
        read_machine=ScriptedMachine(OSError("no /proc"), READING),
        metrics_period=0.02,
    )

    async def scenario():
        async with harness.client():
            await wait_until(lambda: len(history_of(harness)) >= 1)
            return history_of(harness)[0]

    assert run(scenario()) == SAMPLE


def test_the_metrics_socket_opens_with_the_history_then_sends_each_new_sample(
    harness_factory,
):
    harness = harness_factory(
        read_machine=ScriptedMachine(READING), metrics_period=0.05
    )

    async def scenario():
        async with harness.client() as api:
            await wait_until(lambda: len(history_of(harness)) >= 1)
            async with api.session.ws_connect("/api/machine/metrics/stream") as ws:
                opening = await ws_next(ws)
                live = await ws_next(ws)
            return opening, live

    opening, live = run(scenario())
    assert opening["type"] == "metrics.snapshot"
    assert opening["samples"] and all(s == SAMPLE for s in opening["samples"])
    assert live == {"type": "metrics.sample", "sample": SAMPLE}


def test_a_metrics_socket_that_falls_behind_is_closed_lagging(harness_factory):
    harness = harness_factory(metrics_queue_limit=2)

    async def scenario():
        async with harness.client() as api:
            async with api.session.ws_connect("/api/machine/metrics/stream") as ws:
                await ws_next(ws)
                # Four samples land before the socket can take one.
                for n in range(4):
                    harness.orch.metrics.add({**SAMPLE, "at": str(n)})
                while (await asyncio.wait_for(ws.receive(), 2.0)).type != (
                    aiohttp.WSMsgType.CLOSE
                ):
                    pass
                close_code = ws.close_code
            async with api.session.ws_connect("/api/machine/metrics/stream") as again:
                reopened = await ws_next(again)
            return close_code, reopened

    close_code, reopened = run(scenario())
    assert close_code == 4409
    assert [s["at"] for s in reopened["samples"]] == ["0", "1", "2", "3"]


# --- the Build queue ---------------------------------------------------------


class StaleBuildHost:
    """A Build host whose ``origin/main`` has moved, so no Build runs a gate."""

    def __init__(self, merge: str = "local") -> None:
        self.merge = merge

    def config(self, project: str) -> MaelstromConfig:
        return MaelstromConfig(merge=self.merge)  # type: ignore[arg-type]

    def origin_main(self, project: str) -> str:
        return "e" * 40

    def slot_path(self, project: str, slot: str) -> Path:
        return Path("/projects") / project / slot


MR_BODY = {"branch": "feat/orders", "sha": "a" * 40, "base": "c" * 40}
MR_PATH = f"/api/tasks/{PROJECT}/NORT-7/merge-request"


async def put_json(api: Api, path: str, body: dict) -> Reply:
    async with api.session.put(path, json=body) as response:
        return await _reply(response)


def test_a_submit_tells_the_live_agent_on_the_task_and_shows_on_the_node(
    harness_factory,
):
    harness = harness_factory(build_host=StaleBuildHost())
    an_agent_on_a_task(harness)

    async def scenario():
        async with harness.client() as api:
            await wait_until(lambda: "ag1" in harness.orch.world["agents"])
            put = await put_json(api, MR_PATH, MR_BODY)
            await wait_until(
                lambda: events_said(harness) == ["build.queued", "build.rebase"]
            )
            await wait_until(
                lambda: (
                    harness.orch.world["worktrees"]["northwind-alpha"]["mergeRequest"]
                    is not None
                    and harness.orch.world["worktrees"]["northwind-alpha"][
                        "mergeRequest"
                    ]["status"]
                    == "stale"
                )
            )
            return put, await api.get_json(MR_PATH)

    put, read = run(scenario())
    assert put.status == 200, put.body
    assert (put.body["id"], put.body["task"]) == ("mr1", f"{PROJECT}/NORT-7")
    assert (read["status"], [b["state"] for b in read["builds"]]) == (
        "stale",
        ["stale"],
    )
    node = harness.orch.world["worktrees"]["northwind-alpha"]["mergeRequest"]
    assert node == {
        "id": "mr1",
        "task": f"{PROJECT}/NORT-7",
        "status": "stale",
        "sha": "a" * 40,
        "description": "",
        "detail": "main moved since the submit, so no gate ran",
        "gate": None,
    }


def test_a_submit_with_no_live_agent_resumes_the_tasks_last_agent(harness_factory):
    harness = harness_factory(build_host=StaleBuildHost())
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    harness.daemon.rows["ag1"] = agent_row(
        session=session_of("NORT-7"), state="exited(0)"
    )

    async def scenario():
        async with harness.client() as api:
            await wait_until(
                lambda: harness.orch.world["agents"].get("ag1", {}).get("taskId")
            )
            await put_json(api, MR_PATH, MR_BODY)
            await wait_until(
                lambda: any(c["cmd"] == "resume" for c in harness.daemon.calls)
            )

    run(scenario())
    resume = next(c for c in harness.daemon.calls if c["cmd"] == "resume")
    event = parse_external_event(resume["text"])
    assert event is not None
    assert (event.source, event.type) == ("build", "build.queued")


def test_a_submit_in_a_github_project_is_refused(harness_factory):
    harness = harness_factory(build_host=StaleBuildHost(merge="github"))
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return await put_json(api, MR_PATH, MR_BODY)

    reply = run(scenario())
    assert reply.status == 400
    assert "merge: local" in reply.body["error"]["message"]


def test_withdraw_with_no_open_request_is_refused(harness):
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return await api.delete(MR_PATH)

    reply = run(scenario())
    assert reply.status == 400
    assert "no open Merge request" in reply.body["error"]["message"]


class PassingBuildHost(StaleBuildHost):
    """A Build host whose ``origin/main`` is the submitted base."""

    def origin_main(self, project: str) -> str:
        return MR_BODY["base"]

    def checkout(self, project: str, slot: str, sha: str) -> Path:
        return self.slot_path(project, slot)

    def install(self, project: str, path: Path) -> None:
        pass


def test_a_gate_watch_job_end_ends_the_running_queue_build(store):
    watch = ScriptedGateWatch()
    started = (Path(__file__).parent / "fixtures" / "gate-run-started.txt").read_text()

    async def tangier(cmd):
        return 3, started

    harness = Harness(
        store,
        gate_watch=watch,
        gate_backoff=0.01,
        build_host=PassingBuildHost(),
        build_run=tangier,
    )
    harness.add_task("NORT-7")
    watch.lines.put_nowait(gate_status())

    async def scenario():
        async with harness.client() as api:
            await put_json(api, MR_PATH, MR_BODY)

            async def job_seen():
                read = await api.get_json(MR_PATH)
                return read["builds"][0]["job"] == 212

            async with asyncio.timeout(2):
                while not await job_seen():
                    await asyncio.sleep(0.01)
            watch.lines.put_nowait(job_line(gate_job(212, "passed", "/x")))
            async with asyncio.timeout(2):
                while (await api.get_json(MR_PATH))["status"] != "passed":
                    await asyncio.sleep(0.01)
            return await api.get_json(MR_PATH)

    read = run(scenario())
    assert [(b["state"], b["job"]) for b in read["builds"]] == [("passed", 212)]


@pytest.mark.parametrize(
    ("action", "body"),
    [("merge", {"sha": "a" * 40}), ("rebase", {}), ("retry", {})],
)
def test_a_merge_request_action_in_a_github_project_is_refused(
    harness_factory, action, body
):
    harness = harness_factory(build_host=StaleBuildHost(merge="github"))
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            return await api.post(f"{MR_PATH}/{action}", body)

    reply = run(scenario())
    assert reply.status == 400
    assert "merge: local" in reply.body["error"]["message"]


def test_a_submit_keeps_its_description_and_a_merge_maps_the_sha(harness_factory):
    harness = harness_factory(build_host=StaleBuildHost())
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            put = await put_json(api, MR_PATH, {**MR_BODY, "description": "## Why"})
            again = await put_json(api, MR_PATH, MR_BODY)
            merge = await api.post(f"{MR_PATH}/merge", {"sha": "b" * 40})
            return put, again, merge

    put, again, merge = run(scenario())
    assert (put.body["description"], again.body["description"]) == ("## Why", "## Why")
    assert merge.status == 400
    assert merge.body["error"]["message"] == (
        "Merge request mr1 is now at aaaaaaa, not bbbbbbb"
    )


class FailingBuildHost(PassingBuildHost):
    """A Build host whose checkout fails, so each Build fails at its checkout."""

    def checkout(self, project: str, slot: str, sha: str) -> Path:
        raise RuntimeError("unknown sha")


def test_the_retry_of_a_failed_build_operation_rebuilds_while_it_is_linked(
    harness_factory,
):
    harness = harness_factory(build_host=FailingBuildHost())
    harness.add_task("NORT-7")

    def build_ops() -> list[dict]:
        ops = harness.orch.world["operations"].values()
        return sorted(
            (o for o in ops if o["kind"] == "build" and o["state"] != "running"),
            key=lambda o: o["id"],
        )

    async def scenario():
        async with harness.client() as api:
            await put_json(api, MR_PATH, MR_BODY)
            await wait_until(lambda: len(build_ops()) == 1)
            first = build_ops()[0]
            retried = await api.post(f"/api/operations/{first['id']}/retry")
            await wait_until(lambda: len(build_ops()) == 2)
            linked = await api.get_json(MR_PATH)
            await put_json(api, MR_PATH, {**MR_BODY, "sha": "b" * 40})
            await wait_until(lambda: len(build_ops()) == 3)
            replaced = await api.post(f"/api/operations/{first['id']}/retry")
            return first, retried, linked, replaced

    first, retried, linked, replaced = run(scenario())
    assert first["state"] == "failed"
    assert retried.status == 202, retried.body
    assert [(b["id"], b["sha"]) for b in linked["builds"]] == [
        ("b2", "a" * 40),
        ("b1", "a" * 40),
    ]
    assert linked["build"] == "b2"
    assert replaced.status == 400
    assert replaced.body["error"]["message"] == "A newer Queue build replaced this one."


def test_rebase_tells_the_chaperone_of_a_stale_request(harness_factory):
    harness = harness_factory(build_host=StaleBuildHost())
    an_agent_on_a_task(harness)

    async def scenario():
        async with harness.client() as api:
            await wait_until(lambda: "ag1" in harness.orch.world["agents"])
            await put_json(api, MR_PATH, MR_BODY)
            await wait_until(
                lambda: events_said(harness) == ["build.queued", "build.rebase"]
            )
            reply = await api.post(f"{MR_PATH}/rebase")
            await wait_until(lambda: len(events_said(harness)) == 3)
            return reply

    reply = run(scenario())
    assert (reply.status, reply.body["status"]) == (200, "stale")
    assert events_said(harness)[-1] == "build.rebase"


def test_retry_queues_a_new_build_of_a_failed_request(harness_factory):
    harness = harness_factory(build_host=FailingBuildHost())
    harness.add_task("NORT-7")

    async def scenario():
        async with harness.client() as api:
            await put_json(api, MR_PATH, MR_BODY)

            async def failed():
                return (await api.get_json(MR_PATH))["status"] == "failed"

            async with asyncio.timeout(2):
                while not await failed():
                    await asyncio.sleep(0.01)
            return await api.post(f"{MR_PATH}/retry")

    reply = run(scenario())
    assert reply.status == 200, reply.body
    assert (reply.body["build"], reply.body["builds"][0]["sha"]) == ("b2", "a" * 40)


# --- task edits ---------------------------------------------------------------
#
# An edit of a task's watched fields tells its live agent. See "Task edits" in
# docs/dev/orchestrator-server.md. Which edit is which event is
# `task_edit_event`'s, in lib/domain/tests/test_external_event.py.

AGENT_SESSION = "4f1c2a3b-5d6e-4f70-8192-a3b4c5d6e7f8"
OTHER_SESSION = "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a"


def an_agent_on_an_edited_task(harness) -> None:
    harness.add_task("NORT-2")
    harness.add_task("NORT-7", session=AGENT_SESSION, status="in-progress")
    harness.daemon.rows["ag1"] = agent_row(session=AGENT_SESSION)


async def edit_task(harness, edit) -> list:
    """Run ``edit`` against the API once ag1 is on NORT-7; the events told."""
    async with harness.client() as api:
        await wait_until(
            lambda: (
                harness.orch.world["agents"].get("ag1", {}).get("taskId")
                == "northwind/NORT-7"
            )
        )
        reply = await edit(api)
        assert reply.status == 200, reply.body
        await asyncio.gather(*harness.orch._task_tells)
    return said_texts(harness)


def patch_task(fields: dict):
    return lambda api: api.patch("/api/tasks/northwind/NORT-7", fields)


def post_status(body: dict):
    return lambda api: api.post("/api/tasks/northwind/NORT-7/status", body)


@pytest.mark.parametrize("session", [None, OTHER_SESSION], ids=["none", "other"])
def test_a_content_edit_tells_the_tasks_live_agent(harness, session):
    an_agent_on_an_edited_task(harness)
    edit = patch_task({"content": "Export as CSV.", "session": session})
    [told] = run(edit_task(harness, edit))
    assert (told.source, told.type) == ("orchestrator", "task.updated")
    assert told.attrs == {"task": "northwind/NORT-7", "fields": "content"}


@pytest.mark.parametrize(
    "edit",
    [
        patch_task({"content": "Mine.", "session": AGENT_SESSION}),
        post_status({"status": "todo", "session": AGENT_SESSION}),
    ],
    ids=["update", "setStatus"],
)
def test_the_agent_that_made_the_edit_is_not_told(harness, edit):
    an_agent_on_an_edited_task(harness)
    assert run(edit_task(harness, edit)) == []


def test_a_follow_on_unfinished_work_queues_the_task_even_for_its_sender(harness):
    an_agent_on_an_edited_task(harness)
    edit = patch_task({"follows": ["northwind/NORT-2"], "session": AGENT_SESSION})
    [told] = run(edit_task(harness, edit))
    assert told.type == "task.queued"
    assert told.attrs == {"task": "northwind/NORT-7", "follows": "NORT-2"}


def test_a_follow_on_a_built_task_does_not_queue_the_task(harness):
    """The server reads each followed task's Status from the world."""
    harness.add_task("NORT-3", status="built")
    an_agent_on_an_edited_task(harness)
    edit = patch_task({"follows": ["northwind/NORT-3"]})
    [told] = run(edit_task(harness, edit))
    assert told.type == "task.updated"


def test_a_notebook_write_the_poll_publishes_tells_once(harness):
    """``mael task update`` writes the notebook; the poll sees the edit."""
    an_agent_on_an_edited_task(harness)

    async def edit(api):
        await model.update(harness.store, PROJECT, "NORT-7", title="Export orders")
        harness.version += 1
        await harness.orch.refresh_tasks()
        await harness.orch.refresh_tasks(force=True)
        return await api.get("/api/tasks/northwind/NORT-7")

    [told] = run(edit_task(harness, edit))
    assert told.attrs["fields"] == "title"


# -- voice --


class FakeVoice:
    """A speech provider that records each call and replies as scripted."""

    def __init__(self, *, available=True, text="ship it", audio=b"ID3fake", fails=None):
        self._available = available
        self.text = text
        self.audio = audio
        #: The exception each call raises, if any.
        self.fails = fails
        self.clips: list[tuple[bytes, str]] = []
        self.spoken: list[str] = []

    def available(self) -> bool:
        return self._available

    def transcribe(self, audio: bytes, content_type: str) -> str:
        self.clips.append((audio, content_type))
        if self.fails:
            raise self.fails
        return self.text

    def speak(self, text: str) -> bytes:
        self.spoken.append(text)
        if self.fails:
            raise self.fails
        return self.audio


def _clip(data: bytes = b"\x1aE\xdf\xa3voice", content_type="audio/webm"):
    form = aiohttp.FormData()
    form.add_field("file", data, filename="anything.bin", content_type=content_type)
    return form


@pytest.mark.parametrize(
    ("voice", "available"),
    [
        (FakeVoice(), True),
        (FakeVoice(available=False), False),
        (None, False),
    ],
    ids=["key-resolves", "no-key", "no-provider"],
)
def test_voice_says_whether_a_provider_is_set_up(harness, voice, available):
    harness.voice = voice

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/voice")

    assert run(scenario()) == {"available": available}


def test_a_transcription_replies_with_the_clips_text(harness):
    harness.voice = voice = FakeVoice(text="add a test")

    async def scenario():
        async with harness.client() as api:
            async with api.session.post(
                "/api/voice/transcription", data=_clip(content_type="audio/mp4")
            ) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 200, reply.body
    assert reply.body == {"text": "add a test"}
    # The format travels as the part's type; the client's own name does not.
    assert voice.clips == [(b"\x1aE\xdf\xa3voice", "audio/mp4")]


def test_a_transcription_over_the_size_cap_is_refused(harness, monkeypatch):
    harness.voice = voice = FakeVoice()
    monkeypatch.setattr("mael_orchestrator.routes.MAX_VOICE_CLIP_BYTES", 8)

    async def scenario():
        async with harness.client() as api:
            async with api.session.post(
                "/api/voice/transcription", data=_clip(b"123456789")
            ) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 413
    assert reply.body["error"]["code"] == "too_large"
    assert voice.clips == []


def test_a_transcription_with_no_file_is_refused(harness):
    harness.voice = voice = FakeVoice()
    form = aiohttp.FormData()
    form.add_field("note", "no clip here")

    async def scenario():
        async with harness.client() as api:
            async with api.session.post("/api/voice/transcription", data=form) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == 400
    assert reply.body["error"]["code"] == "invalid"
    assert voice.clips == []


@pytest.mark.parametrize(
    ("voice", "code", "status"),
    [
        (None, "voice_unavailable", 409),
        (FakeVoice(fails=VoiceUnavailable("no key")), "voice_unavailable", 409),
        (FakeVoice(fails=VoiceRefused("HTTP Error 401")), "upstream_failed", 502),
    ],
    ids=["no-provider", "no-key", "upstream-refused"],
)
def test_a_refused_transcription_says_why(harness, voice, code, status):
    harness.voice = voice

    async def scenario():
        async with harness.client() as api:
            async with api.session.post(
                "/api/voice/transcription", data=_clip()
            ) as raw:
                return await _reply(raw)

    reply = run(scenario())

    assert reply.status == status
    assert reply.body["error"]["code"] == code


def test_speech_replies_with_the_audio(harness):
    harness.voice = voice = FakeVoice(audio=b"ID3spoken")
    text = "x" * 4000

    async def scenario():
        async with harness.client() as api:
            async with api.session.post(
                "/api/voice/speech", json={"text": text}
            ) as raw:
                return raw.status, raw.headers["Content-Type"], await raw.read()

    status, content_type, body = run(scenario())

    assert status == 200
    assert content_type == "audio/mpeg"
    assert body == b"ID3spoken"
    assert voice.spoken == [text]


@pytest.mark.parametrize(
    ("voice", "text", "code", "status"),
    [
        (FakeVoice(), "", "invalid", 400),
        (FakeVoice(), "   ", "invalid", 400),
        (FakeVoice(), "x" * 4001, "invalid", 400),
        (None, "hello", "voice_unavailable", 409),
        (
            FakeVoice(fails=VoiceUnavailable("no key")),
            "hello",
            "voice_unavailable",
            409,
        ),
        (
            FakeVoice(fails=VoiceRefused("HTTP Error 429")),
            "hello",
            "upstream_failed",
            502,
        ),
    ],
    ids=["empty", "blank", "over-cap", "no-provider", "no-key", "upstream-refused"],
)
def test_refused_speech_says_why(harness, voice, text, code, status):
    harness.voice = voice

    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/voice/speech", {"text": text})

    reply = run(scenario())

    assert reply.status == status
    assert reply.body["error"]["code"] == code


# --- login prompts -----------------------------------------------------------

LOGIN_SESSION = "0b6c2c0e-8a39-4a25-9b8e-6f0c1d2e3f40"


def login_raise(**over) -> dict:
    """A ``login.raise`` as ``mael aws login`` sends it."""
    return {
        "type": "login.raise",
        "session": LOGIN_SESSION,
        "title": "AWS SSO: example",
        "loginAs": "the agent user",
        "facts": [{"label": "dev", "value": "111111111111 / dev-read"}],
        "url": "https://example.awsapps.com/start/#/device?user_code=ABCD-EFGH",
        "code": "ABCD-EFGH",
        "expiresAt": "2026-09-01T00:10:00+00:00",
        **over,
    }


async def _with_login_agent(harness, scenario):
    harness.daemon.rows["ag1"] = agent_row(session=LOGIN_SESSION)
    await harness.orch.start()
    try:
        return await scenario()
    finally:
        await harness.orch.stop()


def test_a_login_raise_puts_a_login_item_on_the_calling_agent(harness):
    async def scenario():
        reply = await harness.orch.handle_command(login_raise())
        assert reply["ok"], reply
        return reply["result"]["id"], harness.orch.world["attention"]

    item_id, attention = run(_with_login_agent(harness, scenario))
    item = attention[item_id]
    assert (item["kind"], item["agentId"], item["clearedAt"]) == ("login", "ag1", None)
    assert item["prompt"] == {
        "kind": "login",
        "title": "AWS SSO: example",
        "loginAs": "the agent user",
        "facts": [{"label": "dev", "value": "111111111111 / dev-read"}],
        "url": "https://example.awsapps.com/start/#/device?user_code=ABCD-EFGH",
        "code": "ABCD-EFGH",
        "expiresAt": "2026-09-01T00:10:00+00:00",
    }


def test_the_login_routes_raise_and_clear_the_body_the_cli_posts(harness):
    harness.daemon.rows["ag1"] = agent_row(session=LOGIN_SESSION)
    body = {k: v for k, v in login_raise().items() if k != "type"}

    async def scenario():
        async with harness.client() as api:
            raised = await api.post("/api/logins", body)
            item_id = raised.body["id"]
            item = dict(harness.orch.world["attention"][item_id])
            cleared = await api.delete(f"/api/logins/{item_id}")
            return raised, item, cleared, harness.orch.world["attention"][item_id]

    raised, item, cleared, after = run(scenario())
    assert raised.status == 201
    detail = {k: v for k, v in item["prompt"].items() if k != "kind"}
    assert item["prompt"]["kind"] == "login"
    assert detail == {k: body[k] for k in detail}
    assert set(detail) == set(body) - {"session"}
    assert cleared.status == 200
    assert after["clearedAt"] is not None


def test_a_login_raise_with_no_session_finds_the_agent_of_the_task(harness):
    harness.add_task("NORT-7", session=session_of("NORT-7"))
    harness.daemon.rows["ag2"] = agent_row("ag2", session=session_of("NORT-7"))

    async def scenario():
        reply = await harness.orch.handle_command(
            login_raise(session="", taskId="northwind/NORT-7")
        )
        assert reply["ok"], reply
        return harness.orch.world["attention"][reply["result"]["id"]]["agentId"]

    assert run(_with_login_agent(harness, scenario)) == "ag2"


@pytest.mark.parametrize(
    "expires_at",
    ["2026-08-31T23:59:59+00:00", "2026-09-01T00:15:01+00:00"],
    ids=["in-the-past", "more-than-15-minutes-away"],
)
def test_a_login_raise_with_an_expiry_out_of_range_is_refused(harness, expires_at):
    async def scenario():
        return await harness.orch.handle_command(login_raise(expiresAt=expires_at))

    reply = run(_with_login_agent(harness, scenario))
    assert reply["error"]["code"] == "invalid"


def test_a_login_clear_clears_the_item(harness):
    async def scenario():
        raised = await harness.orch.handle_command(login_raise())
        item_id = raised["result"]["id"]
        cleared = await harness.orch.handle_command(
            {"type": "login.clear", "id": item_id}
        )
        return cleared["ok"], harness.orch.world["attention"][item_id]["clearedAt"]

    assert run(_with_login_agent(harness, scenario)) == (True, NOW)


def test_the_server_clears_a_login_item_at_its_expiry(harness):
    """The server hands the expiry to its prompts: a killed command leaves no other clear."""

    async def scenario():
        reply = await harness.orch.handle_command(
            login_raise(expiresAt="2026-09-01T00:00:00.050000+00:00")
        )
        item_id = reply["result"]["id"]
        await wait_until(
            lambda: harness.orch.world["attention"][item_id]["clearedAt"] is not None
        )
        return harness.orch.world["attention"][item_id]["clearedAt"]

    assert run(_with_login_agent(harness, scenario)) == NOW


# --- the Desk stop -----------------------------------------------------------

DESK_TASK = "/api/desk/task%3Anorthwind%2FNORT-7"


def env_row(state: str, *, running: bool, optional: bool = False) -> dict:
    """An environment in ``state`` with one service."""
    service = {"name": "web", "optional": optional, "running": running, "url": ""}
    return {"state": state, "services": [service]}


def running_env(harness) -> list[tuple[str, str]]:
    """Run a service in alpha; returns each change the server asks for."""
    rows = harness.worktrees.worktrees
    rows[0] = {**rows[0], "env": env_row("running", running=True)}
    acted: list[tuple[str, str]] = []

    def env(project, nato, path, action, service, **_) -> None:
        acted.append((nato, action))
        rows[0] = {**rows[0], "env": env_row("stopped", running=False)}

    harness.worktrees.env = env
    return acted


def put_task_on_desk(
    harness, task_id: str = "NORT-7", status: str = "in-progress"
) -> None:
    """A task on alpha's branch, on the desk before the server starts."""
    harness.add_task(task_id, branch="feat/orders", status=status)
    key = f"task:northwind/{task_id}"
    run(
        harness.orch.desk.save(
            {
                **run(harness.orch.desk.load()),
                key: {
                    "id": key,
                    "addedAt": NOW,
                },
            }
        )
    )


async def desk_stop_settled(harness) -> None:
    """Wait for each Desk stop, and for the operation it started."""
    while harness.orch._desk_stops:
        await asyncio.wait(set(harness.orch._desk_stops.values()))
        await asyncio.sleep(0)
    await harness.orch.operations.free(worktree_key("northwind-alpha"))


async def env_operations(api: Api) -> list[str]:
    body = await api.get_json("/api/operations")
    return [o["words"] for o in body["operations"] if o["kind"] == "env"]


def test_off_desk_of_the_last_live_card_stops_the_environment(harness):
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            assert (await api.delete(DESK_TASK)).status == 200
            await desk_stop_settled(harness)
            return await env_operations(api)

    assert run(scenario()) == ["Desk stop: stopped the environment of alpha"]
    assert acted == [("alpha", "stop")]


def test_a_terminate_dismiss_stops_the_environment_of_its_worktree(harness):
    acted = running_env(harness)
    harness.daemon.rows["ag1"] = agent_row()

    async def scenario():
        async with harness.client() as api:
            await until(api, "/api/desk", lambda b: b["desk"])
            await operated(api, "/api/desk/agent%3Aag1/dismiss", {"chain": "terminate"})
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == [("alpha", "stop")]


@pytest.mark.parametrize("status", ["done", "cancelled"])
def test_a_task_that_ends_stops_the_environment_and_stays_on_the_desk(harness, status):
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            reply = await api.post(
                "/api/tasks/northwind/NORT-7/status", {"status": status}
            )
            assert reply.status == 200, reply.body
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == [("alpha", "stop")]
    assert desk_ids(harness) == ["task:northwind/NORT-7"]


def test_a_second_live_card_keeps_the_environment(harness):
    acted = running_env(harness)
    put_task_on_desk(harness)
    put_task_on_desk(harness, "NORT-8")

    async def scenario():
        async with harness.client() as api:
            await api.delete(DESK_TASK)
            await desk_stop_settled(harness)
            first = list(acted)
            await api.delete("/api/desk/task%3Anorthwind%2FNORT-8")
            await desk_stop_settled(harness)
            return first

    assert run(scenario()) == []
    assert acted == [("alpha", "stop")]


@pytest.mark.parametrize(
    "row",
    [
        pytest.param({"nato": "_main"}, id="main"),
        pytest.param({"isClosed": True}, id="closed"),
        pytest.param({"env": env_row("stopped", running=False)}, id="stopped"),
        pytest.param(
            {"env": env_row("partial", running=False)},
            id="only another worktree's shared service runs",
        ),
    ],
)
def test_a_worktree_with_nothing_to_stop_gets_no_desk_stop(harness, row):
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            rows = harness.worktrees.worktrees
            rows[0] = {**rows[0], **row}
            await api.delete(DESK_TASK)
            await desk_stop_settled(harness)
            return await env_operations(api)

    assert run(scenario()) == []
    assert acted == []


def test_a_desk_stop_ends_an_environment_of_optional_services(harness):
    """The **Env state** of such an environment is ``stopped``."""
    acted = running_env(harness)
    rows = harness.worktrees.worktrees
    rows[0] = {**rows[0], "env": env_row("stopped", running=True, optional=True)}
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            await api.delete(DESK_TASK)
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == [("alpha", "stop")]


def test_a_live_delegated_agent_keeps_the_environment(harness):
    """Its card is on the desk of its parent server."""
    acted = running_env(harness)
    put_task_on_desk(harness)
    harness.daemon.rows["ag1"] = agent_row(parentUrl="http://parent.test")

    async def scenario():
        async with harness.client() as api:
            await harness.orch.refresh_agents()
            assert harness.orch._live_cards == {
                "northwind-alpha": {"task:northwind/NORT-7"}
            }
            await api.delete(DESK_TASK)
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == []


def test_a_launch_into_the_worktree_keeps_the_environment(harness):
    """The launch puts its own card on the desk only at its end."""
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            launch = {
                **operations_model.new_operation(
                    "op99", "launch", "northwind-alpha", "Launching", NOW
                ),
                "project": "northwind",
            }
            harness.orch._apply(
                [{"type": "upsert", "kind": "operation", "entity": launch}]
            )
            await api.delete(DESK_TASK)
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == []


def test_a_rebase_that_detaches_the_branch_keeps_the_environment(harness):
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client():
            rows = harness.worktrees.worktrees
            rows[0] = {**rows[0], "branch": ""}
            await harness.orch.refresh_worktrees(force=True)
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == []


def test_a_live_card_that_moves_to_another_branch_stops_the_environment(harness):
    """No desk edit: the worktree read alone takes the card away."""
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client():
            rows = harness.worktrees.worktrees
            rows[0] = {**rows[0], "branch": "feat/other"}
            await harness.orch.refresh_worktrees(force=True)
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == [("alpha", "stop")]


def test_an_agent_places_a_card_that_a_later_desk_stop_counts(harness):
    """The agent read alone gives alpha its live card."""
    acted = running_env(harness)
    harness.add_task(
        "NORT-7",
        branch="feat/elsewhere",
        status="in-progress",
        session=session_of("NORT-7"),
    )

    async def scenario():
        async with harness.client() as api:
            await harness.orch._add_to_desk("task:northwind/NORT-7")
            harness.daemon.rows["ag1"] = agent_row(session=session_of("NORT-7"))
            await harness.orch.refresh_agents()
            assert harness.orch._live_cards == {
                "northwind-alpha": {"task:northwind/NORT-7"}
            }
            await api.delete(DESK_TASK)
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == [("alpha", "stop")]


def test_a_remote_worktree_gets_no_desk_stop(harness):
    """The parent stops nothing on another host."""
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            orch = harness.orch
            row = orch.world["worktrees"]["northwind-alpha"]
            remote = {
                **row,
                "id": "laptop:northwind-bravo",
                "branch": "feat/remote",
                "env": env_row("running", running=True),
            }
            await harness.add_task_async(
                "NORT-9", branch="feat/remote", status="in-progress"
            )
            await orch.refresh_tasks(force=True)
            orch._apply([{"type": "upsert", "kind": "worktree", "entity": remote}])
            await orch._add_to_desk("task:northwind/NORT-9")
            assert "laptop:northwind-bravo" in orch._live_cards
            await api.delete("/api/desk/task%3Anorthwind%2FNORT-9")
            await desk_stop_settled(harness)
            return await env_operations(api)

    assert run(scenario()) == []
    assert acted == []


def test_an_environment_with_no_live_card_runs_on(harness):
    """A server start, and each read after it, stops nothing."""
    acted = running_env(harness)
    put_task_on_desk(harness, status="cancelled")

    async def scenario():
        async with harness.client():
            await harness.orch.refresh_worktrees(force=True)
            await harness.orch.refresh_agents()
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == []


def test_a_desk_stop_waits_for_the_operation_that_holds_the_worktree(harness):
    """A merge from the UI holds the worktree while its task moves to done."""
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        release = asyncio.Event()
        stop = harness.worktrees.env

        async def env(project, nato, path, action, service, **_):
            if action == "restart":
                await release.wait()
                return
            stop(project, nato, path, action, service)

        harness.worktrees.env = env
        async with harness.client() as api:
            reply = await api.post(
                "/api/worktrees/northwind-alpha/env", {"action": "restart"}
            )
            assert reply.status == 202
            await api.delete(DESK_TASK)
            await asyncio.sleep(0.05)
            before = list(acted)
            release.set()
            await desk_stop_settled(harness)
            return before

    assert run(scenario()) == []
    assert acted == [("alpha", "stop")]


def test_a_card_that_returns_before_the_desk_stop_keeps_the_environment(harness):
    acted = running_env(harness)
    put_task_on_desk(harness)

    async def scenario():
        async with harness.client() as api:
            orch = harness.orch
            async with orch._worktree_read:
                await api.delete(DESK_TASK)
                await orch._add_to_desk("task:northwind/NORT-7")
            await desk_stop_settled(harness)

    run(scenario())
    assert acted == []
