"""`mael_domain.integrations.aws`: the device login and the token state."""

import asyncio

import pytest
from aws_fakes import (
    CONFIG,
    DENIED,
    NO_TOKEN,
    RECORDED,
    FakeProcess,
    Spawner,
    answers,
)

from mael_domain.config import AwsProfile
from mael_domain.integrations.aws import (
    AwsLoginError,
    DevicePrompt,
    LoginRequest,
    SsoProfile,
    login,
    login_profiles,
    profile_states,
    read_sso_profile,
)

DEV = SsoProfile(
    "dev", "example", "https://example.awsapps.com/start", "111111111111", "dev-read"
)


class Prompts:
    """An ``on_prompt`` that records each request and each hide."""

    def __init__(self, approve: FakeProcess | None = None) -> None:
        self.requests: list[LoginRequest] = []
        self.hidden = 0
        self._approve = approve

    def __call__(self, request: LoginRequest):
        self.requests.append(request)
        if self._approve:
            self._approve.approved.set()
        return self._hide

    def _hide(self) -> None:
        self.hidden += 1


class TestReadSsoProfile:
    def test_a_profile_of_an_sso_session_takes_the_session_start_url(self):
        assert read_sso_profile("dev", CONFIG) == DEV

    def test_a_legacy_profile_holds_its_own_start_url(self):
        assert read_sso_profile("legacy", CONFIG) == SsoProfile(
            "legacy",
            None,
            "https://legacy.awsapps.com/start",
            "333333333333",
            "legacy-role",
        )

    @pytest.mark.parametrize("name", ["missing", "plain"])
    def test_a_missing_profile_or_one_with_no_sso_settings_is_refused(self, name):
        with pytest.raises(AwsLoginError, match=name):
            read_sso_profile(name, CONFIG)


class TestLogin:
    async def test_the_prompt_shows_while_the_aws_cli_waits_and_hides_when_it_ends(
        self,
    ):
        proc = FakeProcess(RECORDED)
        spawn, prompts = Spawner(proc), Prompts(approve=proc)

        assert await login(DEV, login_as="the agent", spawn=spawn, on_prompt=prompts)

        assert spawn.argvs == [
            [
                "aws",
                "sso",
                "login",
                "--profile",
                "dev",
                "--use-device-code",
                "--no-browser",
            ]
        ]
        assert prompts.requests == [
            LoginRequest(
                profile=DEV,
                login_as="the agent",
                covers=[DEV],
                prompt=DevicePrompt(
                    url="https://example.awsapps.com/start/#/device",
                    code="ABCD-EFGH",
                    complete_url="https://example.awsapps.com/start/#/device?user_code=ABCD-EFGH",
                ),
            )
        ]
        assert prompts.hidden == 1

    async def test_output_with_no_autofill_url_still_shows_the_prompt(self):
        lines = RECORDED[: RECORDED.index("ABCD-EFGH\n") + 1]
        proc = FakeProcess(lines)
        prompts = Prompts(approve=proc)

        assert await login(DEV, spawn=Spawner(proc), on_prompt=prompts)

        assert (
            prompts.requests[0].prompt.link
            == "https://example.awsapps.com/start/#/device"
        )

    async def test_a_failure_before_the_code_raises_with_the_raw_output(self):
        proc = FakeProcess(["Error loading SSO Token: boom\n"], code=255, ends=True)

        with pytest.raises(AwsLoginError, match="boom"):
            await login(DEV, spawn=Spawner(proc), on_prompt=Prompts())

    async def test_a_failure_after_the_code_is_a_failed_login(self):
        proc = FakeProcess(RECORDED, code=1)
        prompts = Prompts(approve=proc)

        assert not await login(DEV, spawn=Spawner(proc), on_prompt=prompts)
        assert prompts.hidden == 1

    async def test_a_timeout_stops_the_aws_cli_and_hides_the_prompt(self):
        proc = FakeProcess(RECORDED)
        prompts = Prompts()

        assert not await login(
            DEV, spawn=Spawner(proc), on_prompt=prompts, timeout=0.05
        )

        assert proc.killed
        assert prompts.hidden == 1

    async def test_a_cancel_stops_the_aws_cli_and_hides_the_prompt(self):
        proc = FakeProcess(RECORDED)
        prompts = Prompts()
        task = asyncio.create_task(login(DEV, spawn=Spawner(proc), on_prompt=prompts))
        while not prompts.requests:
            await asyncio.sleep(0)

        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

        assert proc.killed
        assert prompts.hidden == 1


class TestLoginProfiles:
    async def test_a_valid_token_starts_no_login(self):
        reports: list[tuple[str, str]] = []
        spawn = Spawner()

        assert await login_profiles(
            [AwsProfile("dev")],
            config_path=CONFIG,
            check=answers(lambda argv: (0, "")),
            spawn=spawn,
            on_prompt=Prompts(),
            report=lambda name, state: reports.append((name, state)),
        )

        assert spawn.argvs == []
        assert reports == [("dev", "valid")]

    async def test_one_login_covers_each_profile_of_its_sso_session(self):
        proc = FakeProcess(RECORDED)
        prompts = Prompts(approve=proc)
        logged_in: set[str] = set()
        reports: list[tuple[str, str]] = []

        def check(argv: list[str]) -> tuple[int, str]:
            return (0, "") if logged_in else (255, NO_TOKEN)

        def on_prompt(request: LoginRequest):
            logged_in.add(request.profile.sso_session or "")
            return prompts(request)

        assert await login_profiles(
            [AwsProfile("dev", "the agent"), AwsProfile("admin"), AwsProfile("legacy")],
            config_path=CONFIG,
            check=answers(check),
            spawn=Spawner(proc),
            on_prompt=on_prompt,
            report=lambda name, state: reports.append((name, state)),
        )

        assert [p.name for p in prompts.requests[0].covers] == ["dev", "admin"]
        assert reports == [
            ("dev", "logged in"),
            ("admin", "valid"),
            ("legacy", "valid"),
        ]

    async def test_a_user_with_no_access_to_the_role_starts_no_login_and_fails(self):
        reports: list[tuple[str, str]] = []
        spawn = Spawner()

        assert not await login_profiles(
            [AwsProfile("dev")],
            config_path=CONFIG,
            check=answers(lambda argv: (254, DENIED)),
            spawn=spawn,
            on_prompt=Prompts(),
            report=lambda name, state: reports.append((name, state)),
        )

        assert spawn.argvs == []
        assert reports == [("dev", f"no access: {DENIED}")]

    async def test_a_login_that_leaves_no_access_to_the_role_fails(self):
        proc = FakeProcess(RECORDED)
        approved: list[bool] = []
        reports: list[tuple[str, str]] = []

        def check(argv: list[str]) -> tuple[int, str]:
            return (254, DENIED) if approved else (255, NO_TOKEN)

        def on_prompt(request: LoginRequest):
            approved.append(True)
            proc.approved.set()

        assert not await login_profiles(
            [AwsProfile("dev")],
            config_path=CONFIG,
            check=answers(check),
            spawn=Spawner(proc),
            on_prompt=on_prompt,
            report=lambda name, state: reports.append((name, state)),
        )

        assert reports == [("dev", f"no access: {DENIED}")]

    async def test_a_profile_missing_from_the_aws_config_fails_before_any_login(self):
        spawn = Spawner()

        with pytest.raises(AwsLoginError, match="nope"):
            await login_profiles(
                [AwsProfile("dev"), AwsProfile("nope")],
                config_path=CONFIG,
                check=answers(lambda argv: (255, "")),
                spawn=spawn,
                on_prompt=Prompts(),
                report=lambda name, state: None,
            )

        assert spawn.argvs == []


async def test_profile_states_gives_each_profile_with_its_token_state():
    states = await profile_states(
        [AwsProfile("dev", "the agent"), AwsProfile("admin")],
        config_path=CONFIG,
        check=answers(lambda argv: (0, "") if argv[-1] == "dev" else (255, DENIED)),
    )

    assert [
        (s.profile.name, s.profile.role_name, s.login_as, s.token.state) for s in states
    ] == [
        ("dev", "dev-read", "the agent", "valid"),
        ("admin", "AdministratorAccess", "", "no access"),
    ]
