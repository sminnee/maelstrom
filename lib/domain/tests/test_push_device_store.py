"""Tests for mael_domain.push.store backends."""

import pytest

from mael_domain.push.store import (
    InMemoryPushDeviceStore,
    PushDevice,
    PushDeviceStore,
    SqlitePushDeviceStore,
)
from mael_domain.state_db.migrate import open_state_db


def phone(**over) -> PushDevice:
    fields = {
        "id": "phone",
        "endpoint": "https://push.test/p",
        "p256dh": "k",
        "auth": "a",
    }
    return PushDevice(**(fields | over))


@pytest.fixture(params=["memory", "sqlite"])
async def store(request):
    if request.param == "memory":
        yield InMemoryPushDeviceStore()
        return
    db = open_state_db(":memory:")
    await db.migrate()
    yield SqlitePushDeviceStore(db)
    db.close()


class TestPushDeviceStoreContract:
    """Shared contract both backends must satisfy."""

    def test_every_backend_subclasses_the_contract(self):
        assert issubclass(InMemoryPushDeviceStore, PushDeviceStore)
        assert issubclass(SqlitePushDeviceStore, PushDeviceStore)

    async def test_no_devices_at_first(self, store):
        assert await store.list_devices() == []
        assert await store.read_device("phone") is None

    async def test_save_then_read_round_trips(self, store):
        device = phone(kinds=["question", "plan_review"], form="desktop")
        await store.save_device(device)

        assert await store.read_device("phone") == device
        assert await store.list_devices() == [device]

    async def test_save_replaces_the_device_with_its_id(self, store):
        await store.save_device(phone())
        await store.save_device(phone(endpoint="https://push.test/new", kinds=[]))

        assert await store.list_devices() == [
            phone(endpoint="https://push.test/new", kinds=[])
        ]

    async def test_delete_removes_and_a_missing_id_is_no_error(self, store):
        await store.save_device(phone())
        await store.delete_device("phone")
        await store.delete_device("phone")

        assert await store.list_devices() == []

    async def test_read_does_not_share_a_mutable_reference(self, store):
        device = phone()
        await store.save_device(device)
        device.kinds.clear()
        (await store.read_device("phone")).kinds.clear()  # type: ignore[union-attr]

        assert await store.read_device("phone") == phone()


async def test_a_row_saved_with_no_form_reads_as_mobile():
    db = open_state_db(":memory:")
    await db.migrate()
    body = (
        '{"id": "phone", "endpoint": "https://push.test/p", "p256dh": "k", "auth": "a"}'
    )
    await db.upsert("push_device", "phone", body=body)

    device = await SqlitePushDeviceStore(db).read_device("phone")

    assert device is not None and device.form == "mobile"
    db.close()


async def test_a_device_stored_before_the_later_kinds_pushes_them():
    """A device keeps each kind it turned off, and gets each kind it was never offered."""
    db = open_state_db(":memory:")
    await db.migrate()
    body = '{"id": "phone", "endpoint": "e", "p256dh": "k", "auth": "a", "kinds": ["question"], "form": "mobile"}'
    await db.upsert("push_device", "phone", body=body)

    device = await SqlitePushDeviceStore(db).read_device("phone")

    assert device is not None and device.kinds == ["question", "login", "secret_unlock"]
    db.close()
