"""Fakes of the AWS CLI for the ``mael aws`` suites: its config and its login."""

import asyncio
from pathlib import Path

from mael_domain.integrations.aws import LoginProcess

FIXTURES = Path(__file__).parents[1] / "fixtures" / "aws"
CONFIG = FIXTURES / "config"
#: The AWS CLI 2.40 output, recorded through a pipe.
RECORDED = (
    (FIXTURES / "sso-login-device-code.txt").read_text().splitlines(keepends=True)
)
#: ``aws sts get-caller-identity`` stderr, recorded: the user may not take the role.
DENIED = (FIXTURES / "sts-denied.txt").read_text().strip()
#: ``aws sts get-caller-identity`` stderr, recorded: no token for the sso-session.
NO_TOKEN = (FIXTURES / "sts-no-token.txt").read_text().strip()


class FakeProcess(LoginProcess):
    """An ``aws sso login`` that prints ``lines``, then waits for the user."""

    def __init__(self, lines: list[str], code: int = 0, *, ends: bool = False) -> None:
        self._lines = list(lines)
        self._code = code
        self.approved = asyncio.Event()
        if ends:
            self.approved.set()
        self.code: int | None = None
        self.killed = False

    @property
    def returncode(self) -> int | None:
        return self.code

    async def readline(self) -> str:
        if self._lines:
            return self._lines.pop(0)
        await self.approved.wait()
        if self.code is None:
            self.code = self._code
        return ""

    async def wait(self) -> int:
        await self.approved.wait()
        if self.code is None:
            self.code = self._code
        return self.code

    def kill(self) -> None:
        self.killed = True
        self.code = -9
        self.approved.set()


class Spawner:
    def __init__(self, *procs: FakeProcess) -> None:
        self.procs = list(procs)
        self.argvs: list[list[str]] = []

    async def __call__(self, argv: list[str]) -> FakeProcess:
        self.argvs.append(argv)
        return self.procs.pop(0)


def answers(reply):
    """A token check that gives ``reply(argv)``: an exit code and stderr."""

    async def check(argv: list[str]) -> tuple[int, str]:
        return reply(argv)

    return check
