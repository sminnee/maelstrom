"""``mael secret``: what the command line adds to the secret routes.

``tests/test_secret_over_api.py`` proves the commands against a real server.
"""

import os
import socket
from pathlib import Path

import click
import pytest
from click.testing import CliRunner

from mael_cli.secret_cli import secret


@pytest.fixture
def no_server(tmp_path, monkeypatch) -> str:
    """A config that names a server, with nothing listening there."""
    monkeypatch.setenv("HOME", str(tmp_path))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        url = f"http://127.0.0.1:{sock.getsockname()[1]}"
    config = Path(os.environ["MAEL_NOTEBOOK_ROOT"]) / "config.yaml"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(f"orchestrator_url: {url}\n")
    return url


@pytest.mark.binds_socket
@pytest.mark.parametrize(
    "args",
    [
        ["unlock"],
        ["set", "API_KEY", "--global"],
        ["list"],
        ["rm", "API_KEY", "--global"],
    ],
    ids=["unlock", "set", "list", "rm"],
)
def test_each_command_fails_and_names_the_server_when_none_answers(no_server, args):
    result = CliRunner().invoke(secret, args, input="text\n")

    assert result.exit_code == 1
    assert no_server in result.output


def test_set_takes_no_value_as_an_argument(no_server):
    result = CliRunner().invoke(secret, ["set", "API_KEY", "canary-123", "--global"])

    assert result.exit_code == 2
    assert "unexpected extra argument" in result.output


def test_a_scope_is_a_project_or_global_and_not_both(no_server):
    result = CliRunner().invoke(
        secret, ["set", "API_KEY", "-p", "northwind", "--global"], input="v\n"
    )

    assert result.exit_code == 2
    assert "--project or --global" in result.output


CONFIG = """\
# The project's services.
services:
  # The API. It needs the token.
  api:
    command: serve   # inline comment
    env:
      MODE: dev

  worker:
    command: work
"""


class FakeStore:
    """The server's secret routes: it keeps each value set, or refuses."""

    def __init__(self, refusal: Exception | None = None):
        self.values: dict[tuple[str, str | None], str] = {}
        self.refusal = refusal

    def put(self, path, body):
        if self.refusal is not None:
            raise self.refusal
        self.values[(path.rsplit("/", 1)[1], body["project"])] = body["value"]
        return {}


@pytest.fixture
def imported(tmp_path):
    """A project with a root .env, two worktrees, and a fake store; ``run`` imports."""
    from unittest.mock import MagicMock, patch

    project = tmp_path / "proj"
    alpha, bravo = project / "proj-alpha", project / "proj-bravo"
    alpha.mkdir(parents=True)
    bravo.mkdir()
    (project / ".env").write_text("# root\nTOKEN=s3cr3t-value\nKEPT=1\n")
    (alpha / ".env").write_text("TOKEN=s3cr3t-value\nKEPT=1\n")
    (bravo / ".env").write_text("KEPT=1\n")
    (alpha / ".maelstrom.yaml").write_text(CONFIG)
    store = FakeStore()
    ctx = MagicMock(project="proj", project_path=project, worktree_path=alpha)

    def run(*args):
        with (
            patch("mael_cli.secret_cli.resolve_context", return_value=ctx),
            patch("mael_cli.secret_cli.resolve_project", return_value="proj"),
            patch(
                "mael_cli.secret_cli.OrchestratorClient.from_config",
                return_value=store,
            ),
        ):
            return CliRunner().invoke(secret, ["import", *args])

    return run, store, project, alpha, bravo


def test_import_stores_declares_and_removes_the_value(imported):
    run, store, project, alpha, _ = imported

    result = run("TOKEN", "--service", "api", "--service", "worker")

    assert result.exit_code == 0, result.output
    assert store.values == {("TOKEN", "proj"): "s3cr3t-value"}
    assert (alpha / ".maelstrom.yaml").read_text() == CONFIG.replace(
        "  api:\n", "  api:\n    secrets: [TOKEN]\n"
    ).replace("  worker:\n", "  worker:\n    secrets: [TOKEN]\n")
    assert (project / ".env").read_text() == "# root\nKEPT=1\n"
    assert (alpha / ".env").read_text() == "KEPT=1\n"
    assert "s3cr3t-value" not in result.output
    assert "Commit .maelstrom.yaml" in result.output


def test_a_second_import_does_not_declare_twice(imported):
    run, store, project, alpha, _ = imported
    run("TOKEN", "--service", "api")
    (project / ".env").write_text("TOKEN=new\n")

    result = run("TOKEN", "--service", "api")

    assert result.exit_code == 0, result.output
    assert (alpha / ".maelstrom.yaml").read_text().count("TOKEN") == 1


@pytest.mark.parametrize(
    ("name", "service", "refusal", "says"),
    [
        ("ABSENT", "api", None, "has no ABSENT"),
        ("TOKEN", "nope", None, "no service 'nope'"),
        ("TOKEN", "api", click.ClickException("The Secret store is locked."), "locked"),
    ],
    ids=["absent-name", "unknown-service", "store-refuses"],
)
def test_a_refused_import_changes_no_file(imported, name, service, refusal, says):
    run, store, project, alpha, bravo = imported
    store.refusal = refusal
    files = [
        project / ".env",
        alpha / ".env",
        bravo / ".env",
        alpha / ".maelstrom.yaml",
    ]
    before = [f.read_text() for f in files]

    result = run(name, "--service", service)

    assert result.exit_code == 1
    assert says in result.output
    assert [f.read_text() for f in files] == before
