"""The **Push devices**: each browser that gets a **Push notification**.

Canonical: the orchestrator server alone writes them. See
:mod:`mael_domain.push.store` for the model.
"""

from ..types import Migration, Rung

PUSH: tuple[Rung, ...] = (
    Migration(
        (
            # `id` is the device id the UI makes. The body holds the
            # subscription, the kinds that push, and the last good push.
            "CREATE TABLE push_device ("
            "id TEXT PRIMARY KEY, revision INTEGER NOT NULL, "
            "body TEXT NOT NULL DEFAULT '{}')",
            "CREATE INDEX push_device_revision ON push_device (revision)",
        )
    ),
)
