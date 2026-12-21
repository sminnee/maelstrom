"""The script route, over a real port, with small shell scripts."""

import asyncio
import base64
import json
import os
import shutil
import signal
from contextlib import asynccontextmanager

import aiohttp
import pytest
import yaml
from test_orchestrator_auth import Server, served
from test_orchestrator_server import HOST_KEY, PROJECT, Harness, run

from mael_common.audit_log import AuditLog
from mael_domain.secret_store import InMemorySecretStore
from mael_domain.secrets import Kdf, SecretVault
from mael_orchestrator.routes import build_app, serving
from mael_orchestrator.script_routes import ScriptTiming

pytestmark = pytest.mark.binds_socket

ROUTE = "/api/worktrees/northwind-alpha/script"
CANARY = "canary-123"
GRACE_SECS = 0.3

#: More than the sockets hold, so the script waits for a slow caller.
LARGE = 30_000_000

SCRIPTS = {
    # The bytes are not UTF-8.
    "both": {"cmd": r"printf 'a\377'; printf 'b\376' >&2; exit 7"},
    "killed": {"cmd": "kill -9 $$"},
    "keyed": {"cmd": 'printf "%s %s" "$API_KEY"', "secrets": ["API_KEY"]},
    "pause": {"cmd": "echo first; while [ ! -f go ]; do sleep 0.01; done; echo last"},
    "quiet": {"cmd": "sleep 0.5"},
    "sleeper": {
        "cmd": "trap 'touch cleaned; exit' TERM; "
        "sleep 60 & echo $! > child; echo $$ > parent; wait"
    },
    "stubborn": {"cmd": "trap '' TERM; echo $$ > parent; while :; do sleep 0.05; done"},
    "litter": {"cmd": "sleep 60 & echo $! > child; echo done"},
    "escapee": {
        "cmd": "setsid sh -c 'echo $$ > child; while :; do echo more; done' & "
        "while [ ! -s child ]; do sleep 0.01; done"
    },
    "started": {"cmd": "touch started", "secrets": ["API_KEY"]},
    "large": {"cmd": f"head -c {LARGE} /dev/zero"},
    "no-tool": {"type": "uv"},
}


class ScriptHarness(Harness):
    def __init__(self, store, worktree, **over):
        super().__init__(store, **over)
        self.worktree = worktree
        self.worktrees.worktrees[0]["path"] = str(worktree)

    def app(self, web_root=None):
        return build_app(
            self.orch,
            self.party,
            web_root=web_root,
            vault=SecretVault(InMemorySecretStore(), kdf=Kdf(n=2, r=1, p=1)),
            script_timing=ScriptTiming(ping_secs=0.1, grace_secs=GRACE_SECS),
        )


@pytest.fixture
def worktree(tmp_path):
    folder = tmp_path / "northwind-alpha"
    folder.mkdir()
    (folder / ".maelstrom.yaml").write_text(yaml.safe_dump({"scripts": SCRIPTS}))
    return folder


@pytest.fixture
def harness(store, worktree):
    return ScriptHarness(store, worktree)


async def read_lines(response) -> list[dict]:
    return [json.loads(line) async for line in response.content]


def script_body(name: str, *args: str) -> dict:
    return {"project": PROJECT, "name": name, "args": args}


async def run_script(host, name: str, *args: str) -> list[dict]:
    """Every line of the reply of a script that starts."""
    async with host.session.post(ROUTE, json=script_body(name, *args)) as response:
        assert response.status == 200, await response.text()
        return await read_lines(response)


def bytes_of(lines: list[dict], key: str) -> bytes:
    return b"".join(base64.b64decode(line[key]) for line in lines if key in line)


async def unlock(host, **secrets: str) -> None:
    body = {"passphrase": "correct horse", "create": True}
    await host.post("/api/secret-store/unlock", body)
    for name, value in secrets.items():
        async with host.session.put(f"/api/secrets/{name}", json={"value": value}) as r:
            assert r.status == 200


async def pid_in(path) -> int:
    async with asyncio.timeout(10):
        while not (path.exists() and path.read_text().endswith("\n")):
            await asyncio.sleep(0.01)
    return int(path.read_text())


def is_running(pid: int) -> bool:
    try:
        with open(f"/proc/{pid}/stat") as stat:
            return stat.read().rpartition(")")[2].split()[0] != "Z"
    except (FileNotFoundError, ProcessLookupError):
        if os.path.exists("/proc/self/stat"):
            return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


async def gone(*pids: int) -> None:
    try:
        async with asyncio.timeout(10):
            while any(is_running(pid) for pid in pids):
                await asyncio.sleep(0.01)
    finally:
        # The server's stop waits for them, so one that is left hangs the test.
        for pid in filter(is_running, pids):
            os.kill(pid, signal.SIGKILL)


@asynccontextmanager
async def host_of(harness):
    async with served(harness) as server, server.client(HOST_KEY) as host:
        yield host


def with_host(harness, scenario):
    async def scene():
        async with host_of(harness) as host:
            return await scenario(host)

    return run(scene())


@pytest.mark.parametrize(
    ("script", "out", "err", "code"),
    [("both", b"a\xff", b"b\xfe", 7), ("killed", b"", b"", 137)],
)
def test_the_reply_is_both_streams_then_the_exit_code(harness, script, out, err, code):
    lines = with_host(harness, lambda host: run_script(host, script))

    assert (bytes_of(lines, "out"), bytes_of(lines, "err")) == (out, err)
    assert lines[-1] == {"exit": code}


def test_a_script_gets_its_secret_and_its_arguments(harness):
    async def scenario(host):
        await unlock(host, API_KEY=CANARY)
        return await run_script(host, "keyed", "two words")

    lines = with_host(harness, scenario)
    assert bytes_of(lines, "out") == f"{CANARY} two words".encode()


def test_the_output_comes_while_the_script_runs(harness, worktree):
    async def scenario(host):
        async with host.session.post(ROUTE, json=script_body("pause")) as response:
            first = json.loads(await response.content.readline())
            (worktree / "go").touch()
            return first, await read_lines(response)

    first, rest = with_host(harness, scenario)
    assert bytes_of([first], "out") == b"first\n"
    assert bytes_of(rest, "out") == b"last\n"


def test_a_silent_script_keeps_the_reply_alive(harness):
    lines = with_host(harness, lambda host: run_script(host, "quiet"))

    assert lines.count({"ping": True}) >= 2
    assert lines[-1] == {"exit": 0}


def test_a_slow_caller_gets_all_of_a_large_output(harness):
    """A time limit on the script's wait for its caller would lose data."""

    async def scenario(host):
        async with host.session.post(ROUTE, json=script_body("large")) as response:
            await asyncio.sleep(3 * GRACE_SECS)
            return await read_lines(response)

    lines = with_host(harness, scenario)
    assert len(bytes_of(lines, "out")) == LARGE
    assert lines[-1] == {"exit": 0}


@pytest.mark.parametrize(
    ("worktree_id", "script", "code", "words"),
    [
        ("northwind-zulu", "both", "unknown_id", "northwind-zulu"),
        ("northwind-alpha", "nope", "invalid", "nope"),
        ("northwind-alpha", "started", "invalid", "API_KEY"),
    ],
    ids=["unknown-worktree", "unknown-script", "missing-secret"],
)
def test_a_refusal_comes_before_the_script_starts(
    harness, worktree, worktree_id, script, code, words
):
    async def scenario(host):
        await unlock(host)
        path = f"/api/worktrees/{worktree_id}/script"
        return await host.post(path, script_body(script))

    reply = with_host(harness, scenario)
    assert reply.body["error"]["code"] == code
    assert words in reply.body["error"]["message"]
    assert not (worktree / "started").exists()


@pytest.mark.parametrize(
    ("change", "words"),
    [
        ({"project": None}, "project"),
        # Each project's `_main` has the same id.
        ({"project": "southwind"}, "northwind, not of southwind"),
        ({"name": ""}, "name"),
        ({"args": "one"}, "args"),
        ({"args": [1]}, "args"),
        ({"args": ["a\0b"]}, "NUL"),
        ({"name": "no-tool"}, "Cannot start uv"),
    ],
    ids=[
        "no-project",
        "other-project",
        "no-name",
        "args-not-a-list",
        "arg-not-text",
        "arg-with-nul",
        "no-such-program",
    ],
)
def test_a_script_that_cannot_start_is_refused(harness, worktree, change, words):
    (worktree / ".env").write_text("PATH=/nonexistent\n")
    body = script_body("both") | change

    reply = with_host(harness, lambda host: host.post(ROUTE, body))

    assert (reply.status, reply.body["error"]["code"]) == (400, "invalid")
    assert words in reply.body["error"]["message"]


def test_the_audit_record_has_the_name_and_not_the_arguments(store, worktree, tmp_path):
    audit = tmp_path / "audit.jsonl"
    harness = ScriptHarness(store, worktree, audit=AuditLog(audit))

    with_host(harness, lambda host: run_script(host, "killed", "private"))

    (record,) = [json.loads(line) for line in audit.read_text().splitlines()]
    assert record["script"] == "killed"
    assert "private" not in audit.read_text()


def test_a_locked_store_refuses_the_script(harness, worktree):
    reply = with_host(harness, lambda host: host.post(ROUTE, script_body("started")))

    assert (reply.status, reply.body["error"]["code"]) == (409, "secret_store_locked")
    assert "mael secret unlock" in reply.body["error"]["message"]
    assert not (worktree / "started").exists()


def test_a_script_and_its_children_end_with_their_caller(harness, worktree):
    async def scenario(host):
        async with host.session.post(ROUTE, json=script_body("sleeper")):
            pids = [await pid_in(worktree / f) for f in ("parent", "child")]
        # The block closed an unread reply, which drops the connection.
        await gone(*pids)

    with_host(harness, scenario)
    assert (worktree / "cleaned").exists()


def test_a_script_that_ignores_the_stop_is_killed(harness, worktree):
    async def scenario(host):
        async with host.session.post(ROUTE, json=script_body("stubborn")):
            pid = await pid_in(worktree / "parent")
        await gone(pid)

    with_host(harness, scenario)


def test_a_script_ends_with_the_server(harness, worktree):
    async def scenario():
        async with serving(harness.app(), [("127.0.0.1", None)], 0) as port:
            client = Server(port).client(HOST_KEY)
            host = await client.__aenter__()
            response = await host.session.post(ROUTE, json=script_body("stubborn"))
            pid = await pid_in(worktree / "parent")
            # The stop waits for the script, so one that is left hangs the test.
            overdue = asyncio.create_task(asyncio.sleep(10))
            overdue.add_done_callback(
                lambda task: task.cancelled() or os.kill(pid, signal.SIGKILL)
            )
        # The server is down: its stop waited for the script's.
        stopped = not is_running(pid) and overdue.cancel()
        with pytest.raises(aiohttp.ClientError):
            await read_lines(response)
        await client.__aexit__(None, None, None)
        return stopped

    assert run(scenario())


def test_a_process_the_script_leaves_behind_ends_with_it(harness, worktree):
    async def scenario(host):
        lines = await run_script(host, "litter")
        return lines, is_running(await pid_in(worktree / "child"))

    lines, child_runs = with_host(harness, scenario)
    assert bytes_of(lines, "out") == b"done\n"
    assert lines[-1] == {"exit": 0}
    assert not child_runs


@pytest.mark.skipif(shutil.which("setsid") is None, reason="needs setsid")
def test_a_process_that_left_the_group_does_not_hold_the_reply(harness, worktree):
    async def scenario(host):
        try:
            async with asyncio.timeout(10):
                lines = await run_script(host, "escapee")
            return lines, is_running(await pid_in(worktree / "child"))
        finally:
            os.kill(await pid_in(worktree / "child"), signal.SIGKILL)

    lines, child_runs = with_host(harness, scenario)
    assert lines[-1] == {"exit": 0}
    assert child_runs
