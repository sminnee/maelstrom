"""AWS SSO login through the AWS CLI's device code flow.

See "AWS profile" and "Login prompt" in CONTEXT.md. The model takes two
injected runners: ``check`` runs a token check and gives its exit code, and
``spawn`` starts ``aws sso login`` and gives a :class:`LoginProcess`.
:func:`run_check` and :func:`spawn_process` are the real ones.
"""

import asyncio
import configparser
import os
import subprocess
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

from mael_common.shell.command import Command
from mael_common.shell.run import kill_process_group, run_cmd_async, spawn_async

from ..config import AwsProfile
from .errors import IntegrationError

#: AWS issues a device code with a life of 600 seconds, and does not print it.
DEVICE_CODE_LIFE = 600.0
#: How long the parser waits for the autofill URL after the code.
_AUTOFILL_WAIT = 1.0


class AwsLoginError(IntegrationError):
    """A profile cannot be logged in, or the AWS CLI output has no device code."""


@dataclass(frozen=True)
class SsoProfile:
    """The SSO settings of one profile in ``~/.aws/config``."""

    name: str
    # The sso-session it logs in through; ``None`` for a legacy profile
    # that holds ``sso_start_url`` itself.
    sso_session: str | None
    start_url: str
    account_id: str
    role_name: str

    @property
    def session_key(self) -> str:
        """What one login covers: the sso-session, else the profile alone."""
        return self.sso_session or f"profile:{self.name}"


def aws_config_path() -> Path:
    """The AWS CLI's config file: ``AWS_CONFIG_FILE``, else ``~/.aws/config``."""
    if env := os.environ.get("AWS_CONFIG_FILE"):
        return Path(env).expanduser()
    return Path.home() / ".aws" / "config"


def read_sso_profile(name: str, config_path: Path) -> SsoProfile:
    """The SSO settings of profile ``name``.

    Raises:
        AwsLoginError: If the file does not define the profile, or the profile
            has no SSO settings.
    """
    parser = configparser.ConfigParser(interpolation=None)
    parser.read(config_path)
    section = "default" if name == "default" else f"profile {name}"
    if not parser.has_section(section):
        raise AwsLoginError(f"{config_path} defines no profile {name!r}")
    profile = parser[section]
    session = profile.get("sso_session")
    if session:
        session_section = f"sso-session {session}"
        if not parser.has_section(session_section):
            raise AwsLoginError(
                f"profile {name!r} names sso-session {session!r}, "
                f"which {config_path} does not define"
            )
        start_url = parser[session_section].get("sso_start_url", "")
    else:
        start_url = profile.get("sso_start_url", "")
    account_id = profile.get("sso_account_id", "")
    role_name = profile.get("sso_role_name", "")
    if not (start_url and account_id and role_name):
        raise AwsLoginError(f"profile {name!r} has no SSO settings in {config_path}")
    return SsoProfile(
        name=name,
        sso_session=session or None,
        start_url=start_url,
        account_id=account_id,
        role_name=role_name,
    )


@dataclass(frozen=True)
class DevicePrompt:
    """What the AWS CLI asks the user to do: open ``url`` and enter ``code``."""

    url: str
    code: str
    # The URL with the code filled in; ``None`` when the output has none.
    complete_url: str | None = None

    @property
    def link(self) -> str:
        """The URL to open: the one with the code filled in, when there is one."""
        return self.complete_url or self.url


class DevicePromptParser:
    """Reads the AWS CLI's ``--use-device-code`` output one line at a time.

    The format is in ``lib/domain/fixtures/aws/sso-login-device-code.txt``:
    a URL after "Please visit", the code after "enter the code", then
    optionally a URL with the code filled in after "Alternatively".
    """

    def __init__(self) -> None:
        self._expect: str | None = None
        self._url: str | None = None
        self._code: str | None = None
        self._complete_url: str | None = None

    def feed(self, line: str) -> None:
        text = line.strip()
        if not text:
            return
        lowered = text.lower()
        if "visit the following url" in lowered:
            self._expect = (
                "complete_url" if lowered.startswith("alternatively") else "url"
            )
        elif "enter the code" in lowered:
            self._expect = "code"
        elif self._expect == "url" and text.startswith("https://"):
            self._url, self._expect = text, None
        elif self._expect == "code":
            self._code, self._expect = text, None
        elif self._expect == "complete_url" and text.startswith("https://"):
            self._complete_url, self._expect = text, None

    @property
    def has_code(self) -> bool:
        """The URL and the code are read; the autofill URL may still follow."""
        return self._url is not None and self._code is not None

    @property
    def complete(self) -> bool:
        """Nothing more of the prompt can follow."""
        return self.has_code and self._complete_url is not None

    def prompt(self) -> DevicePrompt | None:
        if self._url is None or self._code is None:
            return None
        return DevicePrompt(
            url=self._url, code=self._code, complete_url=self._complete_url
        )


class LoginProcess(Protocol):
    """A running ``aws sso login``, its stdout and stderr in one stream."""

    async def readline(self) -> str:
        """The next line, or ``""`` at the end of the output."""
        ...

    async def wait(self) -> int:
        """Wait for the exit, and give its code."""
        ...

    def kill(self) -> None:
        """Stop the process and each child of it."""
        ...

    @property
    def returncode(self) -> int | None: ...


Spawn = Callable[[list[str]], Awaitable[LoginProcess]]
#: Runs a token check, and gives its exit code and its stderr.
Check = Callable[[list[str]], Awaitable[tuple[int, str]]]


def login_argv(profile: str) -> list[str]:
    """The AWS CLI login: the device code flow, and no browser on the host."""
    return [
        "aws",
        "sso",
        "login",
        "--profile",
        profile,
        "--use-device-code",
        "--no-browser",
    ]


def check_argv(profile: str) -> list[str]:
    """The token check: the AWS CLI's own answer, with no reading of its cache."""
    return ["aws", "sts", "get-caller-identity", "--profile", profile]


#: ``no access``: the token is valid, but its user may not take the profile's role.
TokenState = Literal["valid", "expired", "no access"]


@dataclass(frozen=True)
class TokenCheck:
    """The state of the AWS SSO token of one profile."""

    state: TokenState
    # The AWS CLI's error, for ``no access``.
    detail: str = ""


async def check_token(profile: str, check: Check) -> TokenCheck:
    """The state of the AWS SSO token of ``profile`` now.

    A ``ForbiddenException`` comes from ``GetRoleCredentials``: the token is
    valid, and a new login of the same user cannot change the answer. Each
    other failure reads as an expired token.
    """
    code, stderr = await check(check_argv(profile))
    if code == 0:
        return TokenCheck("valid")
    if "ForbiddenException" in stderr:
        return TokenCheck("no access", stderr.strip())
    return TokenCheck("expired")


@dataclass(frozen=True)
class ProfileState:
    """One AWS profile of the project and the state of its token."""

    profile: SsoProfile
    login_as: str
    token: TokenCheck


async def profile_states(
    profiles: list[AwsProfile], *, config_path: Path, check: Check
) -> list[ProfileState]:
    """Each of ``profiles``, in order, with its SSO settings and token state.

    Starts no login.

    Raises:
        AwsLoginError: If a profile is missing from ``config_path``, or has no
            SSO settings.
    """
    return [
        ProfileState(
            profile=read_sso_profile(p.name, config_path),
            login_as=p.login_as,
            token=await check_token(p.name, check),
        )
        for p in profiles
    ]


@dataclass(frozen=True)
class LoginRequest:
    """One device login that waits on the user, for the caller to show."""

    profile: SsoProfile
    login_as: str
    # Each profile of ``profiles`` that the same login covers, ``profile`` first.
    covers: list[SsoProfile]
    prompt: DevicePrompt


#: Shows a login to the user; may give back a callable that hides it again.
OnPrompt = Callable[[LoginRequest], Callable[[], None] | None]


async def login(
    profile: SsoProfile,
    *,
    login_as: str = "",
    covers: list[SsoProfile] | None = None,
    spawn: Spawn,
    on_prompt: OnPrompt,
    timeout: float = DEVICE_CODE_LIFE,
) -> bool:
    """Run one device login of ``profile``, and say whether it succeeded.

    Calls ``on_prompt`` once, when the AWS CLI prints the code. Holds until the
    AWS CLI ends or ``timeout`` passes. On each exit path, a cancel included,
    it stops the AWS CLI and calls the hide callable that ``on_prompt`` gave.

    Raises:
        AwsLoginError: If the AWS CLI fails before it prints a device code.
            The message holds its output.
    """
    proc = await spawn(login_argv(profile.name))
    parser = DevicePromptParser()
    output: list[str] = []
    hide: Callable[[], None] | None = None
    shown = False
    try:
        async with asyncio.timeout(timeout):
            while True:
                wait = _AUTOFILL_WAIT if parser.has_code and not shown else None
                try:
                    line = await asyncio.wait_for(proc.readline(), wait)
                except TimeoutError:
                    line = None
                if line is not None:
                    if not line:
                        break
                    output.append(line)
                    parser.feed(line)
                prompt = parser.prompt()
                if not shown and prompt and (parser.complete or line is None):
                    shown = True
                    hide = on_prompt(
                        LoginRequest(
                            profile=profile,
                            login_as=login_as,
                            covers=covers or [profile],
                            prompt=prompt,
                        )
                    )
            code = await proc.wait()
    except TimeoutError:
        return False
    finally:
        if proc.returncode is None:
            proc.kill()
            await asyncio.shield(proc.wait())
        if hide is not None:
            hide()
    if not shown and code != 0:
        raw = "".join(output).strip() or "(no output)"
        raise AwsLoginError(
            f"aws sso login --profile {profile.name} exited {code} with no device code:\n{raw}"
        )
    return code == 0


async def login_profiles(
    profiles: list[AwsProfile],
    *,
    config_path: Path,
    check: Check,
    spawn: Spawn,
    on_prompt: OnPrompt,
    report: Callable[[str, str], None],
    timeout: float = DEVICE_CODE_LIFE,
) -> bool:
    """Make the token of each of ``profiles`` valid, in order.

    A profile whose token is valid starts no login and is reported ``valid``.
    A ``no access`` profile starts no login either. One login covers each later
    profile of its sso-session. After a login, the profile is checked again.
    ``report`` gets the profile name and ``valid``, ``logged in``, ``failed``
    or ``no access: <the AWS CLI's error>``. Gives whether each profile ended
    valid or logged in.

    Raises:
        AwsLoginError: If a profile is missing from ``config_path`` or has no
            SSO settings, before any login starts; or as :func:`login` does.
    """
    sso = {p.name: read_sso_profile(p.name, config_path) for p in profiles}
    ok = True
    for p in profiles:
        profile = sso[p.name]
        token = await check_token(p.name, check)
        if token.state != "expired":
            ok = _reported(p.name, token, report) and ok
            continue
        covers = [profile] + [
            s
            for s in sso.values()
            if s is not profile and s.session_key == profile.session_key
        ]
        done = await login(
            profile,
            login_as=p.login_as,
            covers=covers,
            spawn=spawn,
            on_prompt=on_prompt,
            timeout=timeout,
        )
        if not done:
            report(p.name, "failed")
            ok = False
            continue
        token = await check_token(p.name, check)
        if token.state == "valid":
            report(p.name, "logged in")
        else:
            ok = _reported(p.name, token, report) and ok
    return ok


def _reported(name: str, token: TokenCheck, report: Callable[[str, str], None]) -> bool:
    """Report a token that needs no login, and give whether it is valid."""
    if token.state == "no access":
        report(name, f"no access: {token.detail}")
    else:
        report(name, token.state)
    return token.state == "valid"


async def run_check(argv: list[str]) -> tuple[int, str]:
    """The real ``check``: run ``argv`` quietly, and give its exit code and stderr.

    Raises:
        AwsLoginError: If the AWS CLI is not on PATH, or gives no answer in 60 s.
            A check with no answer says nothing of the token.
    """
    try:
        result = await run_cmd_async(Command(argv), quiet=True, check=False, timeout=60)
    except subprocess.TimeoutExpired as e:
        raise AwsLoginError(f"{' '.join(argv)} gave no answer in 60 s") from e
    except FileNotFoundError as e:
        raise AwsLoginError("the AWS CLI (aws) is not on PATH") from e
    return result.returncode, result.stderr


class _Process(LoginProcess):
    """:class:`LoginProcess` over an asyncio subprocess."""

    def __init__(self, proc: asyncio.subprocess.Process) -> None:
        self._proc = proc

    async def readline(self) -> str:
        assert self._proc.stdout is not None
        return (await self._proc.stdout.readline()).decode(errors="replace")

    async def wait(self) -> int:
        return await self._proc.wait()

    def kill(self) -> None:
        kill_process_group(self._proc)

    @property
    def returncode(self) -> int | None:
        return self._proc.returncode


async def spawn_process(argv: list[str]) -> LoginProcess:
    """The real ``spawn``: the AWS CLI in its own process group, stderr in stdout.

    The AWS CLI prints the code at once when its stdout is a pipe, so no pty.
    """
    try:
        proc = await spawn_async(
            Command(argv),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
    except FileNotFoundError as e:
        raise AwsLoginError("the AWS CLI (aws) is not on PATH") from e
    return _Process(proc)
