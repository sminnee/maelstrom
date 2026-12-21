"""``mael run`` against a real orchestrator server, and with none."""

import http.server
import os
import subprocess
import sys
import threading
from contextlib import contextmanager
from pathlib import Path

import pytest
from click.testing import CliRunner
from served_orchestrator import PROJECT, point_config_at

from mael_cli.run_cli import run
from mael_domain.secret_store import InMemorySecretStore
from mael_domain.secrets import Kdf, SecretVault
from mael_orchestrator.sources import InMemoryWorktreeSource
from mael_orchestrator.world_build import worktree_entity

pytestmark = pytest.mark.binds_socket

PASSPHRASE = "correct horse battery"
TOKEN_VALUE = "t0ken-value"

# Each `#` hides the "$@" that `mael run` adds, so the `exit` can come last.
CONFIG = """
scripts:
  keyed:
    cmd: 'printf "%s|" "$TOKEN" >&2; printf "%s|" out "$@"; exit 7 #'
    secrets: [TOKEN]
  plain:
    cmd: 'read line; printf "%s|" "$line" "$FROM_CALLER" "$FROM_ENV" "$@"; exit 5 #'
"""


@pytest.fixture
def worktree(home) -> Path:
    project_path = home / "Projects" / PROJECT
    folder = project_path / f"{PROJECT}-alpha"
    folder.mkdir(parents=True)
    (project_path / ".mael").touch()
    (folder / ".maelstrom.yaml").write_text(CONFIG)
    (folder / ".env").write_text("FROM_ENV=dotenv\n")
    return folder


@pytest.fixture
def vault() -> SecretVault:
    vault = SecretVault(InMemorySecretStore(), kdf=Kdf(n=2, r=1, p=1))
    vault.unlock(PASSPHRASE, create=True)
    return vault


@pytest.fixture
def served_worktree(start_server, worktree, vault):
    """The worktree, on a server whose vault is unlocked."""
    entity = worktree_entity(PROJECT, {"name": "alpha", "path": str(worktree)})
    return start_server(InMemoryWorktreeSource(worktrees=[entity]), vault=vault)


def mael_run(*args: str):
    return CliRunner().invoke(run, ["-w", f"{PROJECT}.alpha", *args])


@pytest.mark.usefixtures("served_worktree")
def test_a_script_with_a_secret_shows_its_output_and_exit_code(vault):
    vault.set("TOKEN", TOKEN_VALUE, PROJECT)

    result = mael_run("keyed", "--help", "-w", "two words")

    assert result.exit_code == 7, result.output
    assert result.stdout == "out|--help|-w|two words|"
    assert result.stderr == f"{TOKEN_VALUE}|"


@pytest.mark.usefixtures("served_worktree")
def test_a_refusal_names_the_missing_secret():
    result = mael_run("keyed")

    assert result.exit_code == 1
    assert "TOKEN" in result.stderr


@pytest.mark.usefixtures("served_worktree")
def test_a_host_with_a_parent_runs_the_script_itself(vault, monkeypatch):
    vault.set("TOKEN", TOKEN_VALUE, PROJECT)
    monkeypatch.setenv("MAEL_PARENT_URL", "http://127.0.0.1:9")
    monkeypatch.setenv("MAEL_PARENT_KEY", "mael_parent")

    result = mael_run("keyed")

    assert (result.exit_code, result.stdout) == (7, "out|")


@contextmanager
def server_that_answers(reply: bytes):
    """A server that answers each POST with ``reply``, and ends the connection."""

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(reply)

        def log_message(self, format, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join(10)
        server.server_close()


def test_a_cut_reply_is_an_unknown_result(worktree):
    with server_that_answers(b'{"out": "aGVsbG8="}\n{"exi') as url:
        point_config_at(url)
        result = mael_run("keyed")

    assert result.exit_code == 1
    assert result.stdout == "hello"
    assert "result of keyed is unknown" in result.stderr


def test_a_reply_that_is_not_json_is_an_error(worktree):
    with server_that_answers(b"<html>\n") as url:
        point_config_at(url)
        result = mael_run("keyed")

    assert result.exit_code == 1
    assert "did not answer JSON" in result.stderr


@pytest.mark.e2e  # spawns a real `mael`
def test_a_script_with_no_secret_needs_no_server(worktree):
    env = {**os.environ, "FROM_CALLER": "caller", "MAEL_PRODUCTION": "1"}

    ran = subprocess.run(
        [Path(sys.executable).parent / "mael", "run", "plain", "--help", "two words"],
        cwd=worktree,
        env=env,
        input="typed\n",
        capture_output=True,
        text=True,
    )

    assert ran.returncode == 5, ran.stderr
    assert ran.stdout == "typed|caller|dotenv|--help|two words|"
