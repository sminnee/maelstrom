"""``mael auth``: admit, grant, list and revoke the passkeys of the orchestrator server.

Each command carries the host key. A **Secret grant** also needs the Secret
store's passphrase.
"""

from urllib.parse import quote

import click

from .hidden_input import read_hidden
from .orchestrator_client import OrchestratorClient, OrchestratorRefused
from .table_cli import draw_table

#: What `verify --secrets` and `grant` say after a grant.
_GRANTED = (
    "It can unlock the Secret store after one touch in the browser: "
    "open the orchestrator UI and touch the passkey when the card asks."
)


@click.group("auth")
def auth() -> None:
    """Manage the passkeys that may sign in to the orchestrator UI."""


@auth.command("verify")
@click.argument("code")
@click.option(
    "--secrets",
    is_flag=True,
    help="Also let the passkey unlock the Secret store. Asks for its passphrase.",
)
def auth_verify(code: str, secrets: bool) -> None:
    """Admit the pending passkey whose sign-up screen shows CODE.

    With --secrets, the passphrase comes from a prompt, or from stdin.
    """
    body = {"code": code}
    if secrets:
        body["passphrase"] = read_hidden("Passphrase of the Secret store")
    try:
        passkey = OrchestratorClient.from_config().post("/api/auth/verify", body)
    except OrchestratorRefused as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Verified {passkey['label']} ({passkey['id']}).")
    if secrets:
        click.echo(_GRANTED)


@auth.command("grant")
@click.argument("passkey_id")
def auth_grant(passkey_id: str) -> None:
    """Let the verified passkey PASSKEY_ID unlock the Secret store.

    The passphrase comes from a prompt, or from stdin.
    """
    passphrase = read_hidden("Passphrase of the Secret store")
    try:
        passkey = OrchestratorClient.from_config().post(
            f"/api/auth/passkeys/{quote(passkey_id, safe='')}/grant",
            {"passphrase": passphrase},
        )
    except OrchestratorRefused as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Granted {passkey['label']} ({passkey['id']}).")
    click.echo(_GRANTED)


@auth.command("list")
def auth_list() -> None:
    """List each passkey with its state, label and Secret store right.

    SECRETS is `granted` while the grant waits for a touch in the browser,
    and `unlocks` once the passkey can unlock the Secret store.
    """
    passkeys = OrchestratorClient.from_config().get("/api/auth/passkeys")["passkeys"]
    if not passkeys:
        click.echo("No passkeys yet.")
        return
    draw_table(
        [
            {
                "ID": p["id"],
                "STATE": p["state"],
                "CODE": p.get("code", ""),
                "LABEL": p["label"],
                "SECRETS": p.get("secrets") or "",
                "CREATED": p["created"][:16],
            }
            for p in passkeys
        ],
        ["ID", "STATE", "CODE", "LABEL", "SECRETS", "CREATED"],
    )


@auth.command("revoke")
@click.argument("passkey_id")
def auth_revoke(passkey_id: str) -> None:
    """Remove the passkey PASSKEY_ID, end each of its sign-ins, and drop its Secret grant."""
    try:
        OrchestratorClient.from_config().delete(
            f"/api/auth/passkeys/{quote(passkey_id, safe='')}"
        )
    except OrchestratorRefused as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Revoked {passkey_id}.")
