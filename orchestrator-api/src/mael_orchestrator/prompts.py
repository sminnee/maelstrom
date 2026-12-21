"""**Server prompts**: the Attention items that the server raises and clears itself.

See "Server prompt" in CONTEXT.md, and "Server prompts" in
docs/dev/orchestrator-server.md.
"""

import asyncio
import uuid
from collections.abc import Callable
from datetime import datetime
from typing import Any, Protocol

from mael_domain.protocol import (
    Agent,
    Attention,
    LoginDetail,
    LoginFact,
    ServerEvent,
    UnlockDetail,
    UnlockStart,
    World,
)

LOGIN = "login"
SECRET_UNLOCK = "secret_unlock"
#: The latest expiry a login raise may ask for, in seconds. An AWS device code lives 600 s.
LOGIN_MAX_LIFE = 900


class Timer(Protocol):
    def cancel(self) -> None: ...


#: Calls a function after a delay in seconds, as ``loop.call_later`` does.
CallLater = Callable[[float, Callable[[], None]], Timer]


def _loop_call_later(delay: float, callback: Callable[[], None]) -> Timer:
    return asyncio.get_running_loop().call_later(delay, callback)


class ServerPrompts:
    """The open Server prompts, and their expiry timers.

    Each write goes through ``apply``, the orchestrator's event sink. A prompt
    clears once: a clear of a cleared prompt, or of an item that is no prompt,
    changes nothing.
    """

    def __init__(
        self,
        apply: Callable[[list[ServerEvent]], None],
        clock: Callable[[], str],
        call_later: CallLater = _loop_call_later,
    ) -> None:
        self._apply = apply
        self._clock = clock
        self._call_later = call_later
        self._open: dict[str, Attention] = {}
        self._timers: dict[str, Timer] = {}

    def raise_(self, item: Attention, *, expires_in: float | None = None) -> None:
        """Show ``item``. With ``expires_in`` seconds, clear it at that time."""
        self._open[item["id"]] = item
        self._upsert(item)
        if expires_in is not None:
            item_id = item["id"]
            self._timers[item_id] = self._call_later(
                expires_in, lambda: self.clear(item_id)
            )

    def update(self, item: Attention) -> None:
        """Replace the open prompt ``item["id"]``. A cleared one stays cleared."""
        if item["id"] in self._open:
            self._open[item["id"]] = item
            self._upsert(item)

    def find(self, kind: str) -> Attention | None:
        """The open prompt of ``kind``, oldest first, or ``None``."""
        return next((i for i in self._open.values() if i["kind"] == kind), None)

    def clear(self, item_id: str) -> None:
        """Clear the open prompt ``item_id``. Any other id changes nothing."""
        if timer := self._timers.pop(item_id, None):
            timer.cancel()
        item = self._open.pop(item_id, None)
        if item is not None:
            self._upsert({**item, "clearedAt": self._clock()})

    def clear_kind(self, kind: str) -> None:
        """Clear each open prompt of ``kind``."""
        for item_id in [i for i, item in self._open.items() if item["kind"] == kind]:
            self.clear(item_id)

    def stop(self) -> None:
        """Cancel each timer. The prompts stay as they are."""
        for timer in self._timers.values():
            timer.cancel()
        self._timers.clear()

    def _upsert(self, item: Attention) -> None:
        self._apply([{"type": "upsert", "kind": "attention", "entity": item}])


def prompt_item(
    kind: str,
    prompt: LoginDetail | UnlockDetail,
    *,
    summary: str,
    now: str,
    agent: Agent | None = None,
) -> Attention:
    """An open Server prompt of ``kind``, on ``agent`` or on none."""
    return {
        "id": f"{kind.replace('_', '-')}-{uuid.uuid4().hex}",
        "kind": kind,
        "agentId": agent["id"] if agent else None,
        "taskId": (agent["taskId"] or None) if agent else None,
        "documentId": None,
        "requestId": None,
        "summary": summary,
        "raisedAt": now,
        "clearedAt": None,
        "prompt": prompt,
    }


# --- the Login prompt ----------------------------------------------------------


def find_caller(world: World, *, session: str, task_id: str) -> Agent | None:
    """The live agent that runs ``session``, else the live agent of ``task_id``.

    A subagent shares its parent's session, so the top-level agent wins.
    """
    live = [
        a
        for a in world["agents"].values()
        if a["state"] != "exited" and not a["parent"]
    ]
    if session:
        for agent in live:
            if agent["session"] == session:
                return agent
    if task_id:
        for agent in live:
            if agent["taskId"] == task_id:
                return agent
    return None


def login_refusal(cmd: dict[str, Any]) -> str | None:
    """Why the fields of a ``login.raise`` are malformed, or ``None``."""
    for key in ("title", "code", "url", "expiresAt"):
        if not isinstance(cmd.get(key), str) or not cmd[key].strip():
            return f"{key} is required"
    if not isinstance(cmd.get("loginAs", ""), str):
        return "loginAs must be text"
    if not cmd["url"].startswith("https://"):
        return "url must be an https URL"
    if parse_time(cmd["expiresAt"]) is None:
        return "expiresAt must be an ISO time with a zone"
    facts = cmd.get("facts", [])
    if not isinstance(facts, list) or not all(
        isinstance(f, dict)
        and isinstance(f.get("label"), str)
        and isinstance(f.get("value"), str)
        for f in facts
    ):
        return "facts must be a list of {label, value} text"
    return None


def login_item(cmd: dict[str, Any], agent: Agent, *, now: str) -> Attention:
    """The ``login`` item a valid ``login.raise`` makes on ``agent``."""
    facts: list[LoginFact] = [
        {"label": f["label"], "value": f["value"]} for f in cmd.get("facts", [])
    ]
    detail: LoginDetail = {
        "kind": "login",
        "title": cmd["title"],
        "loginAs": cmd.get("loginAs", ""),
        "facts": facts,
        "url": cmd["url"],
        "code": cmd["code"],
        "expiresAt": cmd["expiresAt"],
    }
    summary = f"{cmd['title']}: enter code {cmd['code']}"
    return prompt_item(LOGIN, detail, summary=summary, now=now, agent=agent)


# --- the Unlock prompt ---------------------------------------------------------


def unlock_summary(starts: list[UnlockStart]) -> str:
    """The summary line of an Unlock prompt that holds ``starts``."""
    names = ", ".join(sorted({f"{s['project']}/{s['nato']}" for s in starts}))
    return f"Unlock the secret store to start {names}"


def unlock_item(starts: list[UnlockStart], *, now: str) -> Attention:
    """A new ``secret_unlock`` item with no agent, for ``starts``."""
    detail: UnlockDetail = {"kind": "secret_unlock", "starts": starts}
    return prompt_item(SECRET_UNLOCK, detail, summary=unlock_summary(starts), now=now)


def joined(item: Attention, start: UnlockStart) -> Attention | None:
    """``item`` with ``start`` added, or ``None`` when it already holds it."""
    prompt = item.get("prompt")
    assert prompt is not None and prompt["kind"] == "secret_unlock"
    if start in prompt["starts"]:
        return None
    starts = [*prompt["starts"], start]
    return {
        **item,
        "summary": unlock_summary(starts),
        "prompt": {"kind": "secret_unlock", "starts": starts},
    }


# --- times ---------------------------------------------------------------------


def parse_time(value: str) -> datetime | None:
    """``value`` as an ISO time with a zone, else ``None``."""
    try:
        time = datetime.fromisoformat(value)
    except ValueError:
        return None
    return time if time.tzinfo is not None else None


def seconds_between(start: str, end: str) -> float:
    """``end`` less ``start``, in seconds. Both are ISO times."""
    a, b = parse_time(start), parse_time(end)
    if a is None or b is None:
        return 0.0
    return (b - a).total_seconds()
