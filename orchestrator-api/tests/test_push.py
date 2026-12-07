"""``PushNotifier``: each new shown attention item, pushed once to each device.

The world is a dict, the devices are in memory, and the sender records what it
sends. A test calls ``flush`` where the server's 2 s timer would.
"""

import asyncio
import stat
from datetime import datetime, timezone

import pytest
from agent_fixtures import make_agent, make_document
from test_waiting import TASK, idle_agent, make_item, make_task, world_of

from mael_domain.push.store import InMemoryPushDeviceStore, PushDevice
from mael_orchestrator.push import (
    PushNotifier,
    PushSender,
    WebPushSender,
    ensure_vapid_key,
    notification,
    public_key,
    topic,
    vapid_subject,
)

STARTED = datetime(2026, 9, 4, 9, 0, tzinfo=timezone.utc)
AFTER = "2026-09-04T09:00:05Z"
BEFORE = "2026-09-04T08:59:00Z"


class FakeSender(PushSender):
    """Records each push, and answers with ``status``."""

    def __init__(self, status: int = 201) -> None:
        self.status = status
        self.sent: list[tuple[str, dict, str]] = []

    async def send(self, device: PushDevice, payload: dict, topic: str) -> int:
        self.sent.append((device.id, payload, topic))
        return self.status


def device(id: str = "phone", kinds: list[str] | None = None) -> PushDevice:
    found = PushDevice(id=id, endpoint=f"https://push.test/{id}", p256dh="k", auth="a")
    if kinds is not None:
        found.kinds = kinds
    return found


class Rig:
    def __init__(
        self, world, *devices: PushDevice, status: int = 201, window: float = 0
    ) -> None:
        self.world = world
        self.store = InMemoryPushDeviceStore(devices or (device(),))
        self.sender = FakeSender(status)
        self.notifier = PushNotifier(
            self.store,
            self.sender,
            lambda: self.world,
            window=window,
            now=lambda: STARTED,
        )
        self.notifier.start()

    async def flush(self) -> list[tuple[str, dict, str]]:
        await self.notifier.flush()
        return self.sender.sent


def live(*items, tasks=None, agents=None, documents=()):
    return world_of(
        tasks=tasks if tasks is not None else [make_task()],
        agents=agents if agents is not None else [idle_agent()],
        attention=items,
        documents=documents,
    )


async def test_a_new_shown_item_pushes_once():
    rig = Rig(
        live(make_item("q1", "question", raisedAt=AFTER, summary="Which format?"))
    )

    sent = await rig.flush()
    await rig.flush()

    assert len(sent) == 1
    device_id, payload, sent_topic = sent[0]
    assert device_id == "phone"
    assert payload == {
        "title": "Add order export",
        "body": "Which format?",
        "tag": TASK,
        "uri": "mael:task/northwind/NORT-7",
        "badge": 1,
    }
    assert sent_topic == topic(TASK)
    assert len(sent_topic) <= 32


async def test_a_device_pushes_only_its_kinds():
    rig = Rig(
        live(make_item("q1", "question", raisedAt=AFTER)),
        device("plans", kinds=["plan_review"]),
    )

    assert await rig.flush() == []


async def test_an_item_waiting_on_user_does_not_show_does_not_push():
    # `test_waiting.py` owns which items show; this checks the notifier reads it.
    history = Rig(
        live(
            make_item("q1", "question", raisedAt=AFTER),
            tasks=[make_task(status="merged", done=True)],
            agents=[make_agent(id="ag1", taskId=TASK, state="idle")],
        )
    )

    assert await history.flush() == []


async def test_an_item_raised_before_the_start_does_not_push():
    rig = Rig(live(make_item("q1", "question", raisedAt=BEFORE)))

    assert await rig.flush() == []


async def test_items_of_one_task_in_one_window_give_one_notification():
    rig = Rig(
        live(
            make_item("q2", "question", raisedAt="2026-09-04T09:00:07Z"),
            make_item("q1", "question", raisedAt=AFTER, summary="First"),
            make_item("p1", "permission", raisedAt="2026-09-04T09:00:06Z"),
        )
    )

    sent = await rig.flush()

    assert len(sent) == 1
    assert sent[0][1]["body"] == "First\nand 2 more"
    assert sent[0][1]["badge"] == 3


async def test_each_task_gets_its_own_notification_of_the_device_kinds():
    other = make_task("NORT-8", title="Fix import")
    on_other = {"taskId": other["id"], "agentId": "ag8"}
    rig = Rig(
        live(
            make_item("q1", "question", raisedAt=AFTER, summary="First"),
            make_item("p1", "permission", raisedAt=AFTER),
            make_item("q8", "question", raisedAt=AFTER, summary="Eighth", **on_other),
            make_item("old", "question", raisedAt=BEFORE, **on_other),
            tasks=[make_task(), other],
            agents=[idle_agent(), idle_agent(id="ag8", taskId=other["id"])],
        ),
        device(kinds=["question"]),
    )

    sent = await rig.flush()

    # No "and 1 more" for the permission the device does not push. The badge
    # counts every shown item, the old one too.
    assert sorted((p["tag"], p["body"], p["badge"]) for _, p, _ in sent) == [
        (TASK, "First", 4),
        (other["id"], "Eighth", 4),
    ]


async def test_a_mark_during_a_flush_gives_one_more_window():
    rig = Rig(live(make_item("q1", "question", raisedAt=AFTER, summary="First")))
    send = rig.sender.send

    async def send_and_raise(device, payload, topic) -> int:
        if "q2" not in rig.world["attention"]:
            second = make_item("q2", "question", raisedAt=AFTER, summary="Second")
            rig.world["attention"]["q2"] = second
            rig.notifier.mark()
        return await send(device, payload, topic)

    rig.sender.send = send_and_raise  # type: ignore[method-assign]
    rig.notifier.mark()
    rig.notifier.mark()
    await asyncio.sleep(0.05)
    await rig.notifier.stop()

    assert [p["body"] for _, p, _ in rig.sender.sent] == ["First", "Second"]


@pytest.mark.parametrize(
    ("over", "uri"),
    [
        ({}, "mael:task/northwind/NORT-7"),
        (
            {"kind": "document_review", "documentId": "doc:1"},
            "mael:doc/doc:1",
        ),
        ({"taskId": None}, "mael:session/ag1"),
    ],
)
def test_the_link_uri_of_each_item_shape(over, uri):
    agent = make_agent(id="ag1", taskId=None, state="idle")
    item = {
        **make_item("q1", "question", raisedAt=AFTER),
        "project": "northwind",
        "taskTitle": "",
        "documentTitle": "",
        **over,
    }
    world = live(item, agents=[agent], documents=[make_document(id="doc:1")])

    assert notification(world, [item], 1)["uri"] == uri  # type: ignore[arg-type]


@pytest.mark.parametrize("status", [404, 410])
async def test_a_gone_subscription_deletes_the_device(status):
    rig = Rig(live(make_item("q1", "question", raisedAt=AFTER)), status=status)

    await rig.flush()

    assert await rig.store.read_device("phone") is None


async def test_a_failed_push_keeps_the_device():
    rig = Rig(live(make_item("q1", "question", raisedAt=AFTER)), status=500)

    await rig.flush()

    assert await rig.store.read_device("phone") is not None


def test_the_vapid_key_is_made_once_and_kept_private(tmp_path):
    first = public_key(ensure_vapid_key(tmp_path))
    second = public_key(ensure_vapid_key(tmp_path))

    assert first == second
    # An uncompressed P-256 point: 65 bytes, 87 base64url characters.
    assert len(first) == 87
    pem = tmp_path / "push" / "vapid.pem"
    assert stat.S_IMODE(pem.stat().st_mode) == 0o600


@pytest.mark.parametrize(
    "own_url, subject",
    [
        ("https://host.example.net:2772", "https://host.example.net"),
        ("https://host.example.net/", "https://host.example.net"),
        ("https://10.0.0.5:2772", "https://10.0.0.5"),
        ("https://monolith:2772", "https://localhost"),
        ("https://[::1]:2772", "https://localhost"),
        ("http://host.example.net:2772", "https://localhost"),
        ("", "https://localhost"),
    ],
)
def test_the_vapid_subject_is_one_py_vapid_signs(tmp_path, own_url, subject):
    vapid = ensure_vapid_key(tmp_path)

    assert vapid_subject(own_url) == subject
    vapid.sign({"sub": vapid_subject(own_url), "aud": "https://push.test"})


async def test_a_claim_that_does_not_sign_is_a_failed_push(tmp_path):
    sender = WebPushSender(ensure_vapid_key(tmp_path), "https://host.example.net:2772")

    assert await sender.send(device(), {"title": "t"}, "topic") == 0
