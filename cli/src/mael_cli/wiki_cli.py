"""Thin CLI for the development-pattern wiki: ``mael wiki ...``.

Each command calls the orchestrator server that holds the tasks, and renders
the reply.
"""

from urllib.parse import quote

import click

from mael_common.cli_async import AsyncGroup
from mael_common.util import read_content_file

from .orchestrator_client import OrchestratorClient, OrchestratorRefused
from .table_cli import draw_table


def _read_content_file(content_file: str) -> str:
    """Read the ``--content-file`` argument, converting a missing path to a CLI error."""
    try:
        return read_content_file(content_file)
    except FileNotFoundError:
        raise click.ClickException(f"Content file not found: {content_file}")


def _page_path(page: str) -> str:
    """The route of ``page``. Its ``/`` stay, as they part the page's own path."""
    return f"/api/wiki/{quote(page.strip().lstrip('/'), safe='/')}"


@click.group("wiki", cls=AsyncGroup)
def wiki() -> None:
    """Read and update the cross-project development-pattern wiki."""


@wiki.command("list")
async def wiki_list() -> None:
    """Print the table of contents: every page path and its description."""
    pages = OrchestratorClient.for_tasks().get("/api/wiki")["pages"]
    if not pages:
        click.echo("No wiki pages yet.")
        return
    draw_table(
        [{"PAGE": p["path"], "DESCRIPTION": p["description"]} for p in pages],
        ["PAGE", "DESCRIPTION"],
    )


@wiki.command("read")
@click.argument("page")
async def wiki_read(page: str) -> None:
    """Print the raw content of PAGE."""
    try:
        reply = OrchestratorClient.for_tasks().get(_page_path(page))
    except OrchestratorRefused as exc:
        if exc.code == "unknown_id":
            raise click.ClickException(f"Wiki page not found: {page}") from exc
        raise
    click.echo(reply["content"], nl=False)


@wiki.command("update")
@click.argument("page")
@click.option(
    "--content-file",
    required=True,
    help="File holding the whole page body ('-' reads stdin).",
)
async def wiki_update(page: str, content_file: str) -> None:
    """Create or replace PAGE with the given content.

    The content replaces the whole page — there is no partial edit. Read the page
    first, then write back the full body.
    """
    text = _read_content_file(content_file)
    reply = OrchestratorClient.for_tasks().put(_page_path(page), {"content": text})
    click.echo(f"Wrote wiki page {reply['path']}.")
