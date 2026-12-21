"""``mael secret`` against a real orchestrator server."""

import json
import os
import time
from pathlib import Path

import pytest
from click.testing import CliRunner
from served_orchestrator import PROJECT

from mael_cli.attention_cli import attention
from mael_cli.env_cli import env as env_group
from mael_cli.secret_cli import secret
from mael_domain.secret_store import FileSecretStore, secrets_dir
from mael_domain.secrets import SecretVault
from mael_orchestrator.cli import env_runner
from mael_orchestrator.sources import InMemoryWorktreeSource
from mael_orchestrator.world_build import worktree_entity

pytestmark = pytest.mark.binds_socket

PASSPHRASE = "correct horse battery"
CANARY = "canary-123"


def mael_secret(*args: str, stdin: str = ""):
    return CliRunner().invoke(secret, list(args), input=stdin, catch_exceptions=False)


def scopes(listed) -> list[str]:
    """The scope of each API_KEY row of a `list`."""
    rows = (line.split() for line in listed.output.splitlines())
    return [row[1] for row in rows if row and row[0] == "API_KEY"]


def test_the_first_unlock_creates_the_store_and_a_set_reaches_it(start_server):
    start_server()

    created = mael_secret("unlock", stdin=PASSPHRASE + "\n")
    # A piped passphrase loses its final newline: this one has none.
    again = mael_secret("unlock", stdin=PASSPHRASE)
    wrong = mael_secret("unlock", stdin="not the passphrase\n")
    set_ = mael_secret("set", "API_KEY", "-p", PROJECT, stdin=CANARY)
    set_global = mael_secret("set", "API_KEY", "--global", stdin=CANARY + "\n")
    listed = mael_secret("list")
    removed = mael_secret("rm", "API_KEY", "-p", PROJECT)
    after = mael_secret("list")

    assert (created.exit_code, created.output) == (0, "Created the Secret store.\n")
    assert (again.exit_code, again.output) == (0, "Unlocked the Secret store.\n")
    assert wrong.exit_code == 1
    assert set_.output == f"Set API_KEY ({PROJECT}).\n"
    assert set_global.output == "Set API_KEY (global).\n"
    assert listed.exit_code == 0
    assert listed.output.split()[:3] == ["NAME", "SCOPE", "SET"]
    assert scopes(listed) == ["global", PROJECT]
    assert removed.output == f"Removed API_KEY ({PROJECT}).\n"
    assert scopes(after) == ["global"]
    shown = "".join(r.output for r in (set_, set_global, listed, removed, after))
    assert CANARY not in shown


def test_a_set_on_a_store_that_is_not_unlocked_names_the_unlock(start_server):
    start_server()

    result = mael_secret("set", "API_KEY", "--global", stdin=CANARY)
    listed = mael_secret("list")

    assert result.exit_code == 1
    assert "mael secret unlock" in result.output
    assert listed.output == "The Secret store is locked.\nNo secrets yet.\n"


def test_a_command_outside_a_project_asks_for_a_scope(
    start_server, tmp_path, monkeypatch
):
    start_server()
    monkeypatch.chdir(tmp_path)

    result = mael_secret("set", "API_KEY", stdin=CANARY)

    assert result.exit_code == 1
    assert "--global" in result.output


TOKEN_VALUE = "t0ken-value"


@pytest.fixture
def served_env(start_server, home):
    """A served orchestrator whose env operation starts real Services.

    Service ``a`` declares ``TOKEN`` and ``b`` does not. Each writes the
    ``TOKEN`` it got to a file in the worktree. The env source is the one
    ``build_orchestrator`` wires.
    """
    project_path = home / "Projects" / PROJECT
    worktree = project_path / f"{PROJECT}-alpha"
    worktree.mkdir(parents=True)
    (project_path / ".mael").touch()
    (worktree / ".maelstrom.yaml").write_text(
        "services:\n"
        "  a:\n"
        '    command: echo "${TOKEN:-none}" > got-a\n'
        "    secrets: [TOKEN]\n"
        "  b:\n"
        '    command: echo "${TOKEN:-none}" > got-b\n'
    )
    vault = SecretVault(FileSecretStore(secrets_dir()))
    source = InMemoryWorktreeSource(
        worktrees=[worktree_entity(PROJECT, {"name": "alpha", "path": str(worktree)})],
        env=env_runner(vault, project_path.parent),
    )
    start_server(source, vault=vault)

    def mael_env(*args: str):
        return CliRunner().invoke(
            env_group,
            [*args, "--skip-install", "-w", f"{PROJECT}.alpha"],
            catch_exceptions=False,
        )

    return mael_env, worktree


def _read_when_written(path, timeout=10.0) -> str:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.exists() and path.read_text().endswith("\n"):
            return path.read_text().strip()
        time.sleep(0.05)
    raise AssertionError(f"{path} was never written")


@pytest.mark.e2e  # spawns real Services
def test_only_the_declaring_service_gets_its_secret(served_env):

    mael_env, worktree = served_env
    mael_secret("unlock", stdin=PASSPHRASE)
    mael_secret("set", "TOKEN", "-p", PROJECT, stdin=TOKEN_VALUE)

    result = mael_env("start")

    assert result.exit_code == 0, result.output
    assert _read_when_written(worktree / "got-a") == TOKEN_VALUE
    assert _read_when_written(worktree / "got-b") == "none"
    assert TOKEN_VALUE not in result.output
    # The served store is under this test's own notebook root.
    assert (Path(os.environ["MAEL_NOTEBOOK_ROOT"]) / "secrets" / "store.json").exists()


def test_a_start_with_the_secret_unset_names_it(served_env):
    mael_env, _ = served_env
    mael_secret("unlock", stdin=PASSPHRASE)

    result = mael_env("start")

    assert result.exit_code == 1
    assert "TOKEN" in result.output


def _unlock_prompts() -> list[dict]:
    result = CliRunner().invoke(attention, ["--json"], catch_exceptions=False)
    return [
        item
        for item in json.loads(result.output)["attention"]
        if item["kind"] == "secret_unlock"
    ]


def test_a_start_on_a_locked_store_raises_the_unlock_prompt_and_an_unlock_clears_it(
    served_env,
):
    """A server with no store yet is locked: the first unlock creates the store."""
    mael_env, _ = served_env

    refused = mael_env("start")
    raised = _unlock_prompts()
    mael_secret("unlock", stdin=PASSPHRASE)

    assert refused.exit_code == 1
    assert "mael secret unlock" in refused.output
    (item,) = raised
    assert [s["nato"] for s in item["prompt"]["starts"]] == ["alpha"]
    assert _unlock_prompts() == []
