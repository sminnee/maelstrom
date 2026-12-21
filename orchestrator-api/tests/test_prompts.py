"""``ServerPrompts``: raise, update and clear a **Server prompt**, with a fake clock and timer."""

from collections.abc import Callable

from mael_domain.protocol import Attention
from mael_orchestrator.prompts import ServerPrompts

NOW = "2026-09-01T00:00:00+00:00"
LATER = "2026-09-01T00:05:00+00:00"


class FakeTimer:
    def __init__(self, delay: float, callback: Callable[[], None]) -> None:
        self.delay = delay
        self.callback = callback
        self.cancelled = False

    def cancel(self) -> None:
        self.cancelled = True

    def fire(self) -> None:
        assert not self.cancelled
        self.callback()


class Rig:
    def __init__(self) -> None:
        self.attention: dict[str, Attention] = {}
        self.writes = 0
        self.now = NOW
        self.timers: list[FakeTimer] = []
        self.prompts = ServerPrompts(self._apply, lambda: self.now, self._call_later)

    def _apply(self, events) -> None:
        for event in events:
            self.attention[event["entity"]["id"]] = event["entity"]
            self.writes += 1

    def _call_later(self, delay: float, callback: Callable[[], None]) -> FakeTimer:
        timer = FakeTimer(delay, callback)
        self.timers.append(timer)
        return timer


def item(item_id: str = "p-1", kind: str = "login", **over) -> Attention:
    return {
        "id": item_id,
        "kind": kind,
        "agentId": None,
        "taskId": None,
        "documentId": None,
        "requestId": None,
        "summary": "s",
        "raisedAt": NOW,
        "clearedAt": None,
        **over,
    }


def test_a_prompt_with_an_expiry_clears_at_that_time():
    rig = Rig()
    rig.prompts.raise_(item(), expires_in=600)
    (timer,) = rig.timers
    assert timer.delay == 600
    assert rig.attention["p-1"]["clearedAt"] is None

    rig.now = LATER
    timer.fire()

    assert rig.attention["p-1"]["clearedAt"] == LATER


def test_a_prompt_clears_once_and_any_other_id_changes_nothing():
    rig = Rig()
    rig.prompts.raise_(item(), expires_in=600)
    rig.prompts.clear("p-1")
    writes = rig.writes

    rig.now = LATER
    rig.prompts.clear("p-1")
    rig.prompts.clear("nope")

    assert rig.attention["p-1"]["clearedAt"] == NOW
    assert rig.writes == writes
    assert rig.timers[0].cancelled


def test_a_clear_of_an_item_that_is_no_prompt_changes_nothing():
    rig = Rig()
    rig.attention["att-q"] = item("att-q", kind="question")

    rig.prompts.clear("att-q")

    assert rig.attention["att-q"]["clearedAt"] is None
    assert rig.writes == 0


def test_an_update_replaces_an_open_prompt_and_leaves_a_cleared_one_cleared():
    rig = Rig()
    rig.prompts.raise_(item())
    rig.prompts.update(item(summary="t"))
    assert rig.attention["p-1"]["summary"] == "t"

    rig.prompts.clear("p-1")
    rig.prompts.update(item(summary="u"))

    assert rig.attention["p-1"]["summary"] == "t"
    assert rig.attention["p-1"]["clearedAt"] == NOW


def test_a_clear_of_a_kind_clears_each_open_prompt_of_it_alone():
    rig = Rig()
    rig.prompts.raise_(item("a", kind="secret_unlock"))
    rig.prompts.raise_(item("b", kind="secret_unlock"))
    rig.prompts.raise_(item("c", kind="login"))

    rig.prompts.clear_kind("secret_unlock")

    assert [rig.attention[i]["clearedAt"] for i in "abc"] == [NOW, NOW, None]
    assert rig.prompts.find("secret_unlock") is None
    assert rig.prompts.find("login") == rig.attention["c"]
