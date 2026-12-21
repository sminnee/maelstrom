"""``mael wiki`` as a thin client: the CLI against a real orchestrator on loopback."""

import asyncio

import pytest
from click.testing import CliRunner
from served_orchestrator import point_parent_at

from mael_cli import wiki_cli
from mael_domain import wiki as model

pytestmark = pytest.mark.binds_socket

PAGE = """---
description: How to publish a package to PyPI
---

# PyPI publication
"""


@pytest.fixture
def pages(start_server) -> model.InMemoryWikiTable:
    """The Wiki the served orchestrator holds."""
    table = model.InMemoryWikiTable()
    start_server(wiki=table)
    return table


def wiki(*args: str, input: str | None = None):
    return CliRunner().invoke(wiki_cli.wiki, list(args), input=input)


def test_list_reports_an_empty_wiki(pages):
    result = wiki("list")
    assert result.exit_code == 0
    assert "No wiki pages yet." in result.output


def test_list_prints_paths_and_descriptions(pages):
    asyncio.run(model.write_page(pages, "dev-patterns/python/pypi", PAGE))
    result = wiki("list")
    assert result.exit_code == 0
    assert "dev-patterns/python/pypi" in result.output
    assert "How to publish a package to PyPI" in result.output


def test_read_prints_the_raw_page(pages):
    asyncio.run(model.write_page(pages, "dev-patterns/linting", PAGE))
    result = wiki("read", "dev-patterns/linting")
    assert result.exit_code == 0
    assert result.output == PAGE


def test_read_fails_cleanly_when_the_page_is_missing(pages):
    result = wiki("read", "nope")
    assert result.exit_code != 0
    assert "Wiki page not found: nope" in result.output


def test_update_writes_a_page_from_a_file(pages, tmp_path):
    src = tmp_path / "page.md"
    src.write_text(PAGE)
    result = wiki("update", "dev-patterns/python/pypi", "--content-file", str(src))
    assert result.exit_code == 0
    assert "Wrote wiki page dev-patterns/python/pypi." in result.output
    assert asyncio.run(model.read_page(pages, "dev-patterns/python/pypi")) == PAGE


def test_update_reads_stdin_for_a_dash(pages):
    result = wiki("update", "linting", "--content-file", "-", input=PAGE)
    assert result.exit_code == 0
    assert asyncio.run(model.read_page(pages, "linting")) == PAGE


def test_update_fails_cleanly_when_the_content_file_is_missing(pages, tmp_path):
    result = wiki("update", "linting", "--content-file", str(tmp_path / "nope.md"))
    assert result.exit_code != 0
    assert "Content file not found" in result.output


def test_update_fails_cleanly_on_an_unsafe_path(pages):
    result = wiki("update", "../escape", "--content-file", "-", input="x\n")
    assert result.exit_code != 0
    assert "Invalid wiki page" in result.output
    assert asyncio.run(pages.list()) == {}


def test_with_a_parent_the_page_is_the_parent_s(start_server):
    table = model.InMemoryWikiTable()
    served = start_server(wiki=table)
    asyncio.run(model.write_page(table, "linting", PAGE))
    point_parent_at(served.url)

    result = wiki("read", "linting")

    assert result.output == PAGE
