"""The ``mael aws`` commands: renew and show the AWS SSO tokens of the project.

See "AWS profile" and "Login prompt" in CONTEXT.md.
"""

import asyncio
import json
import os
import signal
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote

import click

from mael_domain.config import AwsProfile, load_config_or_default
from mael_domain.context import resolve_context
from mael_domain.integrations import aws

from ..orchestrator_client import (
    OrchestratorClient,
    OrchestratorError,
    calling_session,
)
from ..table_cli import draw_table
from .group_cli import IntegrationGroup


@click.group("aws", cls=IntegrationGroup)
def aws_group():
    """AWS SSO login for the AWS profiles of the project."""


def _project_profiles() -> list[AwsProfile]:
    """The ``aws: profiles:`` of the project the shell is in."""
    try:
        ctx = resolve_context(None, require_project=False, require_worktree=False)
        root = ctx.worktree_path or Path.cwd()
        return load_config_or_default(root).aws_profiles
    except ValueError as e:
        raise click.ClickException(str(e)) from e


def _chosen(names: tuple[str, ...]) -> list[AwsProfile]:
    """The project's profiles that ``names`` names, else all of them. Refuses an unlisted name."""
    listed = _project_profiles()
    if not listed:
        raise click.ClickException(
            "This project lists no AWS profiles. Add `aws: profiles:` to .maelstrom.yaml."
        )
    if not names:
        return listed
    by_name = {p.name: p for p in listed}
    unknown = [n for n in names if n not in by_name]
    if unknown:
        raise click.ClickException(
            f"The project does not list {', '.join(unknown)}. "
            f"Its AWS profiles: {', '.join(by_name)}."
        )
    return [by_name[n] for n in dict.fromkeys(names)]


def login_detail(request: aws.LoginRequest, expires_at: str) -> dict[str, Any]:
    """The Login prompt of ``request``, as ``POST /api/logins`` takes it."""
    profile = request.profile
    return {
        "title": f"AWS SSO: {profile.sso_session or profile.name}",
        "loginAs": request.login_as,
        "facts": [
            {"label": "Start URL", "value": profile.start_url},
            *(
                {"label": p.name, "value": f"{p.account_id} / {p.role_name}"}
                for p in request.covers
            ),
        ],
        "url": request.prompt.link,
        "code": request.prompt.code,
        "expiresAt": expires_at,
    }


def _caller() -> dict[str, str]:
    """The calling agent: its session, and its task when it runs one."""
    caller = calling_session()
    project, task_id = (
        os.environ.get("MAEL_TASK_PROJECT"),
        os.environ.get("MAEL_TASK_ID"),
    )
    if project and task_id:
        caller["taskId"] = f"{project}/{task_id}"
    return caller


def _show(request: aws.LoginRequest) -> Callable[[], None] | None:
    """Print the code, and raise a Login prompt on the calling agent.

    With no server, or no calling agent, the code is printed only.
    """
    profile = request.profile
    click.echo(
        f"Log in to AWS SSO {profile.sso_session or profile.name} "
        f"(profile {profile.name}):\n"
        f"  Open {request.prompt.link}\n"
        f"  and enter the code {request.prompt.code}"
    )
    if request.login_as:
        click.echo(f"  Log in as {request.login_as}.")
    expires_at = (
        datetime.now(UTC) + timedelta(seconds=aws.DEVICE_CODE_LIFE)
    ).isoformat()
    try:
        client = OrchestratorClient.from_config()
        reply = client.post(
            "/api/logins", {**_caller(), **login_detail(request, expires_at)}
        )
    except OrchestratorError as e:
        click.echo(f"No Login prompt in the orchestrator UI: {e.message}")
        return None
    item_id = str(reply["id"])
    click.echo("A Login prompt waits in the orchestrator UI.")

    def hide() -> None:
        try:
            client.delete(f"/api/logins/{quote(item_id, safe='')}")
        except OrchestratorError as e:
            click.echo(f"The Login prompt was not cleared: {e.message}", err=True)

    return hide


async def _login(profiles: list[AwsProfile]) -> bool:
    """Log in ``profiles``. A ``SIGTERM`` or a ``SIGINT`` stops it, and fails it."""
    job = asyncio.ensure_future(
        aws.login_profiles(
            profiles,
            config_path=aws.aws_config_path(),
            check=aws.run_check,
            spawn=aws.spawn_process,
            on_prompt=_show,
            report=lambda name, state: click.echo(f"{name}: {state}"),
        )
    )
    loop = asyncio.get_running_loop()
    stops = (signal.SIGTERM, signal.SIGINT)
    for sig in stops:
        loop.add_signal_handler(sig, job.cancel)
    try:
        return await job
    except asyncio.CancelledError:
        if not job.cancelled():
            raise
        click.echo("Stopped.", err=True)
        return False
    finally:
        for sig in stops:
            loop.remove_signal_handler(sig)


@aws_group.command("login")  # type: ignore[attr-defined]
@click.argument("profiles", nargs=-1)
async def cmd_login(profiles: tuple[str, ...]) -> None:
    """Renew the AWS SSO token of each AWS profile of the project, or of PROFILES.

    A profile whose token is valid starts no login. Otherwise the AWS CLI runs
    its device code flow, and the code shows in a Login prompt on the calling
    agent. Holds until the user approves, or the code expires. Exits 0 when
    each profile is valid.
    """
    if not await _login(_chosen(profiles)):
        raise SystemExit(1)


@aws_group.command("status")  # type: ignore[attr-defined]
@click.option("--json", "as_json", is_flag=True, help="Print the rows as JSON.")
def cmd_status(as_json: bool) -> None:
    """Show each AWS profile of the project and whether its token is valid."""
    states = asyncio.run(
        aws.profile_states(
            _chosen(()), config_path=aws.aws_config_path(), check=aws.run_check
        )
    )
    rows = [
        {
            "profile": s.profile.name,
            "sso-session": s.profile.sso_session or "",
            "account": s.profile.account_id,
            "role": s.profile.role_name,
            "token": s.token.state,
        }
        for s in states
    ]
    if as_json:
        click.echo(json.dumps(rows, indent=2))
        return
    draw_table(rows, ["profile", "sso-session", "account", "role", "token"])
