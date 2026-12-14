"""`mael aws`: what the commands add over `mael_domain.integrations.aws`.

The login and token rules are tested at their primary seam, in
``lib/domain/tests/test_integrations_aws.py``.
"""

import json
from unittest.mock import MagicMock

import pytest
from aws_fakes import CONFIG, NO_TOKEN, RECORDED, FakeProcess, answers
from click.testing import CliRunner

from mael_cli.integrations import aws_cli
from mael_cli.orchestrator_client import OrchestratorUnreachable

SESSION = "0b6c2c0e-8a39-4a25-9b8e-6f0c1d2e3f40"


@pytest.fixture
def project(tmp_path, monkeypatch):
    """A project that lists ``dev`` and ``admin``, on the fixture AWS config."""
    (tmp_path / ".maelstrom.yaml").write_text(
        "aws:\n  profiles:\n    - {name: dev, login_as: the agent user}\n    - admin\n"
    )
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("AWS_CONFIG_FILE", str(CONFIG))
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", SESSION)
    monkeypatch.delenv("MAEL_TASK_ID", raising=False)
    monkeypatch.delenv("MAEL_TASK_PROJECT", raising=False)


@pytest.fixture
def aws_cli_fake(monkeypatch):
    """The AWS CLI: each token expired until a login, and a login the user approves."""
    state = {"valid": set()}
    proc = FakeProcess(RECORDED)

    def check(argv):
        return (0, "") if argv[-1] in state["valid"] else (255, NO_TOKEN)

    async def spawn(argv):
        state["profile"] = argv[argv.index("--profile") + 1]
        return proc

    monkeypatch.setattr(aws_cli.aws, "run_check", answers(check))
    monkeypatch.setattr(aws_cli.aws, "spawn_process", spawn)

    def approve():
        state["valid"].update({"dev", "admin"})
        proc.approved.set()

    state["approve"] = approve
    return state


@pytest.fixture
def server(monkeypatch, aws_cli_fake):
    client = MagicMock()

    def post(path, body):
        aws_cli_fake["approve"]()
        return {"id": "login-1"}

    client.post.side_effect = post
    monkeypatch.setattr(aws_cli.OrchestratorClient, "from_config", lambda: client)
    return client


def test_login_raises_a_login_prompt_on_the_caller_and_clears_it(project, server):
    result = CliRunner().invoke(aws_cli.aws_group, ["login"])

    assert result.exit_code == 0, result.output
    path, body = server.post.call_args.args
    assert path == "/api/logins"
    assert body.pop("expiresAt")
    assert body == {
        "session": SESSION,
        "title": "AWS SSO: example",
        "loginAs": "the agent user",
        "facts": [
            {"label": "Start URL", "value": "https://example.awsapps.com/start"},
            {"label": "dev", "value": "111111111111 / dev-read"},
            {"label": "admin", "value": "222222222222 / AdministratorAccess"},
        ],
        "url": "https://example.awsapps.com/start/#/device?user_code=ABCD-EFGH",
        "code": "ABCD-EFGH",
    }
    server.delete.assert_called_once_with("/api/logins/login-1")
    assert "dev: logged in\nadmin: valid\n" in result.output


def test_login_with_no_session_names_the_callers_task(project, server, monkeypatch):
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "not-a-uuid")
    monkeypatch.setenv("MAEL_TASK_PROJECT", "northwind")
    monkeypatch.setenv("MAEL_TASK_ID", "NORT-7")

    result = CliRunner().invoke(aws_cli.aws_group, ["login", "dev"])

    assert result.exit_code == 0, result.output
    _, body = server.post.call_args.args
    assert body["taskId"] == "northwind/NORT-7"
    assert "session" not in body


def test_login_with_no_server_prints_the_code_and_still_logs_in(
    project, aws_cli_fake, monkeypatch
):
    def unreachable():
        aws_cli_fake["approve"]()
        raise OrchestratorUnreachable("https://orch.test", "refused")

    monkeypatch.setattr(aws_cli.OrchestratorClient, "from_config", unreachable)

    result = CliRunner().invoke(aws_cli.aws_group, ["login", "dev"])

    assert result.exit_code == 0, result.output
    assert (
        "https://example.awsapps.com/start/#/device?user_code=ABCD-EFGH"
        in result.output
    )
    assert "ABCD-EFGH" in result.output
    assert "No Login prompt in the orchestrator UI" in result.output


def test_login_refuses_a_profile_the_project_does_not_list(project, aws_cli_fake):
    result = CliRunner().invoke(aws_cli.aws_group, ["login", "legacy"])

    assert result.exit_code == 1
    assert "does not list legacy" in result.output
    assert "profile" not in aws_cli_fake


def test_login_that_fails_exits_1(project, monkeypatch):
    monkeypatch.setattr(aws_cli.aws, "run_check", answers(lambda argv: (255, "")))

    async def spawn(argv):
        return FakeProcess(["Error loading SSO Token\n"], code=255, ends=True)

    monkeypatch.setattr(aws_cli.aws, "spawn_process", spawn)

    result = CliRunner().invoke(aws_cli.aws_group, ["login"])

    assert result.exit_code == 1
    assert "Error loading SSO Token" in result.output


def test_status_gives_each_profile_and_its_token_as_json(project, monkeypatch):
    monkeypatch.setattr(
        aws_cli.aws,
        "run_check",
        answers(lambda argv: (0, "") if argv[-1] == "dev" else (255, "")),
    )

    result = CliRunner().invoke(aws_cli.aws_group, ["status", "--json"])

    assert result.exit_code == 0, result.output
    assert json.loads(result.output) == [
        {
            "profile": "dev",
            "sso-session": "example",
            "account": "111111111111",
            "role": "dev-read",
            "token": "valid",
        },
        {
            "profile": "admin",
            "sso-session": "example",
            "account": "222222222222",
            "role": "AdministratorAccess",
            "token": "expired",
        },
    ]


def test_status_reports_a_profile_the_aws_config_does_not_define(project, monkeypatch):
    monkeypatch.setenv("AWS_CONFIG_FILE", str(CONFIG.parent / "missing"))

    result = CliRunner().invoke(aws_cli.aws_group, ["status"])

    assert result.exit_code == 1
    assert "defines no profile 'dev'" in result.output
