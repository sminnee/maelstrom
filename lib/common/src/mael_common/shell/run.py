"""The executors: the one place a process starts.

Every executor takes a :class:`~mael_common.shell.command.Command`, calls
:func:`~mael_common.shell.command.normalise`, resolves the env over ``os.environ``, and
writes the command to the audit log. Choose one by what you do with the
process:

- ``run_cmd`` — start it and wait for it. Captures or streams the output.
- ``run_cmd_async`` — ``run_cmd``'s contract on an event loop. Always captures.
- ``replace_process`` — replace this process. Never returns.
- ``spawn`` — start it and keep a :class:`subprocess.Popen`.
- ``spawn_async`` — start it and keep an :class:`asyncio.subprocess.Process`.

``spawn`` and ``spawn_async`` start the child in its own session, so one
``killpg`` ends it and every process it started. ``run_cmd`` does not, so a
Ctrl-C still reaches an interactive streamed child. ``run_cmd_async`` does,
so a timeout kills a pipeline whole.
"""

import asyncio
import logging
import os
import signal
import subprocess
from contextlib import suppress
from pathlib import Path
from typing import IO, Any, NoReturn

from .command import Command, RawShell, describe, normalise
from .env import resolve_env

#: Every command the executors start, for anything that wants an audit trail.
#: A module logger and not a caller-passed one: one handler sees every
#: command, however deep the caller sits.
log = logging.getLogger("mael_common.shell")

#: A ``stdin`` / ``stdout`` / ``stderr`` argument, as ``subprocess`` takes it.
Stream = int | IO[Any] | None


def _audit(cmd: Command) -> None:
    """Record one command on the audit log.

    ``RawShell`` is called out by name. A structured command was built by
    this codebase; raw text came from outside it, and that difference is what
    an auditor is reading the log to find.
    """
    kind = "raw shell" if isinstance(cmd.run, RawShell) else "command"
    log.info("%s in %s: %s", kind, cmd.cwd or Path.cwd(), describe(cmd))


def _echo(cmd: Command) -> None:
    """Print the `$ cmd` line.

    Flushed: a streamed child writes to the shared stdout directly, and a
    block-buffered echo would land after the output it labels.
    """
    print(f"$ {describe(cmd)}", flush=True)


def _start(
    cmd: Command, *, quiet: bool = True, replace_process: bool = False
) -> tuple[list[str], Path | None, dict[str, str] | None]:
    """Audit and echo ``cmd``, then give the argv, folder and env that start it.

    The env is ``None`` when the process inherits this one unchanged.
    """
    _audit(cmd)
    if not quiet:
        _echo(cmd)
    n = normalise(cmd, replace_process=replace_process)
    assert isinstance(n.run, list)
    env = None if n.env.is_inherited else resolve_env(n.env, os.environ)
    return n.run, n.cwd, env


def kill_process_group(proc: "asyncio.subprocess.Process | subprocess.Popen") -> None:
    """Kill ``proc``'s whole process group, falling back to the child alone."""
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        # The group went between the timeout and the kill.
        with suppress(ProcessLookupError):
            proc.kill()


def run_cmd(
    cmd: Command,
    *,
    quiet: bool = False,
    check: bool = True,
    stream: bool = False,
    timeout: float | None = None,
    stdin: Stream = None,
    stdout: Stream = None,
    stderr: Stream = None,
) -> subprocess.CompletedProcess:
    """Run ``cmd`` and wait for it.

    ``stream=True`` sends the child's output to ``stdout`` and ``stderr`` as it
    runs, this process's own when they are ``None``, so ``stdout``/``stderr``
    on the result are empty. Otherwise they are captured as text.

    ``timeout`` bounds the wait in seconds and raises
    ``subprocess.TimeoutExpired``; ``None`` waits forever.

    ``stdin=subprocess.DEVNULL`` closes the child's stdin, for a child that
    must not read the terminal.
    """
    argv, cwd, env = _start(cmd, quiet=quiet)
    return subprocess.run(
        argv,
        cwd=cwd,
        env=env,
        stdin=stdin,
        stdout=stdout if stream else subprocess.PIPE,
        stderr=stderr if stream else subprocess.PIPE,
        text=True,
        check=check,
        timeout=timeout,
    )


async def run_cmd_async(
    cmd: Command,
    *,
    quiet: bool = False,
    check: bool = True,
    timeout: float | None = None,
    text: bool = True,
) -> subprocess.CompletedProcess:
    """:func:`run_cmd`'s contract, without blocking the calling thread.

    Same :class:`~subprocess.CompletedProcess`, and the same
    ``CalledProcessError`` when ``check`` is set, so a caller converts by
    adding ``await``.

    There is no ``stream``: streaming interleaves output from every concurrent
    job. Output is always captured.

    ``timeout`` raises ``subprocess.TimeoutExpired``. The child gets its own
    session, so a timeout or a cancel kills a pipeline whole.

    ``text=False`` leaves ``stdout`` as bytes, for output that is not text,
    such as an image blob. ``stderr`` is still decoded.
    """
    argv, cwd, env = _start(cmd, quiet=quiet)
    proc = await asyncio.create_subprocess_exec(
        *argv,
        cwd=cwd,
        env=env,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except TimeoutError:
        kill_process_group(proc)
        await proc.wait()
        raise subprocess.TimeoutExpired(describe(cmd), timeout or 0) from None
    except asyncio.CancelledError:
        # A caller's timeout arrives as a cancel. The child must not outlive the await.
        kill_process_group(proc)
        await asyncio.shield(proc.wait())
        raise
    code = proc.returncode if proc.returncode is not None else -1
    stdout = out.decode("utf-8", "replace") if text else out
    result = subprocess.CompletedProcess(
        argv, code, stdout, err.decode("utf-8", "replace")
    )
    if check:
        result.check_returncode()
    return result


def replace_process(cmd: Command, *, quiet: bool = False) -> NoReturn:
    """Replace this process with ``cmd``. Never returns.

    A pipeline's ``sh -c`` wrapper starts with ``exec``, so nothing lingers. The process
    gets the folder of ``cmd`` and its whole resolved env through ``execve``.

    Separate from :func:`run_cmd` because an exec has no result to check, no
    output to capture and no wait to bound.
    """
    argv, cwd, env = _start(cmd, quiet=quiet, replace_process=True)
    if cwd is not None:
        os.chdir(cwd)
    os.execvpe(argv[0], argv, env if env is not None else os.environ)


def spawn(
    cmd: Command,
    *,
    stdin: Stream = None,
    stdout: Stream = None,
    stderr: Stream = None,
    text: bool = False,
) -> subprocess.Popen:
    """Start ``cmd`` in its own session and give back its handle.

    Nothing is echoed. A failed start raises as :class:`subprocess.Popen`
    raises, so each caller keeps its own message.
    """
    argv, cwd, env = _start(cmd)
    return subprocess.Popen(
        argv,
        cwd=cwd,
        env=env,
        stdin=stdin,
        stdout=stdout,
        stderr=stderr,
        text=text,
        start_new_session=True,
    )


async def spawn_async(
    cmd: Command,
    *,
    stdin: Stream = None,
    stdout: Stream = None,
    stderr: Stream = None,
    limit: int | None = None,
) -> asyncio.subprocess.Process:
    """:func:`spawn` on an event loop: an :class:`asyncio.subprocess.Process`.

    ``limit`` is the line limit of the stream readers. A failed start raises
    as ``create_subprocess_exec`` raises.
    """
    argv, cwd, env = _start(cmd)
    extra: dict[str, Any] = {} if limit is None else {"limit": limit}
    return await asyncio.create_subprocess_exec(
        *argv,
        cwd=cwd,
        env=env,
        stdin=stdin,
        stdout=stdout,
        stderr=stderr,
        start_new_session=True,
        **extra,
    )
