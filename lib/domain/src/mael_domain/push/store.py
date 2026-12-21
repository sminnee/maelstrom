"""Where each **Push device** is kept.

Canonical: the orchestrator server alone writes it. A device is a row of
``push_device``, keyed by the id the UI makes once and keeps in local storage.
"""

import copy
import dataclasses
import json
from abc import ABC, abstractmethod
from collections.abc import Iterable
from dataclasses import dataclass, field

from ..state_db.db import StateDb

DEVICES = "push_device"

#: The attention kinds a device can push. The About box offers each one.
PUSH_KINDS = (
    "question",
    "plan_review",
    "document_review",
    "permission",
    "agent_exited",
    "ci_failed",
    "login",
    "secret_unlock",
)

#: The kinds a device stored before ``offered`` existed was offered.
_FIRST_KINDS = (
    "question",
    "plan_review",
    "document_review",
    "permission",
    "agent_exited",
    "ci_failed",
)

#: The **Device form** of a push device.
PUSH_FORMS = ("desktop", "mobile")


@dataclass
class PushDevice:
    """One browser's push subscription, the attention kinds it pushes, and its form.

    ``endpoint``, ``p256dh`` and ``auth`` are the Web Push subscription.
    ``form`` is one of ``PUSH_FORMS``.
    """

    id: str
    endpoint: str
    p256dh: str
    auth: str
    kinds: list[str] = field(default_factory=lambda: list(PUSH_KINDS))
    form: str = "mobile"
    #: The kinds the device has been offered. A kind added since then is on.
    offered: list[str] = field(default_factory=lambda: list(PUSH_KINDS))

    def subscription(self) -> dict[str, object]:
        """The subscription in the shape the browser gives and Web Push takes."""
        return {
            "endpoint": self.endpoint,
            "keys": {"p256dh": self.p256dh, "auth": self.auth},
        }


class PushDeviceStore(ABC):
    """The Push devices."""

    @abstractmethod
    async def list_devices(self) -> list[PushDevice]:
        """Every device."""

    @abstractmethod
    async def read_device(self, id: str) -> PushDevice | None:
        """The device ``id``, or ``None``."""

    @abstractmethod
    async def save_device(self, device: PushDevice) -> None:
        """Store ``device``, replacing the row with its id."""

    @abstractmethod
    async def delete_device(self, id: str) -> None:
        """Remove the device ``id``. A missing one is no error."""


class InMemoryPushDeviceStore(PushDeviceStore):
    """Push devices for a test. ``devices`` seeds them."""

    def __init__(self, devices: Iterable[PushDevice] = ()) -> None:
        self._devices = {d.id: copy.deepcopy(d) for d in devices}

    async def list_devices(self) -> list[PushDevice]:
        return [copy.deepcopy(d) for d in self._devices.values()]

    async def read_device(self, id: str) -> PushDevice | None:
        found = self._devices.get(id)
        return copy.deepcopy(found) if found else None

    async def save_device(self, device: PushDevice) -> None:
        self._devices[device.id] = copy.deepcopy(device)

    async def delete_device(self, id: str) -> None:
        self._devices.pop(id, None)


class SqlitePushDeviceStore(PushDeviceStore):
    """Push devices in the state database. Each device is a JSON ``body``."""

    def __init__(self, db: StateDb) -> None:
        self._db = db

    async def list_devices(self) -> list[PushDevice]:
        return [_load(row) for row in await self._db.read_all(DEVICES)]

    async def read_device(self, id: str) -> PushDevice | None:
        row = await self._db.read(DEVICES, id)
        return _load(row) if row is not None else None

    async def save_device(self, device: PushDevice) -> None:
        await self._db.upsert(
            DEVICES, device.id, body=json.dumps(dataclasses.asdict(device))
        )

    async def delete_device(self, id: str) -> None:
        await self._db.delete(DEVICES, id)


def _load(row: object) -> PushDevice:
    """The stored device, with each kind it was not yet offered turned on."""
    body = json.loads(row["body"])  # type: ignore[index]
    offered = body.pop("offered", list(_FIRST_KINDS))
    kinds = body.get("kinds", list(PUSH_KINDS))
    kinds += [k for k in PUSH_KINDS if k not in offered and k not in kinds]
    return PushDevice(**{**body, "kinds": kinds, "offered": list(PUSH_KINDS)})
