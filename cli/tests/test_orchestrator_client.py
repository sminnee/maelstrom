"""The Orchestrator client: how a call fails, and the best-effort notify.

A stub HTTP server stands in for the orchestrator. ``tests/test_cli_over_api.py``
proves the calls that succeed against the real one.
"""

import json
import os
import socket
import ssl
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import click
import pytest

from mael_cli.orchestrator_client import (
    PARENT_KEY_ENV,
    PARENT_URL_ENV,
    OrchestratorClient,
    OrchestratorRefused,
    OrchestratorUnauthorised,
    OrchestratorUnconfigured,
    OrchestratorUnreachable,
    refuse_with_parent,
    run_env_on_server,
    tell_orchestrator,
    tls_for,
)


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A ``$HOME`` of the test's own, so the user's real config is never read."""
    monkeypatch.setenv("HOME", str(tmp_path))
    return tmp_path


def configure(home, url: str, extra: str = "") -> None:
    """Name the server in the notebook root's config, as a dev environment does."""
    config = Path(os.environ["MAEL_NOTEBOOK_ROOT"]) / "config.yaml"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(f"orchestrator_url: {url}\n{extra}")


PARENT_CONFIG = "parent:\n  url: https://monolith:2772\n  token: mael_monolith\n"


class Stub:
    """A server that answers every request with one canned reply, and records each."""

    def __init__(self, status: int, body: bytes) -> None:
        self.status = status
        self.body = body
        self.heard: list[tuple[str, str]] = []
        #: The ``Authorization`` header of each request.
        self.authorization: list[str | None] = []


@contextmanager
def serve_stub(stub: Stub, tls: ssl.SSLContext | None = None) -> Iterator[str]:
    class Handler(BaseHTTPRequestHandler):
        def _answer(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            self.rfile.read(length)
            stub.heard.append((self.command, self.path))
            stub.authorization.append(self.headers.get("Authorization"))
            self.send_response(stub.status)
            self.send_header("Content-Length", str(len(stub.body)))
            self.end_headers()
            self.wfile.write(stub.body)

        do_GET = do_POST = _answer

        def log_message(self, *args) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    scheme = "http"
    if tls is not None:
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        scheme = "https"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"{scheme}://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def free_port() -> int:
    """A port with nothing listening on it."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def test_no_configured_url_names_the_config_key(home):
    with pytest.raises(OrchestratorUnconfigured, match="orchestrator_url"):
        OrchestratorClient.from_config()


def test_a_delegated_agents_task_client_calls_the_parent(home, monkeypatch):
    """The parent keeps the task; worktree and agent calls stay on this host."""
    configure(home, "https://child:3030")
    monkeypatch.setenv(PARENT_URL_ENV, " https://parent:3030/ ")

    assert OrchestratorClient.for_tasks().base_url == "https://parent:3030"
    assert OrchestratorClient.from_config().base_url == "https://child:3030"


def test_a_delegated_agents_task_client_carries_its_delegate_key(home, monkeypatch):
    """The parent does not know this host's key, so it must never be sent there."""
    configure(home, "https://child:3030")
    monkeypatch.setenv(PARENT_URL_ENV, "https://parent:3030")
    monkeypatch.setenv(PARENT_KEY_ENV, "mael_launch")
    assert OrchestratorClient.for_tasks().key == "mael_launch"

    monkeypatch.delenv(PARENT_KEY_ENV)
    assert OrchestratorClient.for_tasks().key == ""


def test_without_a_parent_the_task_client_is_the_configured_one(home, monkeypatch):
    configure(home, "https://child:3030")
    monkeypatch.setenv(PARENT_URL_ENV, "")

    client = OrchestratorClient.for_tasks()
    assert client.base_url == "https://child:3030"
    assert client.key is None


def test_a_configured_parent_takes_the_task_calls_with_its_token(home, monkeypatch):
    configure(home, "https://child:3030", PARENT_CONFIG)
    monkeypatch.setenv(PARENT_URL_ENV, "")

    client = OrchestratorClient.for_tasks()
    assert (client.base_url, client.key) == ("https://monolith:2772", "mael_monolith")
    assert OrchestratorClient.from_config().base_url == "https://child:3030"


def test_a_delegated_agents_parent_wins_over_the_configured_one(home, monkeypatch):
    configure(home, "https://child:3030", PARENT_CONFIG)
    monkeypatch.setenv(PARENT_URL_ENV, "https://parent:3030")
    monkeypatch.setenv(PARENT_KEY_ENV, "mael_launch")

    client = OrchestratorClient.for_tasks()
    assert (client.base_url, client.key) == ("https://parent:3030", "mael_launch")


@pytest.mark.parametrize(
    ("delegated", "whose"),
    [
        pytest.param(True, "this agent's task is", id="delegated"),
        pytest.param(False, "this host's tasks are", id="configured"),
    ],
)
def test_a_refusal_with_a_parent_names_the_parent_and_its_source(
    home, monkeypatch, delegated, whose
):
    configure(home, "https://child:3030", "" if delegated else PARENT_CONFIG)
    monkeypatch.setenv(PARENT_URL_ENV, "https://parent:3030" if delegated else "")
    url = "https://parent:3030" if delegated else "https://monolith:2772"

    with pytest.raises(click.ClickException) as caught:
        refuse_with_parent("task reconcile")

    assert caught.value.message == (
        f"`mael task reconcile` uses the local state database, and {whose} on {url}."
    )


def test_without_a_parent_nothing_is_refused(home, monkeypatch):
    configure(home, "https://child:3030")
    monkeypatch.setenv(PARENT_URL_ENV, "")

    refuse_with_parent("task reconcile")


@pytest.mark.binds_socket
def test_a_url_with_nothing_listening_names_the_url_and_how_to_start_it(home):
    url = f"http://127.0.0.1:{free_port()}"
    configure(home, url)

    with pytest.raises(OrchestratorUnreachable) as caught:
        OrchestratorClient.from_config().get("/api/tasks")

    assert url in caught.value.message
    assert "mael self restart orchestrator" in caught.value.message


@pytest.mark.binds_socket
def test_an_error_reply_is_refused_with_its_code_and_message(home):
    body = json.dumps({"error": {"code": "stale_version", "message": "Moved on"}})
    with serve_stub(Stub(409, body.encode())) as url:
        with pytest.raises(OrchestratorRefused) as caught:
            OrchestratorClient(url).post("/api/tasks/p/t/status", {"status": "done"})

    assert (caught.value.code, caught.value.message, caught.value.status) == (
        "stale_version",
        "Moved on",
        409,
    )


@pytest.mark.binds_socket
def test_an_error_reply_with_no_json_is_refused_with_its_status(home):
    with serve_stub(Stub(502, b"Bad Gateway")) as url:
        with pytest.raises(OrchestratorRefused) as caught:
            OrchestratorClient(url).get("/api/tasks")

    assert (caught.value.code, caught.value.message) == ("invalid", "HTTP 502")


@pytest.mark.binds_socket
def test_each_call_carries_the_host_key_from_the_notebook_root(home):
    key_file = Path(os.environ["MAEL_NOTEBOOK_ROOT"]) / "auth" / "host.key"
    key_file.parent.mkdir(parents=True, exist_ok=True)
    key_file.write_text("mael_the-host-key\n")
    stub = Stub(200, b"{}")
    with serve_stub(stub) as url:
        OrchestratorClient(url).get("/api/tasks")

    assert stub.authorization == ["Bearer mael_the-host-key"]


@pytest.mark.binds_socket
def test_a_refused_key_says_where_the_server_writes_it(home):
    """A notebook whose server never ran has no key file, so the server says 401."""
    body = json.dumps({"error": {"code": "auth_required", "message": "No key"}})
    stub = Stub(401, body.encode())
    with serve_stub(stub) as url:
        with pytest.raises(OrchestratorUnauthorised) as caught:
            OrchestratorClient(url).get("/api/tasks")

    assert stub.authorization == [None]
    assert "auth/host.key" in caught.value.message
    assert "Start the orchestrator once" in caught.value.message


@pytest.mark.binds_socket
def test_a_refused_delegate_key_does_not_point_at_the_local_key_file(home, monkeypatch):
    """A delegated agent's key is the parent's to accept: no local restart helps."""
    body = json.dumps({"error": {"code": "auth_required", "message": "No key"}})
    stub = Stub(401, body.encode())
    monkeypatch.setenv(PARENT_KEY_ENV, "mael_launch")
    with serve_stub(stub) as url:
        monkeypatch.setenv(PARENT_URL_ENV, url)
        with pytest.raises(OrchestratorUnauthorised) as caught:
            OrchestratorClient.for_tasks().get("/api/tasks")

    assert stub.authorization == ["Bearer mael_launch"]
    assert PARENT_KEY_ENV in caught.value.message
    assert "Start the orchestrator once" not in caught.value.message


@pytest.mark.binds_socket
def test_a_refused_parent_token_points_at_the_parent_config(home, monkeypatch):
    body = json.dumps({"error": {"code": "auth_required", "message": "Bad key"}})
    stub = Stub(401, body.encode())
    monkeypatch.setenv(PARENT_URL_ENV, "")
    with serve_stub(stub) as url:
        configure(
            home, "https://child:3030", f"parent:\n  url: {url}\n  token: mael_x\n"
        )
        with pytest.raises(OrchestratorUnauthorised) as caught:
            OrchestratorClient.for_tasks().get("/api/tasks")

    assert stub.authorization == ["Bearer mael_x"]
    assert "Set `parent: {url, token}`" in caught.value.message
    assert PARENT_KEY_ENV not in caught.value.message


@pytest.mark.binds_socket
def test_a_key_outside_its_scope_is_a_refusal_not_a_bad_key(home):
    body = json.dumps({"error": {"code": "forbidden", "message": "Not this route"}})
    stub = Stub(403, body.encode())
    with serve_stub(stub) as url:
        with pytest.raises(OrchestratorRefused) as caught:
            OrchestratorClient(url, key="mael_launch").post("/api/agents")

    assert (caught.value.code, caught.value.status) == ("forbidden", 403)


@pytest.mark.parametrize(
    ("url", "verified"),
    [
        ("https://127.0.0.1:2772", False),
        ("https://localhost:2772", False),
        ("https://desk.ts.net:2772", False),  # this machine's dev host
        ("https://parent.ts.net:2772", True),  # a delegated agent's parent
    ],
)
def test_only_a_server_on_another_machine_must_prove_its_name(home, url, verified):
    """A key goes on each call: across the tailnet, the server's certificate must match."""
    config = Path(os.environ["MAEL_NOTEBOOK_ROOT"]) / "config.yaml"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text("dev_host: desk.ts.net\n")

    tls = tls_for(url)

    assert (tls.verify_mode == ssl.CERT_REQUIRED, tls.check_hostname) == (
        verified,
        verified,
    )


def test_telling_with_no_configured_url_is_silent(home):
    """No server configured is the ordinary case for a plain CLI user."""
    tell_orchestrator("/api/worktrees/refresh")


@pytest.mark.binds_socket
def test_telling_an_orchestrator_that_refuses_the_connection_is_silent(home):
    """A server that has been stopped. The caller's own work is already done."""
    configure(home, f"http://127.0.0.1:{free_port()}")
    tell_orchestrator("/api/worktrees/refresh")


@pytest.mark.binds_socket
def test_an_https_orchestrator_is_told_over_tls(home, tls_server_context):
    """Under ``dev_https:`` the server speaks only TLS, with a certificate that
    names the dev host rather than ``127.0.0.1``."""
    stub = Stub(204, b"")
    with serve_stub(stub, tls_server_context) as url:
        configure(home, url)
        tell_orchestrator("/api/worktrees/refresh")

    assert stub.heard == [("POST", "/api/worktrees/refresh")]


def test_a_url_with_no_scheme_counts_as_unset(home):
    """``desk:3220`` is not a URL urllib can open; it must not reach it."""
    configure(home, "desk:3220")

    with pytest.raises(OrchestratorUnconfigured):
        OrchestratorClient.from_config()


@pytest.mark.binds_socket
def test_a_reply_that_is_not_json_is_refused(home):
    """The URL names some other server, such as the web dev server."""
    with serve_stub(Stub(200, b"<html></html>")) as url:
        with pytest.raises(OrchestratorRefused) as caught:
            OrchestratorClient(url).get("/api/tasks")

    assert caught.value.code == "invalid"
    assert url in caught.value.message


class ScriptedOperation:
    """An env operation that runs for ``polls`` polls, its log one line longer each."""

    def __init__(self, polls: int, state: str = "done", steps=None) -> None:
        self.polls = polls
        self.state = state
        self.steps = steps or []
        self.seen = 0
        self.posted: list[dict] = []

    def post(self, path, body):
        self.posted.append(body)
        return {"operationId": "op-1"}

    def get(self, path):
        if path == "/api/operations":
            self.seen += 1
            running = self.seen <= self.polls
            state = "running" if running else self.state
            return {
                "operations": [
                    {"id": "op-1", "state": state, "words": "env", "steps": self.steps}
                ]
            }
        return {
            "steps": [
                {"name": "start", "lines": [f"line {n}" for n in range(self.seen)]}
            ]
        }


def test_each_log_line_of_the_env_operation_is_echoed_once():
    lines: list[str] = []
    run_env_on_server(
        "proj",
        "alpha",
        "start",
        echo=lines.append,
        client=ScriptedOperation(polls=2),
        poll=0,
    )
    assert lines == ["line 0", "line 1", "line 2"]


_SESSION = "6f1c2b6e-1d3a-4c5e-9f00-0a1b2c3d4e5f"


@pytest.mark.parametrize(
    ("session", "expected"),
    [(_SESSION, _SESSION), ("", None)],
    ids=["agent", "user"],
)
def test_an_env_request_names_the_calling_agent_s_session(
    monkeypatch, session, expected
):
    """So the server does not tell that agent of its own request."""
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", session)
    client = ScriptedOperation(polls=0)
    run_env_on_server(
        "proj", "alpha", "start", echo=lambda _: None, client=client, poll=0
    )
    [body] = client.posted
    assert body.get("session") == expected


def test_an_env_operation_that_runs_too_long_is_refused():
    with pytest.raises(click.ClickException, match="did not end in 0s"):
        run_env_on_server(
            "proj",
            "alpha",
            "start",
            echo=lambda _: None,
            client=ScriptedOperation(polls=99),
            timeout=0,
            poll=0,
        )


@pytest.mark.parametrize(
    ("steps", "words"),
    [
        ([{"name": "start", "words": "Missing secrets: TOKEN."}], "Missing secrets"),
        ([], "env"),
    ],
    ids=["step", "operation"],
)
def test_a_failed_env_operation_names_its_step_or_itself(steps, words):
    with pytest.raises(click.ClickException, match=words):
        run_env_on_server(
            "proj",
            "alpha",
            "start",
            echo=lambda _: None,
            client=ScriptedOperation(polls=0, state="failed", steps=steps),
            poll=0,
        )
