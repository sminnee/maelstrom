"""``mael-orchestrator serve``, with the server itself patched out."""

import asyncio
import logging
import os
import re
import signal
import socket
import ssl
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from click.testing import CliRunner

from mael_domain.context import GlobalConfig
from mael_domain.github_model import GitHubCommandFailed, PrState, PrStatus
from mael_domain.state_db.types import SchemaTooOldError
from mael_domain.task import create, list_tasks
from mael_domain.task_table import InMemoryTaskTable
from mael_domain.worktree import CloseResult
from mael_domain.worktree_close import FullCloseResult
from mael_domain.worktree_steps import StepHook
from mael_orchestrator.cli import (
    DEFAULT_HOST,
    DEFAULT_LOG_LEVEL,
    DEFAULT_PORT,
    build_orchestrator,
    cli,
    run_server,
)
from mael_orchestrator.sources import (
    CloseBlocked,
    ListAllWorktreeSource,
    NotebookTaskSource,
    PrStateCache,
)


def test_serve_passes_its_flags_to_the_server():
    with patch("mael_orchestrator.cli.run_server") as run_server:
        result = CliRunner().invoke(
            cli,
            [
                "serve",
                "--host",
                "0.0.0.0",
                "--port",
                "9000",
                "--ui-origin",
                "https://box.ts.net:3040/",
            ],
        )
    assert result.exit_code == 0, result.output
    run_server.assert_called_once_with(
        [("0.0.0.0", None)],
        9000,
        DEFAULT_LOG_LEVEL,
        web_root=None,
        ui_origins=["https://box.ts.net:3040"],
    )


def test_serve_defaults_to_localhost_and_the_default_port():
    with patch("mael_orchestrator.cli.run_server") as run_server:
        result = CliRunner().invoke(cli, ["serve"])
    assert result.exit_code == 0, result.output
    # The suite's venv is a worktree's, not an installed release: no UI.
    run_server.assert_called_once_with(
        [(DEFAULT_HOST, None)],
        DEFAULT_PORT,
        DEFAULT_LOG_LEVEL,
        web_root=None,
        ui_origins=[],
    )


def test_serve_passes_a_web_root(tmp_path):
    with patch("mael_orchestrator.cli.run_server") as run_server:
        result = CliRunner().invoke(
            cli, ["serve"], env={"MAEL_WEB_ROOT": str(tmp_path)}
        )
    assert result.exit_code == 0, result.output
    assert run_server.call_args.kwargs["web_root"] == tmp_path


def serve_public(args: list[str], resolved, env=None):
    """``serve`` with the public host name resolving to ``resolved``.

    ``resolved`` is a list of addresses, or the error the lookup raises.
    """

    def resolve(name: str) -> list[str]:
        if isinstance(resolved, Exception):
            raise resolved
        return resolved

    with (
        patch("mael_orchestrator.cli.run_server") as run_server,
        patch("mael_orchestrator.cli.resolve_ipv4", resolve),
    ):
        result = CliRunner().invoke(cli, ["serve", *args], env=env)
    return result, run_server


def test_serve_speaks_tls_on_the_public_host_and_http_on_loopback(self_signed_cert):
    """``.env`` names the dev certificate, so the service command needs no
    TLS flags and no shell test for HTTPS."""
    cert, key = self_signed_cert
    env = {"DEV_TLS_CERT": str(cert), "DEV_TLS_KEY": str(key)}

    result, run_server = serve_public(
        ["--host", "127.0.0.1", "--public-host", "box.ts.net", "--port", "9000"],
        ["100.64.1.2", "127.0.0.1", "100.64.1.2"],
        env=env,
    )

    assert result.exit_code == 0, result.output
    (loopback, public), port = run_server.call_args.args[:2]
    assert loopback == ("127.0.0.1", None)
    assert public[0] == "100.64.1.2"
    assert isinstance(public[1], ssl.SSLContext)
    assert port == 9000
    assert "Serving on http://127.0.0.1:9000" in result.output
    assert "Serving on https://box.ts.net:9000 (100.64.1.2)" in result.output


def test_serve_adds_no_listener_for_a_loopback_public_host():
    """A dev env with no ``dev_host:`` passes ``--public-host localhost``."""
    result, run_server = serve_public(["--public-host", "localhost"], ["127.0.0.1"])

    assert result.exit_code == 0, result.output
    assert run_server.call_args.args[0] == [(DEFAULT_HOST, None)]


def test_serve_refuses_a_certificate_with_no_public_listener(self_signed_cert):
    cert, key = self_signed_cert
    env = {"DEV_TLS_CERT": str(cert), "DEV_TLS_KEY": str(key)}

    result, run_server = serve_public(
        ["--public-host", "localhost"], ["127.0.0.1"], env
    )

    assert result.exit_code == 2
    assert "--public-host" in result.output
    run_server.assert_not_called()


def test_serve_with_no_public_host_ignores_the_env_certificate(self_signed_cert):
    """A shell with a ``dev_https:`` worktree's ``.env`` sourced still serves."""
    cert, key = self_signed_cert
    env = {"DEV_TLS_CERT": str(cert), "DEV_TLS_KEY": str(key)}

    result, run_server = serve_public(["--port", "9000"], [], env)

    assert result.exit_code == 0, result.output
    assert run_server.call_args.args[0] == [(DEFAULT_HOST, None)]


def test_serve_refuses_a_public_host_beside_a_wildcard_host():
    result, run_server = serve_public(
        ["--host", "0.0.0.0", "--public-host", "box.ts.net"], ["100.64.1.2"]
    )

    assert result.exit_code == 2
    assert "--public-host" in result.output
    run_server.assert_not_called()


def test_serve_stops_when_the_public_host_does_not_resolve():
    """A supervisor restarts the unit, so it tries again once the tailnet is up."""
    result, run_server = serve_public(
        ["--public-host", "box.ts.net"], socket.gaierror(8, "nodename not known")
    )

    assert result.exit_code == 1
    assert "box.ts.net" in result.output
    run_server.assert_not_called()


def test_serve_refuses_a_certificate_without_its_key(tmp_path):
    cert = tmp_path / "dev.crt"
    cert.write_text("")
    result = CliRunner().invoke(cli, ["serve", "--tls-cert", str(cert)])
    assert result.exit_code == 2
    assert "--tls-key" in result.output


def test_serve_takes_no_root_flag():
    """The server talks to the daemon its own environment names. A flag here
    pointed the everyday orchestrator at a worktree's daemon, and back."""
    result = CliRunner().invoke(cli, ["serve", "--root", "/tmp/a"])
    assert result.exit_code == 2
    assert "no such option" in result.output.lower()


def test_a_bind_failure_is_an_error_not_a_traceback():
    with patch(
        "mael_orchestrator.cli.run_server", side_effect=OSError("address in use")
    ):
        result = CliRunner().invoke(cli, ["serve"])
    assert result.exit_code == 1
    assert "address in use" in result.output


def test_build_orchestrator_wires_the_notebook_list_all_and_a_worktree_opener(
    tmp_path, monkeypatch
):
    """The wiring the CLI does is what production runs; the flags tests never touch it.

    The daemon socket comes from the environment's own root, so this pins that
    the orchestrator talks to the daemon its environment names."""
    monkeypatch.setenv("MAEL_AGENT_ROOT", str(tmp_path / "root"))
    from unittest.mock import patch

    from mael_domain.desk_store import SqliteDeskStore
    from mael_domain.task_attachments import SqliteTaskAttachmentTable
    from mael_domain.worktree import WorktreeSetup

    projects_dir = tmp_path / "Projects"
    (projects_dir / "northwind").mkdir(parents=True)
    (projects_dir / "northwind" / ".mael").touch()
    setup = WorktreeSetup(
        path=projects_dir / "northwind" / "northwind-alpha",
        name="alpha",
        action="reused",
    )
    with (
        patch(
            "mael_orchestrator.cli.load_global_config",
            return_value=GlobalConfig(projects_dir=projects_dir),
        ),
        patch("mael_orchestrator.cli.SqliteTaskTable") as table,
        patch("mael_orchestrator.cli.open_state_db"),
        patch(
            "mael_orchestrator.cli.setup_worktree_for_branch", return_value=setup
        ) as open_wt,
        patch("mael_orchestrator.cli.refresh_env") as refresh,
    ):
        refresh.return_value.changed = False
        refresh.return_value.copy_back.added = []
        refresh.return_value.copy_back.conflicts = []
        orchestrator = build_orchestrator(vault=MagicMock())
        opened = orchestrator.opener.open_worktree("northwind", "feat/x")
        assert orchestrator.opener.refresh_env is not None
        refresh.assert_not_called()
        lines = orchestrator.opener.refresh_env("northwind", opened)
    assert isinstance(orchestrator.tasks, NotebookTaskSource)
    assert orchestrator.tasks.projects() == ["northwind"]
    assert orchestrator.tasks.table is table.return_value
    # One store: a task's start comes from the records the router writes.
    assert orchestrator.tasks.agents is orchestrator.daemon.agents
    assert isinstance(orchestrator.worktrees, ListAllWorktreeSource)
    assert isinstance(orchestrator.desk, SqliteDeskStore)
    # Not the in-memory default, which would lose every attached document at a restart.
    assert isinstance(orchestrator.document_store, SqliteTaskAttachmentTable)
    assert orchestrator.worktrees.projects_dir == projects_dir
    assert orchestrator.daemon.claude.socket_path == (
        f"{tmp_path / 'root'}/agent-daemon.sock"
    )
    assert opened is setup
    open_wt.assert_called_once()
    assert open_wt.call_args.args[:3] == (
        projects_dir / "northwind",
        "northwind",
        "feat/x",
    )
    assert open_wt.call_args.kwargs["run_install"] is False
    # The launch's write_env step rebuilds the .env from the parent template.
    assert lines == [".env unchanged."]
    refresh.assert_called_once()
    assert refresh.call_args.args[1:] == (
        "northwind",
        "alpha",
        projects_dir / "northwind",
        setup.path,
    )


def test_a_failed_env_refresh_is_a_warning_line_not_a_fault(tmp_path, monkeypatch):
    """A stale .env must not refuse a launch from the UI."""
    monkeypatch.setenv("MAEL_AGENT_ROOT", str(tmp_path / "root"))

    from mael_domain.worktree import WorktreeSetup

    setup = WorktreeSetup(path=tmp_path / "p-alpha", name="alpha", action="reused")
    with (
        patch(
            "mael_orchestrator.cli.load_global_config",
            return_value=GlobalConfig(projects_dir=tmp_path),
        ),
        patch("mael_orchestrator.cli.SqliteTaskTable"),
        patch("mael_orchestrator.cli.open_state_db"),
        patch(
            "mael_orchestrator.cli.refresh_env",
            side_effect=ValueError("bad yaml"),
        ),
    ):
        refresh_env = build_orchestrator(vault=MagicMock()).opener.refresh_env
        assert refresh_env is not None
        lines = refresh_env("p", setup)
    assert lines == ["Warning: .env not refreshed: bad yaml"]


def _worktree_source(tmp_path, monkeypatch, table=None) -> ListAllWorktreeSource:
    """The worktree source ``build_orchestrator`` wires, over ``table``."""
    worktrees = _orchestrator(tmp_path, monkeypatch, table).worktrees
    assert isinstance(worktrees, ListAllWorktreeSource)
    assert worktrees.ensure_terminal is not None
    return worktrees


def _orchestrator(tmp_path, monkeypatch, table=None, **config):
    """What ``build_orchestrator`` wires, over ``table`` and a config of ``config``."""
    monkeypatch.setenv("MAEL_AGENT_ROOT", str(tmp_path / "root"))

    with (
        patch(
            "mael_orchestrator.cli.load_global_config",
            return_value=GlobalConfig(projects_dir=tmp_path, **config),
        ),
        patch(
            "mael_orchestrator.cli.SqliteTaskTable",
            **({} if table is None else {"return_value": table}),
        ),
        patch("mael_orchestrator.cli.open_state_db"),
    ):
        return build_orchestrator(vault=MagicMock())


@pytest.mark.parametrize(
    ("dev_host", "ssh"), [("monolith.ts.net", True), (None, False)]
)
def test_the_host_has_ssh_when_dev_host_is_set(tmp_path, monkeypatch, dev_host, ssh):
    assert _orchestrator(tmp_path, monkeypatch, dev_host=dev_host).ssh is ssh


def test_the_terminal_ports_ask_the_running_cmux(tmp_path, monkeypatch, fake_cmux):
    worktrees = _worktree_source(tmp_path, monkeypatch)
    assert worktrees.ensure_terminal is not None
    url = worktrees.ensure_terminal("northwind", "alpha", "/p")
    assert worktrees.terminal_urls([("northwind", "alpha")]) == {
        ("northwind", "alpha"): url
    }
    assert fake_cmux.tabs("northwind-alpha") == [["Terminal"]]


def test_the_terminal_ports_outside_cmux(tmp_path, monkeypatch):
    worktrees = _worktree_source(tmp_path, monkeypatch)
    assert worktrees.ensure_terminal is not None
    # No terminal, and the user reads why.
    with pytest.raises(CloseBlocked, match="cmux could not make the terminal"):
        worktrees.ensure_terminal("northwind", "alpha", "/p")
    assert worktrees.terminal_urls([("northwind", "alpha")]) is None


def _force_close(
    worktrees: ListAllWorktreeSource, home, *, had_unmerged_work: bool
) -> None:
    """Force close alpha into ``home``, with the teardown standing in as a success."""
    closed = FullCloseResult(
        close=CloseResult(
            success=True,
            message="Worktree closed",
            branch="feat/orders",
            had_unmerged_work=had_unmerged_work,
        )
    )
    assert worktrees.force_close is not None
    with patch(
        "mael_orchestrator.cli.close_worktree_fully", new=AsyncMock(return_value=closed)
    ):
        asyncio.run(
            worktrees.force_close(
                "northwind", "alpha", "/p", hook=StepHook(), home=home
            )
        )


def _notebook(table: InMemoryTaskTable) -> NotebookTaskSource:
    return NotebookTaskSource(table, lambda: ["northwind"])


def test_a_force_close_over_unmerged_work_writes_a_reopen_task_to_its_home(
    tmp_path, monkeypatch
):
    table = InMemoryTaskTable()
    # The closed tasks: the reopen task carries on their comms.
    for task_id, branch, comms in [
        ("1", "feat/orders", ["c1"]),
        ("2", "feat/orders", ["c2", "c1"]),
        ("3", "feat/other", ["c3"]),
    ]:
        asyncio.run(
            create(
                table,
                project="northwind",
                title=task_id,
                id=task_id,
                branch=branch,
                comms=comms,
                status="done",
            )
        )
    worktrees = _worktree_source(tmp_path, monkeypatch, table)
    _force_close(worktrees, _notebook(table), had_unmerged_work=True)

    [task] = [
        t
        for t in asyncio.run(list_tasks(table, project="northwind"))
        if t.command == "reopen-branch"
    ]
    assert task.title == "Reopen feat/orders"
    assert task.branch == "feat/orders"
    assert task.comms == ["c1", "c2"]


def test_a_force_close_with_nothing_unmerged_writes_no_task(tmp_path, monkeypatch):
    table = InMemoryTaskTable()
    worktrees = _worktree_source(tmp_path, monkeypatch)
    _force_close(worktrees, _notebook(table), had_unmerged_work=False)

    assert asyncio.run(list_tasks(table, project="northwind")) == []


class _HomeThatFails:
    async def create(self, project, fields):
        raise OSError("disk full")


def test_a_force_close_still_succeeds_when_the_reopen_task_cannot_be_written(
    tmp_path, monkeypatch
):
    # The worktree is closed by then. Raising would report that close as failed.
    worktrees = _worktree_source(tmp_path, monkeypatch)
    _force_close(worktrees, _HomeThatFails(), had_unmerged_work=True)


async def _read_a_ready_pr(
    worktrees: ListAllWorktreeSource, monkeypatch, state: PrState = "ready"
) -> None:
    """Give the wired source a PR read that holds PR #118, ``state``, on feat/x,
    in a worktree whose local ``HEAD`` is the PR head."""

    async def head_sha(_path):
        return "deadbee"

    monkeypatch.setattr("mael_orchestrator.sources.get_head_sha_async", head_sha)
    pr = PrStatus(
        number=118, commits=1, url="", state=state, is_draft=False, head_oid="deadbee"
    )

    async def read(_cwd, _branches):
        return {"feat/x": pr}

    worktrees.prs = PrStateCache(read=read)
    await worktrees.prs.refresh(Path("/p/northwind"), {"feat/x"})


async def test_the_merge_port_merges_with_the_orchestrator_token(tmp_path, monkeypatch):
    """The token is the point of the port: without it the merge uses the
    narrow token the agents share."""
    monkeypatch.setattr(
        "mael_orchestrator.cli.github.orchestrator_token", lambda: "ghp_merge"
    )
    worktrees = _worktree_source(tmp_path, monkeypatch)
    await _read_a_ready_pr(worktrees, monkeypatch)
    assert worktrees.merge is not None
    with patch("mael_orchestrator.cli.github.merge_pr") as merge_pr:
        await worktrees.merge("northwind", "feat/x", "/p/alpha")
    merge_pr.assert_called_once_with(
        118, cwd=Path("/p/alpha"), head_oid="deadbee", token="ghp_merge"
    )


async def test_the_auto_merge_port_uses_the_orchestrator_token(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "mael_orchestrator.cli.github.orchestrator_token", lambda: "ghp_merge"
    )
    worktrees = _worktree_source(tmp_path, monkeypatch)
    await _read_a_ready_pr(worktrees, monkeypatch, state="ci-running")
    assert worktrees.auto_merge is not None
    with patch("mael_orchestrator.cli.github.set_auto_merge") as set_auto_merge:
        await worktrees.auto_merge("northwind", "feat/x", "/p/alpha", True)
    set_auto_merge.assert_called_once_with(
        118, cwd=Path("/p/alpha"), head_oid="deadbee", on=True, token="ghp_merge"
    )


@pytest.mark.parametrize(
    ("port", "model", "extra", "keywords"),
    [
        ("sync", "run_sync", ("plain",), {}),
        ("close", "close_worktree_fully", (), {}),
        ("force_close", "close_worktree_fully", (), {"home": _HomeThatFails()}),
        ("trash", "trash_worktree_fully", (), {}),
    ],
)
async def test_each_port_that_writes_to_github_uses_the_orchestrator_token(
    tmp_path, monkeypatch, port, model, extra, keywords
):
    """A UI action runs for any project; the inherited token is maelstrom's."""
    monkeypatch.setattr(
        "mael_orchestrator.cli.github.orchestrator_token", lambda: "ghp_orch"
    )
    worktrees = _worktree_source(tmp_path, monkeypatch)
    done = SimpleNamespace(
        ok=True,
        close=CloseResult(success=True, message="ok", branch="feat/x"),
        report=None,
    )
    with patch(f"mael_orchestrator.cli.{model}", new=AsyncMock(return_value=done)) as m:
        await getattr(worktrees, port)(
            "northwind", "alpha", "/p/alpha", *extra, hook=StepHook(), **keywords
        )
    assert m.call_args.kwargs["token"] == "ghp_orch"


async def test_the_merge_port_reports_what_github_refused(
    tmp_path, monkeypatch, caplog
):
    """The refusal goes to the button and to the log: the button text is gone
    once it is dismissed."""
    worktrees = _worktree_source(tmp_path, monkeypatch)
    await _read_a_ready_pr(worktrees, monkeypatch)
    assert worktrees.merge is not None
    refused = GitHubCommandFailed("merge the pull request", "Head branch was modified")
    with patch("mael_orchestrator.cli.github.merge_pr", side_effect=refused):
        with pytest.raises(CloseBlocked, match="Head branch was modified"):
            await worktrees.merge("northwind", "feat/x", "/p/alpha")
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert any("Head branch was modified" in r.getMessage() for r in warnings)


@pytest.mark.usefixtures("migrated_notebook")
def test_serve_sets_up_logging_with_timestamps_before_it_serves():
    """The log must name when and how bad, or a crash leaves nothing to read.

    Without configuration every ``log.exception`` goes to the root logger's
    last-resort handler: no timestamp, no level, and every ``log.info``
    dropped.
    """
    with (
        patch("mael_orchestrator.cli.serve_app"),
        patch("mael_orchestrator.cli.build_orchestrator"),
        patch("mael_orchestrator.cli.build_push"),
    ):
        run_server([(DEFAULT_HOST, None)], DEFAULT_PORT, log_level="INFO")
    root = logging.getLogger()
    assert root.level == logging.INFO
    assert root.handlers, "no handler was installed"
    formatter = root.handlers[0].formatter
    assert formatter is not None
    line = formatter.format(
        logging.LogRecord("m", logging.WARNING, "p", 1, "the message", None, None)
    )
    assert "the message" in line
    assert "WARNING" in line
    # A timestamp, not just the text.
    assert re.search(r"\d{4}-\d{2}-\d{2}", line), line


@pytest.mark.usefixtures("migrated_notebook")
def test_an_exception_that_escapes_a_task_is_logged(capsys):
    """A task that dies with nobody awaiting it must still say so."""
    captured = {}

    async def scenario(*_args, **_kwargs):
        captured["handler"] = asyncio.get_running_loop().get_exception_handler()

    with (
        patch("mael_orchestrator.cli.build_orchestrator"),
        patch("mael_orchestrator.cli.build_push"),
        patch("mael_orchestrator.cli.build_app"),
        patch("mael_orchestrator.cli.serve_app", new=scenario),
    ):
        run_server([(DEFAULT_HOST, None)], DEFAULT_PORT)

    assert captured["handler"] is not None, "no loop exception handler was installed"

    loop = asyncio.new_event_loop()
    try:
        captured["handler"](loop, {"message": "task blew up"})
    finally:
        loop.close()
    # Stderr, because that is the stream ``mael env`` captures to the log file.
    assert "task blew up" in capsys.readouterr().err


@pytest.mark.usefixtures("migrated_notebook")
def test_a_sigterm_shuts_the_server_down_cleanly():
    """A supervised restart sends SIGTERM, not Ctrl-C.

    Without a handler the default terminates the process outright, so
    ``runner.cleanup`` never runs and the orchestrator never stops: pollers
    are left running and the desk is never flushed.
    """
    stopped = []

    async def scenario(*_args, **_kwargs):
        loop = asyncio.get_running_loop()
        # The handler must be installed by the time the server is serving.
        assert loop._signal_handlers.get(signal.SIGTERM) is not None, (
            "SIGTERM is not handled"
        )
        os.kill(os.getpid(), signal.SIGTERM)
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            stopped.append("cancelled")
            raise

    with (
        patch("mael_orchestrator.cli.build_orchestrator"),
        patch("mael_orchestrator.cli.build_push"),
        patch("mael_orchestrator.cli.build_app"),
        patch("mael_orchestrator.cli.serve_app", new=scenario),
    ):
        run_server([(DEFAULT_HOST, None)], DEFAULT_PORT)

    assert stopped == ["cancelled"]


def test_an_unmigrated_state_database_refuses_to_serve(tmp_path, monkeypatch):
    """An ordinary open names the fix rather than upgrading under a running server.

    Every worktree shares one ``~/.maelstrom``, so a database this build cannot
    read is Tuesday. Refusing is the only non-destructive answer, and the
    message has to carry the command that clears it.
    """
    monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(tmp_path))
    with (
        patch("mael_orchestrator.cli.build_orchestrator"),
        patch("mael_orchestrator.cli.build_app"),
        patch("mael_orchestrator.cli.serve_app"),
        pytest.raises(SchemaTooOldError) as exc,
    ):
        run_server([(DEFAULT_HOST, None)], DEFAULT_PORT)
    assert "bin/install" in str(exc.value)


def test_serve_reports_a_refused_state_database_as_an_error(tmp_path, monkeypatch):
    """The refusal reaches the user as one line, not as a traceback."""
    monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(tmp_path))
    with patch(
        "mael_orchestrator.cli.run_server",
        side_effect=SchemaTooOldError("run `bin/install`"),
    ):
        result = CliRunner().invoke(cli, ["serve"])
    assert result.exit_code == 1
    assert "bin/install" in result.output


@pytest.mark.usefixtures("migrated_notebook")
def test_serve_reports_a_missing_daemon_root_as_an_error(monkeypatch):
    """The root has no fallback, so its absence must name the fix, not end in a
    traceback."""
    monkeypatch.delenv("MAEL_AGENT_ROOT")
    with patch("mael_orchestrator.cli.serve_app"):
        result = CliRunner().invoke(cli, ["serve"])
    assert result.exit_code == 1
    assert "MAEL_AGENT_ROOT is not set" in result.output


def test_a_maelstrom_dir_that_does_not_exist_is_created(tmp_path, monkeypatch):
    """A machine that has never run a mael command has no ~/.maelstrom.

    sqlite3 raises OperationalError rather than creating the directory, and
    that is not a StateDbError, so the refusal handler would miss it and the
    user would see a traceback.
    """
    home = tmp_path / "never-used"
    monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(home))
    with (
        patch("mael_orchestrator.cli.build_orchestrator"),
        patch("mael_orchestrator.cli.build_app"),
        patch("mael_orchestrator.cli.serve_app"),
        pytest.raises(SchemaTooOldError),
    ):
        run_server([(DEFAULT_HOST, None)], DEFAULT_PORT)
    assert home.is_dir()


@pytest.mark.parametrize(
    ("hours", "idle_stop"),
    [
        pytest.param(0.0, None, id="off"),
        pytest.param(6.0, timedelta(hours=6), id="on"),
    ],
)
def test_the_idle_stop_limit_comes_from_the_config(
    tmp_path, monkeypatch, hours, idle_stop
):
    orch = _orchestrator(tmp_path, monkeypatch, agent_idle_stop_hours=hours)
    assert orch._idle_stop == idle_stop


def test_the_vault_reaches_each_env_start_as_the_resolver(tmp_path, monkeypatch):
    """One vault: an unlock through the app reaches the start, with its install."""
    from unittest.mock import AsyncMock, MagicMock

    from mael_domain.secret_store import FileSecretStore
    from mael_domain.secrets import Kdf, SecretVault
    from mael_domain.worktree_steps import SequenceResult

    monkeypatch.setenv("MAEL_AGENT_ROOT", str(tmp_path / "root"))
    vault = SecretVault(FileSecretStore(tmp_path / "secrets"), kdf=Kdf(n=2, r=1, p=1))
    vault.unlock("correct horse battery", create=True)
    vault.set("API_KEY", "value")
    run_env = AsyncMock(return_value=SequenceResult(messages=[]))
    with (
        patch(
            "mael_orchestrator.cli.load_global_config",
            return_value=GlobalConfig(projects_dir=tmp_path),
        ),
        patch("mael_orchestrator.cli.SqliteTaskTable"),
        patch("mael_orchestrator.cli.open_state_db"),
        patch("mael_orchestrator.cli.run_env", run_env),
    ):
        worktrees = build_orchestrator(vault=vault).worktrees
        assert isinstance(worktrees, ListAllWorktreeSource)
        assert worktrees.env is not None
        asyncio.run(
            worktrees.env(  # type: ignore[misc]
                "northwind",
                "alpha",
                "/p",
                "start",
                None,
                hook=MagicMock(),
                install=True,
            )
        )
    resolve = run_env.call_args.kwargs["secrets"]
    assert resolve(["API_KEY"], None) == {"API_KEY": "value"}
    assert run_env.call_args.kwargs["install"] is True


def test_the_vault_reaches_the_env_refresh_of_an_opened_worktree(tmp_path, monkeypatch):
    """A reused worktree's ``.env`` rebuild resolves from the app's one vault."""
    from mael_domain.secret_store import FileSecretStore
    from mael_domain.secrets import SecretVault
    from mael_domain.worktree import WorktreeSetup

    monkeypatch.setenv("MAEL_AGENT_ROOT", str(tmp_path / "root"))
    vault = SecretVault(FileSecretStore(tmp_path / "secrets"))
    setup = WorktreeSetup(path=tmp_path / "p-alpha", name="alpha", action="reused")
    with (
        patch(
            "mael_orchestrator.cli.load_global_config",
            return_value=GlobalConfig(projects_dir=tmp_path),
        ),
        patch("mael_orchestrator.cli.SqliteTaskTable"),
        patch("mael_orchestrator.cli.open_state_db"),
        patch("mael_orchestrator.cli.refresh_env") as refresh_env,
    ):
        write_env = build_orchestrator(vault=vault).opener.refresh_env
        assert write_env is not None
        write_env("p", setup)
    assert refresh_env.call_args.kwargs["secrets"] == vault.resolve
