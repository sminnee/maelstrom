"""The **Secret store** routes: unlock, set, list, remove and **Reveal**.

Only a Reveal returns a value. See "The Secret store" in
docs/dev/orchestrator-server.md, and
``docs/adr/0007-dev-env-secrets-in-a-brokered-store.md``.
"""

import asyncio
from collections.abc import Callable
from typing import Any

from aiohttp import hdrs, web

from mael_domain.secrets import (
    SecretError,
    SecretInfo,
    SecretVault,
    StoreLocked,
    UnknownSecret,
    WrongPassphrase,
)

from .auth import (
    AssertionRefused,
    assertion_options,
    check_assertion,
    credential_body,
)
from .errors import BadBody, error_response, read_body

#: The server's one vault.
VAULT = web.AppKey("vault", SecretVault)
#: One unlock at a time: each takes scrypt's memory and a worker thread, and a
#: caller that guesses must not fill the pool the rest of the server uses.
_UNLOCKING = web.AppKey("unlocking", asyncio.Lock)

_CODES: dict[type[Exception], str] = {
    StoreLocked: "secret_store_locked",
    WrongPassphrase: "wrong_passphrase",
    UnknownSecret: "unknown_id",
}


#: Called after each unlock or create: it clears the **Unlock prompt**.
_ON_UNLOCK: web.AppKey[Callable[[], None]] = web.AppKey("on_unlock")


def add_secret_routes(
    app: web.Application,
    vault: SecretVault,
    on_unlock: Callable[[], None] = lambda: None,
) -> None:
    app[VAULT] = vault
    app[_ON_UNLOCK] = on_unlock
    app[_UNLOCKING] = asyncio.Lock()
    app.router.add_get("/api/secret-store", _state)
    app.router.add_post("/api/secret-store/unlock", _unlock)
    app.router.add_get("/api/secrets", _list)
    app.router.add_put("/api/secrets/{name}", _set)
    app.router.add_delete("/api/secrets/{name}", _remove)
    app.router.add_post("/api/secrets/{name}/reveal/options", _reveal_options)
    app.router.add_post("/api/secrets/{name}/reveal", _reveal)


def _refusal(exc: SecretError | BadBody) -> web.Response:
    return error_response(_CODES.get(type(exc), "invalid"), str(exc))


def _state_body(vault: SecretVault) -> dict[str, Any]:
    return {"exists": vault.exists, "locked": vault.locked}


def _row(info: SecretInfo) -> dict[str, Any]:
    return {"name": info.name, "project": info.project, "setAt": info.set_at}


def _text(body: dict[str, Any], field: str) -> str:
    value = body.get(field)
    if not isinstance(value, str):
        raise BadBody(f"{field} is required")
    return value


def _project(raw: object) -> str | None:
    """The scope a request names: a project, or ``None`` for the global scope."""
    if raw is None or raw == "":
        return None
    if not isinstance(raw, str):
        raise BadBody("project must be a string")
    return raw


async def _state(request: web.Request) -> web.Response:
    return web.json_response(_state_body(request.app[VAULT]))


async def _unlock(request: web.Request) -> web.Response:
    """Unlock the store; ``create`` makes it first and sets its passphrase."""
    vault = request.app[VAULT]
    try:
        body = await read_body(request)
        passphrase, create = _text(body, "passphrase"), body.get("create") is True
        async with request.app[_UNLOCKING]:
            await asyncio.to_thread(vault.unlock, passphrase, create=create)
    except (SecretError, BadBody) as exc:
        return _refusal(exc)
    request.app[_ON_UNLOCK]()
    return web.json_response(_state_body(vault))


async def _list(request: web.Request) -> web.Response:
    """Each Secret's name, scope and set date. Works on a locked store."""
    vault = request.app[VAULT]
    secrets = await asyncio.to_thread(vault.list)
    return web.json_response(
        {"locked": vault.locked, "secrets": [_row(s) for s in secrets]}
    )


async def _set(request: web.Request) -> web.Response:
    vault = request.app[VAULT]
    try:
        body = await read_body(request)
        info = await asyncio.to_thread(
            vault.set,
            request.match_info["name"],
            _text(body, "value"),
            _project(body.get("project")),
        )
    except (SecretError, BadBody) as exc:
        return _refusal(exc)
    return web.json_response(_row(info))


async def _remove(request: web.Request) -> web.Response:
    vault = request.app[VAULT]
    try:
        await asyncio.to_thread(
            vault.remove,
            request.match_info["name"],
            _project(request.query.get("project")),
        )
    except SecretError as exc:
        return _refusal(exc)
    return web.json_response({})


def _reveal_purpose(name: str, project: str | None) -> str:
    """What a reveal challenge is for: one Secret at one scope."""
    return f"reveal:{project or ''}:{name}"


def _key_refusal(request: web.Request) -> web.Response | None:
    """The refusal of a request that carries an API key, or ``None``."""
    if hdrs.AUTHORIZATION in request.headers:
        return error_response("forbidden", "Only a signed-in passkey may reveal")
    return None


async def _reveal_options(request: web.Request) -> web.Response:
    """A challenge for the reveal of one Secret, at one scope."""
    if refused := _key_refusal(request):
        return refused
    try:
        project = _project((await read_body(request)).get("project"))
    except BadBody as exc:
        return _refusal(exc)
    purpose = _reveal_purpose(request.match_info["name"], project)
    return assertion_options(request, purpose=purpose, require_user_verification=True)


async def _reveal(request: web.Request) -> web.Response:
    """The value of one Secret, for an assertion on its own challenge."""
    if refused := _key_refusal(request):
        return refused
    name = request.match_info["name"]
    try:
        body, credential = await credential_body(request)
        project = _project(body.get("project"))
        passkey = await check_assertion(
            request,
            credential,
            purpose=_reveal_purpose(name, project),
            require_user_verification=True,
        )
    except BadBody as exc:
        return _refusal(exc)
    except AssertionRefused as exc:
        return exc.response()
    if passkey.state != "verified":
        return error_response("passkey_pending", "Run `mael auth verify` on the host")
    try:
        value = await asyncio.to_thread(request.app[VAULT].reveal, name, project)
    except SecretError as exc:
        return _refusal(exc)
    return web.json_response(
        {"name": name, "project": project, "value": value},
        headers={"Cache-Control": "no-store"},
    )
