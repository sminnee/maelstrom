"""The perf routes: the UI asks whether to report, then posts its slow inputs to the **Perf log**."""

import json

import pytest
from test_orchestrator_server import Harness, run

from mael_common.audit_log import AuditLog
from mael_orchestrator.routes import PERF_MAX_BYTES


@pytest.fixture
def harness(store):
    return Harness(store)


def post_perf(harness, body=None, *, raw: bytes | None = None):
    async def scenario():
        async with harness.client() as api:
            return await api.post("/api/perf", body, raw=raw)

    return run(scenario())


@pytest.mark.parametrize("on", [True, False])
def test_the_config_route_says_whether_perf_reporting_is_on(harness, tmp_path, on):
    if on:
        harness.perf_log = AuditLog(tmp_path / "ui-perf.jsonl")

    async def scenario():
        async with harness.client() as api:
            return await api.get_json("/api/perf/config")

    assert run(scenario()) == {"enabled": on}


def test_with_reporting_off_a_batch_is_refused(harness):
    reply = post_perf(harness, [{"kind": "interaction"}])

    assert reply.status == 409


def test_a_batch_appends_one_line_per_record(harness, tmp_path):
    path = tmp_path / "ui-perf.jsonl"
    harness.perf_log = AuditLog(path, log_line=False)

    reply = post_perf(
        harness, [{"kind": "interaction", "duration": 150}, {"kind": "frame"}]
    )

    assert reply.status == 204
    lines = [json.loads(line) for line in path.read_text().splitlines()]
    assert [{k: v for k, v in r.items() if k != "ts"} for r in lines] == [
        {"kind": "interaction", "duration": 150},
        {"kind": "frame"},
    ]


def test_the_server_stamps_the_ts_of_each_record(harness, tmp_path):
    path = tmp_path / "ui-perf.jsonl"
    harness.perf_log = AuditLog(path, log_line=False)

    post_perf(harness, [{"kind": "frame", "ts": "1999-01-01T00:00:00+00:00"}])

    assert json.loads(path.read_text())["ts"] != "1999-01-01T00:00:00+00:00"


@pytest.mark.parametrize(
    ("raw", "status"),
    [
        (b'{"kind": "frame"}', 400),
        (b"[1, 2]", 400),
        (b"not json", 400),
        (b"[" + b'{"k": "' + b"x" * PERF_MAX_BYTES + b'"}]', 413),
    ],
    ids=["object", "not-objects", "not-json", "too-large"],
)
def test_a_bad_batch_is_refused_and_writes_nothing(harness, tmp_path, raw, status):
    path = tmp_path / "ui-perf.jsonl"
    harness.perf_log = AuditLog(path)

    reply = post_perf(harness, raw=raw)

    assert reply.status == status
    assert not path.exists()
