"""**Login prompts**: the ``login`` Attention items that ``mael aws login`` raises.

See "Login prompts" in docs/dev/orchestrator-server.md.
"""

from datetime import datetime
from typing import Any

from mael_domain.protocol import Agent, Attention, LoginDetail, LoginFact, World

LOGIN = "login"
#: The latest expiry a raise may ask for, in seconds. An AWS device code lives 600 s.
LOGIN_MAX_LIFE = 900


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


def login_item(
    cmd: dict[str, Any], agent: Agent, *, item_id: str, now: str
) -> Attention:
    """The ``login`` item a valid ``login.raise`` makes on ``agent``."""
    facts: list[LoginFact] = [
        {"label": f["label"], "value": f["value"]} for f in cmd.get("facts", [])
    ]
    detail: LoginDetail = {
        "title": cmd["title"],
        "loginAs": cmd.get("loginAs", ""),
        "facts": facts,
        "url": cmd["url"],
        "code": cmd["code"],
        "expiresAt": cmd["expiresAt"],
    }
    return {
        "id": item_id,
        "kind": LOGIN,
        "agentId": agent["id"],
        "taskId": agent["taskId"] or None,
        "documentId": None,
        "requestId": None,
        "summary": f"{cmd['title']}: enter code {cmd['code']}",
        "raisedAt": now,
        "clearedAt": None,
        "login": detail,
    }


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
