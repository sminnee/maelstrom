"""``prepare_script``: a Script's name and arguments, as the process to start."""

import os
from pathlib import Path

import pytest

from mael_common.shell.command import Command
from mael_common.shell.env import Env, resolve_env
from mael_common.shell.run import run_cmd
from mael_domain.scripts import (
    ScriptError,
    UnknownScript,
    pnpm_package_folders,
    prepare_script,
)

CONFIG = """
services:
  api:
    command: serve
    secrets: [DB_PASSWORD]
scripts:
  show:
    cmd: |
      printf '%s\\n' fixed
  keyed:
    cmd: "true"
    secrets: [API_KEY]
  loop:
    cmd: |
      for word in a b; do
        echo $word
      done
  "eval:tutor":
    type: pnpm
    package: "@northwind/api"
    secrets: [API_KEY]
  root-pnpm:
    type: pnpm
  report:
    type: uv
    package: reports
  root-uv:
    type: uv
"""

AWKWARD = ["two words", "$HOME", "`id`; exit 3", 'a"b', "it's", "*", "", "--help"]


@pytest.fixture
def worktree(tmp_path):
    (tmp_path / ".maelstrom.yaml").write_text(CONFIG)
    (tmp_path / ".env").write_text("REGION=eu\nAPI_KEY=stale\nDB_PASSWORD=stale\n")
    return tmp_path


def prepare(worktree, name, args=(), *, found=(Path("/pkg/api"),), **kw):
    kw.setdefault("package_folders", lambda path, package, env: list(found))
    kw.setdefault("secrets", lambda names, project: {})
    return prepare_script(worktree, "northwind", name, args, **kw)


def env_of(command: Command) -> dict[str, str]:
    """A script's whole environment, as the process gets it."""
    return resolve_env(command.env, os.environ)


def test_a_shell_script_gets_each_argument_unchanged(worktree):
    prepared = prepare(worktree, "show", AWKWARD)

    ran = run_cmd(prepared, quiet=True)

    assert ran.stdout.split("\n") == ["fixed", *AWKWARD, ""]


def test_a_shell_script_can_end_in_a_compound_command(worktree):
    ran = run_cmd(prepare(worktree, "loop"), quiet=True)

    assert ran.stdout == "a\nb\n"


@pytest.mark.parametrize(
    ("name", "command", "folder"),
    [
        ("eval:tutor", ["pnpm", "run", "eval:tutor"], Path("/pkg/api")),
        ("root-pnpm", ["pnpm", "run", "root-pnpm"], None),
        ("report", ["uv", "run", "--package", "reports", "report"], None),
        ("root-uv", ["uv", "run", "root-uv"], None),
    ],
)
def test_a_package_script_runs_by_its_tool(worktree, name, command, folder):
    prepared = prepare(worktree, name, AWKWARD)

    assert (prepared.argv, prepared.cwd) == ([*command, *AWKWARD], folder or worktree)


def test_a_script_gets_the_env_values_and_its_own_secrets_only(worktree, monkeypatch):
    monkeypatch.setenv("DB_PASSWORD", "from-the-caller")
    asked = []

    def resolve(names, project):
        asked.append((list(names), project))
        return {"API_KEY": "from-the-store"}

    env = env_of(prepare(worktree, "keyed", secrets=resolve))

    assert asked == [(["API_KEY"], "northwind")]
    assert (env["REGION"], env["API_KEY"]) == ("eu", "from-the-store")
    assert "DB_PASSWORD" not in env
    assert "API_KEY" not in env_of(prepare(worktree, "show"))


def test_a_package_lookup_gets_no_secret(worktree):
    asked = []

    def folders(path, package, env):
        env = resolve_env(env, os.environ)
        asked.append((path, package, env["REGION"], "API_KEY" in env))
        return [Path("/pkg/api")]

    prepare(
        worktree,
        "eval:tutor",
        package_folders=folders,
        secrets=lambda names, project: {"API_KEY": "from-the-store"},
    )

    assert asked == [(worktree, "@northwind/api", "eu", False)]


def stub_pnpm(folder, body: str) -> Env:
    """An environment whose ``pnpm`` is the shell script ``body``."""
    pnpm = folder / "pnpm"
    pnpm.write_text(f"#!/bin/sh\n{body}\n")
    pnpm.chmod(0o755)
    return Env(set={"PATH": f"{folder}{os.pathsep}{os.defpath}"})


def test_a_package_lookup_reads_the_folders_that_pnpm_lists(tmp_path):
    env = stub_pnpm(tmp_path, """echo '[{"name": "api", "path": "/pkg/api"}]'""")

    assert pnpm_package_folders(tmp_path, "api", env) == [Path("/pkg/api")]


@pytest.mark.parametrize(
    ("body", "words"),
    [("echo no lockfile >&2; exit 1", "no lockfile"), ("echo oops", "api")],
    ids=["pnpm-fails", "not-json"],
)
def test_a_failed_package_lookup_is_refused(tmp_path, body, words):
    with pytest.raises(ScriptError, match=words):
        pnpm_package_folders(tmp_path, "api", stub_pnpm(tmp_path, body))


def test_a_config_that_does_not_read_is_refused(worktree):
    (worktree / ".maelstrom.yaml").write_text("scripts: [")

    with pytest.raises(ScriptError, match="Cannot read .maelstrom.yaml"):
        prepare(worktree, "show")


def test_an_unknown_script_is_refused_with_the_declared_names(worktree):
    with pytest.raises(UnknownScript, match="nope.*show, keyed, loop, eval:tutor"):
        prepare(worktree, "nope")


@pytest.mark.parametrize("found", [(), (Path("/a"), Path("/b"))], ids=["none", "two"])
def test_a_package_that_does_not_match_once_is_refused(worktree, found):
    with pytest.raises(ScriptError, match="@northwind/api"):
        prepare(worktree, "eval:tutor", found=found)


def test_a_script_with_secrets_is_refused_without_a_resolver(worktree):
    with pytest.raises(ScriptError, match="orchestrator server"):
        prepare(worktree, "keyed", secrets=None)
