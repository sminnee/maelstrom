"""``PushNotifier``: each new shown attention item, pushed once to each device.

The world is a dict, the devices are in memory, and the sender records what it
sends. A test calls ``flush`` where the server's 2 s timer would.
"""

import asyncio
import stat
from datetime import datetime, timedelta, timezone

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


def device(
    id: str = "phone", kinds: list[str] | None = None, form: str = "mobile"
) -> PushDevice:
    found = PushDevice(
        id=id, endpoint=f"https://push.test/{id}", p256dh="k", auth="a", form=form
    )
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
        #: The clock of the notifier and its presence.
        self.now = STARTED
        self.notifier = PushNotifier(
            self.store,
            self.sender,
            lambda: self.world,
            window=window,
            now=lambda: self.now,
        )
        self.notifier.start()

    def report(
        self,
        app: str,
        device: str,
        *,
        at: datetime = STARTED,
        focused: bool = False,
        idle_secs: float = 0,
        locked: bool = False,
    ) -> None:
        """A **Presence report** from ``app`` at ``at``. The clock stays there."""
        self.now = at
        self.notifier.presence.report(
            app, device, focused=focused, idle_secs=idle_secs, locked=locked
        )

    async def flush(self, at: datetime | None = None) -> list[tuple[str, dict, str]]:
        if at is not None:
            self.now = at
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


def at(secs: float) -> datetime:
    return STARTED + timedelta(seconds=secs)


DESK = device("desk", form="desktop")
PHONE = device("phone")


def two_devices(*items):
    return Rig(live(*items), DESK, PHONE)


async def test_an_item_while_an_app_is_focused_pushes_to_no_device_ever():
    rig = two_devices(make_item("q1", "question", raisedAt=AFTER))
    rig.report("tab1", "desk", at=at(0), focused=True)

    await rig.flush(at(10))
    rig.report("tab1", "desk", at=at(20), focused=False)
    await rig.flush(at(20))

    assert rig.sender.sent == []


async def test_a_desktop_in_use_takes_the_push_and_the_phone_gets_none():
    rig = two_devices(make_item("q1", "question", raisedAt=AFTER))
    rig.report("tab1", "desk", at=at(0), idle_secs=5 * 60)
    rig.report("tab2", "phone", at=at(0), idle_secs=0)

    sent = await rig.flush(at(10))

    assert [id for id, _, _ in sent] == ["desk"]


@pytest.mark.parametrize(
    "report",
    [
        pytest.param({"idle_secs": 11 * 60}, id="input-11-min-ago"),
        pytest.param({"locked": True}, id="locked"),
        pytest.param({"at": at(-91)}, id="no-report-for-91-s"),
        pytest.param({"locked": True, "focused": True}, id="locked-and-focused"),
        pytest.param({"at": at(-91), "focused": True}, id="offline-and-focused"),
        pytest.param({"idle_secs": 11 * 60, "focused": True}, id="focused-but-idle"),
    ],
)
async def test_a_desktop_not_in_use_leaves_the_push_to_every_device(report):
    rig = two_devices(make_item("q1", "question", raisedAt=AFTER))
    rig.report("tab1", "desk", **report)

    sent = await rig.flush(at(0))

    assert sorted(id for id, _, _ in sent) == ["desk", "phone"]


async def test_a_kind_the_desktop_in_use_mutes_goes_to_the_phone():
    rig = Rig(
        live(make_item("q1", "question", raisedAt=AFTER)),
        device("desk", kinds=["plan_review"], form="desktop"),
        PHONE,
    )
    rig.report("tab1", "desk", at=at(0))

    sent = await rig.flush(at(10))

    assert [id for id, _, _ in sent] == ["phone"]


async def test_two_tabs_of_one_desktop_one_focused_one_hidden_push_nothing():
    rig = two_devices(make_item("q1", "question", raisedAt=AFTER))
    rig.report("tab1", "desk", at=at(0), focused=True)
    rig.report("tab2", "desk", at=at(1), idle_secs=600)

    assert await rig.flush(at(10)) == []


async def test_a_test_push_reaches_its_device_while_an_app_is_focused():
    rig = two_devices()
    rig.report("tab1", "desk", at=at(0), focused=True)

    assert await rig.notifier.send_test(PHONE) == 201
    assert [id for id, _, _ in rig.sender.sent] == ["phone"]


@pytest.mark.parametrize(
    ("over", "uri"),
    [
        ({}, "mael:task/northwind/NORT-7"),
        (
            {"kind": "document_review", "documentId": "doc:1"},
            "mael:doc/doc:1",
        ),
        ({"taskId": None}, "mael:session/ag1"),
        ({"kind": "login", "prompt": {"kind": "login"}}, "mael:session/ag1"),
        (
            {
                "kind": "secret_unlock",
                "agentId": None,
                "taskId": None,
                "prompt": {"kind": "secret_unlock", "starts": []},
            },
            "mael:prompt/q1",
        ),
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
