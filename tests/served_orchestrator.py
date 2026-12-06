"""Helpers for the suites that drive the CLI against a real orchestrator server.

The fixtures that start the server are in ``conftest.py``.
"""

import asyncio
import os
from dataclasses import dataclass
from pathlib import Path

from click.testing import CliRunner

from mael_cli.task_cli import task
from mael_domain import task as model
from mael_domain.auth.keys import read_key
from mael_domain.auth.model import HOST
from mael_domain.auth.store import InMemoryAuthStore
from mael_domain.task_table import InMemoryTaskTable

PROJECT = "northwind"
OTHER_PROJECT = "acme"
NOW = "2026-09-01T00:00:00Z"


@dataclass
class Served:
    """The table the server reads, the URL it answers on, and its auth records."""

    table: InMemoryTaskTable
    url: str
    auth: InMemoryAuthStore


def seed(table: InMemoryTaskTable, **fields) -> model.Task:
    """Write one task before the server starts, so its first read holds it."""
    fields.setdefault("now", NOW)
    return asyncio.run(model.create(table, project=PROJECT, **fields))


def point_config_at(url: str) -> None:
    """Name the server in the notebook root's config, as a dev environment does."""
    config = Path(os.environ["MAEL_NOTEBOOK_ROOT"]) / "config.yaml"
    config.parent.mkdir(parents=True, exist_ok=True)
    config.write_text(f"orchestrator_url: {url}\n")


def point_parent_at(url: str, *, host_name: str = "cobalt") -> None:
    """Make the served orchestrator this host's **Parent server**, by ``parent:``.

    This host's own ``orchestrator_url`` answers nothing, so a call that
    reaches the parent proves the routing. The token is the parent's Host
    key, which the served orchestrator wrote into the notebook root.
    """
    config = Path(os.environ["MAEL_NOTEBOOK_ROOT"]) / "config.yaml"
    name = f"host_name: {host_name}\n" if host_name else ""
    config.write_text(
        "orchestrator_url: http://127.0.0.1:9\n"
        f"{name}parent:\n  url: {url}\n  token: {read_key(HOST)}\n"
    )


def mael_task(*args: str):
    """Run ``mael task <args>`` and return the result."""
    return CliRunner().invoke(task, list(args), catch_exceptions=False)
