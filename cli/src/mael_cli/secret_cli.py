"""``mael secret``: the **Secret store** of the orchestrator server.

Each command is a client of the server, which alone opens the store. No
command prints a value, and none takes one as an argument: an argument shows
in the process table and in the shell history.
"""

import sys
from pathlib import Path
from urllib.parse import quote, urlencode

import click

from mael_domain.config import CONFIG_FILENAME, find_config_file
from mael_domain.config_edit import declare_secret
from mael_domain.context import resolve_context, resolve_project
from mael_domain.worktree import read_env_file, remove_env_keys

from .orchestrator_client import OrchestratorClient
from .table_cli import draw_table


@click.group("secret")
def secret() -> None:
    """Manage the secrets that services and scripts use."""


def _read_hidden(label: str, *, confirm: bool = False) -> str:
    """One secret text: all of piped stdin less one final newline, else a hidden prompt."""
    if sys.stdin.isatty():
        return click.prompt(label, hide_input=True, confirmation_prompt=confirm)
    return sys.stdin.read().removesuffix("\n").removesuffix("\r")


def _scope(project: str | None, is_global: bool) -> str | None:
    """The project a command names, or ``None`` for the global scope."""
    if is_global:
        if project:
            raise click.UsageError("Give --project or --global, not both.")
        return None
    try:
        return resolve_project(project)
    except ValueError as exc:
        raise click.ClickException(
            f"{exc} Give --project, or --global for every project."
        ) from exc


def _label(project: str | None) -> str:
    return project if project is not None else "global"


@secret.command("unlock")
def secret_unlock() -> None:
    """Unlock the Secret store until the orchestrator server stops.

    The first run creates the store and sets its passphrase. The passphrase
    comes from a prompt, or from stdin when it is piped.
    """
    client = OrchestratorClient.from_config()
    create = not client.get("/api/secret-store")["exists"]
    label = "New passphrase for the Secret store" if create else "Passphrase"
    passphrase = _read_hidden(label, confirm=create)
    client.post(
        "/api/secret-store/unlock", {"passphrase": passphrase, "create": create}
    )
    click.echo("Created the Secret store." if create else "Unlocked the Secret store.")


@secret.command("set")
@click.argument("name")
@click.option("-p", "--project", default=None, help="Project (default: the cwd's).")
@click.option("--global", "is_global", is_flag=True, help="For every project.")
def secret_set(name: str, project: str | None, is_global: bool) -> None:
    """Store the Secret NAME. The value comes from a prompt, or from stdin.

    A second `set` replaces the value.
    """
    scope = _scope(project, is_global)
    value = _read_hidden(f"Value of {name}")
    OrchestratorClient.from_config().put(
        f"/api/secrets/{quote(name, safe='')}", {"value": value, "project": scope}
    )
    click.echo(f"Set {name} ({_label(scope)}).")


@secret.command("list")
def secret_list() -> None:
    """List each Secret's name, scope and set date. Never a value."""
    reply = OrchestratorClient.from_config().get("/api/secrets")
    if reply["locked"]:
        click.echo("The Secret store is locked.", err=True)
    if not reply["secrets"]:
        click.echo("No secrets yet.")
        return
    draw_table(
        [
            {"NAME": s["name"], "SCOPE": _label(s["project"]), "SET": s["setAt"][:16]}
            for s in reply["secrets"]
        ],
        ["NAME", "SCOPE", "SET"],
    )


@secret.command("rm")
@click.argument("name")
@click.option("-p", "--project", default=None, help="Project (default: the cwd's).")
@click.option("--global", "is_global", is_flag=True, help="For every project.")
def secret_rm(name: str, project: str | None, is_global: bool) -> None:
    """Remove the Secret NAME."""
    scope = _scope(project, is_global)
    query = f"?{urlencode({'project': scope})}" if scope is not None else ""
    OrchestratorClient.from_config().delete(
        f"/api/secrets/{quote(name, safe='')}{query}"
    )
    click.echo(f"Removed {name} ({_label(scope)}).")


def _env_files(project_path: Path) -> list[Path]:
    """Each worktree ``.env`` of the project, then the project root ``.env``.

    The root is last: it holds the value an import reads, so a failure on a
    worktree ``.env`` leaves the value there for a rerun.
    """
    worktrees = sorted(
        p / ".env" for p in project_path.iterdir() if (p / ".env").is_file()
    )
    return [*worktrees, project_path / ".env"]


@secret.command("import")
@click.argument("name")
@click.option(
    "--service",
    "services",
    multiple=True,
    required=True,
    help="A Service that gets the secret. Repeat for each.",
)
@click.option("-p", "--project", default=None, help="Project (default: the cwd's).")
@click.option("--global", "is_global", is_flag=True, help="For every project.")
def secret_import(
    name: str, services: tuple[str, ...], project: str | None, is_global: bool
) -> None:
    """Move NAME from the project's .env files into the Secret store.

    The value comes from the project root .env. NAME joins the secrets: of each
    --service in this worktree's .maelstrom.yaml, then leaves each .env of the
    project. Nothing changes when a check fails. Commit .maelstrom.yaml after.
    """
    scope = _scope(project, is_global)
    try:
        ctx = resolve_context(None, require_project=True, require_worktree=True)
    except ValueError as exc:
        raise click.ClickException(str(exc)) from exc
    assert ctx.project_path is not None and ctx.worktree_path is not None
    if scope is not None and scope != ctx.project:
        raise click.UsageError(
            f"This worktree is in {ctx.project}, not {scope}. Run the import there."
        )

    value = read_env_file(ctx.project_path).get(name)
    if not value:
        raise click.ClickException(f"{ctx.project_path / '.env'} has no {name}.")
    config_path = find_config_file(ctx.worktree_path)
    if config_path is None:
        raise click.ClickException(f"{ctx.worktree_path} has no {CONFIG_FILENAME}.")
    try:
        edited = declare_secret(config_path.read_text(), name, list(services))
    except ValueError as exc:
        raise click.ClickException(f"{config_path}: {exc}") from exc

    # The store first, and the root .env last: until the end, a rerun reads
    # the value again and finishes the move.
    OrchestratorClient.from_config().put(
        f"/api/secrets/{quote(name, safe='')}", {"value": value, "project": scope}
    )
    click.echo(f"Set {name} ({_label(scope)}).")
    if edited != config_path.read_text():
        config_path.write_text(edited)
    click.echo(f"Declared {name} for {', '.join(services)} in {config_path}.")
    for env_file in _env_files(ctx.project_path):
        if remove_env_keys(env_file, [name]):
            click.echo(f"Removed {name} from {env_file}.")
    click.echo(f"Commit {config_path.name}, so each worktree declares {name}.")
