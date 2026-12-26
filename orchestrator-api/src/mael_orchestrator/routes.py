"""The HTTP face of the orchestrator server: one aiohttp app, every route.

The adapter between :class:`~mael_orchestrator.server.Orchestrator` and
the network. The orchestrator knows nothing about HTTP; this module knows
nothing about the world beyond which table each route reads.
``docs/dev/orchestrator-server.md`` documents what the routes speak.
"""

import asyncio
import json
import logging
import math
import mimetypes
import socket
import ssl
import subprocess
from collections.abc import AsyncIterator, Awaitable, Callable, Coroutine, Sequence
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote

from aiohttp import BodyPartReader, WSCloseCode, WSMsgType, web
from yarl import URL

from mael_agent.host_ids import owner_of
from mael_common.audit_log import AuditLog
from mael_domain import task_documents, wiki
from mael_domain.agent_cost import build_cost_report, empty_cost_report
from mael_domain.auth.model import DELEGATE, hash_secret
from mael_domain.diff_groups import group_files, read_diff_groups
from mael_domain.landing import landing_table
from mael_domain.live_feedback_key import verify
from mael_domain.operation_store import operation_number
from mael_domain.project_docs import read_project_docs
from mael_domain.protocol import (
    HOST_ID,
    NextTask,
    ProjectDocs,
    TaskDetail,
    WikiPageRow,
    document_row,
    task_row,
)
from mael_domain.push.store import PUSH_FORMS, PUSH_KINDS, PushDevice
from mael_domain.secret_store import FileSecretStore, secrets_dir
from mael_domain.secrets import SecretVault
from mael_domain.session_logs import BadSessionPack
from mael_domain.system_info import system_reply
from mael_domain.worktree_changes import (
    BadPath,
    FileTooLarge,
    NoSuchFile,
    UnknownRev,
    list_changes,
    list_files,
    read_diff,
    read_excerpt,
    read_file_bytes,
    read_file_versions,
    read_head_bytes,
    read_head_file,
)
from mael_domain.worktree_model import MAIN_WORKTREE_FOLDER

from .audit import AUDIT_NOTE, audit_note
from .auth import AUTH, AuthParty, add_auth_routes, auth_middleware, origin_allowed
from .clients import client_is_local
from .compression import compress_json
from .errors import BadBody, error_response, read_body
from .hubs import Lagging
from .lsp_client import LspError
from .push import PRESENCE_MAX_IDLE_SECS, PushNotifier
from .remote_hosts import HostUnreachable
from .script_routes import ScriptTiming, add_script_routes
from .secret_routes import add_secret_routes
from .server import Orchestrator, task_document_refusal
from .voice import Voice, VoiceRefused, VoiceUnavailable
from .waiting import waiting_on_user
from .world_build import task_key

log = logging.getLogger(__name__)
#: How often an idle notice stream sends a comment, so a proxy keeps it open.
PING_SECS = 15.0
#: How long the browser waits before it redials a dropped notice stream. See
#: orchestrator-server.md, "Change notices".
RETRY_MS = 500
#: How long a stop waits for open streams before it cancels them.
SHUTDOWN_SECS = 1.0
#: How often a transcript socket pings, so a proxy keeps it open.
HEARTBEAT_SECS = 20.0

#: One address the server listens on, and the TLS it speaks there, if any.
Bind = tuple[str, ssl.SSLContext | None]

#: Close codes a transcript or live feedback socket uses; the client reads them.
CLOSE_UNAUTHORISED = 4403
CLOSE_UNKNOWN_ID = 4404
CLOSE_LAGGING = 4409

#: Where the app keeps the orchestrator it serves.
ORCH = web.AppKey("orch", Orchestrator)
#: Every transcript socket open right now, so a shutdown can close each one.
SOCKETS: web.AppKey[set] = web.AppKey("sockets", set)
#: Where the app keeps its speech provider; ``None`` has none.
VOICE: web.AppKey[Voice | None] = web.AppKey("voice")
#: The **Perf log**, or ``None`` when the config's ``ui_perf`` is off.
PERF_LOG: web.AppKey[AuditLog | None] = web.AppKey("perf_log")

#: The largest clip a transcription takes, so a huge upload is not held in memory.
MAX_VOICE_CLIP_BYTES = 25 * 1024 * 1024
#: The longest text one speech request reads: the spend guard, under OpenAI's 4,096.
MAX_SPEECH_CHARS = 4000


#: The error code for an HTTP status aiohttp raises on its own.
CODE_FOR_STATUS = {404: "unknown_id", 501: "not_implemented"}

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]


def build_app(
    orch: Orchestrator,
    auth: AuthParty,
    web_root: Path | None = None,
    voice: Voice | None = None,
    perf_log: AuditLog | None = None,
    *,
    vault: SecretVault | None = None,
    script_timing: ScriptTiming = ScriptTiming(),
) -> web.Application:
    """The app that serves ``orch``: its routes, and its start and stop.

    The orchestrator starts with the app and stops with it, so anything that
    runs the app — the CLI, a test — gets a live world without wiring it.

    ``auth`` decides who may reach each ``/api`` route. ``web_root`` is the
    built UI, served beside the API on one origin. ``voice`` serves the
    ``/api/voice`` routes; ``None`` makes them say voice is not available.
    ``perf_log`` takes the UI's ``/api/perf`` records; ``None`` turns perf
    reporting off.
    ``vault`` is the **Secret store**: by default a new, locked vault over the
    notebook root's files.
    """
    # Compression outermost, so it also sees the JSON errors.
    # The audit next, so it records the refusals and forwards of the rest.
    # Auth before the forward, so this server admits each request it forwards.
    app = web.Application(
        middlewares=[
            compress_json,
            _audit,
            _json_errors,
            auth_middleware,
            _same_origin,
            _host_owned,
        ]
    )
    app[ORCH] = orch
    app[AUTH] = auth
    app[VOICE] = voice
    app[PERF_LOG] = perf_log

    app[SOCKETS] = set()

    async def on_startup(_app: web.Application) -> None:
        await orch.start()

    async def on_shutdown(app_: web.Application) -> None:
        # Both stream handlers loop until they are cancelled, so a shutdown
        # otherwise reaches the timeout and drops the transport. The client
        # then sees 1006 and cannot tell a restart from a network fault.
        await asyncio.gather(
            *(
                ws.close(code=WSCloseCode.GOING_AWAY, message=b"shutting down")
                for ws in list(app_[SOCKETS])
            ),
            return_exceptions=True,
        )

    async def on_cleanup(_app: web.Application) -> None:
        await orch.stop()

    app.on_startup.append(on_startup)
    app.on_shutdown.append(on_shutdown)
    app.on_cleanup.append(on_cleanup)
    add_auth_routes(app)
    if vault is None:
        vault = SecretVault(FileSecretStore(secrets_dir()))
    add_secret_routes(app, vault, on_unlock=orch.secret_store_unlocked)
    add_script_routes(app, orch, vault, script_timing)
    app.router.add_get("/api/projects", _projects)
    app.router.add_get("/api/projects/{id}/docs", _project_docs)
    app.router.add_get("/api/projects/{id}/docs/file", _project_doc_file)
    app.router.add_get("/api/projects/{id}/docs/raw", _project_doc_raw)
    app.router.add_get("/api/worktrees", _worktrees)
    app.router.add_get("/api/worktrees/{id}/changes", _worktree_changes)
    app.router.add_get("/api/worktrees/{id}/diff", _worktree_diff)
    app.router.add_get("/api/worktrees/{id}/file", _worktree_file)
    app.router.add_get("/api/worktrees/{id}/tree", _worktree_tree)
    app.router.add_get("/api/worktrees/{id}/excerpt", _worktree_excerpt)
    app.router.add_get("/api/worktrees/{id}/definition", _worktree_definition)
    app.router.add_get("/api/worktrees/{id}/raw", _worktree_raw)
    app.router.add_get("/api/tasks", _tasks)
    app.router.add_get("/api/tasks/search", _search_tasks)
    app.router.add_get("/api/tasks/next", _next_task)
    app.router.add_get("/api/tasks/{project}/{id}", _task)
    app.router.add_get("/api/tasks/{project}/{id}/markdown", _task_markdown)
    app.router.add_put("/api/tasks/{project}/{id}/markdown", _write_task_markdown)
    app.router.add_get("/api/tasks/{project}/{id}/prompt", _task_prompt)
    app.router.add_post("/api/tasks/{project}/{id}/log", _log_task)
    app.router.add_get("/api/tasks/{project}/{id}/documents", _task_documents)
    app.router.add_post("/api/tasks/{project}/{id}/documents", _add_task_document)
    app.router.add_post(
        "/api/tasks/{project}/{id}/documents/presented", _store_presented_document
    )
    app.router.add_get("/api/task-documents", _task_document)
    app.router.add_post("/api/task-documents/link", _link_task_document)
    app.router.add_post("/api/task-documents/unlink", _unlink_task_document)
    app.router.add_post("/api/task-documents/archive", _archive_task_document)
    app.router.add_post("/api/task-documents/unarchive", _unarchive_task_document)
    app.router.add_get("/api/comms", _comms)
    # Before `/api/comms/{id}`, which would take `landings` as an id.
    app.router.add_get("/api/comms/landings", _comm_landings)
    app.router.add_get("/api/comms/{id}", _comm)
    app.router.add_get("/api/wiki", _wiki_pages)
    app.router.add_get("/api/wiki/{page:.+}", _wiki_page)
    app.router.add_put("/api/wiki/{page:.+}", _write_wiki_page)
    app.router.add_post("/api/comms", _create_comm)
    app.router.add_patch("/api/comms/{id}", _update_comm)
    app.router.add_post("/api/comms/{id}/links", _link_comm)
    app.router.add_post("/api/comms/updates", _draft_comm_updates)
    app.router.add_patch("/api/comms/{id}/updates/{uid}", _update_comm_update)
    app.router.add_get("/api/agents", _agents)
    # Before `/api/agents/{id}`, which would take `cost` as an id.
    app.router.add_get("/api/agents/cost", _agent_costs)
    app.router.add_get("/api/agents/{id}", _agent)
    app.router.add_get("/api/agents/{id}/transcript", _transcript)
    app.router.add_get("/api/agents/{id}/milestones", _milestones)
    app.router.add_get("/api/agents/{id}/stream", _transcript_stream)
    app.router.add_get("/api/attention", _attention)
    app.router.add_get("/api/waiting", _waiting)
    app.router.add_get("/api/documents", _documents)
    app.router.add_get("/api/documents/{id}", _document)
    app.router.add_get("/api/desk", _desk)
    app.router.add_get("/api/host", _host)
    app.router.add_get("/api/client", _client)
    app.router.add_get("/api/system", _system)
    app.router.add_get("/api/gate-jobs", _gate_jobs)
    app.router.add_get("/api/machine/metrics/stream", _metrics_stream)
    app.router.add_get("/api/events", _events)
    app.router.add_route("*", "/api/hosts/{name}/{rest:.+}", _host_scoped)
    app.router.add_get("/api/live-feedback", _live_feedback_socket)
    app.router.add_post("/api/agents/{id}/{action}", _agent_command)
    app.router.add_post("/api/tasks/{project}/{id}/launch", _launch)
    app.router.add_post("/api/tasks/{project}/{id}/status", _set_status)
    app.router.add_patch("/api/tasks/{project}/{id}", _update_task)
    app.router.add_post("/api/tasks/{project}/{id}/rename", _rename_task)
    app.router.add_delete("/api/tasks/{project}/{id}", _delete_task)
    app.router.add_put("/api/tasks/{project}/{id}/pr", _register_pr)
    app.router.add_delete("/api/tasks/{project}/{id}/pr", _withdraw_pr)
    app.router.add_post("/api/tasks/{project}/{id}/sessions", _add_session)
    app.router.add_get("/api/tasks/{project}/{id}/session-logs", _session_logs)
    app.router.add_put(
        "/api/tasks/{project}/{id}/session-logs/{session}", _store_session_log
    )
    app.router.add_put("/api/tasks/{project}/{id}/merge-request", _submit_merge_request)
    app.router.add_get("/api/tasks/{project}/{id}/merge-request", _read_merge_request)
    app.router.add_delete(
        "/api/tasks/{project}/{id}/merge-request", _withdraw_merge_request
    )
    app.router.add_post(
        "/api/tasks/{project}/{id}/merge-request/merge", _merge_merge_request
    )
    app.router.add_post(
        "/api/tasks/{project}/{id}/merge-request/rebase", _rebase_merge_request
    )
    app.router.add_post(
        "/api/tasks/{project}/{id}/merge-request/retry", _retry_merge_request
    )
    app.router.add_post("/api/agents", _start_free_agent)
    app.router.add_post("/api/foreman", _start_foreman)
    app.router.add_post("/api/worktrees/refresh", _refresh_worktrees)
    app.router.add_post("/api/worktrees/{id}/close", _close_worktree)
    app.router.add_post("/api/worktrees/{id}/force-close", _force_close_worktree)
    app.router.add_post("/api/worktrees/{id}/trash", _trash_worktree)
    app.router.add_post("/api/worktrees/{id}/sync", _sync_worktree)
    app.router.add_post("/api/worktrees/{id}/merge-pr", _merge_worktree_pr)
    app.router.add_post("/api/worktrees/{id}/auto-merge", _auto_merge_worktree_pr)
    app.router.add_post("/api/worktrees/{id}/env", _env_worktree)
    app.router.add_post("/api/worktrees/{id}/terminal", _create_worktree_terminal)
    app.router.add_post("/api/worktrees/{id}/comments", _comment_on_changes)
    app.router.add_post("/api/terminals", _create_ssh_terminal)
    app.router.add_post(
        "/api/worktrees/{id}/live-feedback/{service}/params", _set_feedback_params
    )
    app.router.add_delete("/api/worktrees/{id}", _remove_worktree)
    app.router.add_get("/api/operations", _operations)
    app.router.add_get("/api/operations/{id}/log", _operation_log)
    app.router.add_post("/api/operations/{id}/seen", _mark_seen)
    app.router.add_post("/api/operations/{id}/retry", _retry_operation)
    app.router.add_post("/api/tasks/infer", _infer_task)
    app.router.add_post("/api/tasks", _create_task)
    app.router.add_post("/api/projects", _add_project)
    app.router.add_post("/api/self/update", _self_update)
    app.router.add_post("/api/tasks/promote", _promote_tasks)
    app.router.add_post("/api/tasks/load-many", _load_many_tasks)
    app.router.add_get("/api/linear/issues", _linear_issues)
    app.router.add_post("/api/linear/tasks", _linear_plan)
    app.router.add_post("/api/attachments", _upload_attachment)
    app.router.add_get("/api/push/key", _push_key)
    app.router.add_put("/api/push/devices/{id}", _save_push_device)
    app.router.add_get("/api/push/devices/{id}", _push_device)
    app.router.add_delete("/api/push/devices/{id}", _delete_push_device)
    app.router.add_post("/api/push/devices/{id}/test", _test_push_device)
    app.router.add_put("/api/push/presence/{id}", _push_presence)
    app.router.add_get("/api/voice", _voice)
    app.router.add_post("/api/perf", _perf)
    app.router.add_post("/api/voice/transcription", _voice_transcription)
    app.router.add_post("/api/voice/speech", _voice_speech)
    app.router.add_get("/api/attachments/{project}/{bucket}/{name}", _serve_attachment)
    app.router.add_get("/api/files/{id}", _serve_file)
    app.router.add_post("/api/desk", _desk_add)
    app.router.add_post("/api/logins", _raise_login)
    app.router.add_delete("/api/logins/{id}", _clear_login)
    app.router.add_delete("/api/desk/{desk_id:.+}", _desk_remove)
    app.router.add_post("/api/desk/{desk_id:.+}/dismiss", _dismiss)
    app.router.add_post("/api/documents/{id}/approve", _approve_document)
    app.router.add_post("/api/documents/{id}/link", _link_document)
    app.router.add_post("/api/documents/{id}/unlink", _unlink_document)
    app.router.add_post("/api/documents/{id}/archive", _archive_document)
    app.router.add_post("/api/documents/{id}/unarchive", _unarchive_document)
    app.router.add_post("/api/documents/{id}/request-changes", _request_changes)
    app.router.add_post("/api/documents/{id}/dismiss-review", _dismiss_review)
    for method, path in _NOT_IMPLEMENTED:
        app.router.add_route(method, path, _not_implemented)
    if web_root is not None:
        # Last, so every /api route above matches first.
        app.router.add_get("/{path:.*}", _web_handler(web_root.resolve()))
    return app


#: Vite names each file under here by its content hash, so it never changes.
ASSETS_DIR = "assets"


def _web_handler(root: Path) -> Handler:
    """Serve a file of the built UI, or ``index.html`` for any other path.

    See docs/dev/orchestrator-server.md, "The built UI".
    """
    index = root / "index.html"

    async def handler(request: web.Request) -> web.StreamResponse:
        path = request.match_info["path"]
        if path == "api" or path.startswith("api/"):
            raise web.HTTPNotFound()
        found = (root / path).resolve()
        if not (found.is_file() and found.is_relative_to(root)):
            if path.startswith(f"{ASSETS_DIR}/"):
                # An old release's chunk: HTML in its place breaks the module load.
                raise web.HTTPNotFound()
            found = index
        response = web.FileResponse(found)
        # aiohttp sends a `.br` or `.gz` sibling when the browser accepts it.
        response.headers["Vary"] = "Accept-Encoding"
        # A file without a hash in its name, the index above all, can change
        # with a release, so a browser must revalidate it.
        response.headers["Cache-Control"] = (
            "public, max-age=31536000, immutable"
            if found.is_relative_to(root / ASSETS_DIR)
            else "no-cache"
        )
        return response

    return handler


#: Routes the UI has controls for and this server does not serve.
_NOT_IMPLEMENTED = (("POST", "/api/shaping"),)


# -- errors --


@web.middleware
async def _json_errors(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Every refusal aiohttp raises itself — no route, wrong method — as JSON."""
    try:
        return await handler(request)
    except web.HTTPException as exc:
        if exc.status < 400:
            raise
        code = CODE_FOR_STATUS.get(exc.status, "invalid")
        body = {"error": {"code": code, "message": exc.reason or exc.text or ""}}
        return web.json_response(body, status=exc.status)


#: Methods that change nothing, which a page on another site may send.
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


@web.middleware
async def _audit(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Write one **Audit record** for each state-changing ``/api/`` request, refusals included.

    See "Audit log" in ``docs/dev/orchestrator-server.md``.
    """
    audit = request.app[ORCH].audit
    if (
        audit is None
        or request.method in _SAFE_METHODS
        or not request.path.startswith("/api/")
    ):
        return await handler(request)
    note: dict[str, Any] = {}
    request[AUDIT_NOTE] = note
    status: int | None = 500
    try:
        response = await handler(request)
        status = response.status
        return response
    except web.HTTPException as exc:
        status = exc.status
        raise
    except asyncio.CancelledError:
        # The client hung up. The action may still have run, so no status.
        status = None
        raise
    finally:
        resource = request.match_info.route.resource
        headers = request.headers
        audit.write(
            {
                "source": "http",
                "method": request.method,
                "path": request.path,
                "route": resource.canonical if resource is not None else None,
                "params": dict(request.match_info),
                "peer": request.remote,
                "forwardedFor": headers.get("X-Forwarded-For"),
                "userAgent": headers.get("User-Agent"),
                "origin": headers.get("Origin"),
                "status": status,
                **note,
            }
        )


@web.middleware
async def _same_origin(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Refuse a state-changing ``/api`` request from a page on another site.

    A browser always names the page's origin; a parent server that forwards
    a request, and the CLI, send none. See "Same origin" in
    ``docs/dev/remote-hosts.md``. The scheme is not compared: the UI's dev
    server serves HTTPS and proxies to this server over HTTP.
    """
    origin = request.headers.get("Origin")
    if (
        origin is not None
        and request.method not in _SAFE_METHODS
        and request.path.startswith("/api/")
        and URL(origin).raw_authority != request.host
    ):
        return error_response("forbidden", f"{origin} is not this server's origin")
    return await handler(request)


#: The routes whose ``{id}`` may name an entity a **Remote host** owns. A
#: route under one of them is included. A desk id is never one.
HOST_OWNED_ROUTES = (
    "/api/agents/{id}",
    "/api/documents/{id}",
    "/api/files/{id}",
    "/api/operations/{id}",
    "/api/worktrees/{id}",
)

#: The routes whose bare ``{id}`` reads as one of this server's own ids: a
#: CLI that names a worktree or an agent bare still reaches it.
RESOLVED_ROUTES = ("/api/agents/{id}", "/api/worktrees/{id}")

#: Routes under ``HOST_OWNED_ROUTES`` that this server answers itself. A
#: terminal opens on the browser's machine, which the owner cannot see.
ANSWERED_HERE = ("/api/worktrees/{id}/terminal",)


def _under(canonical: str, templates: tuple[str, ...]) -> bool:
    return any(canonical == t or canonical.startswith(f"{t}/") for t in templates)


@web.middleware
async def _host_owned(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Send a request for a host-owned id to that host, unchanged.

    See "Merge and dispatch" in ``docs/dev/remote-hosts.md``. An offline host
    answers ``unreachable`` at once.
    """
    resource = request.match_info.route.resource
    canonical = resource.canonical if resource is not None else ""
    entity_id = request.match_info.get("id", "")
    if not entity_id or not _under(canonical, HOST_OWNED_ROUTES):
        return await handler(request)
    orch = request.app[ORCH]
    owner = owner_of(entity_id)
    forward = owner != orch.ids.prefix and canonical not in ANSWERED_HERE
    remote = orch.remote_hosts.get(owner) if forward else None
    if remote is not None:
        audit_note(request, forwardedTo=owner)
        try:
            return await remote.forward(request)
        except HostUnreachable as exc:
            return error_response("unreachable", str(exc))
    if not owner and _under(canonical, RESOLVED_ROUTES):
        request.match_info["id"] = orch.ids.resolve(entity_id)
    return await handler(request)


#: The routes a browser may reach on a named **Remote host**, as
#: ``/api/hosts/{name}/{rest}``: each ``(method, rest)`` answers as
#: ``/api/{rest}`` on the host. Add a route only when it means the same on the
#: host as here. See "By name" in ``docs/dev/remote-hosts.md``.
HOST_SCOPED_ROUTES = (
    ("GET", "system"),
    ("POST", "self/update"),
    ("GET", "machine/metrics/stream"),
)


async def _host_scoped(request: web.Request) -> web.StreamResponse:
    """Send ``/api/hosts/{name}/{rest}`` to ``/api/{rest}`` on the named host."""
    name = request.match_info["name"]
    rest = request.match_info["rest"]
    remote = request.app[ORCH].remote_hosts.get(name)
    if remote is None:
        return error_response("unknown_id", f"No remote host {name}")
    if (request.method, rest) not in HOST_SCOPED_ROUTES:
        return error_response(
            "unknown_id", f"{request.method} {rest} is not served for a remote host"
        )
    try:
        return await remote.forward(request, path=f"/api/{rest}")
    except HostUnreachable as exc:
        return error_response("unreachable", str(exc))


async def _not_implemented(request: web.Request) -> web.Response:
    return error_response(
        "not_implemented", f"{request.method} {request.path} is not implemented yet"
    )


# -- reads --


async def _ready(request: web.Request) -> Orchestrator:
    """The orchestrator, once its first source reads have finished."""
    orch = request.app[ORCH]
    await orch.ready.wait()
    return orch


async def _ready_with_tasks(request: web.Request) -> Orchestrator:
    """The orchestrator, with every task write so far in its world.

    Some ``mael task`` commands still write the notebook directly, and the
    next one may read through here at once: ``run`` then ``status done``. A
    read that waited for the poll would answer from before the write. The refresh costs one revision query when nothing moved.
    """
    orch = await _ready(request)
    await orch.refresh_tasks()
    return orch


async def _projects(request: web.Request) -> web.Response:
    orch = await _ready(request)
    return web.json_response({"projects": list(orch.world["projects"].values())})


async def _worktrees(request: web.Request) -> web.Response:
    """The world's projects and worktrees, read again first if they are old.

    ``max_age`` (seconds) is for a one-shot reader such as ``mael list``. When
    no read of every branch finished within it, the route makes one before it
    answers. A poll asks GitHub about the desk's branches only, and a list
    shows every branch, so a branch off the desk would otherwise show an old
    PR state, or none.
    """
    orch = await _ready(request)
    max_age = request.query.get("max_age")
    if max_age is not None:
        try:
            age = float(max_age)
        except ValueError:
            age = math.nan
        if not math.isfinite(age) or age < 0:
            return error_response("invalid", "max_age is a number of seconds")
        if not orch.every_branch_read_within(age):
            await orch.refresh_now(every_branch_within=age)
    return web.json_response(
        {
            "projects": list(orch.world["projects"].values()),
            "worktrees": list(orch.world["worktrees"].values()),
        }
    )


def _open_worktree_path(orch: Orchestrator, worktree_id: str) -> Path | None:
    """The path of an open worktree the world holds, else ``None``."""
    row = orch.world["worktrees"].get(worktree_id)
    if row is None or row["isClosed"]:
        return None
    return Path(row["path"])


def _main_worktree_path(orch: Orchestrator, project: str) -> Path | None:
    """A project's ``_main`` path; ``None`` for a project the world lacks, or with no ``_main``."""
    if project not in orch.world["projects"]:
        return None
    path = orch.projects_dir / project / MAIN_WORKTREE_FOLDER
    return path if path.is_dir() else None


async def _project_docs(request: web.Request) -> web.Response:
    """A project's **Project docs**: the Doc sections of ``_main`` at HEAD."""
    orch = await _ready(request)
    project = request.match_info["id"]
    path = _main_worktree_path(orch, project)
    if path is None:
        return error_response("unknown_id", f"No project {project}")
    try:
        docs: ProjectDocs = {"sections": await read_project_docs(path)}
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    return web.json_response(docs)


async def _project_doc_file(request: web.Request) -> web.Response:
    """One file of ``_main`` at HEAD, whole: the doc the Docs tab renders."""
    orch = await _ready(request)
    project = request.match_info["id"]
    path = _main_worktree_path(orch, project)
    if path is None:
        return error_response("unknown_id", f"No project {project}")
    file = request.query.get("path", "")
    if not file:
        return error_response("invalid", "Name a path")
    try:
        head = await read_head_file(path, file)
    except BadPath as exc:
        return error_response("invalid", f"Path {exc} is outside the project")
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    if head is None:
        return error_response("unknown_id", f"No file {file} on main")
    return web.json_response(
        {"path": file, "text": head.text, "truncated": head.truncated}
    )


async def _project_doc_raw(request: web.Request) -> web.Response:
    """One file of ``_main`` at HEAD, as its bytes: an image a doc draws."""
    orch = await _ready(request)
    project = request.match_info["id"]
    path = _main_worktree_path(orch, project)
    if path is None:
        return error_response("unknown_id", f"No project {project}")
    file = request.query.get("path", "")
    if not file:
        return error_response("invalid", "Name a path")
    try:
        data = await read_head_bytes(path, file)
    except BadPath as exc:
        return error_response("invalid", f"Path {exc} is outside the project")
    except FileTooLarge:
        return error_response("invalid", f"{file} is too large to show")
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    if data is None:
        return error_response("unknown_id", f"No file {file} on main")
    content_type = mimetypes.guess_type(file)[0] or "application/octet-stream"
    return web.Response(body=data, content_type=content_type, headers=_RAW_HEADERS)


async def _worktree_changes(request: web.Request) -> web.Response:
    """A worktree's dirty files and branch commits, read from git now."""
    orch = await _ready(request)
    worktree_id = request.match_info["id"]
    path = _open_worktree_path(orch, worktree_id)
    if path is None:
        return error_response("unknown_id", f"No open worktree {worktree_id}")
    try:
        return web.json_response(await list_changes(path))
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)


async def _worktree_diff(request: web.Request) -> web.Response:
    """One rev's diff: ``uncommitted``, ``branch``, or a commit on the branch."""
    orch = await _ready(request)
    worktree_id = request.match_info["id"]
    path = _open_worktree_path(orch, worktree_id)
    if path is None:
        return error_response("unknown_id", f"No open worktree {worktree_id}")
    rev = request.query.get("rev", "")
    if not rev:
        return error_response("invalid", "Name a rev: uncommitted, branch or a sha")
    try:
        files = await read_diff(path, rev, orch.language_servers.servers)
    except UnknownRev:
        return error_response("unknown_id", f"No rev {rev} on this branch")
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    config_groups = await asyncio.to_thread(read_diff_groups, path)
    groups = group_files([f["path"] for f in files], config_groups)
    # A branch diff runs to megabytes, so it is dumped off the loop.
    body = await asyncio.to_thread(
        _dumps_by_item, {"rev": rev, "groups": groups}, "files", files
    )
    return web.json_response(text=body)


async def _worktree_file(request: web.Request) -> web.Response:
    """One file whole, on each side of a rev, for the Rendered view."""
    orch = await _ready(request)
    worktree_id = request.match_info["id"]
    path = _open_worktree_path(orch, worktree_id)
    if path is None:
        return error_response("unknown_id", f"No open worktree {worktree_id}")
    rev = request.query.get("rev", "")
    file = request.query.get("path", "")
    if not rev or not file:
        return error_response("invalid", "Name a rev and a path")
    try:
        versions = await read_file_versions(
            path, rev, file, request.query.get("oldPath") or None
        )
    except BadPath as exc:
        return error_response("invalid", f"Path {exc} is outside the worktree")
    except UnknownRev:
        return error_response("unknown_id", f"No rev {rev} on this branch")
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    return web.json_response(versions)


async def _worktree_tree(request: web.Request) -> web.Response:
    """Every file path on the new side of a rev, for the file list's All view."""
    orch = await _ready(request)
    worktree_id = request.match_info["id"]
    path = _open_worktree_path(orch, worktree_id)
    if path is None:
        return error_response("unknown_id", f"No open worktree {worktree_id}")
    rev = request.query.get("rev", "")
    if not rev:
        return error_response("invalid", "Name a rev: uncommitted, branch or a sha")
    try:
        files = await list_files(path, rev)
    except UnknownRev:
        return error_response("unknown_id", f"No rev {rev} on this branch")
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    return web.json_response(files)


async def _worktree_excerpt(request: web.Request) -> web.Response:
    """Lines of one file on the new side of a rev: a pin's lines."""
    orch = await _ready(request)
    worktree_id = request.match_info["id"]
    path = _open_worktree_path(orch, worktree_id)
    if path is None:
        return error_response("unknown_id", f"No open worktree {worktree_id}")
    rev = request.query.get("rev", "")
    file = request.query.get("path", "")
    if not rev or not file:
        return error_response("invalid", "Name a rev and a path")
    try:
        start, end = (
            int(request.query[k]) if request.query.get(k) else None
            for k in ("start", "end")
        )
    except ValueError:
        return error_response("invalid", "start and end are line numbers")
    try:
        excerpt = await read_excerpt(
            path, rev, file, start, end, orch.language_servers.servers
        )
    except BadPath as exc:
        return error_response("invalid", f"Path {exc} is outside the worktree")
    except UnknownRev:
        return error_response("unknown_id", f"No rev {rev} on this branch")
    except NoSuchFile:
        return error_response("unknown_id", f"No file {file} at {rev}")
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    return web.json_response(excerpt)


async def _worktree_definition(request: web.Request) -> web.Response:
    """Where the name at one position of a file on the new side of a rev is defined."""
    orch = await _ready(request)
    worktree_id = request.match_info["id"]
    path = _open_worktree_path(orch, worktree_id)
    if path is None:
        return error_response("unknown_id", f"No open worktree {worktree_id}")
    rev = request.query.get("rev", "")
    file = request.query.get("path", "")
    if not rev or not file:
        return error_response("invalid", "Name a rev and a path")
    try:
        line, character = (int(request.query[k]) for k in ("line", "character"))
    except (KeyError, ValueError):
        return error_response("invalid", "line and character are numbers")
    if line < 1 or character < 0:
        return error_response("invalid", "line counts from 1, character from 0")
    try:
        definition = await orch.language_servers.definition(
            worktree_id, path, rev, file, line, character
        )
    except BadPath as exc:
        return error_response("invalid", f"Path {exc} is outside the worktree")
    except UnknownRev:
        return error_response("unknown_id", f"No rev {rev} on this branch")
    except LspError as exc:
        return error_response("language_server_failed", str(exc))
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    return web.json_response(definition)


#: A worktree's file is anyone's content. An SVG opened on its own would run
#: its script on the orchestrator's origin, so the reply is a sandbox.
_RAW_HEADERS = {
    "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
}


async def _worktree_raw(request: web.Request) -> web.Response:
    """One side of one file of a rev, as its bytes: an image the Rendered view draws."""
    orch = await _ready(request)
    worktree_id = request.match_info["id"]
    path = _open_worktree_path(orch, worktree_id)
    if path is None:
        return error_response("unknown_id", f"No open worktree {worktree_id}")
    rev = request.query.get("rev", "")
    file = request.query.get("path", "")
    side = request.query.get("side", "")
    if not rev or not file or (side != "old" and side != "new"):
        return error_response("invalid", "Name a rev, a path and a side: old or new")
    try:
        data = await read_file_bytes(
            path, rev, file, side, request.query.get("oldPath") or None
        )
    except BadPath as exc:
        return error_response("invalid", f"Path {exc} is outside the worktree")
    except UnknownRev:
        return error_response("unknown_id", f"No rev {rev} on this branch")
    except FileTooLarge:
        return error_response(
            "invalid", f"The {side} side of {file} is too large to show"
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        return _git_failed(exc)
    if data is None:
        return error_response("unknown_id", f"No {side} side of {file} at {rev}")
    content_type = mimetypes.guess_type(file)[0] or "application/octet-stream"
    return web.Response(body=data, content_type=content_type, headers=_RAW_HEADERS)


def _dumps_by_item(head: dict[str, Any], key: str, items: list[Any]) -> str:
    """The JSON of ``{**head, key: items}``, dumped one item per call.

    One call per item lets the GIL pass between items, so the loop waits for
    one item at most. See "Loop stalls" in docs/dev/orchestrator-server.md.
    """
    parts = ", ".join(json.dumps(item) for item in items)
    opening = json.dumps(head)[:-1] + (", " if head else "")
    return f"{opening}{json.dumps(key)}: [{parts}]}}"


def _git_failed(exc: OSError | subprocess.CalledProcessError) -> web.Response:
    """A git read that failed, as an error rather than a clean worktree."""
    detail = exc.stderr if isinstance(exc, subprocess.CalledProcessError) else exc
    return error_response("invalid", f"git could not read the worktree: {detail}")


async def _tasks(request: web.Request) -> web.Response:
    """Every task in every project as a slim row; the ETag answers 304.

    The client holds every row and filters in memory. The one filter is
    ``?ids=``, which answers only the named rows, with no ETag.
    """
    orch = await _ready_with_tasks(request)
    ids = _requested_ids(request)
    if ids is not None:
        rows = [task_row(t) for t in _pick(orch.world["tasks"], ids)]
        return web.json_response({"tasks": rows})
    etag = f'"{orch.epoch}-{orch.task_revision}"'
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers={"ETag": etag})
    rows = [task_row(task) for task in orch.world["tasks"].values()]
    return web.json_response({"tasks": rows}, headers={"ETag": etag})


def _requested_ids(request: web.Request) -> set[str] | None:
    """The ids of a list read's ``?ids=a,b``, or None when the read wants the whole list.

    The raw query is split before each id is decoded, so an id may hold an encoded comma.
    """
    for pair in request.rel_url.raw_query_string.split("&"):
        name, _, value = pair.partition("=")
        if name == "ids":
            return {unquote(part) for part in value.split(",") if part}
    return None


def _pick(table: dict[str, Any], ids: set[str] | None) -> list[Any]:
    """The rows of ``table`` that ``ids`` names, or every row when ``ids`` is None."""
    if ids is None:
        return list(table.values())
    return [row for row_id, row in table.items() if row_id in ids]


async def _search_tasks(request: web.Request) -> web.Response:
    """The slim rows of the tasks, in every project, whose title or content holds ``q``."""
    orch = await _ready_with_tasks(request)
    text = request.query.get("q", "").strip().casefold()
    if not text:
        return error_response("invalid", "q is the text to search for")
    rows = [
        task_row(task)
        for task in orch.world["tasks"].values()
        if text in task["title"].casefold() or text in task["content"].casefold()
    ]
    return web.json_response({"tasks": rows})


async def _task(request: web.Request) -> web.Response:
    orch = await _ready_with_tasks(request)
    task_id = f"{request.match_info['project']}/{request.match_info['id']}"
    task = orch.world["tasks"].get(task_id)
    if task is None:
        return error_response("unknown_id", f"No task {task_id}")
    from mael_domain.attachments import attachment_urls

    # `content` holds refs the agent reads and an edit saves back;
    # `displayContent` is the same text with refs the browser can fetch.
    detail: TaskDetail = {
        **task,
        "displayContent": attachment_urls(task["content"], task["project"]),
    }
    return web.json_response(detail)


async def _task_documents(request: web.Request) -> web.Response:
    """``{owned, linked}``: the Task documents of one task."""
    orch = await _ready_with_tasks(request)
    task_id = _task_id(request)
    if task_id not in orch.world["tasks"]:
        return error_response("unknown_id", f"No task {task_id}")
    return web.json_response(await orch.task_documents_of(task_id))


async def _task_document(request: web.Request) -> web.Response:
    """One Task document, by ``?ref=<project>:<task-id>:<name>[@v<n>]``."""
    orch = await _ready(request)
    ref = request.query.get("ref", "")
    try:
        return web.json_response(await orch.task_document(ref))
    except task_documents.TaskDocumentError as exc:
        refusal = task_document_refusal(exc)["error"]
        return error_response(refusal["code"], refusal["message"])


async def _add_task_document(request: web.Request) -> web.StreamResponse:
    """Add a version to one of the task's documents: ``{name, kind, role, title, body}``."""
    task_id = _task_id(request)
    return await _command(
        request, lambda body: {**body, "type": "taskDocument.add", "taskId": task_id}
    )


async def _store_presented_document(request: web.Request) -> web.Response:
    """Store a document a **Delegated agent** presented on a **Remote host**.

    The host calls it through its **Task home**. See "A delegated agent's
    document on the parent" in ``docs/dev/orchestrator-server.md``.
    """
    orch = await _ready_with_tasks(request)
    task_id = _task_id(request)
    if task_id not in orch.world["tasks"]:
        return error_response("unknown_id", f"No task {task_id}")
    try:
        body = await read_body(request)
        return web.json_response(await orch.store_presented(task_id, body))
    except BadBody as exc:
        return error_response("invalid", str(exc))
    except task_documents.TaskDocumentError as exc:
        refusal = task_document_refusal(exc)["error"]
        return error_response(refusal["code"], refusal["message"])


async def _link_task_document(request: web.Request) -> web.StreamResponse:
    """Link ``taskId`` to ``ref``: ``{ref, taskId}``."""
    return await _command(request, lambda body: {**body, "type": "taskDocument.link"})


async def _unlink_task_document(request: web.Request) -> web.StreamResponse:
    return await _command(request, lambda body: {**body, "type": "taskDocument.unlink"})


async def _archive_task_document(request: web.Request) -> web.StreamResponse:
    """Archive ``ref``: ``{ref, by?}``. ``by`` is the asking task, when one asks."""
    return await _command(
        request,
        lambda body: {**body, "type": "taskDocument.archive", "archived": True},
    )


async def _unarchive_task_document(request: web.Request) -> web.StreamResponse:
    return await _command(
        request,
        lambda body: {**body, "type": "taskDocument.archive", "archived": False},
    )


async def _task_markdown(request: web.Request) -> web.Response:
    """``{markdown, updated}``: the task as the Task tracker renders it.

    For ``mael task read``, and for ``mael task edit``, which sends ``updated`` back.
    """
    orch = await _ready(request)
    task_id = _task_id(request)
    markdown = await orch.task_markdown(task_id)
    if markdown is None:
        return error_response("unknown_id", f"No task {task_id}")
    return web.json_response(markdown)


async def _write_task_markdown(request: web.Request) -> web.StreamResponse:
    """Save a task from its whole text: ``{markdown, updated}``. The reply is ``{changed}``.

    ``updated`` is the time the text was read at. A task that changed since
    then answers ``stale_version``.
    """
    task_id = _task_id(request)
    await _ready_with_tasks(request)
    return await _command(
        request,
        lambda body: {
            "type": "task.writeMarkdown",
            "taskId": task_id,
            "markdown": body.get("markdown"),
            "updated": body.get("updated"),
            **_sender(body),
        },
    )


async def _task_prompt(request: web.Request) -> web.Response:
    """``{prompt}``: the first prompt of the task's session, for ``mael task prompt``."""
    orch = await _ready(request)
    task_id = _task_id(request)
    prompt = await orch.task_prompt(task_id)
    if prompt is None:
        return error_response("unknown_id", f"No task {task_id}")
    return web.json_response({"prompt": prompt})


async def _log_task(request: web.Request) -> web.StreamResponse:
    """Append ``{message}`` to the task's log."""
    task_id = _task_id(request)
    await _ready_with_tasks(request)
    return await _command(
        request,
        lambda body: {
            "type": "task.log",
            "taskId": task_id,
            "message": body.get("message"),
        },
    )


async def _next_task(request: web.Request) -> web.Response:
    """``{taskId}``: the next task to work on in ``?project=``, or ``null``.

    ``branch`` names the branch whose task comes first. With ``strict``, only
    a task on that branch is taken. ``parent`` keeps to the children of one task.
    """
    orch = await _ready(request)
    project = request.query.get("project", "")
    if not project:
        return error_response("invalid", "project is the project to choose in")
    task_id = await orch.next_task(
        project,
        parent=request.query.get("parent") or None,
        branch=request.query.get("branch") or None,
        fallback=request.query.get("strict") != "1",
    )
    reply: NextTask = {"taskId": task_id}
    return web.json_response(reply)


async def _comms(request: web.Request) -> web.Response:
    """Every comm, open and closed; the ETag answers 304, as for the tasks."""
    orch = await _ready(request)
    ids = _requested_ids(request)
    if ids is not None:
        rows = _pick(orch.world["comms"], ids)
        return web.json_response({"comms": rows})
    etag = f'"{orch.epoch}-{orch.comm_revision}"'
    if request.headers.get("If-None-Match") == etag:
        return web.Response(status=304, headers={"ETag": etag})
    return web.json_response(
        {"comms": list(orch.world["comms"].values())}, headers={"ETag": etag}
    )


async def _comm(request: web.Request) -> web.Response:
    orch = await _ready(request)
    comm_id = request.match_info["id"]
    comm = orch.world["comms"].get(comm_id)
    if comm is None:
        return error_response("unknown_id", f"No comm {comm_id}")
    return web.json_response(comm)


async def _comm_landings(request: web.Request) -> web.Response:
    """The table ``mael comms landings`` prints: ``{columns, rows}``.

    Each followed task and its deploy states. With ``?since=``, a UTC ISO
    time, the steps recorded after it.
    """
    orch = await _ready(request)
    since = request.query.get("since") or None
    if since is not None:
        try:
            datetime.fromisoformat(since)
        except ValueError:
            return error_response("invalid", "since is an ISO time")
    return web.json_response(await landing_table(orch.landings, since))


async def _wiki_pages(request: web.Request) -> web.Response:
    """``{pages}``: each page of the Wiki and its description, sorted by path."""
    orch = await _ready(request)
    pages: list[WikiPageRow] = [
        {"path": page.path, "description": page.description}
        for page in await wiki.list_pages(orch.wiki)
    ]
    return web.json_response({"pages": pages})


async def _wiki_page(request: web.Request) -> web.Response:
    """``{content}``: the raw text of one page of the Wiki."""
    orch = await _ready(request)
    page = request.match_info["page"]
    try:
        return web.json_response({"content": await wiki.read_page(orch.wiki, page)})
    except KeyError:
        return error_response("unknown_id", f"No wiki page {page}")
    except ValueError as exc:
        return error_response("invalid", str(exc))


async def _write_wiki_page(request: web.Request) -> web.Response:
    """Write ``{content}`` as the whole of one page. The reply is ``{path}``."""
    orch = await _ready(request)
    try:
        body = await read_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    content = body.get("content")
    if not isinstance(content, str):
        return error_response("invalid", "content is the whole page, as text")
    try:
        path = await wiki.write_page(orch.wiki, request.match_info["page"], content)
    except ValueError as exc:
        return error_response("invalid", str(exc))
    return web.json_response({"path": path})


async def _agents(request: web.Request) -> web.Response:
    orch = await _ready(request)
    rows = _pick(orch.world["agents"], _requested_ids(request))
    return web.json_response({"agents": rows})


async def _agent(request: web.Request) -> web.Response:
    """One agent, plus ``pendingRequests``: what it waits on, so a decision renders alone."""
    orch = await _ready(request)
    agent_id = request.match_info["id"]
    agent = orch.world["agents"].get(agent_id)
    if agent is None:
        return error_response("unknown_id", f"No agent {agent_id}")
    return web.json_response(
        {**agent, "pendingRequests": orch.pending_requests(agent_id)}
    )


async def _milestones(request: web.Request) -> web.Response:
    """One agent's stages and what each cost — the ledger, not the transcript.

    The card reads this rather than scanning its transcript for bars: a
    restarted server keeps the ledger and drops the transcript, and the
    daemon's window rolls the older items away in a long run.

    Served through ``build_cost_report``, which ``mael agent cost`` also
    prints, so the page and the terminal read one report. An agent that
    reached no stage gets that report with no stages, rather than a 404: an
    empty ledger is not an unknown agent, and the card draws nothing for it.
    """
    orch = await _ready(request)
    agent_id = request.match_info["id"]
    reports = build_cost_report(await orch.milestones.list(agent_id))
    return web.json_response(reports[0] if reports else empty_cost_report(agent_id))


async def _agent_costs(request: web.Request) -> web.Response:
    """``{agents}``: the cost report ``mael agent cost`` prints.

    Each agent in the ledger, or the one that ``?agent=`` names. An agent with
    no stage is not in the report.
    """
    orch = await _ready(request)
    rows = await orch.milestones.list(request.query.get("agent", ""))
    return web.json_response({"agents": build_cost_report(rows)})


async def _attention(request: web.Request) -> web.Response:
    orch = await _ready(request)
    items = list(orch.world["attention"].values())
    if request.query.get("open"):
        items = [item for item in items if item["clearedAt"] is None]
    return web.json_response({"attention": items})


async def _waiting(request: web.Request) -> web.Response:
    """Everything that waits on the user, in every project. See ``waiting.py``."""
    orch = await _ready(request)
    return web.json_response(waiting_on_user(orch.world))


async def _documents(request: web.Request) -> web.Response:
    orch = await _ready(request)
    documents = _pick(orch.world["documents"], _requested_ids(request))
    rows = [document_row(d) for d in documents]
    return web.json_response({"documents": rows})


async def _document(request: web.Request) -> web.Response:
    """One document, at ``?version=<n>`` or as the world holds it."""
    orch = await _ready(request)
    document_id = request.match_info["id"]
    raw = request.query.get("version")
    if raw is not None and not raw.isdecimal():
        return error_response("invalid", f"version is a number: {raw!r}")
    version = int(raw) if raw is not None else None
    doc = await orch.document_detail(document_id, version)
    if doc is None:
        at = f" version {version}" if version is not None else ""
        return error_response("unknown_id", f"No document {document_id}{at}")
    return web.json_response(doc)


async def _desk(request: web.Request) -> web.Response:
    orch = await _ready(request)
    return web.json_response({"desk": list(orch.world["desk"].values())})


async def _host(request: web.Request) -> web.Response:
    """The agent host's reachability, or ``null`` before the first poll has settled.

    ``loop`` is the server's own health: the longest gap between two loop
    ticks, and when the last stall was seen. See ``loop_watch``.

    ``perfLog`` is whether the server keeps a **Perf log**. The UI reports its
    slow inputs when it is on.
    """
    orch = await _ready(request)
    return web.json_response(
        {
            "host": orch.world["host"].get(HOST_ID),
            "loop": orch.loop_watch.reading(),
            "perfLog": request.app[PERF_LOG] is not None,
        }
    )


async def _client_host(request: web.Request) -> str | None:
    """The host the browser is on: this server's id prefix, or a **Remote host**'s name.

    ``None`` for a browser on neither. See "Remote clients" in
    ``docs/dev/cmux.md``.
    """
    orch = request.app[ORCH]
    peer = request.remote
    sockname = (
        request.transport.get_extra_info("sockname") if request.transport else None
    )
    own = str(sockname[0]) if sockname else None
    if client_is_local(peer, own):
        return orch.ids.prefix
    host = await orch.client_host(peer)
    return host.name if host is not None else None


async def _client(request: web.Request) -> web.Response:
    """Where the browser is: ``local``, and the ``host`` it is on.

    ``host`` is this server's id prefix for a local browser, a **Remote
    host**'s name for a **Remote client**, and ``""`` for neither.
    """
    host = await _client_host(request)
    orch = request.app[ORCH]
    return web.json_response(
        {"local": host is not None and host == orch.ids.prefix, "host": host or ""}
    )


async def _system(request: web.Request) -> web.Response:
    """The install's paths, core plugin skills and release, for the Welcome dialog.

    Off the loop: it reads the core plugin's ``skills/`` dir and Claude's plugin list.
    """
    orch = request.app[ORCH]
    if orch.system is None:
        return await _not_implemented(request)
    paths = orch.system
    reply = await asyncio.get_running_loop().run_in_executor(None, system_reply, paths)
    return web.json_response(reply)


async def _gate_jobs(request: web.Request) -> web.Response:
    """Every queued or running gate job on the machine, as last read from tangier."""
    orch = await _ready(request)
    return web.json_response({"gateJobs": list(orch.world["gateJobs"].values())})


# -- commands --


async def _command(
    request: web.Request,
    build: Callable[[dict[str, Any]], dict],
    *,
    status: int | Callable[[dict[str, Any]], int] = 200,
):
    """Run the command ``build`` makes of the body, and answer its reply.

    The command dict is what the world socket carried, so ``validate_command``
    and the host-refusal mapping apply unchanged. A refusal answers the code's
    status; a field the validator did not check being missing is the client's
    bug, answered as ``invalid``. ``status`` is the success status: ``202``
    for a command that starts an operation and answers before it ends. It may
    be read off the result, for a command that starts one only sometimes.
    """
    orch = await _ready(request)
    try:
        command = build(await read_body(request))
    except BadBody as exc:
        return error_response("invalid", str(exc))
    try:
        reply = await orch.handle_command(command)
    except (KeyError, TypeError, AttributeError, ValueError) as exc:
        # A field of the wrong shape past the validator, or a server fault:
        # the client hears the former, the log keeps the latter.
        log.exception("command %s failed", command.get("type"))
        return error_response("invalid", f"Malformed command: {exc!r}")
    if not reply["ok"]:
        error = dict(reply["error"])
        code = error.pop("code")
        return error_response(code, error.pop("message"), **error)
    result = reply["result"]
    if isinstance(result, dict) and "operationId" in result:
        audit_note(request, operationId=result["operationId"])
    return web.json_response(
        result, status=status(result) if callable(status) else status
    )


#: Each agent action: the command it makes, from the agent id and the body.
_AGENT_ACTIONS: dict[str, Callable[[str, dict[str, Any]], dict[str, Any]]] = {
    "approve": lambda agent_id, body: {
        "type": "agent.approve",
        "agentId": agent_id,
        "requestId": body.get("requestId"),
        **({"remember": True} if body.get("remember") is True else {}),
    },
    "deny": lambda agent_id, body: {
        "type": "agent.deny",
        "agentId": agent_id,
        "requestId": body.get("requestId"),
        **({"reason": body["reason"]} if "reason" in body else {}),
    },
    "answer": lambda agent_id, body: {
        "type": "agent.answer",
        "agentId": agent_id,
        "requestId": body.get("requestId"),
        **({"answers": body["answers"]} if "answers" in body else {}),
    },
    "say": lambda agent_id, body: {
        "type": "agent.say",
        "agentId": agent_id,
        **({"text": body["text"]} if "text" in body else {}),
        **({"attachments": body["attachments"]} if body.get("attachments") else {}),
        **({"compact": body["compact"]} if "compact" in body else {}),
    },
    "run": lambda agent_id, body: {
        "type": "agent.run",
        "agentId": agent_id,
        **({"command": body["command"]} if "command" in body else {}),
    },
    "set-mode": lambda agent_id, body: {
        "type": "agent.setMode",
        "agentId": agent_id,
        **({"mode": body["mode"]} if "mode" in body else {}),
    },
    "interrupt": lambda agent_id, body: {
        "type": "agent.interrupt",
        "agentId": agent_id,
    },
    "stop": lambda agent_id, body: {"type": "agent.stop", "agentId": agent_id},
    "resume": lambda agent_id, body: {
        "type": "agent.resume",
        "agentId": agent_id,
        **({"text": body["text"]} if "text" in body else {}),
        **({"compact": body["compact"]} if "compact" in body else {}),
        **({"attachments": body["attachments"]} if body.get("attachments") else {}),
    },
}


async def _agent_command(request: web.Request) -> web.StreamResponse:
    action = _AGENT_ACTIONS.get(request.match_info["action"])
    if action is None:
        raise web.HTTPNotFound(reason=f"No agent action {request.match_info['action']}")
    agent_id = request.match_info["id"]
    # Terminate and resume run as operations, and answer before they end.
    status = 202 if request.match_info["action"] in ("stop", "resume") else 200
    return await _command(request, lambda body: action(agent_id, body), status=status)


# -- attachments --


async def _upload_attachment(request: web.Request) -> web.Response:
    """Take one file and put it in its Bucket.

    Multipart, because the payload is bytes rather than JSON. The reply carries
    two refs and they are not interchangeable: ``markdown`` holds the portable
    ``{{MAEL_TASK_DIR}}`` token, which is what a task stores and what the agent
    later reads from disk, while ``url`` points at this server and is the only
    one a browser can fetch. ``kind`` says which ``markdown`` is: an image ref
    for an image, a link with the size in its label for any other file.
    """
    from mael_domain.attachments import (
        MAX_MEDIA_BYTES,
        attachment_url,
        file_label,
        markdown_link,
        markdown_ref,
        save_file,
    )

    try:
        reader = await request.multipart()
    except (ValueError, AssertionError) as exc:
        return error_response("invalid", f"Body is not multipart: {exc}")

    fields: dict[str, str] = {}
    filename = ""
    data = b""
    while True:
        part = await reader.next()
        if part is None:
            break
        # A nested multipart body is legal and is not something we accept: only
        # a leaf part carries bytes, so anything else is skipped.
        if not isinstance(part, BodyPartReader):
            continue
        name = part.name
        if name == "file":
            filename = part.filename or ""
            # Read in chunks and stop past the cap: a multi-GB drop must not
            # be held in memory only to be refused.
            chunks = bytearray()
            while chunk := await part.read_chunk():
                chunks += chunk
                if len(chunks) > MAX_MEDIA_BYTES:
                    return error_response(
                        "invalid", f"attachment is too large: limit {MAX_MEDIA_BYTES}"
                    )
            data = bytes(chunks)
        elif name in ("project", "bucket"):
            raw = await part.read(decode=False)
            fields[name] = raw.decode("utf-8", "replace")

    project = fields.get("project", "")
    bucket = fields.get("bucket", "")
    if not project or not bucket:
        return error_response("invalid", "An upload needs a project and a bucket")
    if not data:
        return error_response("invalid", "An upload needs a file")

    try:
        kind, token = await asyncio.to_thread(
            save_file, project, bucket, data, name=filename
        )
    except ValueError as exc:
        # The size caps and the name checks land here: the client sent
        # something this server will not store, and the message says which.
        return error_response("invalid", str(exc))

    name = token.rsplit("/", 1)[-1]
    markdown = (
        markdown_ref(filename or name, token)
        if kind == "image"
        else markdown_link(file_label(filename or name, len(data)), token)
    )
    return web.json_response(
        {
            "markdown": markdown,
            "url": attachment_url(project, bucket, name),
            "kind": kind,
        }
    )


async def _serve_attachment(request: web.Request) -> web.StreamResponse:
    """Serve one stored attachment back, so the browser can show it.

    :func:`~mael_domain.attachments.inline_media_type` decides inline or
    download. ``nosniff`` stops the browser from guessing a type.
    """
    from mael_domain.attachments import inline_media_type, resolve_attachment

    try:
        found = resolve_attachment(
            request.match_info["project"],
            request.match_info["bucket"],
            request.match_info["name"],
        )
    except ValueError as exc:
        # A name that is a path, not a filename. Refused rather than cleaned:
        # nothing legitimate sends one.
        return error_response("invalid", str(exc))
    except KeyError as exc:
        return error_response("unknown_id", str(exc))
    # The server's own origin may hold a sign-in, so a shown file must not run
    # script there.
    headers = {"X-Content-Type-Options": "nosniff", **_RAW_HEADERS}
    media_type = inline_media_type(found)
    if media_type is None:
        headers["Content-Type"] = "application/octet-stream"
        quoted = found.name.replace("\\", "_").replace('"', "_")
        headers["Content-Disposition"] = f'attachment; filename="{quoted}"'
    else:
        headers["Content-Type"] = media_type
    return web.FileResponse(found, headers=headers)


async def _serve_file(request: web.Request) -> web.StreamResponse:
    """Serve one file an agent showed, by the id that stands for it.

    The lookup is the whole authorisation step: nothing here parses or joins
    a path.
    """
    orch = await _ready(request)
    found = orch.files.resolve(request.match_info["id"])
    if found is None or not found.is_file():
        # A missing entry and a file since deleted read the same to the caller:
        # there is nothing to serve under that id.
        return error_response("unknown_id", "no such file")
    return web.FileResponse(found, headers=_RAW_HEADERS)


def _task_id(request: web.Request) -> str:
    return f"{request.match_info['project']}/{request.match_info['id']}"


async def _launch(request: web.Request) -> web.StreamResponse:
    """Launch a task. It opens a worktree, so it runs as an operation.

    ``host`` names a **Remote host** to delegate the launch to; none is here.
    ``newSession`` starts a **New session**, which may reopen a done task.
    """
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {
            "type": "agent.launch",
            "taskId": task_id,
            **({"model": body["model"]} if body.get("model") else {}),
            **({"host": body["host"]} if body.get("host") else {}),
            **({"newSession": True} if body.get("newSession") is True else {}),
        },
        status=202,
    )


async def _set_status(request: web.Request) -> web.StreamResponse:
    task_id = _task_id(request)
    await _ready_with_tasks(request)
    return await _command(
        request,
        lambda body: {
            "type": "task.setStatus",
            "taskId": task_id,
            "status": body.get("status"),
            **_sender(body),
        },
    )


async def _update_task(request: web.Request) -> web.StreamResponse:
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {
            "type": "task.update",
            "taskId": task_id,
            "fields": {k: v for k, v in body.items() if k != "session"},
            **_sender(body),
        },
    )


async def _rename_task(request: web.Request) -> web.StreamResponse:
    """Give a task a new bare id: ``{id}``. The reply is ``{taskId}``."""
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {"type": "task.rename", "taskId": task_id, "id": body.get("id")},
    )


def _sender(body: dict[str, Any]) -> dict[str, Any]:
    """The ``session`` that sent a task write, so its agent is not told the edit."""
    return {"session": body["session"]} if body.get("session") else {}


async def _delete_task(request: web.Request) -> web.StreamResponse:
    task_id = _task_id(request)
    return await _command(
        request, lambda _body: {"type": "task.delete", "taskId": task_id}
    )


async def _register_pr(request: web.Request) -> web.StreamResponse:
    """Add ``{number, url}`` to the task's PRs: a delegated agent's ``gh-pr`` link."""
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {
            "type": "task.registerPr",
            "taskId": task_id,
            "number": body.get("number"),
            "url": body.get("url"),
        },
    )


async def _add_session(request: web.Request) -> web.StreamResponse:
    """Append ``{sessionId}`` to the task: a delegated agent's session after a ``/clear``."""
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {
            "type": "task.addSession",
            "taskId": task_id,
            "sessionId": body.get("sessionId"),
        },
    )


#: The largest session log a **Remote host** may push: 256 MiB. The push is
#: held in memory while it is stored, so this bounds what one push holds.
SESSION_LOG_MAX_BYTES = 256 * 1024 * 1024


async def _session_logs(request: web.Request) -> web.Response:
    """``{sessionLogs}``: one entry per session on the task, oldest first."""
    orch = await _ready_with_tasks(request)
    task_id = _task_id(request)
    logs = await orch.session_log_list(task_id)
    if logs is None:
        return error_response("unknown_id", f"No task {task_id}")
    return web.json_response({"sessionLogs": logs})


async def _store_session_log(request: web.Request) -> web.Response:
    """Store a tar of a session's files as its log: a **Remote host**'s push for a **Delegated agent**.

    Only the launch's **Delegate key** may push, and only its agent's session.
    See "The per-launch parent" in ``docs/dev/remote-hosts.md``.
    """
    orch = await _ready_with_tasks(request)
    task_id = _task_id(request)
    agent_id = await _delegate_agent_of(request, task_id)
    if agent_id is None:
        return error_response(
            "forbidden", f"Only the Delegate key of {task_id} may push its logs"
        )
    data = bytearray()
    async for chunk in request.content.iter_any():
        data += chunk
        if len(data) > SESSION_LOG_MAX_BYTES:
            return error_response("invalid", "The session log is too large")
    try:
        await orch.store_session_log(
            task_id, request.match_info["session"], data, agent_id=agent_id
        )
    except KeyError:
        return error_response(
            "unknown_id", f"No session {request.match_info['session']} on {task_id}"
        )
    except BadSessionPack as exc:
        return error_response("invalid", str(exc))
    except NotImplementedError as exc:
        return error_response("not_implemented", str(exc))
    return web.json_response({"stored": True})


async def _delegate_agent_of(request: web.Request, task_id: str) -> str | None:
    """The agent of the **Delegate key** ``request`` carries for ``task_id``; else ``None``."""
    bearer = request.headers.get("Authorization", "")
    if not bearer.lower().startswith("bearer "):
        return None
    found = await request.app[AUTH].store.read_api_key(hash_secret(bearer[7:].strip()))
    if found is None or found.scope != DELEGATE or found.task != task_id:
        return None
    return found.agent


async def _withdraw_pr(request: web.Request) -> web.StreamResponse:
    """Unlink ``{number}`` from the task's Registered PRs; its newest PR without one."""
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {
            "type": "task.withdrawPr",
            "taskId": task_id,
            "number": body.get("number"),
        },
    )


async def _submit_merge_request(request: web.Request) -> web.StreamResponse:
    """Submit ``{branch, sha, base, description?}`` to the task's Merge request.

    A Build is queued. With no ``description``, the request keeps its text.
    """
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {
            "type": "mergeRequest.submit",
            "taskId": task_id,
            "branch": body.get("branch"),
            "sha": body.get("sha"),
            "base": body.get("base"),
            "description": body.get("description"),
        },
    )


async def _read_merge_request(request: web.Request) -> web.Response:
    """The task's current Merge request with its Builds; ``?all=1`` adds earlier ones."""
    orch = await _ready_with_tasks(request)
    task_id = _task_id(request)
    if task_id not in orch.world["tasks"]:
        return error_response("unknown_id", f"No task {task_id}")
    found = await orch.merge_request_of(
        task_id, every=request.query.get("all") in ("1", "true")
    )
    if found is None:
        return error_response("unknown_id", f"Task {task_id} has no Merge request")
    return web.json_response(found)


async def _withdraw_merge_request(request: web.Request) -> web.StreamResponse:
    """Withdraw the task's open Merge request, and cancel its unfinished Build."""
    task_id = _task_id(request)
    return await _command(
        request, lambda _body: {"type": "mergeRequest.withdraw", "taskId": task_id}
    )


async def _merge_merge_request(request: web.Request) -> web.StreamResponse:
    """Merge the task's ``passed`` request at ``{sha}``: an operation pushes it to main."""
    task_id = _task_id(request)
    return await _command(
        request,
        lambda body: {
            "type": "mergeRequest.merge",
            "taskId": task_id,
            "sha": body.get("sha"),
        },
        status=202,
    )


async def _rebase_merge_request(request: web.Request) -> web.StreamResponse:
    """Ask the chaperone to rebase the task's ``stale`` request and submit again."""
    task_id = _task_id(request)
    return await _command(
        request, lambda _body: {"type": "mergeRequest.rebase", "taskId": task_id}
    )


async def _retry_merge_request(request: web.Request) -> web.StreamResponse:
    """Queue a new Queue build of the task's ``failed`` request, at the same SHA."""
    task_id = _task_id(request)
    return await _command(
        request, lambda _body: {"type": "mergeRequest.retry", "taskId": task_id}
    )


async def _start_free_agent(request: web.Request) -> web.StreamResponse:
    """Start an agent from a start spec. It may open a worktree, so it runs as an operation.

    A free agent's spec names no task. A parent's delegated launch names the
    task, its session and env, and the ``parentUrl``.
    """
    return await _command(
        request, lambda body: {**body, "type": "agent.start"}, status=202
    )


async def _start_foreman(request: web.Request) -> web.StreamResponse:
    """Start the **Foreman**, or resume it. ``200`` with its ``agentId`` when one is live."""
    return await _command(
        request,
        lambda body: {"type": "foreman.start"},
        status=lambda result: 202 if "operationId" in result else 200,
    )


async def _refresh_worktrees(request: web.Request) -> web.StreamResponse:
    """Re-read the worktrees now, because a caller changed something on GitHub.

    ``mael gh create-pr``, ``mael git merge`` and ``mael close --trash`` post
    here, so the pull request they changed reaches the canvas at once rather
    than at the next poll. The optional body ``{"project", "branch"}`` names
    that pull request, which is read again before the worktrees are.
    """
    return await _command(
        request,
        lambda body: {
            "type": "worktree.refresh",
            **{k: body[k] for k in ("project", "branch") if k in body},
        },
    )


async def _close_worktree(request: web.Request) -> web.StreamResponse:
    """Close a worktree. It syncs and stops an environment, so it can be slow."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "worktree.close", "worktreeId": worktree_id},
        status=202,
    )


async def _force_close_worktree(request: web.Request) -> web.StreamResponse:
    """Close a worktree past its refusals. It commits and syncs, so it can be slow."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "worktree.forceClose", "worktreeId": worktree_id},
        status=202,
    )


async def _trash_worktree(request: web.Request) -> web.StreamResponse:
    """Trash a worktree's branch and close it. It pushes, so it can be slow."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "worktree.trash", "worktreeId": worktree_id},
        status=202,
    )


async def _remove_worktree(request: web.Request) -> web.StreamResponse:
    """Delete a worktree. It tears the checkout down, so it can be slow."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "worktree.remove", "worktreeId": worktree_id},
        status=202,
    )


async def _sync_worktree(request: web.Request) -> web.StreamResponse:
    """Rebase a worktree. It fetches and pushes, so it can be slow."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": "worktree.sync",
            "worktreeId": worktree_id,
            "mode": body.get("mode", "plain"),
        },
        status=202,
    )


async def _merge_worktree_pr(request: web.Request) -> web.StreamResponse:
    """Merge a worktree's pull request. It waits on GitHub, so it can be slow."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "worktree.mergePr", "worktreeId": worktree_id},
        status=202,
    )


async def _auto_merge_worktree_pr(request: web.Request) -> web.StreamResponse:
    """Turn **Auto-merge** on or off for a worktree's pull request: ``{on}``."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": "worktree.autoMerge",
            "worktreeId": worktree_id,
            "on": body.get("on"),
        },
    )


async def _env_worktree(request: web.Request) -> web.StreamResponse:
    """Start, stop or restart a worktree's environment, or one service of it.

    ``install`` forces the install step on or off. Services take time to come up.
    """
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": "worktree.env",
            "worktreeId": worktree_id,
            "action": body.get("action", "start"),
            "service": body.get("service"),
            "install": body.get("install"),
        },
        status=202,
    )


async def _create_worktree_terminal(request: web.Request) -> web.StreamResponse:
    """Make a worktree's terminal in the browser's cmux. The reply carries its ``shellUrl``."""
    worktree_id = request.match_info["id"]
    client_host = await _client_host(request)
    return await _command(
        request,
        lambda _body: {
            "type": "worktree.createTerminal",
            "worktreeId": worktree_id,
            "clientHost": client_host,
            "worktreeHost": owner_of(worktree_id),
        },
    )


async def _create_ssh_terminal(request: web.Request) -> web.StreamResponse:
    """Make a terminal in this machine's cmux, for a browser on this machine.

    A server that names this one in ``hosts:`` calls it. ``{worktreeId}``
    names one of this server's own worktrees: its local terminal. ``{name,
    sshTarget}`` names another server's worktree: an SSH shell on it.
    """
    orch = await _ready(request)
    try:
        body = await read_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    if "worktreeId" in body:
        own = orch.ids.prefix
        worktree_id = orch.ids.resolve(str(body["worktreeId"]))
        return await _command(
            request,
            lambda _body: {
                "type": "worktree.createTerminal",
                "worktreeId": worktree_id,
                "clientHost": own,
                "worktreeHost": owner_of(worktree_id),
            },
        )
    reply = await orch.create_ssh_terminal(
        str(body.get("name") or ""), str(body.get("sshTarget") or "")
    )
    if not reply["ok"]:
        return error_response(reply["error"]["code"], reply["error"]["message"])
    return web.json_response(reply["result"])


async def _comment_on_changes(request: web.Request) -> web.StreamResponse:
    """Post change comments. They reach each agent in the worktree as a message."""
    worktree_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": "worktree.comment",
            "worktreeId": worktree_id,
            "comments": body.get("comments"),
        },
    )


async def _set_feedback_params(request: web.Request) -> web.StreamResponse:
    """Set live feedback params on one dev server of the worktree."""
    worktree_id = request.match_info["id"]
    service = request.match_info["service"]
    return await _command(
        request,
        lambda body: {
            "type": "worktree.setFeedbackParams",
            "worktreeId": worktree_id,
            "service": service,
            "params": body.get("params"),
        },
    )


async def _infer_task(request: web.Request) -> web.StreamResponse:
    """Name a task from its prose. Slow: it calls the task metadata generator."""
    return await _command(
        request,
        lambda body: {
            "type": "task.infer",
            "project": body.get("project"),
            "draft": body.get("draft", ""),
        },
    )


async def _linear_issues(request: web.Request) -> web.StreamResponse:
    """A project's Linear issues for the current cycle, as picker rows."""
    orch = await _ready(request)
    reply = await orch.linear_issues(request.query.get("project", ""))
    if not reply["ok"]:
        error = dict(reply["error"])
        code = error.pop("code")
        return error_response(code, error.pop("message"), **error)
    return web.json_response(reply["result"])


async def _linear_plan(request: web.Request) -> web.StreamResponse:
    """Plan a Linear issue. It reads Linear and names a branch, so it runs as an operation."""
    return await _command(
        request, lambda body: {**body, "type": "linear.plan"}, status=202
    )


async def _self_update(request: web.Request) -> web.StreamResponse:
    """Start an **Update job**. ``202``: the job restarts this server as it runs."""
    return await _command(
        request, lambda body: {**body, "type": "self.update"}, status=202
    )


async def _add_project(request: web.Request) -> web.StreamResponse:
    """Clone a git URL as a new project, as ``mael project add`` does. Always ``202``."""
    return await _command(
        request, lambda body: {**body, "type": "project.add"}, status=202
    )


async def _create_task(request: web.Request) -> web.StreamResponse:
    """Write a new task; ``launch`` starts it too, as ``mael task add --run`` does.

    ``202`` when naming or a launch runs on as an operation; ``200`` when the
    write was all there was.
    """
    # A `from` or a follow may name a task another command wrote a moment ago.
    await _ready_with_tasks(request)
    return await _command(
        request,
        lambda body: {**body, "type": "task.create"},
        status=lambda result: 202 if "operationId" in result else 200,
    )


async def _promote_tasks(request: web.Request) -> web.StreamResponse:
    """Promote drafts as one chain: what ``mael task promote`` sends."""
    await _ready_with_tasks(request)
    return await _command(request, lambda body: {**body, "type": "task.promote"})


async def _load_many_tasks(request: web.Request) -> web.StreamResponse:
    """Create the tasks a plan file holds; ``launch`` starts the ready ones.

    ``202`` when a launch runs on as an operation; ``200`` when the writes
    were all there was.
    """
    await _ready_with_tasks(request)
    return await _command(
        request,
        lambda body: {**body, "type": "task.loadMany"},
        status=lambda result: (
            202 if any("operationId" in t for t in result["tasks"]) else 200
        ),
    )


async def _create_comm(request: web.Request) -> web.StreamResponse:
    return await _command(request, lambda body: {**body, "type": "comm.create"})


async def _draft_comm_updates(request: web.Request) -> web.StreamResponse:
    """**Draft updates**: one new update for each open comm with a queue."""
    return await _command(request, lambda _body: {"type": "comm.draftUpdates"})


async def _update_comm_update(request: web.Request) -> web.StreamResponse:
    """Edit a draft update's ``content``, or mark it sent with ``sent: true``."""
    comm_id = request.match_info["id"]
    update_id = request.match_info["uid"]
    return await _command(
        request,
        lambda body: {
            "type": "comm.updateUpdate",
            "commId": comm_id,
            "updateId": update_id,
            "fields": body,
        },
    )


async def _update_comm(request: web.Request) -> web.StreamResponse:
    """Edit a comm. With ``base``, a content that is no longer ``base`` is ``stale_version``."""
    comm_id = request.match_info["id"]
    orch = request.app[ORCH]
    # A change that another writer made is in the world before the validator reads it.
    await orch.refresh_comms()
    return await _command(
        request,
        lambda body: {"type": "comm.update", "commId": comm_id, "fields": body},
    )


async def _link_comm(request: web.Request) -> web.StreamResponse:
    """Link ``{project, tasks}`` to a comm, or unlink them with ``unlink``. All or nothing."""
    comm_id = request.match_info["id"]

    def build(body: dict[str, Any]) -> dict[str, Any]:
        project, tasks = body.get("project"), body.get("tasks")
        if not isinstance(project, str) or not isinstance(tasks, list):
            return {"type": "comm.link", "commId": comm_id, "taskIds": None}
        return {
            "type": "comm.link",
            "commId": comm_id,
            "taskIds": [task_key(project, str(t)) for t in tasks],
            "unlink": body.get("unlink"),
        }

    return await _command(request, build)


async def _approve_document(request: web.Request) -> web.StreamResponse:
    document_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": "document.approve",
            "documentId": document_id,
            "version": body.get("version"),
        },
    )


async def _link_document(request: web.Request) -> web.StreamResponse:
    """Link ``taskId`` to the document, or to one ``fragment`` of it."""
    return await _document_link(request, "taskDocument.link")


async def _unlink_document(request: web.Request) -> web.StreamResponse:
    return await _document_link(request, "taskDocument.unlink")


async def _document_link(request: web.Request, kind: str) -> web.StreamResponse:
    """A link command on the document the path names. The body names no document."""
    document_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": kind,
            "documentId": document_id,
            "taskId": body.get("taskId"),
            "fragment": body.get("fragment") or "",
        },
    )


async def _archive_document(request: web.Request) -> web.StreamResponse:
    """Archive the document. With no ``by``, any document may be archived (ADR 0001)."""
    return await _document_archive(request, archived=True)


async def _unarchive_document(request: web.Request) -> web.StreamResponse:
    return await _document_archive(request, archived=False)


async def _document_archive(
    request: web.Request, *, archived: bool
) -> web.StreamResponse:
    document_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": "taskDocument.archive",
            "documentId": document_id,
            "archived": archived,
            "by": body.get("by"),
        },
    )


async def _request_changes(request: web.Request) -> web.StreamResponse:
    """Send a document back. The summary reaches the agent as a message."""
    document_id = request.match_info["id"]
    return await _command(
        request,
        lambda body: {
            "type": "document.requestChanges",
            "documentId": document_id,
            "version": body.get("version"),
            "summary": body.get("summary", ""),
        },
    )


async def _dismiss_review(request: web.Request) -> web.StreamResponse:
    """End a document's review with no verdict. It needs no version."""
    document_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "document.dismissReview", "documentId": document_id},
    )


async def _raise_login(request: web.Request) -> web.StreamResponse:
    """Raise a **Login prompt** on the caller's agent. The reply holds its id."""
    keys = (
        "session",
        "taskId",
        "title",
        "loginAs",
        "facts",
        "url",
        "code",
        "expiresAt",
    )
    return await _command(
        request,
        lambda body: {
            "type": "login.raise",
            **{k: body.get(k) for k in keys if k in body},
        },
        status=201,
    )


async def _clear_login(request: web.Request) -> web.StreamResponse:
    item_id = request.match_info["id"]
    return await _command(request, lambda body: {"type": "login.clear", "id": item_id})


async def _desk_add(request: web.Request) -> web.StreamResponse:
    return await _command(
        request, lambda body: {"type": "desk.add", "id": body.get("id")}
    )


async def _desk_remove(request: web.Request) -> web.StreamResponse:
    # aiohttp has already decoded the match: a desk id arrives URL-encoded and lands plain.
    desk_id = request.match_info["desk_id"]
    return await _command(request, lambda body: {"type": "desk.remove", "id": desk_id})


async def _dismiss(request: web.Request) -> web.StreamResponse:
    """**Dismiss** a node: its chain runs as one operation, then it leaves the desk."""
    desk_id = request.match_info["desk_id"]
    return await _command(
        request,
        lambda body: {
            "type": "desk.dismiss",
            "id": desk_id,
            "chain": body.get("chain"),
            **({"worktreeId": body["worktreeId"]} if "worktreeId" in body else {}),
        },
        status=202,
    )


# -- push notifications --


def _push_or_none(request: web.Request) -> PushNotifier | None:
    return request.app[ORCH].push


def _no_push() -> web.Response:
    return error_response("push_unavailable", "Push notifications are not set up")


async def _push_key(request: web.Request) -> web.Response:
    """The VAPID public key a browser subscribes with."""
    push = _push_or_none(request)
    if push is None:
        return _no_push()
    return web.json_response({"key": push.key})


async def _save_push_device(request: web.Request) -> web.Response:
    """Replace the device's subscription, the kinds it pushes, and its form.

    The body is ``{subscription: {endpoint, keys: {p256dh, auth}}, kinds, form}``.
    With no form, the device is ``mobile``.
    """
    push = _push_or_none(request)
    if push is None:
        return _no_push()
    try:
        body = await read_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    subscription = body.get("subscription")
    keys = subscription.get("keys") if isinstance(subscription, dict) else None
    kinds = body.get("kinds", list(PUSH_KINDS))
    form = body.get("form", "mobile")
    if not (
        isinstance(subscription, dict)
        and isinstance(keys, dict)
        and all(
            isinstance(v, str) and v
            for v in (
                subscription.get("endpoint"),
                keys.get("p256dh"),
                keys.get("auth"),
            )
        )
    ):
        return error_response("invalid", "A device needs a push subscription")
    if not (isinstance(kinds, list) and all(k in PUSH_KINDS for k in kinds)):
        return error_response("invalid", f"kinds must be some of {PUSH_KINDS}")
    if form not in PUSH_FORMS:
        return error_response("invalid", f"form must be one of {PUSH_FORMS}")
    device = PushDevice(
        id=request.match_info["id"],
        endpoint=subscription["endpoint"],
        p256dh=keys["p256dh"],
        auth=keys["auth"],
        kinds=kinds,
        form=form,
    )
    await push.devices.save_device(device)
    return web.json_response({"kinds": device.kinds, "form": device.form})


async def _push_device(request: web.Request) -> web.Response:
    """The kinds the device pushes and its form, or 404 when it has no subscription."""
    push = _push_or_none(request)
    if push is None:
        return _no_push()
    device = await push.devices.read_device(request.match_info["id"])
    if device is None:
        return error_response("unknown_id", "This device has no subscription")
    return web.json_response({"kinds": device.kinds, "form": device.form})


async def _delete_push_device(request: web.Request) -> web.Response:
    """Turn notifications off for the device."""
    push = _push_or_none(request)
    if push is None:
        return _no_push()
    await push.devices.delete_device(request.match_info["id"])
    return web.json_response({})


async def _test_push_device(request: web.Request) -> web.Response:
    """Push a test notification to the device alone; answer with the push service's status."""
    push = _push_or_none(request)
    if push is None:
        return _no_push()
    device = await push.devices.read_device(request.match_info["id"])
    if device is None:
        return error_response("unknown_id", "This device has no subscription")
    return web.json_response({"status": await push.send_test(device)})


async def _push_presence(request: web.Request) -> web.Response:
    """Record the **Presence report** of one open app; ``{id}`` is the app.

    The body is ``{device, focused, idleSecs, locked}``. ``device`` is the
    browser's push device id.
    """
    push = _push_or_none(request)
    if push is None:
        return _no_push()
    try:
        body = await read_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    device = body.get("device")
    focused = body.get("focused")
    idle = body.get("idleSecs")
    locked = body.get("locked")
    if not (
        isinstance(device, str)
        and device
        and isinstance(focused, bool)
        and isinstance(locked, bool)
        and isinstance(idle, int | float)
        and not isinstance(idle, bool)
        and 0 <= idle <= PRESENCE_MAX_IDLE_SECS
    ):
        return error_response(
            "invalid",
            "A presence report needs device, focused, idleSecs and locked",
        )
    push.presence.report(
        request.match_info["id"],
        device,
        focused=focused,
        idle_secs=idle,
        locked=locked,
    )
    return web.json_response({})


# -- perf log --

#: The largest batch of perf records the UI may post.
PERF_MAX_BYTES = 256 * 1024


async def _perf(request: web.Request) -> web.Response:
    """Append a batch of the UI's perf records to the **Perf log**.

    The server stamps each record's ``ts``: a ``ts`` from the UI is dropped. See "Perf log" in
    ``docs/dev/orchestrator-server.md``.
    """
    perf_log = request.app[PERF_LOG]
    if perf_log is None:
        return error_response("perf_unavailable", "Perf reporting is off")
    data = bytearray()
    async for chunk in request.content.iter_any():
        data += chunk
        if len(data) > PERF_MAX_BYTES:
            return error_response("too_large", "The perf batch is too large")
    try:
        records = json.loads(data)
    except ValueError:
        records = None
    if not isinstance(records, list) or not all(isinstance(r, dict) for r in records):
        return error_response("invalid", "The body is not a list of objects")
    audit_note(request, records=len(records))
    stamped = [{k: v for k, v in r.items() if k != "ts"} for r in records]
    await asyncio.to_thread(lambda: [perf_log.write(r) for r in stamped])
    return web.Response(status=204)


# -- voice --


async def _voice(request: web.Request) -> web.Response:
    """Whether **Voice mode** can work: a speech provider is set up."""
    voice = request.app[VOICE]
    available = voice is not None and await asyncio.to_thread(voice.available)
    return web.json_response({"available": available})


async def _voice_transcription(request: web.Request) -> web.Response:
    """Take one recorded clip as multipart ``file``; reply with its ``text``."""
    voice = request.app[VOICE]
    if voice is None:
        return error_response("voice_unavailable", "Voice mode is not set up")
    try:
        reader = await request.multipart()
    except (ValueError, AssertionError) as exc:
        return error_response("invalid", f"Body is not multipart: {exc}")

    data = b""
    content_type = ""
    while (part := await reader.next()) is not None:
        if not isinstance(part, BodyPartReader) or part.name != "file":
            continue
        content_type = (part.headers.get("Content-Type") or "").split(";")[0].strip()
        chunks = bytearray()
        while chunk := await part.read_chunk():
            chunks += chunk
            if len(chunks) > MAX_VOICE_CLIP_BYTES:
                return error_response(
                    "too_large", f"clip is too large: limit {MAX_VOICE_CLIP_BYTES}"
                )
        data = bytes(chunks)
    if not data:
        return error_response("invalid", "A transcription needs a file")

    try:
        text = await asyncio.to_thread(voice.transcribe, data, content_type)
    except VoiceUnavailable as exc:
        return error_response("voice_unavailable", str(exc))
    except VoiceRefused as exc:
        return error_response("upstream_failed", str(exc))
    return web.json_response({"text": text})


async def _voice_speech(request: web.Request) -> web.Response:
    """Read ``{text}`` aloud; reply with the speech as ``audio/mpeg`` bytes."""
    voice = request.app[VOICE]
    if voice is None:
        return error_response("voice_unavailable", "Voice mode is not set up")
    try:
        body = await read_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    text = body.get("text")
    if not isinstance(text, str) or not text.strip():
        return error_response("invalid", "Speech needs a text")
    if len(text) > MAX_SPEECH_CHARS:
        return error_response(
            "invalid", f"text is too long: limit {MAX_SPEECH_CHARS} characters"
        )
    try:
        audio = await asyncio.to_thread(voice.speak, text)
    except VoiceUnavailable as exc:
        return error_response("voice_unavailable", str(exc))
    except VoiceRefused as exc:
        return error_response("upstream_failed", str(exc))
    return web.Response(body=audio, content_type="audio/mpeg")


# -- operations --


async def _operations(request: web.Request) -> web.Response:
    """The operations, newest first, up to ``limit``. See ``CONTEXT.md``, "Operation".

    Sorted by ``startedAt``: a parent's world holds a host's merged operations,
    and the numbers of two servers do not compare. The number breaks a tie.
    """
    orch = await _ready(request)
    limit = _int_or_none(request.query.get("limit"))
    ops = sorted(
        orch.world["operations"].values(),
        key=lambda op: (op["startedAt"], operation_number(op["id"])),
        reverse=True,
    )
    return web.json_response(
        {"operations": ops[:limit] if limit and limit > 0 else ops}
    )


async def _operation_log(request: web.Request) -> web.Response:
    """One operation's log lines, grouped by step. A separate read from the entity."""
    orch = await _ready(request)
    operation_id = request.match_info["id"]
    body = await orch.operation_log(operation_id)
    if body is None:
        return error_response("unknown_id", f"No operation {operation_id}")
    return web.json_response(body)


async def _mark_seen(request: web.Request) -> web.StreamResponse:
    operation_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "operation.seen", "operationId": operation_id},
    )


async def _retry_operation(request: web.Request) -> web.StreamResponse:
    """Run a refused or failed operation again, from its first unfinished step."""
    operation_id = request.match_info["id"]
    return await _command(
        request,
        lambda _body: {"type": "operation.retry", "operationId": operation_id},
        status=202,
    )


# -- the notice stream --


def _sse(event: str, data: Any) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n".encode()


async def _events(request: web.Request) -> web.StreamResponse:
    """Change notices as server-sent events: one ``reset``, then a ``change`` per kind.

    The subscription opens before the reset is written, so nothing published
    in between is lost: a notice the client hears before it has refetched is
    one more refetch, never a missed change.
    """
    orch = await _ready(request)
    headers = {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
    }
    # The page is served by the dev server on its own port and dials this
    # stream directly, with its sign-in cookie, so the read is cross-origin.
    # Only a UI origin is echoed: any other page may not read the stream.
    origin = request.headers.get("Origin")
    if origin and origin_allowed(request):
        headers["Access-Control-Allow-Origin"] = origin
        headers["Access-Control-Allow-Credentials"] = "true"
        headers["Vary"] = "Origin"
    response = web.StreamResponse(headers=headers)
    await response.prepare(request)
    with orch.notices.subscribe() as subscriber:
        # The prefix lets a parent check that its `hosts:` key is this name.
        await response.write(
            f"retry: {RETRY_MS}\n".encode()
            + _sse("reset", {"epoch": orch.epoch, "idPrefix": orch.ids.prefix})
        )
        while True:
            try:
                batch = await asyncio.wait_for(subscriber.next(), PING_SECS)
            except asyncio.TimeoutError:
                await response.write(b": ping\n\n")
                continue
            for kind, ids in batch.items():
                await response.write(_sse("change", {"kind": kind, "ids": sorted(ids)}))


# -- transcripts --


async def _transcript(request: web.Request) -> web.Response:
    """One agent's transcript as it stands, with the seq a socket can resume from."""
    orch = await _ready(request)
    agent_id = request.match_info["id"]
    if agent_id not in orch.world["agents"]:
        return error_response("unknown_id", f"No agent {agent_id}")
    # A subagent is followed on demand; this read is the demand.
    await orch.ensure_attached(agent_id)
    return web.json_response(
        {"agentId": agent_id, **orch.transcript_snapshot(agent_id)}
    )


async def _transcript_stream(request: web.Request) -> web.WebSocketResponse:
    """One agent's transcript over a WebSocket: a snapshot or a replay, then live frames.

    The subscribe and the snapshot are one synchronous step, so no frame lands
    between them. A reader that falls a queue behind is closed ``4409`` and
    comes back with ``from``.
    """
    orch = await _ready(request)
    agent_id = request.match_info["id"]
    ws = web.WebSocketResponse(heartbeat=HEARTBEAT_SECS)
    await ws.prepare(request)
    if agent_id not in orch.world["agents"]:
        # Registered only past here: this path closes itself, so it never
        # needs the shutdown's help and must not be left in the set.
        await ws.close(code=CLOSE_UNKNOWN_ID, message=b"unknown_id")
        return ws
    request.app[SOCKETS].add(ws)
    try:
        return await _stream_frames(request, orch, ws, agent_id)
    finally:
        request.app[SOCKETS].discard(ws)


async def _stream_frames(
    request: web.Request,
    orch: Orchestrator,
    ws: web.WebSocketResponse,
    agent_id: str,
) -> web.WebSocketResponse:
    """The socket's opening frame, then its live ones, until either end stops."""
    try:
        await orch.ensure_attached(agent_id)
    except asyncio.CancelledError:
        # The client left inside the attach. Nothing subscribed, so the idle
        # check that normally releases the watch will never run for it.
        orch.release_unwatched(agent_id)
        raise
    from_seq = _int_or_none(request.query.get("from"))
    with orch.transcripts.subscribe(agent_id) as subscriber:
        log = orch.transcript_log(agent_id)
        replay = log.replay_from(from_seq) if from_seq is not None else None
        if replay is None:
            opening: dict[str, Any] = {"type": "transcript.snapshot", **log.snapshot()}
        else:
            opening = {"type": "transcript.replay", "seq": log.seq, "frames": replay}
        # Dumped off the loop: a long transcript runs to megabytes. The log
        # replaces items rather than mutating them, and both openings are fresh
        # lists, so the thread reads a stable value.
        key = "items" if replay is None else "frames"
        items = opening.pop(key)
        await ws.send_str(await asyncio.to_thread(_dumps_by_item, opening, key, items))
        await _pump(ws, subscriber.next)
    return ws


async def _metrics_stream(request: web.Request) -> web.WebSocketResponse:
    """Machine metrics over a WebSocket: the samples so far, then each new one.

    See orchestrator-server.md, "Machine metrics".
    """
    orch = await _ready(request)
    ws = web.WebSocketResponse(heartbeat=HEARTBEAT_SECS)
    await ws.prepare(request)
    request.app[SOCKETS].add(ws)
    try:
        with orch.metrics.subscribe() as (samples, subscriber):
            await ws.send_json({"type": "metrics.snapshot", "samples": samples})
            await _pump(ws, subscriber.next)
    finally:
        request.app[SOCKETS].discard(ws)
    return ws


async def _pump(
    ws: web.WebSocketResponse, next_frame: Callable[[], Coroutine[Any, Any, Any]]
) -> None:
    """Send each frame ``next_frame`` gives until either end stops.

    A :class:`Lagging` frame closes the socket ``4409``.
    """
    closed = asyncio.create_task(_until_closed(ws))
    # One task spans the loop, so a frame the socket does not take is still
    # waited on by the same task next time round rather than a fresh one.
    nxt = asyncio.create_task(next_frame())
    try:
        while not ws.closed:
            done, _ = await asyncio.wait(
                {nxt, closed}, return_when=asyncio.FIRST_COMPLETED
            )
            if nxt not in done:
                break
            frame = nxt.result()
            nxt = asyncio.create_task(next_frame())
            if isinstance(frame, Lagging):
                # The reader must be out of ``receive()`` first: a close
                # that races a receive drops the transport before the
                # client's acknowledgement, and the client sees 1006.
                await _stop(closed)
                await ws.close(code=CLOSE_LAGGING, message=b"lagging")
                break
            try:
                await ws.send_json(frame)
            except (ConnectionResetError, RuntimeError):
                # The socket went between the loop's check and this write.
                break
    finally:
        # Both are cancelled *and* awaited: a task merely told to stop is
        # still pending when it is collected, which is what Python reports
        # as "Task was destroyed but it is pending".
        await _stop(nxt, closed)


async def _stop(*tasks: asyncio.Task) -> None:
    """Cancel ``tasks`` and wait for each to finish, ignoring how it ended."""
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def _until_closed(ws: web.WebSocketResponse) -> None:
    """Read the socket until the client closes it. Nothing it sends means anything."""
    async for message in ws:
        if message.type in (WSMsgType.CLOSE, WSMsgType.CLOSING, WSMsgType.ERROR):
            return


# -- live feedback --


async def _live_feedback_socket(request: web.Request) -> web.WebSocketResponse:
    """A **Live feedback** socket: this server as its provider.

    The URL's ``path`` and ``service`` name the client's worktree and dev
    server. No path or no service is closed ``4404``; then a ``sig`` that does
    not verify is closed ``4403``; then a path the world holds no worktree at
    is closed ``4404``. Then the
    socket carries the service's params both ways, and the client's feedback
    in. The protocol is documented in ``docs/dev/live-feedback.md``.
    """
    orch = await _ready(request)
    ws = web.WebSocketResponse(heartbeat=HEARTBEAT_SECS)
    await ws.prepare(request)
    path = request.query.get("path", "")
    service = request.query.get("service", "")
    if not path or not service:
        await ws.close(code=CLOSE_UNKNOWN_ID, message=b"unknown_id")
        return ws
    # Before the worktree lookup: an unsigned caller must not learn which paths
    # are real.
    if not verify(path, service, request.query.get("sig", "")):
        await ws.close(code=CLOSE_UNAUTHORISED, message=b"unauthorised")
        return ws
    worktree_id = orch.live_feedback_worktree(path)
    if worktree_id is None:
        await ws.close(code=CLOSE_UNKNOWN_ID, message=b"unknown_id")
        return ws
    request.app[SOCKETS].add(ws)
    try:
        with orch.live_feedback.subscribe(worktree_id, service) as changes:
            pushing = asyncio.create_task(_push_live_feedback_params(ws, changes))
            try:
                while (frame := await _next_frame(ws)) is not None:
                    await _live_feedback_frame(orch, ws, worktree_id, service, frame)
            finally:
                await _stop(pushing)
    finally:
        request.app[SOCKETS].discard(ws)
    return ws


async def _live_feedback_frame(
    orch: Orchestrator,
    ws: web.WebSocketResponse,
    worktree_id: str,
    service: str,
    frame: dict,
) -> None:
    """Act on one frame from a client. A type this server does not know is ignored.

    A fault is logged and, for feedback, answered, as ``_command`` answers it:
    one bad frame must not close the socket every page of a dev server shares.
    """
    kind = frame.get("type")
    if kind == "exposeParams":
        orch.live_feedback.expose(worktree_id, service, frame.get("params"))
        return
    if kind == "setParams":
        reply = await orch.handle_command(
            {
                "type": "worktree.setFeedbackParams",
                "worktreeId": worktree_id,
                "service": service,
                "params": frame.get("params"),
            }
        )
        if not reply["ok"]:
            # Refused: the page's params follow the stored values again.
            values = orch.live_feedback.values(worktree_id, service)
            await ws.send_json({"type": "setParams", "params": values})
        return
    if kind != "feedback":
        return
    try:
        reply = await orch.handle_command(
            {
                "type": "worktree.feedback",
                "worktreeId": worktree_id,
                "feedback": frame.get("feedback"),
            }
        )
    except (KeyError, TypeError, AttributeError, ValueError) as exc:
        log.exception("live feedback frame %s failed", kind)
        reply = {"ok": False, "error": {"code": "invalid", "message": repr(exc)}}
    body = reply["result"] if reply["ok"] else {"error": reply["error"]}
    await ws.send_json(
        {"type": "reply", "id": frame.get("id"), "ok": reply["ok"], "body": body}
    )


async def _push_live_feedback_params(
    ws: web.WebSocketResponse, changes: asyncio.Queue
) -> None:
    while True:
        await ws.send_json({"type": "setParams", "params": await changes.get()})


async def _next_frame(ws: web.WebSocketResponse) -> dict | None:
    """The next JSON object the client sends, or ``None`` once it has gone.

    A frame that is not a JSON object is skipped.
    """
    async for message in ws:
        if message.type != WSMsgType.TEXT:
            continue
        try:
            frame = json.loads(message.data)
        except json.JSONDecodeError:
            continue
        if isinstance(frame, dict):
            return frame
    return None


def _int_or_none(raw: str | None) -> int | None:
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


# -- running --


@asynccontextmanager
async def serving(
    app: web.Application, binds: Sequence[Bind], port: int
) -> AsyncIterator[int]:
    """Serve ``app`` on each bind, on one port, for the length of the block.

    Yields the bound port. ``port`` 0 picks a free one on the first bind, and
    the others take the same. A bind with an SSL context serves HTTPS. The
    sockets bind before the orchestrator starts, so a port in use fails at
    once rather than after the first source reads. A client that connects
    before those reads finish waits for them.
    """
    # A client that goes away cancels its handler, so a notice stream ends
    # with its reader rather than at the next ping.
    # ``access_log=None`` because the notice stream pings every client every
    # 15s: an access line per ping would bury what the log is read for.
    runner = web.AppRunner(
        app,
        handler_cancellation=True,
        shutdown_timeout=SHUTDOWN_SECS,
        access_log=None,
    )
    # Until a site owns a socket, nothing else closes it on a failure.
    unowned: list[socket.socket] = []
    try:
        socks = []
        for address, _ in binds:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            unowned.append(sock)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((address, port))
            port = sock.getsockname()[1]
            socks.append(sock)
        await runner.setup()
        for sock, (_, ssl_context) in zip(socks, binds, strict=True):
            await web.SockSite(runner, sock, ssl_context=ssl_context).start()
            unowned.remove(sock)
        yield port
    finally:
        for sock in unowned:
            sock.close()
        await runner.cleanup()


async def serve_app(app: web.Application, binds: Sequence[Bind], port: int) -> None:
    """Serve until cancelled."""
    async with serving(app, binds, port):
        await asyncio.Event().wait()
