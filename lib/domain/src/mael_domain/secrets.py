"""The **Secret store** model: Secrets, their scopes, and the lock.

A :class:`SecretVault` holds the unlocked store key, in memory only. The
passphrase opens it, and so does each passkey with a finished **Secret
grant**. See ``docs/dev/orchestrator-server.md``, "The
Secret store", for the cipher and the files.
"""

import base64
import binascii
import os
import re
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

from mael_common.util import now_iso

from .secret_store import document_keys, read_document, write_document

#: The command that unlocks the store. Each refusal of a locked store names it.
UNLOCK_COMMAND = "mael secret unlock"

_HEADER_KEY = "store"
_GLOBAL_KEY = "global"
_PROJECTS_PREFIX = "projects/"
_VERSION = 1
_KEY_BYTES = 32
_NONCE_BYTES = 12
#: What the wrapped store key is bound to.
_HEADER_AAD = b"mael-secret-store-key-v1"
#: The HKDF info of a passkey's wrapping key, and the prefix of its copy's AAD.
_PASSKEY_INFO = b"mael-secret-store-passkey-v1"
#: The size of a WebAuthn PRF output, and of the store's PRF salt.
PRF_BYTES = 32

#: What the store holds for a passkey: a grant that waits for its first touch,
#: or a copy of the store key that the passkey opens.
PasskeyState = Literal["granted", "unlocks"]

#: A Secret's name is the environment variable that carries it.
SECRET_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
#: A project's name is one path part of a store key.
_PROJECT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
#: The most scrypt cost a header may ask for: 8 times the default's memory.
_MAX_N = 2**20
_MAX_R = 8
_MAX_P = 4


#: Gives the value of each of ``names`` for a project: :meth:`SecretVault.resolve`.
#: An environment start takes one, so the domain needs no vault.
SecretResolver = Callable[[Iterable[str], str | None], dict[str, str]]


class SecretError(Exception):
    """A refusal of the Secret store. The message is for the user."""


class StoreLocked(SecretError):
    def __init__(self) -> None:
        super().__init__(
            f"The Secret store is locked. Unlock it with `{UNLOCK_COMMAND}`."
        )


class StoreMissing(SecretError):
    def __init__(self) -> None:
        super().__init__(
            f"There is no Secret store yet. Create it with `{UNLOCK_COMMAND}`."
        )


class StoreExists(SecretError):
    def __init__(self) -> None:
        super().__init__("The Secret store exists already.")


class WrongPassphrase(SecretError):
    def __init__(self) -> None:
        super().__init__("That passphrase does not open the Secret store.")


class WrongPasskey(SecretError):
    def __init__(self) -> None:
        super().__init__("That passkey does not open the Secret store.")


class NoGrant(SecretError):
    def __init__(self) -> None:
        super().__init__(
            "This passkey has no Secret grant. Run `mael auth grant` on the host."
        )


class UnknownSecret(SecretError):
    def __init__(self, name: str, project: str | None) -> None:
        super().__init__(f"No Secret {name} in {scope_label(project)}.")


class MissingSecrets(SecretError):
    """A resolve that found no value for some names, in the project or globally."""

    def __init__(self, names: list[str]) -> None:
        super().__init__(f"Missing secrets: {', '.join(names)}.")
        self.names = names


class DamagedSecret(SecretError):
    """A sealed value that the store key does not open at its scope and name."""

    def __init__(self, name: str) -> None:
        super().__init__(
            f"The Secret {name} does not open: its file changed outside the store."
        )


class DamagedStore(SecretError):
    """A header this build cannot read, or sealed values with no header."""


class BadSecret(SecretError):
    """A name, a project, a value or a passphrase the store does not take."""


@dataclass(frozen=True)
class Kdf:
    """The scrypt cost. The default takes about 128 MB and a fraction of a second."""

    n: int = 2**17
    r: int = 8
    p: int = 1


@dataclass(frozen=True)
class SecretInfo:
    """What the store says about a Secret: never its value.

    ``project`` is ``None`` for the global scope.
    """

    name: str
    project: str | None
    set_at: str


def scope_label(project: str | None) -> str:
    """The scope as a person reads it."""
    return "the global scope" if project is None else f"project {project}"


def _scope_key(project: str | None) -> str:
    if project is None:
        return _GLOBAL_KEY
    if not _PROJECT.fullmatch(project):
        raise BadSecret(f"{project!r} is not a project name.")
    return _PROJECTS_PREFIX + project


def _project_of(key: str) -> str | None:
    return None if key == _GLOBAL_KEY else key.removeprefix(_PROJECTS_PREFIX)


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode()


def _raw(text: str) -> bytes:
    return base64.b64decode(text)


def _encode(text: str, what: str) -> bytes:
    try:
        return text.encode()
    except UnicodeEncodeError:
        raise BadSecret(f"{what} is not valid text.") from None


def _derive(passphrase: str, salt: bytes, kdf: Kdf) -> bytes:
    scrypt = Scrypt(salt=salt, length=_KEY_BYTES, n=kdf.n, r=kdf.r, p=kdf.p)
    return scrypt.derive(_encode(passphrase, "The passphrase"))


def _passkey_wrapping(prf: bytes) -> bytes:
    """The key that wraps a passkey's copy of the store key, from its PRF output."""
    hkdf = HKDF(
        algorithm=hashes.SHA256(), length=_KEY_BYTES, salt=None, info=_PASSKEY_INFO
    )
    return hkdf.derive(prf)


def _passkey_aad(credential_id: str) -> bytes:
    """What a passkey's copy is bound to: a copy moved to another id does not open."""
    return _PASSKEY_INFO + b"\0" + credential_id.encode()


@dataclass(frozen=True)
class _Wrap:
    """One wrapped copy of the store key."""

    nonce: bytes
    wrapped: bytes


@dataclass(frozen=True)
class _Header:
    """The store's header, read and checked.

    ``prf_salt`` and ``passkeys`` are absent from a store that no passkey has
    a grant on. An older build ignores them.
    """

    kdf: Kdf
    salt: bytes
    nonce: bytes
    wrapped: bytes
    prf_salt: bytes | None = None
    passkeys: dict[str, _Wrap] = field(default_factory=dict)

    @classmethod
    def parse(cls, document: dict[str, Any]) -> "_Header":
        try:
            if document["version"] != _VERSION:
                raise DamagedStore(
                    f"The Secret store has version {document['version']}, "
                    f"and this build reads version {_VERSION}."
                )
            kdf = Kdf(**{k: int(document["kdf"][k]) for k in ("n", "r", "p")})
            passkeys = document.get("passkeys") or {}
            header = cls(
                kdf,
                _raw(document["kdf"]["salt"]),
                _raw(document["key"]["nonce"]),
                _raw(document["key"]["wrapped"]),
                _raw(passkeys["salt"]) if "salt" in passkeys else None,
                {
                    str(id): _Wrap(_raw(wrap["nonce"]), _raw(wrap["wrapped"]))
                    for id, wrap in (passkeys.get("wraps") or {}).items()
                },
            )
        except (AttributeError, KeyError, TypeError, ValueError, binascii.Error):
            raise DamagedStore("The header of the Secret store is damaged.") from None
        if not (2 <= kdf.n <= _MAX_N and 1 <= kdf.r <= _MAX_R and 1 <= kdf.p <= _MAX_P):
            raise DamagedStore("The header of the Secret store asks for a bad cost.")
        return header


@dataclass(frozen=True)
class PasskeyUnlocks:
    """What the store holds for the passkeys.

    ``salt`` is the PRF salt, ``None`` before the first grant. ``copies`` is
    each credential id with a copy of the store key, sorted. ``grants`` is
    each credential id with a grant that waits for its first touch.
    """

    salt: bytes | None
    copies: tuple[str, ...]
    grants: frozenset[str]

    def state(self, credential_id: str) -> PasskeyState | None:
        """A grant wins over a copy: the passkey still has to finish it."""
        if credential_id in self.grants:
            return "granted"
        return "unlocks" if credential_id in self.copies else None


class SecretVault:
    """The Secret store, and the unlocked key while this object lives. Thread-safe."""

    def __init__(
        self,
        directory: Path,
        *,
        kdf: Kdf = Kdf(),
        clock: Callable[[], str] = now_iso,
    ) -> None:
        self._directory = directory
        self._kdf = kdf
        self._clock = clock
        self._key: bytes | None = None
        #: The credential ids with a grant that waits for its first touch.
        self._grants: set[str] = set()
        self._mutex = threading.Lock()

    def _read(self, key: str) -> dict[str, Any] | None:
        return read_document(self._directory, key)

    def _write(self, key: str, value: dict[str, Any]) -> None:
        write_document(self._directory, key, value)

    @property
    def exists(self) -> bool:
        """Whether the store has a passphrase yet."""
        return self._read(_HEADER_KEY) is not None

    @property
    def locked(self) -> bool:
        return self._key is None

    def unlock(self, passphrase: str, *, create: bool = False) -> None:
        """Unlock the store with ``passphrase`` until this object dies.

        ``create`` makes the store and sets its passphrase. It is explicit, so
        a mistyped passphrase never makes a store.

        Raises:
            StoreExists: ``create`` on a store that exists.
            StoreMissing: No ``create``, and no store.
            DamagedStore: A header this build cannot read, or a ``create``
                beside sealed values that a lost header left behind.
            WrongPassphrase: The passphrase does not open the store. The lock
                state does not change.
        """
        if not passphrase:
            raise BadSecret("A passphrase must not be empty.")
        with self._mutex:
            document = self._read(_HEADER_KEY)
            if create:
                if document is not None:
                    raise StoreExists()
                if self._scope_keys():
                    raise DamagedStore(
                        "The Secret store has sealed values and no header, so "
                        "nothing opens them. Restore its `store.json`, or "
                        "delete the store's folder and set each Secret again."
                    )
                self._key = self._create(passphrase)
                return
            if document is None:
                raise StoreMissing()
            header = _Header.parse(document)
        # Outside the mutex: scrypt is slow, and a list must not wait on it.
        wrapping = _derive(passphrase, header.salt, header.kdf)
        try:
            key = AESGCM(wrapping).decrypt(header.nonce, header.wrapped, _HEADER_AAD)
        except InvalidTag:
            raise WrongPassphrase() from None
        with self._mutex:
            self._key = key

    def grant_passkey(self, passphrase: str, credential_id: str) -> None:
        """Unlock the store with ``passphrase``, and grant the passkey ``credential_id``.

        The grant lives in memory only, until :meth:`finish_grant`. It makes
        the store's PRF salt, when the store has none.

        Raises:
            WrongPassphrase: The passphrase does not open the store. Nothing
                is granted.
        """
        self.unlock(passphrase)
        with self._mutex:
            document = self._header_document()
            passkeys = document.setdefault("passkeys", {})
            if "salt" not in passkeys:
                passkeys["salt"] = _b64(os.urandom(PRF_BYTES))
                self._write(_HEADER_KEY, document)
            self._grants.add(credential_id)

    def finish_grant(self, credential_id: str, prf: bytes) -> None:
        """Store a copy of the store key that ``prf`` wraps, for ``credential_id``.

        ``prf`` is the passkey's PRF output on the store's PRF salt. It replaces a
        copy the passkey had. The grant ends.

        Raises:
            NoGrant: The passkey has no grant in this vault.
        """
        with self._mutex:
            if credential_id not in self._grants or self._key is None:
                raise NoGrant()
            document = self._header_document()
            nonce = os.urandom(_NONCE_BYTES)
            wrapped = AESGCM(_passkey_wrapping(prf)).encrypt(
                nonce, self._key, _passkey_aad(credential_id)
            )
            passkeys = document.setdefault("passkeys", {})
            passkeys.setdefault("wraps", {})[credential_id] = {
                "nonce": _b64(nonce),
                "wrapped": _b64(wrapped),
            }
            self._write(_HEADER_KEY, document)
            self._grants.discard(credential_id)

    def unlock_with_passkey(self, credential_id: str, prf: bytes) -> None:
        """Unlock the store with the copy of the key that ``credential_id``'s ``prf`` opens.

        Raises:
            StoreMissing: There is no store.
            WrongPasskey: The passkey has no copy, or ``prf`` does not open
                it. The lock state does not change.
        """
        with self._mutex:
            document = self._read(_HEADER_KEY)
            if document is None:
                raise StoreMissing()
            wrap = _Header.parse(document).passkeys.get(credential_id)
        if wrap is None:
            raise WrongPasskey()
        try:
            key = AESGCM(_passkey_wrapping(prf)).decrypt(
                wrap.nonce, wrap.wrapped, _passkey_aad(credential_id)
            )
        except InvalidTag:
            raise WrongPasskey() from None
        with self._mutex:
            self._key = key

    def forget_passkey(self, credential_id: str) -> None:
        """Drop the grant of ``credential_id`` and delete its copy of the key.

        Works on a locked store. An unknown id does nothing.
        """
        with self._mutex:
            self._grants.discard(credential_id)
            document = self._read(_HEADER_KEY)
            wraps = (document or {}).get("passkeys", {}).get("wraps", {})
            if document is not None and credential_id in wraps:
                del wraps[credential_id]
                self._write(_HEADER_KEY, document)

    def passkey_unlocks(self) -> "PasskeyUnlocks":
        """What the store holds for the passkeys, from one read of the header.

        Works on a locked store. Raises :class:`DamagedStore` on a header that
        this build cannot read.
        """
        with self._mutex:
            document = self._read(_HEADER_KEY)
            header = _Header.parse(document) if document else None
            return PasskeyUnlocks(
                header.prf_salt if header else None,
                tuple(sorted(header.passkeys)) if header else (),
                frozenset(self._grants),
            )

    def _header_document(self) -> dict[str, Any]:
        """The header, read again under the mutex, so a rewrite loses no parallel change."""
        document = self._read(_HEADER_KEY)
        if document is None:
            raise StoreMissing()
        _Header.parse(document)
        return document

    def _create(self, passphrase: str) -> bytes:
        salt, nonce, key = (
            os.urandom(16),
            os.urandom(_NONCE_BYTES),
            os.urandom(_KEY_BYTES),
        )
        wrapping = _derive(passphrase, salt, self._kdf)
        self._write(
            _HEADER_KEY,
            {
                "version": _VERSION,
                "kdf": {
                    "salt": _b64(salt),
                    "n": self._kdf.n,
                    "r": self._kdf.r,
                    "p": self._kdf.p,
                },
                "key": {
                    "nonce": _b64(nonce),
                    "wrapped": _b64(AESGCM(wrapping).encrypt(nonce, key, _HEADER_AAD)),
                },
            },
        )
        return key

    def _cipher(self) -> AESGCM:
        if self._key is None:
            raise StoreLocked()
        return AESGCM(self._key)

    def _sealed(self, key: str) -> dict[str, Any]:
        document = self._read(key)
        return document["secrets"] if document else {}

    def _scope_keys(self) -> list[str]:
        """The store keys that are a scope. A stray file in the folder is none."""
        return [
            key
            for key in document_keys(self._directory)
            if key == _GLOBAL_KEY
            or (
                key.startswith(_PROJECTS_PREFIX)
                and _PROJECT.fullmatch(key.removeprefix(_PROJECTS_PREFIX))
            )
        ]

    def set(self, name: str, value: str, project: str | None = None) -> SecretInfo:
        """Store ``value`` as the Secret ``name`` of ``project``, or of the global scope.

        A Secret of that name and scope gets the new value.
        """
        if not SECRET_NAME.fullmatch(name):
            raise BadSecret(
                f"{name!r} is not a Secret name: use letters, digits and `_`."
            )
        if not value:
            raise BadSecret("A Secret's value must not be empty.")
        key = _scope_key(project)
        plain = _encode(value, "The value")
        with self._mutex:
            cipher = self._cipher()
            nonce = os.urandom(_NONCE_BYTES)
            sealed = self._sealed(key)
            sealed[name] = {
                "nonce": _b64(nonce),
                "value": _b64(cipher.encrypt(nonce, plain, _aad(key, name))),
                "set_at": self._clock(),
            }
            self._write(key, {"version": _VERSION, "secrets": sealed})
            return SecretInfo(name, project, sealed[name]["set_at"])

    def list(self) -> list[SecretInfo]:
        """Each Secret of each scope, by scope then name. Works on a locked store."""
        with self._mutex:
            return [
                SecretInfo(name, _project_of(key), entry["set_at"])
                for key in self._scope_keys()
                for name, entry in sorted(self._sealed(key).items())
            ]

    def remove(self, name: str, project: str | None = None) -> None:
        """Remove the Secret ``name`` of ``project``, or of the global scope."""
        key = _scope_key(project)
        with self._mutex:
            self._cipher()
            sealed = self._sealed(key)
            if name not in sealed:
                raise UnknownSecret(name, project)
            del sealed[name]
            self._write(key, {"version": _VERSION, "secrets": sealed})

    def resolve(self, names: Iterable[str], project: str | None) -> dict[str, str]:
        """The value of each of ``names`` for ``project``.

        A value of the project wins over a global one.

        Raises:
            MissingSecrets: Some names have no value. It lists them all.
            DamagedSecret: A sealed value was moved or changed in its file.
        """
        with self._mutex:
            cipher = self._cipher()
            scopes = [_GLOBAL_KEY]
            if project is not None:
                scopes.insert(0, _scope_key(project))
            sealed = {key: self._sealed(key) for key in scopes}
            values: dict[str, str] = {}
            missing: list[str] = []
            for name in names:
                key = next((k for k in scopes if name in sealed[k]), None)
                if key is None:
                    missing.append(name)
                    continue
                values[name] = _open(cipher, key, name, sealed[key][name])
            if missing:
                raise MissingSecrets(missing)
            return values

    def reveal(self, name: str, project: str | None) -> str:
        """The value of the Secret ``name`` at exactly the scope ``project`` names.

        A global value does not answer for a project.

        Raises:
            UnknownSecret: The scope has no Secret ``name``.
            DamagedSecret: A sealed value was moved or changed in its file.
        """
        key = _scope_key(project)
        with self._mutex:
            cipher = self._cipher()
            entry = self._sealed(key).get(name)
            if entry is None:
                raise UnknownSecret(name, project)
            return _open(cipher, key, name, entry)


def _open(cipher: AESGCM, scope_key: str, name: str, entry: dict[str, Any]) -> str:
    """The plain value of the sealed ``entry`` of ``name`` at ``scope_key``."""
    try:
        return cipher.decrypt(
            _raw(entry["nonce"]), _raw(entry["value"]), _aad(scope_key, name)
        ).decode()
    except InvalidTag:
        raise DamagedSecret(name) from None


def _aad(scope_key: str, name: str) -> bytes:
    return f"{scope_key}\0{name}".encode()
