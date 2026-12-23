"""The Secret store's contract, at the model: ``mael_domain.secrets``."""

import base64
import stat

import pytest

from mael_domain.secret_store import read_document, write_document
from mael_domain.secrets import (
    UNLOCK_COMMAND,
    BadSecret,
    DamagedSecret,
    DamagedStore,
    Kdf,
    MissingSecrets,
    NoGrant,
    PasskeyUnlocks,
    SecretInfo,
    SecretVault,
    StoreExists,
    StoreLocked,
    StoreMissing,
    UnknownSecret,
    WrongPasskey,
    WrongPassphrase,
)

PASSPHRASE = "correct horse battery"
NOW = "2026-11-28T09:00:00+00:00"
#: The cheapest scrypt the cipher takes: these tests do not test its cost.
CHEAP = Kdf(n=2, r=1, p=1)
#: A passkey's credential id, and the PRF output its authenticator gives.
PASSKEY = "cred-one"
PRF = bytes(range(32))


def vault_over(store) -> SecretVault:
    """A new vault on the folder ``store``, as a server start makes one: locked."""
    return SecretVault(store, kdf=CHEAP, clock=lambda: NOW)


@pytest.fixture
def store(tmp_path):
    """The folder of a new store."""
    return tmp_path / "secrets"


@pytest.fixture
def vault(store) -> SecretVault:
    """An unlocked vault over a new store."""
    vault = vault_over(store)
    vault.unlock(PASSPHRASE, create=True)
    return vault


# -- the files --


def test_no_file_holds_a_value_the_passphrase_or_a_prf_output(tmp_path):
    vault = vault_over(tmp_path / "secrets")
    vault.unlock(PASSPHRASE, create=True)
    vault.set("API_KEY", "canary-global")
    vault.set("API_KEY", "canary-project", "northwind")
    vault.grant_passkey(PASSPHRASE, PASSKEY)
    vault.finish_grant(PASSKEY, PRF)

    files = [p for p in (tmp_path / "secrets").rglob("*") if p.is_file()]
    written = b"".join(p.read_bytes() for p in files)

    assert len(files) == 3
    for plain in (b"canary-global", b"canary-project", PASSPHRASE.encode()):
        assert plain not in written
    for prf in (PRF, base64.b64encode(PRF), base64.urlsafe_b64encode(PRF)):
        assert prf not in written


def test_each_file_of_the_store_is_private_to_the_user(tmp_path):
    vault = vault_over(tmp_path / "secrets")
    vault.unlock(PASSPHRASE, create=True)
    vault.set("API_KEY", "canary", "northwind")

    modes = {
        p.relative_to(tmp_path).as_posix(): stat.S_IMODE(p.stat().st_mode)
        for p in (tmp_path / "secrets").rglob("*")
    }

    assert modes == {
        "secrets/store.json": 0o600,
        "secrets/projects": 0o700,
        "secrets/projects/northwind.json": 0o600,
    }
    assert stat.S_IMODE((tmp_path / "secrets").stat().st_mode) == 0o700


# -- the lock --


@pytest.mark.parametrize(
    "use",
    [
        lambda v: v.set("API_KEY", "new"),
        lambda v: v.remove("API_KEY"),
        lambda v: v.resolve(["API_KEY"], None),
        lambda v: v.reveal("API_KEY", None),
    ],
    ids=["set", "remove", "resolve", "reveal"],
)
def test_a_locked_store_refuses_each_use_of_a_value(store, vault, use):
    vault.set("API_KEY", "old")
    locked = vault_over(store)

    with pytest.raises(StoreLocked) as refusal:
        use(locked)

    assert UNLOCK_COMMAND in str(refusal.value)
    assert vault.resolve(["API_KEY"], None) == {"API_KEY": "old"}


def test_the_correct_passphrase_unlocks_a_store_that_exists(store, vault):
    vault.set("API_KEY", "value")
    later = vault_over(store)

    later.unlock(PASSPHRASE)

    assert later.locked is False
    assert later.resolve(["API_KEY"], None) == {"API_KEY": "value"}


def test_a_wrong_passphrase_leaves_the_store_locked(store, vault):
    later = vault_over(store)

    with pytest.raises(WrongPassphrase):
        later.unlock("correct horse batterx")

    assert later.locked is True


def test_an_unlock_never_makes_a_store_unless_it_says_create(store):
    vault = vault_over(store)

    with pytest.raises(StoreMissing):
        vault.unlock(PASSPHRASE)

    assert (vault.exists, vault.locked) == (False, True)


def test_a_create_does_not_replace_a_store_that_exists(store, vault):
    vault.set("API_KEY", "value")

    with pytest.raises(StoreExists):
        vault_over(store).unlock("another passphrase", create=True)

    assert vault_over(store).list() == [SecretInfo("API_KEY", None, NOW)]


def test_a_create_refuses_sealed_values_that_a_lost_header_left(store, vault):
    """A new store key would open none of them, and `list` would still show them."""
    vault.set("API_KEY", "value", "northwind")
    orphans = store.parent / "orphans"
    write_document(
        orphans, "projects/northwind", read_document(store, "projects/northwind")
    )

    with pytest.raises(DamagedStore):
        vault_over(orphans).unlock(PASSPHRASE, create=True)

    assert vault_over(orphans).exists is False


@pytest.mark.parametrize(
    "damage",
    [
        lambda h: h.update(version=2),
        lambda h: h["kdf"].update(n=2**30),
        lambda h: h["kdf"].pop("salt"),
        lambda h: h["key"].update(wrapped="not base64!"),
        lambda h: h.update(passkeys="x"),
        lambda h: h.update(passkeys={"wraps": ["x"]}),
        lambda h: h.update(
            passkeys={"wraps": {PASSKEY: {"nonce": "not base64!", "wrapped": ""}}}
        ),
    ],
    ids=[
        "version",
        "cost",
        "no-salt",
        "not-base64",
        "passkeys-not-a-map",
        "wraps-not-a-map",
        "wrap-not-base64",
    ],
)
def test_a_header_this_build_cannot_read_is_a_refusal(store, vault, damage):
    header = read_document(store, "store")
    damage(header)
    write_document(store, "store", header)
    later = vault_over(store)

    with pytest.raises(DamagedStore):
        later.unlock(PASSPHRASE)
    with pytest.raises(DamagedStore):
        later.passkey_unlocks()


def test_an_empty_passphrase_is_refused(store):
    with pytest.raises(BadSecret):
        vault_over(store).unlock("", create=True)


# -- passkey unlock --


def granted(vault, credential_id=PASSKEY, prf=PRF) -> None:
    """Grant ``credential_id`` with the passphrase, and finish with its first touch."""
    vault.grant_passkey(PASSPHRASE, credential_id)
    vault.finish_grant(credential_id, prf)


def test_a_finished_grant_lets_the_passkey_unlock_after_a_restart(store, vault):
    vault.set("API_KEY", "value")
    granted(vault)
    later = vault_over(store)

    later.unlock_with_passkey(PASSKEY, PRF)

    assert later.resolve(["API_KEY"], None) == {"API_KEY": "value"}
    assert later.passkey_unlocks().state(PASSKEY) == "unlocks"


def test_a_regranted_passkey_still_unlocks_until_it_finishes_again(store, vault):
    """The new copy replaces the old one only at the finish."""
    granted(vault)
    vault.grant_passkey(PASSPHRASE, PASSKEY)

    unlocks = vault.passkey_unlocks()
    assert (unlocks.state(PASSKEY), unlocks.copies) == ("granted", (PASSKEY,))
    vault_over(store).unlock_with_passkey(PASSKEY, PRF)

    vault.finish_grant(PASSKEY, bytes(32))
    with pytest.raises(WrongPasskey):
        vault_over(store).unlock_with_passkey(PASSKEY, PRF)
    vault_over(store).unlock_with_passkey(PASSKEY, bytes(32))


@pytest.mark.parametrize(
    ("credential_id", "prf"),
    [(PASSKEY, bytes(32)), ("cred-two", PRF)],
    ids=["another-prf", "another-credential"],
)
def test_a_copy_opens_only_for_its_own_passkey_and_prf(
    store, vault, credential_id, prf
):
    granted(vault)
    later = vault_over(store)

    with pytest.raises(WrongPasskey):
        later.unlock_with_passkey(credential_id, prf)

    assert later.locked is True


def test_a_copy_moved_to_another_passkey_does_not_open(store, vault):
    """A writer of `store.json` cannot give its own passkey another's copy."""
    granted(vault)
    header = read_document(store, "store")
    wraps = header["passkeys"]["wraps"]
    wraps["cred-two"] = wraps[PASSKEY]
    write_document(store, "store", header)

    with pytest.raises(WrongPasskey):
        vault_over(store).unlock_with_passkey("cred-two", PRF)


def test_a_grant_with_a_wrong_passphrase_grants_nothing(store, vault):
    with pytest.raises(WrongPassphrase):
        vault.grant_passkey("correct horse batterx", PASSKEY)

    assert vault.passkey_unlocks().state(PASSKEY) is None
    with pytest.raises(NoGrant):
        vault.finish_grant(PASSKEY, PRF)


def test_a_grant_lives_in_memory_only(store, vault):
    vault.grant_passkey(PASSPHRASE, PASSKEY)
    later = vault_over(store)
    later.unlock(PASSPHRASE)

    assert vault.passkey_unlocks().state(PASSKEY) == "granted"
    assert later.passkey_unlocks().state(PASSKEY) is None
    with pytest.raises(NoGrant):
        later.finish_grant(PASSKEY, PRF)


def test_a_forgotten_passkey_no_longer_unlocks_and_the_passphrase_still_does(
    store, vault
):
    granted(vault)
    later = vault_over(store)

    later.forget_passkey(PASSKEY)

    with pytest.raises(WrongPasskey):
        later.unlock_with_passkey(PASSKEY, PRF)
    later.unlock(PASSPHRASE)
    assert (later.locked, later.passkey_unlocks().copies) == (False, ())


def test_a_header_with_no_passkeys_still_unlocks(store, vault):
    """A store made before passkey unlock has no `passkeys` key in its header."""
    header = read_document(store, "store")
    assert "passkeys" not in header
    later = vault_over(store)

    later.unlock(PASSPHRASE)

    assert later.passkey_unlocks() == PasskeyUnlocks(None, (), frozenset())


# -- set, list, remove --


def test_a_second_set_replaces_the_value(vault):
    vault.set("API_KEY", "first", "northwind")
    vault.set("API_KEY", "second", "northwind")

    assert vault.resolve(["API_KEY"], "northwind") == {"API_KEY": "second"}
    assert vault.list() == [SecretInfo("API_KEY", "northwind", NOW)]


@pytest.mark.parametrize("name", ["", "9LIVES", "API-KEY", "API KEY", "../store"])
def test_a_name_that_is_not_an_environment_variable_is_refused(vault, name):
    with pytest.raises(BadSecret):
        vault.set(name, "value")


def test_a_project_name_that_is_a_path_is_refused(vault):
    with pytest.raises(BadSecret):
        vault.set("API_KEY", "value", "../global")


@pytest.mark.parametrize("value", ["", "\ud800"], ids=["empty", "lone-surrogate"])
def test_a_value_that_is_empty_or_not_text_is_refused(vault, value):
    with pytest.raises(BadSecret):
        vault.set("API_KEY", value)


def test_list_shows_the_name_scope_and_date_on_a_locked_store(store, vault):
    vault.set("ZED", "z")
    vault.set("API_KEY", "a")
    vault.set("DB_URL", "d", "northwind")

    assert vault_over(store).list() == [
        SecretInfo("API_KEY", None, NOW),
        SecretInfo("ZED", None, NOW),
        SecretInfo("DB_URL", "northwind", NOW),
    ]


def test_list_reads_past_a_file_that_is_no_scope(store, vault):
    vault.set("API_KEY", "a")
    write_document(store, "backup", {"note": "left by hand"})
    write_document(store, "projects/a/b", {"secrets": {}})

    assert vault.list() == [SecretInfo("API_KEY", None, NOW)]


def test_remove_takes_one_secret_of_one_scope(vault):
    vault.set("API_KEY", "global")
    vault.set("API_KEY", "project", "northwind")

    vault.remove("API_KEY", "northwind")

    assert vault.list() == [SecretInfo("API_KEY", None, NOW)]


def test_remove_of_an_unknown_name_is_an_error(vault):
    vault.set("API_KEY", "value", "northwind")

    with pytest.raises(UnknownSecret):
        vault.remove("API_KEY")


# -- resolve --


def test_a_project_value_wins_over_a_global_one(vault):
    vault.set("API_KEY", "global")
    vault.set("API_KEY", "project", "northwind")
    vault.set("SHARED", "shared")

    assert vault.resolve(["API_KEY", "SHARED"], "northwind") == {
        "API_KEY": "project",
        "SHARED": "shared",
    }
    assert vault.resolve(["API_KEY"], "tailspin") == {"API_KEY": "global"}


def test_resolve_names_each_missing_secret(vault):
    vault.set("API_KEY", "value")
    vault.set("OTHER", "value", "tailspin")

    with pytest.raises(MissingSecrets) as missing:
        vault.resolve(["API_KEY", "OTHER", "ABSENT"], "northwind")

    assert missing.value.names == ["OTHER", "ABSENT"]


@pytest.mark.parametrize(
    ("to_scope", "to_name", "project"),
    [
        ("projects/northwind", "OTHER", "northwind"),
        ("projects/tailspin", "API_KEY", "tailspin"),
        ("global", "API_KEY", None),
    ],
    ids=["another-name", "another-project", "the-global-scope"],
)
def test_a_sealed_value_opens_only_at_its_scope_and_name(
    store, vault, to_scope, to_name, project
):
    """A writer of the files cannot move a value to where a Service reads it."""
    vault.set("API_KEY", "value", "northwind")
    sealed = read_document(store, "projects/northwind")["secrets"]["API_KEY"]
    write_document(store, to_scope, {"version": 1, "secrets": {to_name: sealed}})

    with pytest.raises(DamagedSecret):
        vault.resolve([to_name], project)
    with pytest.raises(DamagedSecret):
        vault.reveal(to_name, project)


# -- reveal --


def test_reveal_gives_the_value_at_exactly_the_scope_named(vault):
    vault.set("API_KEY", "global")
    vault.set("API_KEY", "project", "northwind")
    vault.set("SHARED", "shared")

    assert vault.reveal("API_KEY", "northwind") == "project"
    assert vault.reveal("API_KEY", None) == "global"
    with pytest.raises(UnknownSecret):
        vault.reveal("SHARED", "northwind")
    with pytest.raises(UnknownSecret):
        vault.reveal("ABSENT", None)
