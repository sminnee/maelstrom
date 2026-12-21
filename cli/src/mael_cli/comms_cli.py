"""``mael comms``: change comms, and read each tracked task's landing.

See ``docs/specs/tasks/CONTEXT.md``, "Comm", and ``CONTEXT.md``, "Landing". Each
command calls the orchestrator server that holds the tasks. The server writes
the landing rows on its landing poll; ``comms landings`` only reads them.
"""

from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import click

from mael_common.cli_async import AsyncGroup
from mael_domain.context import resolve_context, resolve_project
from mael_domain.protocol import Comm, TextTable

from .editor import edit_text, keep_text
from .orchestrator_client import (
    OrchestratorClient,
    OrchestratorError,
    OrchestratorRefused,
)
from .table_cli import draw_table


def _utc(value: str | None) -> str | None:
    """``value`` as the UTC ISO string the server records, so the compare is exact.

    A time with no offset is read as UTC.
    """
    if value is None:
        return None
    try:
        when = datetime.fromisoformat(value)
    except ValueError as exc:
        raise click.BadParameter(f"not an ISO time: {value}") from exc
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return when.astimezone(timezone.utc).isoformat()


def _cwd_project() -> str:
    """The project of the current directory, or blank outside every project."""
    return resolve_context(None).project or ""


#: The server's ``unknown_id`` message for each item, and what the command says.
_NOT_FOUND = {
    "No comm ": "Comm not found: ",
    "No project ": "Unknown project: ",
    "No task ": "Task not found: ",
}


def _call(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
    """Call the server that holds the tasks. An unknown id is the command's own message."""
    try:
        return OrchestratorClient.for_tasks().request(method, path, body)
    except OrchestratorRefused as exc:
        if exc.code == "unknown_id":
            for theirs, ours in _NOT_FOUND.items():
                if exc.message.startswith(theirs):
                    raise click.ClickException(
                        ours + exc.message.removeprefix(theirs)
                    ) from exc
        raise


def _comm_path(comm: str) -> str:
    return f"/api/comms/{quote(comm, safe='')}"


@click.group(cls=AsyncGroup)
def comms() -> None:
    """Change comms, and follow each task's landing."""


@comms.command("new")
@click.argument("title")
@click.option("--content", default="", help="The request, as it came in.")
@click.option(
    "--to",
    "recipients",
    multiple=True,
    help="A recipient: a channel, an address, or a note (repeatable).",
)
@click.option("--category", default="", help="The comm's category: free text.")
@click.option(
    "--project",
    default=None,
    help="The project a task made from the comm goes to. Default: the category's "
    "default project, else the project of the current directory.",
)
async def cmd_new(
    title: str,
    content: str,
    recipients: tuple[str, ...],
    category: str,
    project: str | None,
) -> None:
    """Create a comm and print its id, then its codename when one was made."""
    body: dict[str, Any] = {
        "title": title,
        "content": content,
        "recipients": list(recipients),
        "category": category,
    }
    if project is None:
        # The server chooses: the category's Default project, else this one.
        body["defaultProject"] = _cwd_project()
    else:
        body["project"] = project
    made = _call("POST", "/api/comms", body)
    click.echo(f"{made['id']} {made['codename']}".rstrip())


@comms.command("list")
@click.option("--all", "all_", is_flag=True, help="Show closed comms too.")
@click.option("--category", default=None, help="Show only this category.")
async def cmd_list(all_: bool, category: str | None) -> None:
    """Print the open comms, with the count of tasks linked to each."""
    found: list[Comm] = _call("GET", "/api/comms")["comms"]
    rows = [
        {
            "ID": comm["id"],
            "CODENAME": comm["codename"],
            "TITLE": comm["title"],
            "CATEGORY": comm["category"],
            "PROJECT": comm["project"],
            "RECIPIENTS": ", ".join(comm["recipients"]),
            "TASKS": str(len(comm["taskIds"])),
        }
        for comm in found
        if (all_ or not comm["closedAt"])
        and (category is None or comm["category"] == category.strip())
    ]
    if not rows:
        click.echo("No comms." if all_ else "No open comms.")
        return
    draw_table(
        rows, ["ID", "CODENAME", "TITLE", "CATEGORY", "PROJECT", "RECIPIENTS", "TASKS"]
    )


@comms.command("close")
@click.argument("comm")
async def cmd_close(comm: str) -> None:
    """Close a comm, so it leaves the open list."""
    _call("PATCH", _comm_path(comm), {"closed": True})


@comms.command("link")
@click.argument("comm")
@click.argument("tasks", nargs=-1, required=True)
@click.option("--unlink", is_flag=True, help="Remove the link instead.")
@click.option("--project", default=None, help="Project name (default: from cwd).")
async def cmd_link(
    comm: str, tasks: tuple[str, ...], unlink: bool, project: str | None
) -> None:
    """Link tasks to a comm, or unlink them. An unknown comm or task changes nothing."""
    try:
        proj = resolve_project(project)
    except ValueError as exc:
        raise click.ClickException(str(exc)) from exc
    _call(
        "POST",
        f"{_comm_path(comm)}/links",
        {"project": proj, "tasks": list(tasks), "unlink": unlink},
    )


@comms.command("edit")
@click.argument("comm")
@click.option("--title", default=None, help="Set the title.")
@click.option("--content", default=None, help="Set the content.")
@click.option(
    "--to", "recipients", multiple=True, help="Set the recipients (repeatable)."
)
@click.option("--clear-to", is_flag=True, help="Remove every recipient.")
@click.option("--category", default=None, help="Set the category ('' clears it).")
@click.option("--project", default=None, help="Set the project ('' clears it).")
@click.option(
    "--codename",
    default=None,
    help=(
        "Set the codename: one or two words no other comm uses ('' clears it; "
        "the server names it again when it starts)."
    ),
)
async def cmd_edit(
    comm: str,
    title: str | None,
    content: str | None,
    recipients: tuple[str, ...],
    clear_to: bool,
    category: str | None,
    project: str | None,
    codename: str | None,
) -> None:
    """Change a comm. With no option, edit its content in $EDITOR."""
    fields: dict[str, Any] = {
        "title": title,
        "content": content,
        "category": category,
        "project": project,
        "codename": codename,
    }
    fields = {key: value for key, value in fields.items() if value is not None}
    if clear_to or recipients:
        fields["recipients"] = [] if clear_to else list(recipients)
    if fields:
        _call("PATCH", _comm_path(comm), fields)
        return
    before = _call("GET", _comm_path(comm))["content"]
    after = edit_text(before)
    if after == before:
        return
    try:
        _call("PATCH", _comm_path(comm), {"content": after, "base": before})
    except OrchestratorError as exc:
        kept = keep_text(f"comm-{comm}", after)
        raise click.ClickException(f"{exc.message}. Your text is in {kept}.") from exc


@comms.command("landings")
@click.option(
    "--since",
    default=None,
    help="List the steps recorded after this ISO time (UTC when it has no "
    "offset), instead of each task.",
)
async def cmd_landings(since: str | None) -> None:
    """Print each tracked task's landing status and deploy states."""
    since = _utc(since)
    query = f"?since={quote(since, safe='')}" if since is not None else ""
    table: TextTable = _call("GET", f"/api/comms/landings{query}")
    draw_table(table["rows"], table["columns"])
