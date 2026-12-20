"""Tests for the sync and environment sequences.

The seam is :mod:`mael_domain.worktree_ops`: which model call each mode and
action makes, in what order, and what a refusal reads like. These are the two
operations the orchestrator offers that are not a teardown, and they are
sequences for the same reason the teardown is — so the scope comes with them.
"""

from pathlib import Path
from unittest.mock import MagicMock

import pytest

from mael_domain.secrets import MissingSecrets
from mael_domain.worktree import SyncResult
from mael_domain.worktree_ops import (
    EnvSteps,
    SyncReport,
    SyncSteps,
    run_env,
    run_merged_sync,
    run_sync,
)
from mael_domain.worktree_steps import StepHook

WORKTREE_PATH = Path("/Users/dev/Projects/myproject/myproject-alpha")
PROJECT_PATH = Path("/Users/dev/Projects/myproject")


def sync_steps(**over) -> SyncSteps:
    defaults = dict(
        sync=lambda path, squash, token: SyncResult(
            success=True, branch="feat/x", message="Rebased"
        ),
        merged=lambda path, head: SyncResult(
            success=True, branch="feat/x", message="Rebased"
        ),
        head=lambda path: "abc1234",
        in_progress=lambda path: True,
    )
    return SyncSteps(**{**defaults, **over})


def env_steps(**over) -> EnvSteps:
    defaults = dict(
        start=lambda project, worktree, path, services, **_: [],
        stop=lambda project, worktree, path, services: [],
        check=lambda path, project, services, secrets: None,
    )
    return EnvSteps(**{**defaults, **over})


class Planned(StepHook):
    """A hook that notes the plan it hears, and skips the steps it is told to."""

    def __init__(self, skip: tuple[str, ...] = ()) -> None:
        self.names: list[str] = []
        self.skip = skip

    def planned(self, names: list[str]) -> None:
        self.names = names

    def skips(self, name: str) -> bool:
        return name in self.skip


class TestSyncModes:
    """One operation with two settings. A conflict is left for an agent."""

    async def test_plain_does_not_squash_and_squash_does(self):
        seen: list[bool] = []
        for mode in ("plain", "squash"):
            await run_sync(
                "myproject",
                "alpha",
                WORKTREE_PATH,
                PROJECT_PATH,
                mode,
                steps=sync_steps(
                    sync=lambda path, squash, token: (
                        seen.append(squash)
                        or SyncResult(success=True, branch="feat/x", message="Rebased")
                    )
                ),
            )
        assert seen == [False, True]

    async def test_a_conflict_is_a_report_not_a_block(self):
        """The rebase stays in progress, and the report names git's message."""
        result = await run_sync(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "plain",
            steps=sync_steps(
                sync=lambda path, squash, token: SyncResult(
                    success=False,
                    branch="feat/x",
                    message="CONFLICT in a.py",
                    had_conflicts=True,
                )
            ),
        )
        assert result.ok
        assert result.report == SyncReport("feat/x", "abc1234", "CONFLICT in a.py")

    @pytest.mark.parametrize(
        "had_conflicts, in_progress",
        [(False, False), (True, False)],
        ids=["no-rebase", "failed-rebase-left-nothing-in-progress"],
    )
    async def test_a_rebase_that_did_not_start_is_blocked(
        self, had_conflicts, in_progress
    ):
        result = await run_sync(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "plain",
            steps=sync_steps(
                sync=lambda path, squash, token: SyncResult(
                    success=False,
                    branch="feat/x",
                    message="Failed to fetch",
                    had_conflicts=had_conflicts,
                ),
                in_progress=lambda path: in_progress,
            ),
        )
        assert (result.ok, result.blocked, result.report) == (
            False,
            "Failed to fetch",
            None,
        )

    async def test_a_sync_that_succeeds_reports_where_head_is(self):
        result = await run_sync(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "plain",
            steps=sync_steps(),
        )
        assert result.report == SyncReport("feat/x", "abc1234")

    async def test_the_push_is_reported(self):
        """The UI shows a push's outcome, as the CLI does."""
        result = await run_sync(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "plain",
            steps=sync_steps(
                sync=lambda path, squash, token: SyncResult(
                    success=True,
                    branch="feat/x",
                    message="Rebased",
                    pushed=True,
                    push_message="Pushed feat/x to origin",
                )
            ),
        )
        assert result.ok
        assert result.messages == [
            "Rebased",
            "Pushed feat/x to origin",
        ]


class TestSyncPush:
    """The push is the orchestrator's: its token, and a refusal it shows."""

    async def test_a_refused_push_is_blocked_with_the_push_message(self):
        """The rebase landed, but the UI must not report the branch as synced."""
        result = await run_sync(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "plain",
            steps=sync_steps(
                sync=lambda path, squash, token: SyncResult(
                    success=True,
                    branch="feat/x",
                    message="Rebased",
                    push_failed=True,
                    push_message="Push failed: denied",
                )
            ),
        )
        assert not result.ok
        assert result.blocked == "Rebased. Push failed: denied"

    async def test_the_token_reaches_every_mode(self):
        seen: list[str | None] = []

        def record(token):
            seen.append(token)
            return SyncResult(success=True, branch="feat/x", message="Rebased")

        for mode in ("plain", "squash"):
            await run_sync(
                "myproject",
                "alpha",
                WORKTREE_PATH,
                PROJECT_PATH,
                mode,
                token="ghp_orch",
                steps=sync_steps(sync=lambda path, squash, token: record(token)),
            )
        assert seen == ["ghp_orch"] * 2


class TestMergedSyncStep:
    async def test_it_passes_the_merged_head(self):
        heads: list[str] = []
        result = await run_merged_sync(
            WORKTREE_PATH,
            PROJECT_PATH,
            "def5678",
            steps=sync_steps(
                merged=lambda path, head: (
                    heads.append(head)
                    or SyncResult(success=True, branch="feat/x", message="Rebased")
                )
            ),
        )
        assert heads == ["def5678"]
        assert result.report == SyncReport("feat/x", "abc1234")


class TestEnvActions:
    async def test_start_starts_and_never_stops(self):
        order: list[str] = []
        result = await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "start",
            steps=env_steps(
                start=lambda p, w, path, services, **_: order.append("start") or [],
                stop=lambda p, w, path, services: order.append("stop") or [],
            ),
        )
        assert order == ["start"]
        assert result.ok

    async def test_stop_stops_and_never_starts(self):
        order: list[str] = []
        await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "stop",
            steps=env_steps(
                start=lambda p, w, path, services, **_: order.append("start") or [],
                stop=lambda p, w, path, services: order.append("stop") or [],
            ),
        )
        assert order == ["stop"]

    async def test_restart_is_the_two_in_order(self):
        """Restart is stop then start, not a third code path."""
        order: list[str] = []
        await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "restart",
            steps=env_steps(
                start=lambda p, w, path, services, **_: order.append("start") or [],
                stop=lambda p, w, path, services: order.append("stop") or [],
            ),
        )
        assert order == ["stop", "start"]

    async def test_a_named_start_or_stop_passes_the_service_on(self):
        """The card starts one optional service, not the whole environment."""
        asked: list[tuple[str, list[str] | None]] = []
        steps = env_steps(
            start=lambda p, w, path, services, **_: (
                asked.append(("start", services)) or []
            ),
            stop=lambda p, w, path, services: asked.append(("stop", services)) or [],
        )
        for action in ("start", "stop"):
            await run_env(
                "myproject",
                "alpha",
                WORKTREE_PATH,
                PROJECT_PATH,
                action,
                service="ladle",
                steps=steps,
            )
        assert asked == [("start", ["ladle"]), ("stop", ["ladle"])]

    async def test_a_start_reports_what_it_brought_up(self):
        result = await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "start",
            steps=env_steps(
                start=lambda p, w, path, services, **_: ["web: started on 3320"]
            ),
        )
        assert any("web: started" in line for line in result.messages)

    async def test_a_failed_start_is_blocked_rather_than_raised(self):
        def boom(project, worktree, path, services, **_):
            raise OSError("port in use")

        result = await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "start",
            steps=env_steps(start=boom),
        )
        assert not result.ok
        assert "port in use" in result.blocked

    async def test_install_and_the_resolver_pass_to_the_start(self):
        start = MagicMock(return_value=[])

        def resolve(names, project):
            return {}

        await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "start",
            install=True,
            secrets=resolve,
            steps=env_steps(start=start),
        )
        assert start.call_args.kwargs == {"install": True, "secrets": resolve}

    async def test_a_restart_whose_secrets_refuse_does_not_stop(self):
        """A missing secret must not leave the environment down."""
        stop, start = MagicMock(return_value=[]), MagicMock(return_value=[])

        def refuse(path, project, services, secrets):
            raise MissingSecrets(["TOKEN"])

        result = await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "restart",
            steps=env_steps(stop=stop, start=start, check=refuse),
        )
        assert "TOKEN" in (result.blocked or "")
        stop.assert_not_called()
        start.assert_not_called()

    async def test_a_restart_whose_stop_fails_does_not_start(self):
        """A half-restart is worse than a refused one: it hides the fault."""
        start = MagicMock(return_value=[])

        def boom(project, worktree, path, services):
            raise OSError("will not die")

        result = await run_env(
            "myproject",
            "alpha",
            WORKTREE_PATH,
            PROJECT_PATH,
            "restart",
            steps=env_steps(stop=boom, start=start),
        )
        assert not result.ok
        start.assert_not_called()


async def test_the_hook_hears_a_sync_and_an_env_change():
    synced, changed = Planned(), Planned()
    await run_sync(
        "myproject",
        "alpha",
        WORKTREE_PATH,
        PROJECT_PATH,
        "plain",
        steps=sync_steps(),
        hook=synced,
    )
    await run_env(
        "myproject",
        "alpha",
        WORKTREE_PATH,
        PROJECT_PATH,
        "restart",
        steps=env_steps(),
        hook=changed,
    )
    assert (synced.names, changed.names) == (["rebase"], ["stop_env", "start_env"])
