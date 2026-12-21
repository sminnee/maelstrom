"""**Push notifications**: each new shown **Attention item**, sent to each **Push device**.

See ``docs/dev/orchestrator-server.md``, "Push notifications".
"""

import asyncio
import base64
import hashlib
import json
import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlsplit

import requests
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid02, VapidException
from pywebpush import WebPushException, webpush

from mael_domain.auth.keys import write_private
from mael_domain.link_cards import link_uri
from mael_domain.protocol import WaitingAttention, World
from mael_domain.push.store import PushDevice, PushDeviceStore

from .waiting import waiting_on_user

log = logging.getLogger(__name__)

#: How long the notifier waits after a world change before it reads what is
#: shown. A burst of items on one task in this window gives one notification.
PUSH_WINDOW_SECS = 2.0
#: How long a push service keeps a push for a device that is offline.
PUSH_TTL_SECS = 24 * 60 * 60
#: The folder under the notebook root that holds the VAPID key.
PUSH_DIR = "push"
#: The VAPID ``sub`` claim of a server with no public ``https://`` URL.
FALLBACK_SUBJECT = "https://localhost"
#: The status a push service gives for a subscription that has gone.
GONE = (404, 410)
#: An app whose last **Presence report** is older than this is offline.
PRESENCE_ONLINE_SECS = 90
#: A desktop with input in this window is in use, and takes each push.
PRESENCE_ACTIVE_SECS = 600
#: The largest ``idleSecs`` a report takes: a year. A larger one overflows a
#: ``timedelta``.
PRESENCE_MAX_IDLE_SECS = 365 * 24 * 60 * 60

#: The payload the service worker shows: ``title``, ``body``, ``tag``, ``uri``, ``badge``.
Payload = dict[str, Any]


def ensure_vapid_key(root: Path) -> Vapid02:
    """The server's VAPID key pair, made once and kept at ``push/vapid.pem``.

    The file is mode 0600. Delete it to rotate the key: each device subscribes
    again with the new key the next time its app opens.
    """
    path = root / PUSH_DIR / "vapid.pem"
    if path.exists():
        return Vapid02.from_file(str(path))
    vapid = Vapid02()
    vapid.generate_keys()
    write_private(path, vapid.private_pem().decode())
    return vapid


def public_key(vapid: Vapid02) -> str:
    """The public key as the browser's ``applicationServerKey`` takes it.

    The uncompressed P-256 point, base64url, with no padding.
    """
    key = vapid.public_key
    assert key is not None, "a loaded or generated key pair has a public key"
    raw = key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def vapid_subject(own_url: str) -> str:
    """The VAPID ``sub`` claim for a server at ``own_url``.

    ``https://`` and the host alone: ``py_vapid`` refuses a port or a path.
    ``FALLBACK_SUBJECT`` when the URL is not ``https://``, or its host is not a
    dotted name or IPv4 address, which ``py_vapid`` also refuses.
    """
    url = urlsplit(own_url)
    host = url.hostname or ""
    if url.scheme != "https" or "." not in host or ":" in host:
        return FALLBACK_SUBJECT
    return f"https://{url.hostname}"


class PushSender(Protocol):
    """Sends one payload to one device's push service."""

    async def send(self, device: PushDevice, payload: Payload, topic: str) -> int:
        """The push service's HTTP status; ``0`` when it could not be reached."""
        ...


class WebPushSender(PushSender):
    """Web Push with VAPID, through ``pywebpush``.

    ``subject`` is the VAPID ``sub`` claim.
    """

    def __init__(self, vapid: Vapid02, subject: str) -> None:
        self._vapid = vapid
        self._subject = subject

    async def send(self, device: PushDevice, payload: Payload, topic: str) -> int:
        return await asyncio.to_thread(self._send, device, payload, topic)

    def _send(self, device: PushDevice, payload: Payload, topic: str) -> int:
        try:
            response = webpush(
                device.subscription(),
                json.dumps(payload),
                vapid_private_key=self._vapid,
                # A fresh dict each time: pywebpush adds `aud` and `exp` to it.
                vapid_claims={"sub": self._subject},
                ttl=PUSH_TTL_SECS,
                timeout=10,
                headers={"Urgency": "high", "Topic": topic},
            )
        except WebPushException as exc:
            return exc.response.status_code if exc.response is not None else 0
        except (requests.RequestException, ValueError, VapidException) as exc:
            # A ValueError is a subscription key that does not decode. A
            # VapidException is a claim that does not sign.
            log.warning("push to device %s failed: %s", device.id, exc)
            return 0
        return response.status_code if isinstance(response, requests.Response) else 0


def item_uri(world: World, item: WaitingAttention) -> str:
    """The link URI a tap on the item's notification opens.

    The document of a document review, the owner agent of a Server prompt, the
    prompt itself for one with no owner agent, else the item's task, else its agent.
    ``""`` when the world holds none of them. ``attentionUri`` in the UI holds the same
    rule for the **Attention toast**.
    """
    if item["kind"] == "document_review" and item["documentId"]:
        return link_uri("doc", item["documentId"])
    if "prompt" in item:
        if item["agentId"]:
            return link_uri("session", item["agentId"])
        return link_uri("prompt", item["id"])
    task = world["tasks"].get(item["taskId"] or "")
    if task is not None:
        return link_uri("task", task["project"], task["notebookId"])
    if item["agentId"]:
        return link_uri("session", item["agentId"])
    return ""


def notification(world: World, items: list[WaitingAttention], badge: int) -> Payload:
    """One notification for ``items``, which share a task, oldest first."""
    first = items[0]
    more = len(items) - 1
    body = first["summary"] + (f"\nand {more} more" if more else "")
    return {
        "title": first["taskTitle"] or "maelstrom",
        "body": body,
        "tag": _group(first),
        "uri": item_uri(world, first),
        "badge": badge,
    }


def topic(tag: str) -> str:
    """The Web Push ``Topic`` header for ``tag``: at most 32 URL-safe characters.

    A newer push with one topic replaces the older one in the push service's
    queue.
    """
    return hashlib.sha256(tag.encode()).hexdigest()[:32]


@dataclass(frozen=True)
class Report:
    """The last **Presence report** of one app, timed by the server's clock."""

    device: str
    focused: bool
    locked: bool
    #: When the app got its last input: the report's time less its ``idleSecs``.
    input_at: datetime
    seen_at: datetime


class Presence:
    """The last **Presence report** of each open app, in memory. An app is one tab."""

    def __init__(
        self, now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)
    ) -> None:
        self._now = now
        self._reports: dict[str, Report] = {}

    def report(
        self, app: str, device: str, *, focused: bool, idle_secs: float, locked: bool
    ) -> None:
        """Record what ``app``, on the push device ``device``, says now.

        Drops the reports of offline apps.
        """
        now = self._now()
        online = now - timedelta(seconds=PRESENCE_ONLINE_SECS)
        self._reports = {k: r for k, r in self._reports.items() if r.seen_at >= online}
        self._reports[app] = Report(
            device, focused, locked, now - timedelta(seconds=idle_secs), now
        )

    def in_use(self) -> list[Report]:
        """The report of each app that is online, not locked, and had input in the
        last ``PRESENCE_ACTIVE_SECS``."""
        now = self._now()
        online = now - timedelta(seconds=PRESENCE_ONLINE_SECS)
        active = now - timedelta(seconds=PRESENCE_ACTIVE_SECS)
        return [
            r
            for r in self._reports.values()
            if r.seen_at >= online and not r.locked and r.input_at >= active
        ]

    def route(self, devices: list[PushDevice]) -> list[PushDevice]:
        """The devices the user is at, of ``devices``.

        None while an app in use is focused. Else each desktop in use, when one
        is. Else every device.
        """
        in_use = self.in_use()
        if any(r.focused for r in in_use):
            return []
        ids = {r.device for r in in_use}
        desktops = [d for d in devices if d.form == "desktop" and d.id in ids]
        return desktops or devices


class PushNotifier:
    """Pushes each new shown attention item once to each device of its kind that the user is at.

    ``mark`` is cheap: the orchestrator calls it on each world change that may
    touch attention. The first mark starts a ``window`` timer; at its end,
    ``flush`` reads what is shown once and pushes what is new.

    An item raised before ``start`` is never pushed, so a restart or a backlog
    replay does not send old items again.
    """

    def __init__(
        self,
        devices: PushDeviceStore,
        sender: PushSender,
        world: Callable[[], World],
        *,
        key: str = "",
        window: float = PUSH_WINDOW_SECS,
        now: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self.devices = devices
        self.presence = Presence(now)
        #: The VAPID public key a browser subscribes with.
        self.key = key
        self._sender = sender
        self._world = world
        self._window = window
        self._now = now
        self._started: datetime | None = None
        #: The ids of the open items already pushed. An id leaves when its
        #: item clears.
        self._pushed: set[str] = set()
        self._timer: asyncio.Task[None] | None = None
        #: A world change came while the timer ran: flush once more after it.
        self._dirty = False

    def start(self) -> None:
        """Push from now on. Items raised before now are never pushed."""
        self._started = self._now()

    async def stop(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            await asyncio.gather(self._timer, return_exceptions=True)
            self._timer = None

    def mark(self) -> None:
        """Note a world change: start the window timer if none runs.

        A change while the timer runs, its sends included, gives one more window:
        ``flush`` reads the world once, at its start.
        """
        if self._started is None:
            return
        if self._timer and not self._timer.done():
            self._dirty = True
            return
        self._timer = asyncio.get_running_loop().create_task(self._after_window())

    async def _after_window(self) -> None:
        while True:
            self._dirty = False
            await asyncio.sleep(self._window)
            try:
                await self.flush()
            except Exception:
                log.exception("push notifications failed")
            if not self._dirty:
                return

    async def flush(self) -> None:
        """Push each item that is shown now, new since ``start``, and not pushed.

        An item counts as pushed also when ``presence`` routes it to no device.
        """
        if self._started is None:
            return
        world = self._world()
        shown = waiting_on_user(world)["attention"]
        self._pushed = {
            id
            for id in self._pushed
            if (item := world["attention"].get(id)) and item["clearedAt"] is None
        }
        new = [
            item
            for item in shown
            if item["id"] not in self._pushed and _raised(item) >= self._started
        ]
        if not new:
            return
        self._pushed.update(item["id"] for item in new)
        groups: dict[str, list[WaitingAttention]] = {}
        for item in sorted(new, key=lambda i: i["raisedAt"]):
            groups.setdefault(_group(item), []).append(item)
        devices = await self.devices.list_devices()
        # Route each kind among the devices that push it, so a desktop that
        # mutes a kind leaves it to the phone.
        routed = {
            kind: {
                d.id
                for d in self.presence.route([d for d in devices if kind in d.kinds])
            }
            for kind in {item["kind"] for item in new}
        }
        for device in devices:
            payloads = [
                notification(world, mine, len(shown))
                for items in groups.values()
                if (mine := [i for i in items if device.id in routed[i["kind"]]])
            ]
            await self._push(device, payloads)

    async def send_test(self, device: PushDevice) -> int:
        """Push a test notification to ``device`` alone. The push service's status.

        ``presence`` does not route it.
        """
        badge = len(waiting_on_user(self._world())["attention"])
        payload = {
            "title": "maelstrom",
            "body": "Notifications are on for this device.",
            "tag": "test",
            "uri": "",
            "badge": badge,
        }
        return await self._push(device, [payload])

    async def _push(self, device: PushDevice, payloads: list[Payload]) -> int:
        """Send each payload to ``device``. The last status.

        A gone subscription deletes the device.
        """
        status = 0
        for payload in payloads:
            status = await self._sender.send(device, payload, topic(payload["tag"]))
            if status in GONE:
                log.info("push device %s is gone (%s): deleted", device.id, status)
                await self.devices.delete_device(device.id)
                return status
            if not 200 <= status < 300:
                log.warning("push to device %s answered %s", device.id, status)
        return status


def _group(item: WaitingAttention) -> str:
    """What one notification is for: the item's task, else its agent."""
    return item["taskId"] or item["agentId"] or item["id"]


def _raised(item: WaitingAttention) -> datetime:
    raised = datetime.fromisoformat(item["raisedAt"])
    return raised if raised.tzinfo else raised.replace(tzinfo=timezone.utc)
