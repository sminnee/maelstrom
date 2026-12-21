"""What a handler adds to its request's **Audit record**.

Its own module so that :mod:`.routes`, whose middleware writes the record, and
the route modules it imports share it.
"""

from typing import Any

from aiohttp import web

#: Where a handler or a middleware puts what it adds to the request's record.
AUDIT_NOTE: web.RequestKey[dict[str, Any]] = web.RequestKey("audit", dict)


def audit_note(request: web.Request, **fields: Any) -> None:
    """Add ``fields`` to the request's **Audit record**, if it gets one."""
    note = request.get(AUDIT_NOTE)
    if note is not None:
        note.update(fields)
