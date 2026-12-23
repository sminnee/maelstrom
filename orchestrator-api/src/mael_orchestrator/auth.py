"""The auth gate: who may reach the API, and the passkey routes.

See ``docs/dev/orchestrator-server.md``, "Authentication".
"""

import asyncio
import hashlib
import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from aiohttp import hdrs, web
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from mael_domain.auth.model import (
    SIGN_IN_DAYS,
    Passkey,
    Scope,
    SignIn,
    hash_secret,
    new_token,
    new_verify_code,
    normalise_code,
    scope_permits,
    sign_in_expiry,
)
from mael_domain.auth.store import AuthStore
from mael_domain.secrets import (
    PasskeyUnlocks,
    SecretError,
    SecretVault,
    WrongPassphrase,
)

from .errors import BadBody, error_response, read_body

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]

#: How long a WebAuthn challenge stays good.
CHALLENGE_SECS = 300.0
#: How many challenges may wait at once. Anyone may ask for one.
MAX_CHALLENGES = 100
#: How many passkeys may wait for the host at once. Anyone may sign up, so a
#: new one past the cap replaces the oldest.
MAX_PENDING = 5

#: The ceremony routes, open to anyone: a browser with no sign-in needs them.
_OPEN_PATHS = frozenset(
    {
        "/api/auth/status",
        "/api/auth/register/options",
        "/api/auth/register",
        "/api/auth/login/options",
        "/api/auth/login",
        "/api/auth/logout",
        # The socket checks the URL's own signature: see live-feedback.md.
        "/api/live-feedback",
    }
)
#: The passkey admin routes. Only the host key opens them.
_HOST_ONLY_PREFIXES = ("/api/auth/passkeys", "/api/auth/verify")

_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


@dataclass
class AuthParty:
    """The WebAuthn relying party: the store, the UI origins, and open challenges.

    ``user_name`` is the name a passkey picker shows for this server, so two
    dev orchestrators on one host can be told apart. ``ui_origins`` are the
    origins, besides the server's own, that a signed-in page may be served
    from.
    """

    store: AuthStore
    user_name: str
    ui_origins: frozenset[str] = frozenset()
    #: Challenges issued and not yet used: the monotonic time each ends, and
    #: its purpose.
    _challenges: dict[str, tuple[float, str]] = field(default_factory=dict)

    def issue(self, challenge: bytes, purpose: str = "") -> None:
        """Remember ``challenge`` for :data:`CHALLENGE_SECS`, for ``purpose``.

        ``""`` is a sign-in or a sign-up. A **Reveal** names its Secret.
        """
        now = time.monotonic()
        for old, (ends, _) in list(self._challenges.items()):
            if ends < now:
                del self._challenges[old]
        while len(self._challenges) >= MAX_CHALLENGES:
            del self._challenges[next(iter(self._challenges))]
        self._challenges[bytes_to_base64url(challenge)] = (
            now + CHALLENGE_SECS,
            purpose,
        )

    def redeem(self, credential: dict[str, Any], purpose: str = "") -> bytes | None:
        """The challenge ``credential`` answers, once, if this party issued it for ``purpose``."""
        try:
            client_data = json.loads(
                base64url_to_bytes(credential["response"]["clientDataJSON"])
            )
            challenge = str(client_data["challenge"])
        except (KeyError, TypeError, ValueError):
            return None
        issued = self._challenges.pop(challenge, None)
        if issued is None or issued[0] < time.monotonic() or issued[1] != purpose:
            return None
        return base64url_to_bytes(challenge)

    @property
    def user_id(self) -> bytes:
        """A user handle of this server alone.

        A shared handle would make an authenticator replace one dev
        orchestrator's passkey with the next one's, since they share the RP ID.
        """
        return hashlib.sha256(self.user_name.encode()).digest()[:16]


AUTH = web.AppKey("auth", AuthParty)
#: The server's one vault. The passkey admin routes grant and forget passkeys
#: in it, and the secret routes use it.
VAULT = web.AppKey("vault", SecretVault)
#: One unlock at a time: each takes scrypt's memory and a worker thread, and a
#: caller that guesses must not fill the pool the rest of the server uses.
UNLOCKING = web.AppKey("unlocking", asyncio.Lock)
#: Called after each unlock or create: it clears the **Unlock prompt**.
ON_UNLOCK: web.AppKey[Callable[[], None]] = web.AppKey("on_unlock")


def rp_id(request: web.Request) -> str:
    """The RP ID: the host name the browser dialled, the only one it accepts."""
    return request.url.host or "localhost"


def cookie_name(request: web.Request) -> str:
    """The sign-in cookie of the server that took ``request``.

    The port is in the name: a cookie is scoped to the host, not the port, and
    each dev orchestrator on the host has its own sign-ins.
    """
    sockname = (
        request.transport.get_extra_info("sockname") if request.transport else None
    )
    port = sockname[1] if sockname else request.url.port
    return f"mael_login_{port}"


def allowed_origins(request: web.Request) -> list[str]:
    """The UI origins: the server's own origin and each configured one."""
    party = request.app[AUTH]
    own = f"{request.scheme}://{request.host}"
    return [own, *sorted(party.ui_origins - {own})]


def origin_allowed(request: web.Request) -> bool:
    origin = request.headers.get(hdrs.ORIGIN)
    return origin is not None and origin in allowed_origins(request)


def _is_websocket(request: web.Request) -> bool:
    return request.headers.get(hdrs.UPGRADE, "").lower() == "websocket"


async def signed_in_passkey(request: web.Request) -> tuple[SignIn, Passkey] | None:
    """The request's sign-in and its passkey, when its cookie names a live one."""
    token = request.cookies.get(cookie_name(request))
    if not token:
        return None
    store = request.app[AUTH].store
    sign_in = await store.read_sign_in(hash_secret(token))
    if sign_in is None:
        return None
    if datetime.fromisoformat(sign_in.expires) <= datetime.now(timezone.utc):
        await store.delete_sign_in(sign_in.token_hash)
        return None
    passkey = await store.read_passkey(sign_in.passkey_id)
    if passkey is None:
        return None
    return sign_in, passkey


async def _scope_of(store: AuthStore, key: str) -> Scope | None:
    """The scope of ``key``, or ``None`` for a key the store does not know."""
    found = await store.read_api_key(hash_secret(key))
    return found.scope if found is not None else None


async def _with_key(request: web.Request, handler: Handler, key: str):
    scope = await _scope_of(request.app[AUTH].store, key)
    if scope is None:
        return error_response("auth_required", "The API key is not known")
    if not scope_permits(scope, request.method, request.path):
        return error_response(
            "forbidden", f"The {scope} key may not use {request.path}"
        )
    return await handler(request)


@web.middleware
async def auth_middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
    """Refuse each ``/api`` request that carries no credential its route accepts."""
    path = request.path
    if not path.startswith("/api/"):
        return await handler(request)
    bearer = request.headers.get(hdrs.AUTHORIZATION, "")
    if bearer.lower().startswith("bearer "):
        return await _with_key(request, handler, bearer[7:].strip())

    # The cookie. Other dev servers on this host are same-site, so
    # SameSite=Lax lets them send it; the Origin is what tells them apart.
    unsafe = request.method not in _SAFE_METHODS or _is_websocket(request)
    if (
        request.cookies.get(cookie_name(request))
        and unsafe
        and not origin_allowed(request)
    ):
        return error_response("forbidden", "This origin may not use the sign-in")
    if path in _OPEN_PATHS:
        return await handler(request)
    found = await signed_in_passkey(request)
    if found is None:
        return error_response("auth_required", "Sign in with a passkey")
    if path.startswith(_HOST_ONLY_PREFIXES):
        return error_response("forbidden", "Only the host key may manage passkeys")
    if found[1].state != "verified":
        return error_response("passkey_pending", "Run `mael auth verify` on the host")
    return await handler(request)


# -- routes --


def add_auth_routes(
    app: web.Application,
    vault: SecretVault,
    on_unlock: Callable[[], None] = lambda: None,
) -> None:
    """Add the passkey routes, and install the vault they and the secret routes share."""
    app[VAULT] = vault
    app[ON_UNLOCK] = on_unlock
    app[UNLOCKING] = asyncio.Lock()
    app.router.add_get("/api/auth/status", _status)
    app.router.add_post("/api/auth/register/options", _register_options)
    app.router.add_post("/api/auth/register", _register)
    app.router.add_post("/api/auth/login/options", _login_options)
    app.router.add_post("/api/auth/login", _login)
    app.router.add_post("/api/auth/logout", _logout)
    app.router.add_get("/api/auth/passkeys", _passkeys)
    app.router.add_post("/api/auth/verify", _verify)
    app.router.add_delete("/api/auth/passkeys/{id}", _revoke)
    app.router.add_post("/api/auth/passkeys/{id}/grant", _grant)


def _status_body(passkey: Passkey | None) -> dict[str, Any]:
    if passkey is None:
        return {"state": "anonymous"}
    if passkey.state == "pending":
        return {"state": "pending", "code": passkey.verify_code, "label": passkey.label}
    return {"state": "signed_in", "label": passkey.label}


async def _status(request: web.Request) -> web.Response:
    found = await signed_in_passkey(request)
    return web.json_response(_status_body(found[1] if found else None))


async def credential_body(
    request: web.Request,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The body, and the WebAuthn credential it carries. Raises :class:`BadBody`."""
    body = await read_body(request)
    credential = body.get("credential")
    if not isinstance(credential, dict):
        raise BadBody("credential is required")
    return body, credential


def _label(raw: object) -> str:
    """A passkey's name, safe to print on the host's terminal.

    An anonymous caller chooses it, and ``mael auth list`` prints it, so a
    control sequence must not reach the screen.
    """
    label = "".join(ch for ch in str(raw or "") if ch.isprintable()).strip()
    return label[:80] or "Passkey"


async def _register_options(request: web.Request) -> web.Response:
    party = request.app[AUTH]
    existing = await party.store.list_passkeys()
    options = generate_registration_options(
        rp_id=rp_id(request),
        rp_name="Maelstrom",
        user_name=party.user_name,
        user_id=party.user_id,
        user_display_name=party.user_name,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.PREFERRED,
        ),
        exclude_credentials=[
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(p.id)) for p in existing
        ],
    )
    party.issue(options.challenge)
    body = json.loads(options_to_json(options))
    # Ask for PRF, so the passkey can get a Secret grant later.
    body["extensions"] = {**body.get("extensions", {}), "prf": {}}
    return web.json_response(body)


async def _register(request: web.Request) -> web.Response:
    party = request.app[AUTH]
    try:
        body, credential = await credential_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    challenge = party.redeem(credential)
    if challenge is None:
        return error_response("invalid", "The challenge is unknown or has expired")
    try:
        verified = verify_registration_response(
            credential=credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id(request),
            expected_origin=allowed_origins(request),
        )
    except (WebAuthnException, KeyError, TypeError, ValueError) as exc:
        return error_response("invalid", f"The passkey was not accepted: {exc}")
    pending = [p for p in await party.store.list_passkeys() if p.state == "pending"]
    for oldest in pending[: max(0, len(pending) - MAX_PENDING + 1)]:
        await party.store.delete_passkey(oldest.id)
    passkey = Passkey(
        id=bytes_to_base64url(verified.credential_id),
        public_key=bytes_to_base64url(verified.credential_public_key),
        sign_count=verified.sign_count,
        label=_label(body.get("label")),
        created=datetime.now(timezone.utc).isoformat(),
        state="pending",
        verify_code=new_verify_code(),
    )
    await party.store.save_passkey(passkey)
    response = web.json_response(_status_body(passkey))
    await _sign_in(request, response, passkey)
    return response


def assertion_options(
    request: web.Request,
    *,
    purpose: str = "",
    require_user_verification: bool = False,
    extensions: dict[str, Any] | None = None,
    allow_credentials: list[str] | None = None,
) -> web.Response:
    """The options of a passkey assertion, with a challenge issued for ``purpose``.

    ``extensions`` go to the browser as they are. ``allow_credentials`` limits
    the passkeys the browser offers to those ids.
    """
    options = generate_authentication_options(
        rp_id=rp_id(request),
        user_verification=UserVerificationRequirement.REQUIRED
        if require_user_verification
        else UserVerificationRequirement.PREFERRED,
        allow_credentials=[
            PublicKeyCredentialDescriptor(id=base64url_to_bytes(id))
            for id in allow_credentials or []
        ],
    )
    request.app[AUTH].issue(options.challenge, purpose)
    body = json.loads(options_to_json(options))
    if extensions:
        body["extensions"] = extensions
    return web.json_response(body)


class AssertionRefused(Exception):
    """A passkey assertion that the server does not accept."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code

    def response(self) -> web.Response:
        return error_response(self.code, str(self))


async def check_assertion(
    request: web.Request,
    credential: dict[str, Any],
    *,
    purpose: str = "",
    require_user_verification: bool = False,
) -> Passkey:
    """The passkey that signed ``credential``, on a challenge issued for ``purpose``.

    Stores the passkey's new sign count. Raises :class:`AssertionRefused`.
    """
    party = request.app[AUTH]
    passkey = await party.store.read_passkey(str(credential.get("id", "")))
    if passkey is None:
        raise AssertionRefused(
            "auth_required", "This passkey is not known to this server"
        )
    challenge = party.redeem(credential, purpose)
    if challenge is None:
        raise AssertionRefused("invalid", "The challenge is unknown or has expired")
    try:
        verified = verify_authentication_response(
            credential=credential,
            expected_challenge=challenge,
            expected_rp_id=rp_id(request),
            expected_origin=allowed_origins(request),
            credential_public_key=base64url_to_bytes(passkey.public_key),
            credential_current_sign_count=passkey.sign_count,
            require_user_verification=require_user_verification,
        )
    except (WebAuthnException, KeyError, TypeError, ValueError) as exc:
        raise AssertionRefused(
            "auth_required", f"The passkey was not accepted: {exc}"
        ) from None
    passkey.sign_count = verified.new_sign_count
    await party.store.save_passkey(passkey)
    return passkey


async def _login_options(request: web.Request) -> web.Response:
    return assertion_options(request)


async def _login(request: web.Request) -> web.Response:
    try:
        _, credential = await credential_body(request)
        passkey = await check_assertion(request, credential)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    except AssertionRefused as exc:
        return exc.response()
    response = web.json_response(_status_body(passkey))
    await _sign_in(request, response, passkey)
    return response


async def _sign_in(
    request: web.Request, response: web.Response, passkey: Passkey
) -> None:
    token = new_token()
    await request.app[AUTH].store.save_sign_in(
        SignIn(
            token_hash=hash_secret(token),
            passkey_id=passkey.id,
            expires=sign_in_expiry(datetime.now(timezone.utc)),
        )
    )
    response.set_cookie(
        cookie_name(request),
        token,
        max_age=SIGN_IN_DAYS * 24 * 3600,
        path="/",
        httponly=True,
        samesite="Lax",
        secure=request.secure,
    )


async def _logout(request: web.Request) -> web.Response:
    name = cookie_name(request)
    token = request.cookies.get(name)
    if token:
        await request.app[AUTH].store.delete_sign_in(hash_secret(token))
    response = web.json_response({"state": "anonymous"})
    response.del_cookie(name, path="/")
    return response


async def passkey_unlocks(vault: SecretVault) -> PasskeyUnlocks | None:
    """What the Secret store holds for the passkeys, or ``None`` on a damaged header.

    A damaged header hides passkey unlock, and the passphrase unlock reports
    the damage.
    """
    try:
        return await asyncio.to_thread(vault.passkey_unlocks)
    except SecretError:
        return None


async def _passkey_row(passkey: Passkey, request: web.Request) -> dict[str, Any]:
    """A passkey, and what the Secret store holds for it: ``secrets``."""
    unlocks = await passkey_unlocks(request.app[VAULT])
    return _row_with(passkey, unlocks)


def _row_with(passkey: Passkey, unlocks: PasskeyUnlocks | None) -> dict[str, Any]:
    row = {
        "id": passkey.id,
        "label": passkey.label,
        "state": passkey.state,
        "created": passkey.created,
        "secrets": unlocks.state(passkey.id) if unlocks else None,
    }
    if passkey.state == "pending":
        row["code"] = passkey.verify_code
    return row


async def _passkeys(request: web.Request) -> web.Response:
    passkeys = await request.app[AUTH].store.list_passkeys()
    unlocks = await passkey_unlocks(request.app[VAULT])
    return web.json_response({"passkeys": [_row_with(p, unlocks) for p in passkeys]})


async def _grant_secrets(
    request: web.Request, passphrase: object, passkey: Passkey
) -> web.Response | None:
    """Grant ``passkey`` Secret store unlock with ``passphrase``: the refusal, or ``None``.

    The grant unlocks the store, so it clears the **Unlock prompt**.
    """
    if not isinstance(passphrase, str):
        return error_response("invalid", "passphrase must be a string")
    try:
        async with request.app[UNLOCKING]:
            await asyncio.to_thread(
                request.app[VAULT].grant_passkey, passphrase, passkey.id
            )
    except WrongPassphrase as exc:
        return error_response("wrong_passphrase", str(exc))
    except SecretError as exc:
        return error_response("invalid", str(exc))
    request.app[ON_UNLOCK]()
    return None


async def _verify(request: web.Request) -> web.Response:
    """Admit the pending passkey with ``code``. A ``passphrase`` grants it too.

    The grant comes first, so a wrong passphrase leaves the passkey pending.
    """
    store = request.app[AUTH].store
    try:
        body = await read_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    code = normalise_code(str(body.get("code", "")))
    for passkey in await store.list_passkeys():
        if passkey.state == "pending" and passkey.verify_code == code:
            if "passphrase" in body and (
                refused := await _grant_secrets(request, body["passphrase"], passkey)
            ):
                return refused
            passkey.state = "verified"
            passkey.verify_code = ""
            await store.save_passkey(passkey)
            return web.json_response(await _passkey_row(passkey, request))
    return error_response("unknown_id", f"No pending passkey has code {code}")


async def _grant(request: web.Request) -> web.Response:
    """Grant a verified passkey Secret store unlock, with the passphrase."""
    id = request.match_info["id"]
    try:
        body = await read_body(request)
    except BadBody as exc:
        return error_response("invalid", str(exc))
    passkey = await request.app[AUTH].store.read_passkey(id)
    if passkey is None:
        return error_response("unknown_id", f"No passkey {id}")
    if passkey.state != "verified":
        return error_response(
            "passkey_pending", "Verify the passkey first: run `mael auth verify`"
        )
    if refused := await _grant_secrets(request, body.get("passphrase"), passkey):
        return refused
    return web.json_response(await _passkey_row(passkey, request))


async def _revoke(request: web.Request) -> web.Response:
    """Revoke a passkey, and delete its Secret grant and its copy of the store key."""
    store = request.app[AUTH].store
    id = request.match_info["id"]
    if await store.read_passkey(id) is None:
        return error_response("unknown_id", f"No passkey {id}")
    await asyncio.to_thread(request.app[VAULT].forget_passkey, id)
    await store.delete_passkey(id)
    return web.json_response({"id": id})
