"""``mael machine`` over a fake Orchestrator client.

What the usage holds is ``attribute``'s contract, tested in
``orchestrator-api/tests/test_machine_usage.py``. This tests what the command prints.
"""

import json
from unittest.mock import MagicMock

import pytest
from click.testing import CliRunner

from mael_cli import machine_cli
from mael_cli.orchestrator_client import OrchestratorRefused
from mael_domain.protocol import MachineUsageReply

GB = 1024**3

REPLY: MachineUsageReply = {
    "usage": {
        "at": "2026-12-11T01:40:00Z",
        "cpuCount": 24,
        "memoryUsedBytes": 24 * GB,
        "memoryTotalBytes": 30 * GB,
        "load": 18.04,
        "unattributedCpuPercent": 110.0,
        "rows": [
            {
                "id": "worktree:northwind/papa",
                "kind": "worktree",
                "label": "northwind/papa",
                "cpuPercent": 590.0,
                "rssBytes": 6 * GB,
                "processes": 40,
                "parts": [
                    {
                        "kind": "gate",
                        "label": "Gate job 1858",
                        "cpuPercent": 430.0,
                        "rssBytes": GB // 2,
                    }
                ],
                "top": [],
            },
            {
                "id": "outside:chrome",
                "kind": "outside",
                "label": "chrome",
                "cpuPercent": None,
                "rssBytes": GB,
                "processes": 1,
                "parts": [],
                "top": [],
            },
        ],
    }
}


@pytest.fixture
def server(monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(machine_cli.OrchestratorClient, "from_config", lambda: client)
    return client


def test_it_prints_the_rows_in_order_with_their_parts(server):
    server.get.return_value = REPLY

    result = CliRunner().invoke(machine_cli.machine, [])

    assert result.exit_code == 0, result.output
    server.get.assert_called_once_with("/api/machine/usage")
    assert [line.split() for line in result.output.splitlines() if line] == [
        "Memory 24.0 GB of 30.0 GB Load 18.0 on 24 cores".split(),
        "northwind/papa 5.9 cores 6.0 GB".split(),
        "Gate job 1858 4.3 cores 0.5 GB".split(),
        "Outside: chrome - 1.0 GB".split(),
        "Not attributed 1.1 cores".split(),
    ]


def test_before_the_second_reading_it_prints_no_cpu_that_is_not_attributed(server):
    usage = REPLY["usage"]
    assert usage is not None
    server.get.return_value = {"usage": {**usage, "unattributedCpuPercent": None}}

    result = CliRunner().invoke(machine_cli.machine, [])

    assert result.exit_code == 0, result.output
    assert "Not attributed" not in result.output


def test_a_server_with_no_reading_says_so(server):
    server.get.return_value = {"usage": None}

    result = CliRunner().invoke(machine_cli.machine, [])

    assert result.output == "The server has no reading of the machine yet.\n"


def test_json_prints_the_reply_as_the_server_sent_it(server):
    server.get.return_value = REPLY

    result = CliRunner().invoke(machine_cli.machine, ["--json"])

    assert json.loads(result.output) == REPLY


def test_a_refusal_prints_the_server_s_message(server):
    server.get.side_effect = OrchestratorRefused("invalid", "Not ready", 503)

    result = CliRunner().invoke(machine_cli.machine, [])

    assert result.exit_code == 1
    assert "Not ready" in result.output
