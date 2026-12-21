"""The **Script** route: run one script of a worktree, and stream its output.

``docs/dev/orchestrator-server.md``, "The script route", gives the wire and the
lifetime rule.
"""

import asyncio
import base64
import fcntl
import json
import os
import signal
import sys
import termios
from asyncio import subprocess
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from dataclasses import dataclass
from io import FileIO
from pathlib import Path
from typing import Any

from aiohttp import web

from mael_common.shell import Command, process_of
from mael_domain.scripts import ScriptError, prepare_script
from mael_domain.secrets import SecretError, SecretVault, StoreLocked

from .audit import audit_note
from .errors import BadBody, error_response, read_body
from .server import Orchestrator
from .validate import validate_command

#: The most bytes of output in one line of the reply.
_CHUNK = 64 * 1024
#: How many lines wait for a slow caller. Past it the script itself waits, as
#: a full pipe makes it.
_WAITING_LINES = 8
#: How often a stop looks whether the script's processes are gone.
_GONE_POLL_SECS = 0.02


@dataclass(frozen=True)
class ScriptTiming:
    """``ping_secs`` is the longest silence on the wire; ``grace_secs`` is
    how long a process has to end after SIGTERM, before SIGKILL."""

    ping_secs: float = 10.0
    grace_secs: float = 5.0


def add_script_routes(
    app: web.Application, orch: Orchestrator, vault: SecretVault, timing: ScriptTiming
) -> None:
    #: The stops in progress. A server stop cancels a handler, and must not
    #: leave its script behind.
    stops: set[asyncio.Task[None]] = set()

    async def run(request: web.Request) -> web.StreamResponse:
        """Run the script ``name`` of the worktree with ``args``."""
        await orch.ready.wait()
        worktree_id = request.match_info["id"]
        error = validate_command(
            orch.world, {"type": "worktree.script", "worktreeId": worktree_id}
        )
        if error:
            return error_response(error["code"], error["message"])
        worktree = orch.world["worktrees"][worktree_id]
        try:
            project, name, args = _named(await read_body(request))
            audit_note(request, script=name)
            if project != worktree["project"]:
                # Each project's ``_main`` has the same id in the world.
                raise ScriptError(
                    f"The orchestrator server's {worktree_id} is a worktree of "
                    f"{worktree['project']}, not of {project}."
                )
            command = await asyncio.to_thread(
                prepare_script,
                Path(worktree["path"]),
                project,
                name,
                args,
                secrets=vault.resolve,
                server=True,
            )
            async with _running(command, timing, stops) as lines:
                return await _reply(request, lines, timing.ping_secs)
        except StoreLocked as exc:
            return error_response("secret_store_locked", str(exc))
        except (BadBody, ScriptError, SecretError) as exc:
            return error_response("invalid", str(exc))

    async def on_cleanup(_app: web.Application) -> None:
        await asyncio.gather(*stops, return_exceptions=True)

    app.on_cleanup.append(on_cleanup)
    app.router.add_post("/api/worktrees/{id}/script", run)


def _named(body: dict[str, Any]) -> tuple[str, str, list[str]]:
    """The project, the script's name and its arguments."""
    project, name, args = body.get("project"), body.get("name"), body.get("args", [])
    if not isinstance(project, str) or not project:
        raise BadBody("project is required")
    if not isinstance(name, str) or not name:
        raise BadBody("name is required")
    if not isinstance(args, list) or not all(isinstance(a, str) for a in args):
        raise BadBody("args must be a list of text")
    return project, name, args


#: The lines of a reply, less the pings. The ``exit`` line is the last.
_Lines = asyncio.Queue[dict[str, Any]]


async def _reply(
    request: web.Request, lines: _Lines, ping_secs: float
) -> web.StreamResponse:
    response = web.StreamResponse(
        headers={
            "Content-Type": "application/x-ndjson",
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }
    )
    await response.prepare(request)
    line: dict[str, Any] = {}
    while "exit" not in line:
        try:
            line = await asyncio.wait_for(lines.get(), ping_secs)
        except asyncio.TimeoutError:
            line = {"ping": True}
        await response.write(json.dumps(line).encode() + b"\n")
    await response.write_eof()
    return response


@asynccontextmanager
async def _running(
    command: Command, timing: ScriptTiming, stops: set[asyncio.Task[None]]
) -> AsyncIterator[_Lines]:
    """The script, running for the length of the block, as the lines it makes.

    Its whole process group is gone when the block ends, whatever ended it.

    Raises:
        ScriptError: The process does not start.
    """
    lines: _Lines = asyncio.Queue(_WAITING_LINES)
    argv, cwd, env = process_of(command)
    with _pipe() as (out, out_end), _pipe() as (err, err_end):
        try:
            process = await subprocess.create_subprocess_exec(
                *argv,
                cwd=cwd,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=out_end,
                stderr=err_end,
                # Its own group, so a stop reaches each process it started.
                start_new_session=True,
            )
        except OSError as exc:
            raise ScriptError(f"Cannot start {argv[0]}: {exc}") from exc
        except ValueError as exc:
            # Not its text: the bad character can be in a secret.
            raise ScriptError(
                f"Cannot start {argv[0]}: an argument, a .env value or a "
                "secret has a character that a process cannot take, such as NUL."
            ) from exc
        finally:
            out_end.close()
            err_end.close()

        ended: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        ending: asyncio.Task[None] | None = None

        def end_group() -> asyncio.Task[None]:
            """The one end of the group. A second signal could reach a group
            that has taken the number since."""
            nonlocal ending
            if ending is None:
                ending = asyncio.create_task(_end_group(process.pid, timing.grace_secs))
            return ending

        async def watch() -> None:
            code = await process.wait()
            await asyncio.shield(end_group())
            ended.set_result(None)
            await asyncio.gather(*pumps)
            await lines.put({"exit": code if code >= 0 else 128 - code})

        pumps = [
            asyncio.create_task(_pump(pipe.fileno(), key, lines, ended))
            for pipe, key in ((out, "out"), (err, "err"))
        ]
        watcher = asyncio.create_task(watch())

        async def stop() -> None:
            tasks = (watcher, *pumps)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await end_group()
            await process.wait()

        try:
            yield lines
        finally:
            stopping = asyncio.create_task(stop())
            stops.add(stopping)
            stopping.add_done_callback(stops.discard)
            await asyncio.shield(stopping)


@contextmanager
def _pipe() -> Iterator[tuple[FileIO, FileIO]]:
    """A pipe: the end to read, which never blocks, and the end a child writes to.

    Not ``subprocess.PIPE``: a process that left the script's group can hold
    the write end open for ever, and only an owned read end can be closed.
    """
    read_end, write_end = os.pipe()
    os.set_blocking(read_end, False)
    with FileIO(read_end, "r") as reader, FileIO(write_end, "w") as writer:
        yield reader, writer


async def _pump(
    pipe: int, key: str, lines: _Lines, ended: asyncio.Future[None]
) -> None:
    """Put each piece of ``pipe`` on ``lines``, until the pipe ends.

    Once the script has ``ended``, what the pipe holds is the last of it: a
    process that left the script's group may hold the pipe open, and write on.
    """
    left: int | None = None
    while left != 0:
        if left is None and ended.done():
            left = _unread(pipe)
            continue
        try:
            piece = os.read(pipe, _CHUNK if left is None else min(left, _CHUNK))
        except BlockingIOError:
            await _readable(pipe, ended)
            continue
        if not piece:
            return
        if left is not None:
            left -= len(piece)
        await lines.put({key: base64.b64encode(piece).decode()})


def _unread(pipe: int) -> int:
    """How many bytes ``pipe`` holds."""
    count = fcntl.ioctl(pipe, termios.FIONREAD, bytes(4))
    return int.from_bytes(count, sys.byteorder)


async def _readable(pipe: int, ended: asyncio.Future[None]) -> None:
    """Wait until ``pipe`` has output or its end, or the script has ``ended``."""
    loop = asyncio.get_running_loop()
    ready: asyncio.Future[None] = loop.create_future()

    def wake(*_: object) -> None:
        if not ready.done():
            ready.set_result(None)

    loop.add_reader(pipe, wake)
    ended.add_done_callback(wake)
    try:
        await ready
    finally:
        loop.remove_reader(pipe)
        ended.remove_done_callback(wake)


async def _end_group(group: int, grace_secs: float) -> None:
    """End each process of ``group``: SIGTERM, then SIGKILL after ``grace_secs``."""
    if not _signal(group, signal.SIGTERM):
        return
    try:
        async with asyncio.timeout(grace_secs):
            while _signal(group, 0):
                await asyncio.sleep(_GONE_POLL_SECS)
    except TimeoutError:
        _signal(group, signal.SIGKILL)
    except asyncio.CancelledError:
        # A server that is out of time leaves nothing behind.
        _signal(group, signal.SIGKILL)
        raise


def _signal(group: int, number: int) -> bool:
    """Send ``number`` to ``group``. Whether it still has a process."""
    try:
        os.killpg(group, number)
    except (ProcessLookupError, PermissionError):
        # macOS answers EPERM for a group whose processes are all zombies.
        return False
    return True
