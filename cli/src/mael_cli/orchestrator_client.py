"""The **Orchestrator client**: how a ``mael`` command calls the orchestrator server.

The URL is ``orchestrator_url:`` in the notebook root's ``config.yaml``. There
is no fallback to the database; ``docs/dev/cli-over-api.md`` gives the reason
and the plan.

A host's tasks can be on a **Parent server**: ``MAEL_PARENT_URL`` names it for
a delegated agent, and ``parent:`` in the global config names it for every
command on the host. Task commands call it with
:meth:`OrchestratorClient.for_tasks`.
"""

import http.client
import json
import logging
import os
import ssl
import time
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlsplit

import click

from mael_agent.host_ids import PARENT_KEY_ENV, PARENT_URL_ENV
from mael_domain.auth.keys import key_path, read_key
from mael_domain.auth.model import HOST
from mael_domain.context import load_global_config
from mael_domain.notebook_root import NOTEBOOK_ROOT_ENV
from mael_domain.worktree_model import get_worktree_folder_name

log = logging.getLogger(__name__)

#: How long a call waits. Long enough for a server that has just started to
#: finish its first reads, which it does before it answers.
TIMEOUT_SECS = 30.0

#: How long :func:`tell_orchestrator` waits. Short: the caller has finished its
#: work and holds the user's terminal open only for this.
NOTIFY_TIMEOUT_SECS = 2.0

#: TLS without verification, for a server on this machine: its dev
#: certificate names the dev host, and a uv-built Python may have no CA store.
#: Plain ``http://`` URLs ignore it.
_LOCAL_TLS = ssl.create_default_context()
_LOCAL_TLS.check_hostname = False
_LOCAL_TLS.verify_mode = ssl.CERT_NONE

#: The names that reach this machine without the dev host.
_LOOPBACK = frozenset({"localhost", "127.0.0.1", "::1"})


def calling_session() -> dict[str, str]:
    """The calling agent's session, as a request body names it, else nothing."""
    session = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    try:
        uuid.UUID(session)
    except ValueError:
        # The server refuses a session that is not a UUID, and the request with it.
        return {}
    return {"session": session}


def tls_for(url: str) -> ssl.SSLContext:
    """The TLS a call to ``url`` uses: unverified on this machine, else verified.

    A key goes on each call, so a server on another machine, such as a
    delegated agent's parent, must prove its name.
    """
    host = urlsplit(url).hostname or ""
    if host in _LOOPBACK or host == load_global_config().dev_host:
        return _LOCAL_TLS
    return ssl.create_default_context()


@dataclass(frozen=True)
class TaskParent:
    """The **Parent server** that holds this host's tasks, and the key it accepts.

    ``delegated`` is a parent from ``MAEL_PARENT_URL``: the agent is a
    **Delegated agent**, and ``key`` is its **Delegate key**. Else the parent
    is ``parent:`` in the global config, and ``key`` is the parent's Host key.
    """

    url: str
    key: str
    delegated: bool


def task_parent() -> TaskParent | None:
    """This host's parent, or ``None`` when its tasks are on its own server.

    ``MAEL_PARENT_URL`` wins over ``parent:``: a delegated agent's key names
    its own launch.
    """
    url = os.environ.get(PARENT_URL_ENV, "").strip()
    if url:
        return TaskParent(url, os.environ.get(PARENT_KEY_ENV, "").strip(), True)
    configured = load_global_config().parent
    if configured:
        return TaskParent(configured.url, configured.token, False)
    return None


def parent_url() -> str:
    """The parent's URL, or "" when this host's tasks are on its own server."""
    parent = task_parent()
    return parent.url if parent else ""


def launch_host() -> str:
    """The ``host`` a launch names: ``""`` with no parent, else this host's name.

    A launch made on a host with a parent runs on that host, and its task
    stays on the parent. Raises when the host has no ``host_name:``, as the
    parent could not name it.
    """
    parent = task_parent()
    if parent is None:
        return ""
    name = load_global_config().host_name
    if not name:
        raise click.ClickException(
            f"This host's tasks are on {parent.url}, and a launch from here "
            "names this host. Set `host_name:` in ~/.maelstrom/config.yaml."
        )
    return name


def refuse_with_parent(command: str) -> None:
    """Refuse ``mael <command>`` on a host with a parent: it uses the local state database.

    The tasks are on the parent, so the local database is the wrong one.
    """
    parent = task_parent()
    if parent is None:
        return
    whose = "this agent's task is" if parent.delegated else "this host's tasks are"
    raise click.ClickException(
        f"`mael {command}` uses the local state database, and {whose} on {parent.url}."
    )


class OrchestratorError(click.ClickException):
    """The server could not answer a call. Click prints the message and exits 1."""


class OrchestratorUnconfigured(OrchestratorError):
    def __init__(self) -> None:
        root = os.environ.get(NOTEBOOK_ROOT_ENV) or "$" + NOTEBOOK_ROOT_ENV
        super().__init__(
            f"No orchestrator_url in {root}/config.yaml. Set it to the URL "
            "of this notebook's orchestrator server."
        )


class OrchestratorUnreachable(OrchestratorError):
    def __init__(self, url: str, reason: object) -> None:
        super().__init__(
            f"No orchestrator answered at {url} ({reason}). "
            "Start it with `mael self restart orchestrator`."
        )
        self.url = url


class OrchestratorUnauthorised(OrchestratorError):
    """The server did not accept the client's key, or the client had none.

    ``fix`` says how to get a key the server accepts.
    """

    def __init__(self, reason: str, fix: str) -> None:
        super().__init__(f"{reason} {fix}")


#: The fix of a refused Delegate key, which no local step restores.
DELEGATE_KEY_FIX = (
    f"The parent no longer accepts {PARENT_KEY_ENV}: the work it was "
    "minted for has ended on the parent."
)


def _host_key_fix() -> str:
    """The fix of a refused Host key of this host. Read late: the root may change."""
    return f"Start the orchestrator once: it writes the host key to {key_path(HOST)}."


#: The fix of a refused ``parent:`` token.
PARENT_TOKEN_FIX = (
    "Set `parent: {url, token}` in ~/.maelstrom/config.yaml, with the "
    "parent's Host key as the token."
)


class OrchestratorRefused(OrchestratorError):
    """The server answered ``{"error": {code, message}}``."""

    def __init__(self, code: str, message: str, status: int) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


class OrchestratorClient:
    """JSON calls to one orchestrator server, with the host key as a bearer.

    ``key`` defaults to the host key file under the notebook root, read at
    each call: the server may write it after the client is made. ``""``
    sends no key. ``refused_fix`` is the advice a refused key gets; ``None``
    gives the advice for this host's own key.
    """

    def __init__(
        self,
        base_url: str,
        *,
        key: str | None = None,
        timeout: float = TIMEOUT_SECS,
        refused_fix: str | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.key = key
        self.timeout = timeout
        self.refused_fix = refused_fix

    @classmethod
    def from_config(cls, *, timeout: float = TIMEOUT_SECS) -> "OrchestratorClient":
        """The client for ``orchestrator_url:``. Raises when the key is unset."""
        url = load_global_config().orchestrator_url
        if not url:
            raise OrchestratorUnconfigured()
        return cls(url, timeout=timeout)

    @classmethod
    def for_tasks(cls, *, timeout: float = TIMEOUT_SECS) -> "OrchestratorClient":
        """The client for task state: the parent's when :func:`task_parent` names one.

        The parent's client carries the parent's key, never this host's own
        key: the parent does not know that one.
        """
        parent = task_parent()
        if parent is None:
            return cls.from_config(timeout=timeout)
        return cls(
            parent.url,
            key=parent.key,
            timeout=timeout,
            refused_fix=DELEGATE_KEY_FIX if parent.delegated else PARENT_TOKEN_FIX,
        )

    def request(self, method: str, path: str, body: dict[str, Any] | None) -> Any:
        """Call ``method`` on ``path``; a ``body`` of ``None`` sends none."""
        return self._call(method, path, body)

    def get(self, path: str) -> Any:
        return self._call("GET", path, None)

    def post(self, path: str, body: dict[str, Any] | None = None) -> Any:
        return self._call("POST", path, body or {})

    def put(self, path: str, body: dict[str, Any] | None = None) -> Any:
        return self._call("PUT", path, body or {})

    def patch(self, path: str, body: dict[str, Any] | None = None) -> Any:
        return self._call("PATCH", path, body or {})

    def delete(self, path: str, body: dict[str, Any] | None = None) -> Any:
        return self._call("DELETE", path, body)

    def stream(self, path: str, body: dict[str, Any]) -> Iterator[dict[str, Any]]:
        """POST ``body``, and yield each JSON line of the reply as it comes.

        The server must send a line within the client's timeout. The iteration
        ends when the connection does, however it ended, and drops a cut line:
        a caller that needs the whole reply looks for its last line.
        """
        with self._open("POST", path, body) as response:
            while True:
                try:
                    line = response.readline()
                except (OSError, http.client.HTTPException) as exc:
                    log.debug("%s%s was cut: %s", self.base_url, path, exc)
                    return
                if not line.endswith(b"\n"):
                    return
                yield self._decoded(line, response.status)

    def _call(self, method: str, path: str, body: dict[str, Any] | None) -> Any:
        with self._open(method, path, body) as response:
            try:
                status, reply = response.status, response.read()
            except (OSError, http.client.HTTPException) as exc:
                raise OrchestratorUnreachable(self.base_url, exc) from exc
        return self._decoded(reply or b"null", status)

    def _decoded(self, text: bytes, status: int) -> Any:
        try:
            return json.loads(text)
        except ValueError as exc:
            raise OrchestratorRefused(
                "invalid", f"The server at {self.base_url} did not answer JSON.", status
            ) from exc

    def _open(
        self, method: str, path: str, body: dict[str, Any] | None
    ) -> http.client.HTTPResponse:
        """Send the request; the accepted reply, unread. The caller closes it."""
        url = f"{self.base_url}{path}"
        data = None if body is None else json.dumps(body).encode()
        # With no key file the call still goes out, so a server that is not
        # running is reported as that, and a refusal as the missing key.
        key = self.key if self.key is not None else read_key(HOST)
        headers = {"Content-Type": "application/json"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        request = urllib.request.Request(
            url,
            data=data,
            headers=headers,
            method=method,
        )
        try:
            return urllib.request.urlopen(
                request, timeout=self.timeout, context=tls_for(url)
            )
        except urllib.error.HTTPError as exc:
            raise _refusal(exc, self.refused_fix or _host_key_fix()) from exc
        except urllib.error.URLError as exc:
            raise OrchestratorUnreachable(self.base_url, exc.reason) from exc
        # A dropped connection raises from ``http.client``, which is not an
        # ``OSError``; a socket timeout is an ``OSError`` but not a ``URLError``.
        except (OSError, http.client.HTTPException) as exc:
            raise OrchestratorUnreachable(self.base_url, exc) from exc


def _refusal(exc: urllib.error.HTTPError, refused_fix: str) -> OrchestratorError:
    """The server's ``{"error": …}`` reply, or the bare status when it sent none.

    A 401 means the server does not know the key. A 403 is a refusal like any
    other: a key outside its scope, or a write from another origin.
    """
    try:
        error = json.loads(exc.read())["error"]
        code, message = str(error["code"]), str(error["message"])
    except (ValueError, KeyError, TypeError):
        code, message = "invalid", f"HTTP {exc.code}"
    if exc.code == 401:
        return OrchestratorUnauthorised(
            f"The server refused the key: {message}.", refused_fix
        )
    return OrchestratorRefused(code, message, exc.code)


def tell_orchestrator(path: str, body: dict[str, Any] | None = None) -> None:
    """POST ``body`` to ``path`` on the configured orchestrator, and ignore the answer.

    Raises nothing. Every caller has done its real work already, and a server
    that is not configured or not listening must not turn that into a failure.
    The miss is logged at debug: a plain CLI user often runs no server.
    """
    try:
        OrchestratorClient.from_config(timeout=NOTIFY_TIMEOUT_SECS).post(path, body)
    except (OrchestratorError, ValueError) as exc:
        log.debug("no orchestrator was told %s: %s", path, exc)


#: The route that asks an orchestrator to re-read its worktrees at once.
REFRESH_PATH = "/api/worktrees/refresh"


def tell_pr_changed(project: str | None, branch: str | None) -> None:
    """Tell the orchestrator that ``branch``'s pull request changed on GitHub.

    It reads that pull request again, then the worktrees. Without a project
    and a branch, it reads the worktrees only. Raises nothing; see
    :func:`tell_orchestrator`.
    """
    body = {"project": project, "branch": branch} if project and branch else None
    tell_orchestrator(REFRESH_PATH, body)


def _merge_request_path(project: str, task_id: str) -> str:
    return (
        f"/api/tasks/{quote(project, safe='')}/{quote(task_id, safe='')}/merge-request"
    )


def submit_merge_request(
    project: str,
    task_id: str,
    branch: str,
    sha: str,
    base: str,
    description: str | None = None,
) -> dict[str, Any]:
    """Submit ``sha`` to the task's Merge request; the request as it now stands.

    A ``description`` of ``None`` keeps the request's text. On the parent's
    server for a delegated agent: the task is there.
    """
    body: dict[str, Any] = {"branch": branch, "sha": sha, "base": base}
    if description is not None:
        body["description"] = description
    return OrchestratorClient.for_tasks().put(
        _merge_request_path(project, task_id), body
    )


def merge_merge_request(project: str, task_id: str, sha: str) -> str:
    """Start the Merge of the task's ``passed`` request at ``sha``; the operation id."""
    reply = OrchestratorClient.for_tasks().post(
        f"{_merge_request_path(project, task_id)}/merge", {"sha": sha}
    )
    return reply["operationId"]


def retry_merge_request(project: str, task_id: str) -> dict[str, Any]:
    """Queue a new Queue build of the task's ``failed`` request; the request."""
    return OrchestratorClient.for_tasks().post(
        f"{_merge_request_path(project, task_id)}/retry"
    )


def wait_for_operation(
    client: OrchestratorClient, operation_id: str, *, timeout: float = 120.0
) -> dict[str, Any] | None:
    """Wait until an operation is no longer running, or ``timeout`` passes.

    The operation as it ended, or ``None`` when it is gone or still runs.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operations = client.get("/api/operations")["operations"]
        found = next((o for o in operations if o["id"] == operation_id), None)
        if found is None:
            return None
        if found["state"] != "running":
            return found
        time.sleep(0.5)
    return None


#: How long ``mael env`` waits for the server's environment operation. The
#: install can take minutes.
ENV_WAIT_SECS = 15 * 60.0


def run_env_on_server(
    project: str,
    nato: str,
    action: str,
    *,
    service: str | None = None,
    install: bool | None = None,
    echo: Callable[[str], None] = click.echo,
    client: OrchestratorClient | None = None,
    timeout: float = ENV_WAIT_SECS,
    poll: float = 0.5,
) -> dict[str, Any]:
    """Run ``action`` on a worktree's environment on this notebook's server.

    Each new line of the operation's step log goes to ``echo`` as it comes.
    Returns the operation as it ended.

    Raises:
        click.ClickException: The server refused, the operation did not end
            ``done``, or it did not end in ``timeout``. The message is the
            server's refusal.
    """
    client = client or OrchestratorClient.from_config()
    # The calling agent's session, so the server does not tell it of its own request.
    body: dict[str, Any] = {"action": action, **calling_session()}
    if service is not None:
        body["service"] = service
    if install is not None:
        body["install"] = install
    worktree_id = quote(get_worktree_folder_name(project, nato), safe="")
    operation_id = client.post(f"/api/worktrees/{worktree_id}/env", body)["operationId"]
    printed: dict[str, int] = {}
    deadline = time.monotonic() + timeout
    while True:
        operations = client.get("/api/operations")["operations"]
        found = next((o for o in operations if o["id"] == operation_id), None)
        _echo_new_lines(client, operation_id, printed, echo)
        if found is None:
            raise click.ClickException(
                f"The server no longer lists the operation {operation_id}."
            )
        if found["state"] != "running":
            break
        if time.monotonic() >= deadline:
            raise click.ClickException(
                f"The environment operation {operation_id} did not end in "
                f"{timeout:.0f}s. It still runs on the server."
            )
        time.sleep(poll)
    if found["state"] != "done":
        reasons = [s["words"] for s in found.get("steps") or [] if s.get("words")]
        raise click.ClickException(reasons[0] if reasons else found["words"])
    return found


def _echo_new_lines(
    client: OrchestratorClient,
    operation_id: str,
    printed: dict[str, int],
    echo: Callable[[str], None],
) -> None:
    """Echo the log lines of each step that ``printed`` has not counted yet."""
    for step in client.get(f"/api/operations/{operation_id}/log")["steps"]:
        lines = step["lines"]
        for line in lines[printed.get(step["name"], 0) :]:
            echo(line)
        printed[step["name"]] = len(lines)


def read_merge_request(project: str, task_id: str) -> dict[str, Any]:
    """The task's current Merge request, its status and its Builds, newest first."""
    return OrchestratorClient.for_tasks().get(_merge_request_path(project, task_id))


def withdraw_merge_request(project: str, task_id: str) -> dict[str, Any]:
    """Withdraw the task's open Merge request."""
    return OrchestratorClient.for_tasks().delete(_merge_request_path(project, task_id))
