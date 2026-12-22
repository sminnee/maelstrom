"""Tests for the executors of mael_common.shell, with real child processes."""

import asyncio
import os
import subprocess
import sys

import pytest

from mael_common.shell import run as shell
from mael_common.shell.command import Command, RawShell, with_env, with_secrets
from mael_common.shell.env import Env
from mael_common.shell.run import (
    replace_process,
    run_cmd,
    run_cmd_async,
    spawn,
    spawn_async,
)


class TestRunCmdEnv:
    """Tests for the env merging behaviour of run_cmd (the execution chokepoint)."""

    def test_env_merges_over_os_environ(self, monkeypatch):
        """A provided env dict is merged over os.environ, not used wholesale."""
        monkeypatch.setenv("MAEL_PRESERVED", "from_parent")
        result = run_cmd(
            with_env(
                Command(["sh", "-c", "echo $MAEL_PRESERVED $MAEL_EXTRA"]),
                {"MAEL_EXTRA": "added"},
            ),
            quiet=True,
        )
        # Parent var survives the merge, and the override is applied.
        assert result.stdout.strip() == "from_parent added"

    def test_timeout_kills_a_command_that_overruns(self):
        """A long-running command needs a deadline the caller can set.

        The chokepoint owns it, so a streaming command can be bounded the same
        way a captured one is.
        """
        with pytest.raises(subprocess.TimeoutExpired):
            run_cmd(Command(["sleep", "5"]), quiet=True, timeout=0.1)

    def test_echo_precedes_a_streamed_command_output(self):
        """The `$ cmd` line must land before the output it describes.

        A streamed child writes to the shared stdout directly. Python block-buffers
        its own stdout when stdout is not a terminal, so an unflushed echo arrives
        after the child's output and appears to label the wrong command. This runs
        in a real subprocess through a pipe: pytest's capture replaces stdout and
        hides the interleaving.
        """
        out = subprocess.run(
            [
                sys.executable,
                "-c",
                "from mael_common.shell.run import run_cmd;"
                "from mael_common.shell.command import Command;"
                "run_cmd(Command(['echo', 'child-output']), stream=True)",
            ],
            capture_output=True,
            text=True,
            check=True,
        ).stdout

        assert out.index("$ echo child-output") < out.index("child-output\n")

    def test_env_none_uses_inherited_environment(self, monkeypatch):
        """With env=None the child inherits the parent environment unchanged."""
        monkeypatch.setenv("MAEL_PRESERVED", "inherited")
        result = run_cmd(Command(["sh", "-c", "echo $MAEL_PRESERVED"]), quiet=True)
        assert result.stdout.strip() == "inherited"


class TestRunCmdAsync:
    """``run_cmd_async`` is ``run_cmd``'s contract, off the calling thread.

    The model shells out from a server that holds one loop for every client,
    so a blocking wait stalls all of them. Keeping the contract identical is
    what lets a call site convert by adding ``await`` and nothing else. It is
    the only public async runner, so every async command in the codebase is
    one grep away.
    """

    def test_it_returns_a_completed_process_like_run_cmd(self):
        result = asyncio.run(
            run_cmd_async(
                Command(["sh", "-c", "printf out; printf err >&2"]), quiet=True
            )
        )
        assert result.stdout == "out"
        assert result.stderr == "err"
        assert result.returncode == 0

    def test_it_raises_on_a_non_zero_exit_like_run_cmd(self):
        """``check=True`` is the default on both, so a converted caller keeps
        the error handling it already had."""
        with pytest.raises(subprocess.CalledProcessError):
            asyncio.run(run_cmd_async(Command(["false"]), quiet=True))

    def test_check_false_returns_the_failure_instead_of_raising(self):
        """A server has no script to abort, so it reads the code instead."""
        result = asyncio.run(
            run_cmd_async(Command(["sh", "-c", "exit 3"]), quiet=True, check=False)
        )
        assert result.returncode == 3

    def test_it_captures_both_streams(self):
        result = asyncio.run(
            run_cmd_async(
                Command(["sh", "-c", "printf out; printf err >&2; exit 3"]),
                quiet=True,
                check=False,
            )
        )
        assert (result.stdout, result.stderr, result.returncode) == ("out", "err", 3)

    def test_text_false_returns_stdout_as_its_bytes(self):
        """An image read must not pass through a UTF-8 decode, which would
        replace its invalid bytes. stderr stays text, for the error message."""
        result = asyncio.run(
            run_cmd_async(
                Command(["sh", "-c", r"printf '\211PNG\000\377'; printf err >&2"]),
                quiet=True,
                text=False,
            )
        )
        assert (result.stdout, result.stderr) == (b"\x89PNG\x00\xff", "err")

    def test_a_raw_string_goes_through_a_shell(self):
        """``RawShell`` is the one way a raw string reaches the chokepoint, so
        a grep for it finds every place user text is executed."""
        result = asyncio.run(
            run_cmd_async(Command(RawShell("echo a | tr a b")), quiet=True)
        )
        assert result.stdout.strip() == "b"

    def test_a_bare_argv_takes_no_shell(self):
        """No shell on the async path either, so a metacharacter in an
        argument is data, not syntax."""
        result = asyncio.run(run_cmd_async(Command(["echo", "a; whoami"]), quiet=True))
        assert result.stdout.strip() == "a; whoami"
        assert result.args == ["echo", "a; whoami"]

    def test_it_runs_in_the_given_directory(self, tmp_path):
        (tmp_path / "marker.txt").write_text("x")
        result = asyncio.run(run_cmd_async(Command(["ls"], cwd=tmp_path), quiet=True))
        assert "marker.txt" in result.stdout

    def test_a_timeout_kills_the_whole_process_group(self):
        """A pipeline's children must die with it, or they hold the worktree."""
        with pytest.raises(subprocess.TimeoutExpired):
            asyncio.run(
                run_cmd_async(
                    Command(RawShell("sleep 30 | cat")), quiet=True, timeout=0.3
                )
            )

    def test_a_cancelled_run_kills_its_child(self, tmp_path):
        """A caller's timeout cancels the await; the child must not outlive it."""
        pidfile = tmp_path / "pid"

        async def scenario():
            run = asyncio.create_task(
                run_cmd_async(
                    Command(RawShell(f"echo $$ > {pidfile}; exec sleep 30")),
                    quiet=True,
                )
            )
            while not pidfile.exists() or not pidfile.read_text().strip():
                await asyncio.sleep(0.01)
            run.cancel()
            with pytest.raises(asyncio.CancelledError):
                await run
            return int(pidfile.read_text())

        pid = asyncio.run(scenario())
        with pytest.raises(ProcessLookupError):
            os.kill(pid, 0)

    def test_it_does_not_block_the_loop(self):
        """The point of the async twin: other work runs while the child does."""
        ticks = []

        async def scenario():
            async def tick():
                for _ in range(5):
                    ticks.append(1)
                    await asyncio.sleep(0.01)

            ticker = asyncio.create_task(tick())
            await run_cmd_async(Command(["sh", "-c", "sleep 0.2"]), quiet=True)
            ticker.cancel()

        asyncio.run(scenario())
        assert len(ticks) > 1, "the loop was blocked for the whole command"


class TestAuditPrecedesEcho:
    """Every entry point audits before it echoes.

    The audit log and the console are read side by side, so an entry point
    that reversed the two would make one command appear in a different order
    from the next depending only on which runner the caller picked.
    """

    def _order(self, monkeypatch):
        order = []
        monkeypatch.setattr(shell, "_audit", lambda cmd: order.append("audit"))
        monkeypatch.setattr(shell, "_echo", lambda cmd: order.append("echo"))
        return order

    def test_run_cmd_audits_first(self, monkeypatch):
        order = self._order(monkeypatch)
        run_cmd(Command(["true"]))
        assert order == ["audit", "echo"]

    def test_run_cmd_async_audits_first(self, monkeypatch):
        order = self._order(monkeypatch)
        asyncio.run(run_cmd_async(Command(["true"])))
        assert order == ["audit", "echo"]

    def test_replace_process_audits_first(self, monkeypatch):
        """``replace_process`` never returns, so the exec is stubbed to end the call."""
        order = self._order(monkeypatch)
        monkeypatch.setattr(
            shell.os, "execvpe", lambda *a: (_ for _ in ()).throw(_ExecCalled())
        )
        with pytest.raises(_ExecCalled):
            replace_process(Command(["true"]))
        assert order == ["audit", "echo"]

    def test_the_audit_line_holds_no_env_value(self, caplog):
        cmd = with_secrets(
            with_env(Command(["true"]), {"PLAIN": "v4lue"}), {"TOKEN": "s3cret"}
        )
        with caplog.at_level("INFO", logger="mael_common.shell"):
            run_cmd(cmd, quiet=True)

        assert "PLAIN=*** TOKEN=*** true" in caplog.text
        assert "v4lue" not in caplog.text
        assert "s3cret" not in caplog.text


class _ExecCalled(Exception):
    """Stands in for the exec that would replace this process."""


_PRINT_ENV = Command(["sh", "-c", 'pwd; echo "$KEPT"; echo "${INHERITED-unset}"'])


class TestCommandFolderAndEnv:
    """Each executor gives the process the folder and the resolved env of the Command."""

    @pytest.mark.parametrize(
        "start",
        [
            pytest.param(lambda cmd: run_cmd(cmd, quiet=True).stdout, id="run_cmd"),
            pytest.param(
                lambda cmd: asyncio.run(run_cmd_async(cmd, quiet=True)).stdout,
                id="run_cmd_async",
            ),
            pytest.param(
                lambda cmd: spawn(cmd, stdout=subprocess.PIPE, text=True).communicate()[
                    0
                ],
                id="spawn",
            ),
        ],
    )
    def test_the_process_gets_the_folder_and_only_the_whole_env(
        self, start, tmp_path, monkeypatch
    ):
        monkeypatch.setenv("INHERITED", "leak")
        cmd = Command(
            _PRINT_ENV.run, cwd=tmp_path, env=Env(inherit=False, set={"KEPT": "kept"})
        )

        assert start(cmd).split("\n") == [str(tmp_path), "kept", "unset", ""]

    def test_replace_process_gives_the_whole_env_to_execve(self, tmp_path):
        """A real exec, in a child: the child replaces itself and prints."""
        script = (
            "from pathlib import Path;"
            "from mael_common.shell.command import Command;"
            "from mael_common.shell.env import Env;"
            "from mael_common.shell.run import replace_process;"
            "replace_process(Command(['sh', '-c', 'pwd; echo \"$KEPT\"; "
            'echo "${INHERITED-unset}"\'], cwd=Path(%r), '
            "env=Env(inherit=False, set={'KEPT': 'kept'})), quiet=True)"
        ) % str(tmp_path)
        out = subprocess.run(
            [sys.executable, "-c", script],
            capture_output=True,
            text=True,
            check=True,
            env={**os.environ, "INHERITED": "leak"},
        ).stdout

        assert out.split("\n") == [str(tmp_path), "kept", "unset", ""]

    def test_run_cmd_stdin_devnull_closes_the_child_stdin(self):
        result = run_cmd(
            Command(["cat"]), quiet=True, stdin=subprocess.DEVNULL, timeout=5
        )

        assert result.stdout == ""


class TestSpawn:
    """``spawn`` and ``spawn_async`` start the child in its own session."""

    def test_spawn_child_leads_its_own_session_and_its_pipes_work(self):
        proc = spawn(
            Command(["cat"]),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        sid = os.getsid(proc.pid)  # cat blocks on its stdin, so it is alive
        out, _ = proc.communicate("piped\n", timeout=5)

        assert sid == proc.pid
        assert out == "piped\n"

    def test_spawn_async_child_leads_its_own_session_with_a_line_limit(self):
        async def scenario():
            proc = await spawn_async(
                Command(["sh", "-c", "read x; printf '%0100d'"]),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                limit=10,
            )
            assert proc.stdin is not None and proc.stdout is not None
            sid = os.getsid(proc.pid)  # the child blocks on read, so it is alive
            proc.stdin.write(b"go\n")
            proc.stdin.close()
            with pytest.raises(ValueError):
                await proc.stdout.readline()
            await proc.wait()
            return proc.pid, sid

        pid, sid = asyncio.run(scenario())
        assert sid == pid
