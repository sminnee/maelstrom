"""The **Secret store** routes: unlock, set, list, remove and **Reveal**.

Only a Reveal returns a value. A signed-in passkey finishes its **Secret
grant** here, and then unlocks the store with one touch: **Passkey unlock**. See "The Secret store" in
docs/dev/orchestrator-server.md, and
``docs/adr/0007-dev-env-secrets-in-a-brokered-store.md``.
"""

import asyncio
from typing import Any

from aiohttp import hdrs, web
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url

from mael_domain.auth.model import Passkey
from mael_domain.secrets import (
    PRF_BYTES,
    NoGrant,
    SecretError,
    SecretInfo,
    SecretVault,
    StoreLocked,
    UnknownSecret,
    WrongPasskey,
    WrongPassphrase,
)

from .auth import (
    ON_UNLOCK,
    UNLOCKING,
    VAULT,
    AssertionRefused,
    assertion_options,
    check_assertion,
    credential_body,
    passkey_unlocks,
    signed_in_passkey,
)
from .errors import BadBody, error_response, read_body

_CODES: dict[type[Exception], str] = {
    StoreLocked: "secret_store_locked",
    WrongPassphrase: "wrong_passphrase",
    WrongPasskey: "wrong_passkey",
    NoGrant: "no_grant",
    UnknownSecret: "unknown_id",
}

#: The challenge purposes of the two passkey ceremonies of the Secret store.
_FINISH = "secret-store:finish"
_PASSKEY_UNLOCK = "secret-store:unlock"
#: The refusal of a passkey whose authenticator gave no PRF output.
NO_PRF = "This passkey cannot unlock the Secret store. Use the passphrase."


def add_secret_routes(app: web.Application) -> None:
    """Add the secret routes. :func:`~.auth.add_auth_routes` installs the vault."""
    app.router.add_get("/api/secret-store", _state)
    app.router.add_post("/api/secret-store/unlock", _unlock)
    app.router.add_post("/api/secret-store/passkey/finish/options", _finish_options)
    app.router.add_post("/api/secret-store/passkey/finish", _finish)
    app.router.add_post("/api/secret-store/passkey/unlock/options", _unlock_options)
    app.router.add_post("/api/secret-store/passkey/unlock", _passkey_unlock)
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
    """The lock, and what the store holds for the passkeys.

    ``passkeyUnlock`` says whether any passkey can unlock the store.
    ``thisPasskey`` is what it holds for the signed-in passkey: ``granted``,
    ``unlocks`` or ``None``.
    """
    vault = request.app[VAULT]
    found = await signed_in_passkey(request)
    unlocks = await passkey_unlocks(vault)
    return web.json_response(
        {
            **_state_body(vault),
            "passkeyUnlock": bool(unlocks and unlocks.copies),
            "thisPasskey": unlocks.state(found[1].id) if unlocks and found else None,
        }
    )


async def _unlock(request: web.Request) -> web.Response:
    """Unlock the store; ``create`` makes it first and sets its passphrase."""
    vault = request.app[VAULT]
    try:
        body = await read_body(request)
        passphrase, create = _text(body, "passphrase"), body.get("create") is True
        async with request.app[UNLOCKING]:
            await asyncio.to_thread(vault.unlock, passphrase, create=create)
    except (SecretError, BadBody) as exc:
        return _refusal(exc)
    request.app[ON_UNLOCK]()
    return await _state(request)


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
        return error_response(
            "forbidden", "Only a signed-in passkey may use this route"
        )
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


# -- passkey unlock --


def _prf_options(
    request: web.Request, purpose: str, salt: bytes | None, ids: list[str]
) -> web.Response:
    """Assertion options that ask the passkeys ``ids`` for their PRF output on ``salt``."""
    if salt is None or not ids:
        return error_response("invalid", "No passkey can unlock the Secret store")
    return assertion_options(
        request,
        purpose=purpose,
        require_user_verification=True,
        extensions={"prf": {"eval": {"first": bytes_to_base64url(salt)}}},
        allow_credentials=ids,
    )


async def _prf_assertion(
    request: web.Request, purpose: str
) -> tuple[Passkey, bytes] | web.Response:
    """The verified passkey that signed the body's credential, and its PRF output.

    A body with no PRF output is ``invalid``: its authenticator has no PRF.
    """
    try:
        body, credential = await credential_body(request)
        prf = _prf(body.get("prf"))
        passkey = await check_assertion(
            request, credential, purpose=purpose, require_user_verification=True
        )
    except BadBody as exc:
        return _refusal(exc)
    except AssertionRefused as exc:
        return exc.response()
    if passkey.state != "verified":
        return error_response("passkey_pending", "Run `mael auth verify` on the host")
    return passkey, prf


def _prf(raw: object) -> bytes:
    """A PRF output, sent as base64url. Raises :class:`BadBody` with :data:`NO_PRF`."""
    try:
        prf = base64url_to_bytes(raw) if isinstance(raw, str) else b""
    except ValueError:
        prf = b""
    if len(prf) != PRF_BYTES:
        raise BadBody(NO_PRF)
    return prf


async def _finish_options(request: web.Request) -> web.Response:
    """A challenge, and the PRF salt, for the signed-in passkey to finish its grant."""
    if refused := _key_refusal(request):
        return refused
    found = await signed_in_passkey(request)
    unlocks = await passkey_unlocks(request.app[VAULT])
    if not (found and unlocks and unlocks.state(found[1].id) == "granted"):
        return error_response("no_grant", str(NoGrant()))
    return _prf_options(request, _FINISH, unlocks.salt, [found[1].id])


async def _finish(request: web.Request) -> web.Response:
    """Store the copy of the store key that the passkey's PRF output wraps."""
    if refused := _key_refusal(request):
        return refused
    found = await _prf_assertion(request, _FINISH)
    if isinstance(found, web.Response):
        return found
    passkey, prf = found
    vault = request.app[VAULT]
    try:
        await asyncio.to_thread(vault.finish_grant, passkey.id, prf)
    except SecretError as exc:
        return _refusal(exc)
    return await _state(request)


async def _unlock_options(request: web.Request) -> web.Response:
    """A challenge, and the PRF salt, for any passkey that can unlock the store."""
    if refused := _key_refusal(request):
        return refused
    unlocks = await passkey_unlocks(request.app[VAULT])
    if unlocks is None:
        return _prf_options(request, _PASSKEY_UNLOCK, None, [])
    return _prf_options(request, _PASSKEY_UNLOCK, unlocks.salt, list(unlocks.copies))


async def _passkey_unlock(request: web.Request) -> web.Response:
    """Unlock the store with a passkey's PRF output. It clears the **Unlock prompt**."""
    if refused := _key_refusal(request):
        return refused
    found = await _prf_assertion(request, _PASSKEY_UNLOCK)
    if isinstance(found, web.Response):
        return found
    passkey, prf = found
    vault = request.app[VAULT]
    try:
        async with request.app[UNLOCKING]:
            await asyncio.to_thread(vault.unlock_with_passkey, passkey.id, prf)
    except SecretError as exc:
        return _refusal(exc)
    request.app[ON_UNLOCK]()
    return await _state(request)
