"""Prepare a **Script** of ``.maelstrom.yaml`` to run: its command, folder and environment.

Starting the process is the caller's: ``mael run`` replaces itself with a
script that declares no secret, and the orchestrator server starts the others.
"""

import json
import subprocess
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import assert_never

import yaml

from mael_common.shell import Command, Exact

from .config import MaelstromConfig, ScriptDef, ScriptType, load_config_or_default
from .env import build_service_env
from .secrets import SecretResolver

#: How long pnpm may take to name a package's folder. Under the Orchestrator
#: client's timeout, so its caller hears the reason.
LOOKUP_SECS = 20.0

#: Gives the folder of each workspace package that a name matches, for a
#: worktree and the environment to look in.
PackageFolders = Callable[[Path, str, Mapping[str, str]], list[Path]]


class ScriptError(Exception):
    """A refusal to run a script. The message is for the user."""


class UnknownScript(ScriptError):
    def __init__(self, name: str, declared: list[str]) -> None:
        known = (
            f"This worktree declares: {', '.join(declared)}."
            if declared
            else "This worktree's .maelstrom.yaml declares no scripts."
        )
        super().__init__(f"No script {name}. {known}")


def find_script(worktree_path: Path, name: str) -> tuple[MaelstromConfig, ScriptDef]:
    """The worktree's config, and the script it declares as ``name``.

    Raises:
        ScriptError: The config does not read, or it declares no such script.
    """
    try:
        config = load_config_or_default(worktree_path)
    except (ValueError, OSError, yaml.YAMLError) as exc:
        raise ScriptError(f"Cannot read .maelstrom.yaml: {exc}") from exc
    script = next((s for s in config.scripts if s.name == name), None)
    if script is None:
        raise UnknownScript(name, [s.name for s in config.scripts])
    return config, script


def pnpm_package_folders(
    worktree_path: Path, package: str, env: Mapping[str, str]
) -> list[Path]:
    """The folder of each pnpm workspace package that ``package`` matches."""
    argv = ["pnpm", f"--filter={package}", "list", "--json", "--depth", "-1"]
    try:
        found = subprocess.run(
            argv,
            cwd=worktree_path,
            env=dict(env),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=LOOKUP_SECS,
        )
        if found.returncode != 0:
            raise ScriptError(
                f"pnpm could not look up package {package}: "
                f"{(found.stderr or found.stdout).strip()}"
            )
        return [Path(row["path"]) for row in json.loads(found.stdout or "[]")]
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError) as exc:
        raise ScriptError(f"pnpm could not look up package {package}: {exc}") from exc


def prepare_script(
    worktree_path: Path,
    project: str,
    name: str,
    args: Sequence[str],
    *,
    secrets: SecretResolver | None = None,
    server: bool = False,
    package_folders: PackageFolders = pnpm_package_folders,
) -> Command:
    """The process that runs the worktree's script ``name`` with ``args``.

    Its env is :class:`~mael_common.shell.Exact`: the whole environment, which
    can hold secrets.

    ``secrets`` gives the values of the script's Declared secrets. ``server``
    is as in :func:`~mael_domain.env.build_service_env`. It blocks: it reads
    files, and can run pnpm.

    Raises:
        ScriptError: No such script or package, or secrets with no resolver.
        SecretError: The store is locked, or a secret has no value.
    """
    config, script = find_script(worktree_path, name)
    env = build_service_env(
        worktree_path, withheld=config.declared_secrets(), server=server
    )
    argv, cwd = _command(script, args, worktree_path, env, package_folders)
    if script.secrets:
        if secrets is None:
            raise ScriptError(
                f"Script {name} declares secrets, so the orchestrator server starts it."
            )
        env.update(secrets(script.secrets, project))
    return Command(argv, Exact(env), cwd)


def _command(
    script: ScriptDef,
    args: Sequence[str],
    worktree_path: Path,
    env: Mapping[str, str],
    package_folders: PackageFolders,
) -> tuple[list[str], Path]:
    """The words of the command, and the folder it runs in.

    ``env`` is the environment without the script's secrets: a package lookup
    needs none.
    """
    match script.type:
        case ScriptType.SHELL:
            # The arguments follow the last word of ``cmd:``, as npm puts them.
            # The shell reads them as "$@", so it never parses their text. Without
            # arguments nothing follows: a word after ``done`` or ``fi`` is an error.
            command = script.cmd.rstrip() + (' "$@"' if args else "")
            return ["sh", "-c", command, script.name, *args], worktree_path
        case ScriptType.UV:
            package = ["--package", script.package] if script.package else []
            return ["uv", "run", *package, script.name, *args], worktree_path
        case ScriptType.PNPM:
            folder = worktree_path
            if script.package:
                folders = package_folders(worktree_path, script.package, env)
                if len(folders) != 1:
                    raise ScriptError(
                        f"Script {script.name}: package {script.package} matches "
                        f"{len(folders)} workspace packages. It must match one."
                    )
                # Not ``pnpm --filter``: that turns each failure into exit code 1.
                folder = folders[0]
            return ["pnpm", "run", script.name, *args], folder
        case _:
            assert_never(script.type)
