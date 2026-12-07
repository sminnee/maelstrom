"""The push routes: a device turns notifications on and off, over a real port."""

import pytest
from test_orchestrator_server import Harness, run
from test_push import FakeSender

from mael_domain.push.store import InMemoryPushDeviceStore
from mael_orchestrator.push import PushNotifier, ensure_vapid_key, public_key

SUBSCRIPTION = {
    "endpoint": "https://push.test/phone",
    "keys": {"p256dh": "BPk", "auth": "au"},
}


@pytest.fixture
def harness(store, tmp_path):
    harness = Harness(store)
    harness.sender = FakeSender()
    harness.orch.push = PushNotifier(
        InMemoryPushDeviceStore(),
        harness.sender,
        lambda: harness.orch.world,
        key=public_key(ensure_vapid_key(tmp_path)),
    )
    return harness


async def put(api, path: str, body: dict):
    async with api.session.put(path, json=body) as response:
        return response.status, await response.json()


def test_the_key_route_gives_the_public_key(harness):
    async def scenario():
        async with harness.client() as api:
            return (await api.get("/api/push/key")).body

    assert run(scenario()) == {"key": harness.orch.push.key}


def test_a_device_saves_reads_and_deletes_its_subscription(harness):
    async def scenario():
        async with harness.client() as api:
            saved = await put(
                api,
                "/api/push/devices/d1",
                {"subscription": SUBSCRIPTION, "kinds": ["question"]},
            )
            read = await api.get("/api/push/devices/d1")
            deleted = await api.delete("/api/push/devices/d1")
            gone = await api.get("/api/push/devices/d1")
            return saved, read, deleted, gone

    saved, read, deleted, gone = run(scenario())

    assert saved == (200, {"kinds": ["question"]})
    assert (read.status, read.body) == (200, {"kinds": ["question"]})
    assert deleted.status == 200
    assert gone.status == 404


@pytest.mark.parametrize(
    "body",
    [
        {"kinds": ["question"]},
        {"subscription": {"endpoint": "https://push.test/x", "keys": {}}},
        {"subscription": SUBSCRIPTION, "kinds": ["nonsense"]},
        {"subscription": SUBSCRIPTION, "kinds": [{}]},
    ],
)
def test_a_bad_device_body_is_refused(harness, body):
    async def scenario():
        async with harness.client() as api:
            return await put(api, "/api/push/devices/d1", body)

    status, _ = run(scenario())

    assert status == 400


def test_a_test_push_reaches_that_device_only(harness):
    async def scenario():
        async with harness.client() as api:
            for id in ("d1", "d2"):
                await put(
                    api, f"/api/push/devices/{id}", {"subscription": SUBSCRIPTION}
                )
            return await api.post("/api/push/devices/d2/test")

    reply = run(scenario())

    assert (reply.status, reply.body) == (200, {"status": 201})
    assert [device_id for device_id, _, _ in harness.sender.sent] == ["d2"]


def test_a_test_push_to_an_unknown_device_is_refused(harness):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/push/devices/nobody/test")

    assert run(scenario()).status == 404


def test_a_server_without_push_says_so(harness):
    harness.orch.push = None

    async def scenario():
        async with harness.client() as api:
            return await api.get("/api/push/key")

    reply = run(scenario())

    assert (reply.status, reply.body["error"]["code"]) == (409, "push_unavailable")


def test_a_push_route_needs_a_sign_in(harness):
    async def scenario():
        async with harness.client(key=None) as api:
            return await api.get("/api/push/key")

    assert run(scenario()).status == 401
