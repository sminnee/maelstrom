"""Recorded daemon streams, in the shape the server reads them, and the seed agent.

The server never sees a bare stream event: it reads the daemon's attach stream,
where every event already carries ``mael_ts``. A test that fed a raw fixture
line would be asserting against a shape production never produces, so both
suites that replay these fixtures read them through here.
"""

import json
from pathlib import Path

from mael_agent.agent_wire import STREAM_EVENT, TS_KEY
from mael_daemon.agent_model import _stamp

FIXTURES = Path(__file__).parents[3] / "agent-daemon" / "fixtures" / "agent_events"

#: What the daemon's clock read when it first saw an event with no clock of its
#: own. Later than the ``NOW`` the tests replay at, which stands for the moment
#: of reattach, so a golden that keeps an event's own time is telling the truth
#: about the reattach case rather than agreeing by coincidence.
RECEIVED = "2026-09-02T00:00:00Z"


#: The Codex adapter's recordings. Apart from the Claude daemon's: its own
#: reducer replays every file under :data:`FIXTURES`.
CODEX_FIXTURES = Path(__file__).parents[1] / "fixtures" / "codex_events"


def read_stamped_fixture(name: str) -> list[dict]:
    """``name``'s events, each stamped the way :meth:`AgentRun.record` does.

    A name under :data:`CODEX_FIXTURES` is read from there.
    """
    directory = CODEX_FIXTURES if (CODEX_FIXTURES / name).exists() else FIXTURES
    lines = (directory / name).read_text().splitlines()
    events = [json.loads(line) for line in lines if line.strip()]
    # A chunk of a partial message is the one event the daemon does not stamp.
    return [
        e if e.get("type") == STREAM_EVENT else {**e, TS_KEY: _stamp(e, RECEIVED)}
        for e in events
    ]


def make_agent(**over) -> dict:
    """The seed agent ``orchestrator-ui/src/test/fixtures.ts`` replays every fixture into."""
    agent = {
        "id": "agent-1",
        "parent": "",
        "description": "",
        "state": "processing",
        "session": "sess-1",
        "cwd": "/Users/dev/Projects/northwind/northwind-alpha",
        "model": "claude-opus-5",
        "permissionMode": "",
        "waitingOn": "",
        "lastMessage": "",
        "lastMessageAt": "",
        "lastNote": "",
        "lastNoteAt": "",
        "startedAt": "",
        "costUsd": 0,
        "totalTokens": 0,
        "subagentTokens": 0,
        "contextTokens": 0,
        "lastRequestAt": "",
        "taskId": "NORT-7",
        "project": "northwind",
        "worktreeId": "northwind-alpha",
        "exitCode": None,
        "pendingRequestIds": [],
        "pid": None,
        "backgroundShells": [],
        "harness": "claude",
    }
    agent.update(over)
    return agent


def make_change_comment(**over) -> dict:
    """One change comment, on one added line of the uncommitted changes."""
    return {
        "id": "c1",
        "rev": "uncommitted",
        "path": "src/read.py",
        "side": "new",
        "startLine": 13,
        "endLine": 13,
        "lines": ["+    return f.read()"],
        "body": "close the file on error too",
        **over,
    }


def make_document(**over) -> dict:
    doc = {
        "id": "doc-1",
        "agentId": "agent-1",
        "taskId": "NORT-7",
        "kind": "plan",
        "title": "Plan",
        "markdown": "# Plan\n\nDo the thing.\n",
        "version": 1,
        "status": "awaiting-review",
        "source": {"type": "plan_review", "requestId": "req-1", "planFilePath": ""},
        "archived": False,
        "links": [],
    }
    doc.update(over)
    return doc
