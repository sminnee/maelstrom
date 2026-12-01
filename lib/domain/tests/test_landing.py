"""Tests for mael_domain.landing — a task's steps past the build, and the sync that records it."""

from dataclasses import replace
from datetime import datetime, timedelta

import pytest

from mael_domain import task as task_model
from mael_domain.config import MaelstromConfig
from mael_domain.landing import (
    Deploy,
    Landings,
    LandingSignals,
    Merge,
    TrackedTask,
    can_move,
    env_state,
    project_config,
    status_of,
    sync,
    tracked_tasks,
)
from mael_domain.landing_store import (
    EnvLanding,
    InMemoryPullRequestStore,
    InMemoryTaskStepStore,
    PullRequest,
    SqlitePullRequestStore,
    SqliteTaskStepStore,
    StepEvent,
)
from mael_domain.merge_request import MergeRequest
from mael_domain.merge_request_store import InMemoryMergeRequestStore
from mael_domain.state_db.migrate import open_state_db
from mael_domain.task_table import InMemoryTaskTable

UAT_AND_LIVE = MaelstromConfig(deploy_environments={"uat": "uat", "live": "prod"})
NO_DEPLOY = MaelstromConfig()

MERGE = Merge(
    url="u/7",
    title="Add x",
    merged_at="2026-10-01T00:00:00Z",
    merge_sha="m7",
    state="MERGED",
)


#: Times around the merge, in order. A deploy succeeds ten minutes after it starts.
BEFORE_MERGE = "2026-09-30T00:00:00Z"
UAT_START = "2026-10-02T00:00:00Z"
UAT_OK = "2026-10-02T00:10:00Z"
LIVE_START = "2026-10-03T00:00:00Z"
LIVE_OK = "2026-10-03T00:10:00Z"


def deploy(sha: str, created_at: str) -> Deploy:
    """A deploy that succeeds ten minutes after ``created_at``."""
    succeeded = datetime.fromisoformat(created_at) + timedelta(minutes=10)
    return Deploy(sha, created_at, succeeded.isoformat().replace("+00:00", "Z"))


class FakeSignals(LandingSignals):
    """GitHub as a test sets it: merges by number, and deploys by env.

    ``None`` for a deploy is a read that failed. Every call is counted, so a
    test can say what a tick spent.
    """

    def __init__(self) -> None:
        self.merged: dict[int, Merge] = {}
        self.deploys: dict[str, Deploy | None] = {}
        self.calls: list[tuple] = []

    async def merges(self, project: str, numbers: list[int]) -> dict[int, Merge]:
        self.calls.append(("merges", project, tuple(numbers)))
        return {n: m for n, m in self.merged.items() if n in numbers}

    async def deploy(self, project: str, environment: str) -> Deploy | None:
        self.calls.append(("deploy", project, environment))
        return self.deploys.get(environment)


def task(status: str = "built", pr_numbers: tuple[int, ...] = (7,)) -> TrackedTask:
    return TrackedTask(project="p", task_id="t1", status=status, pr_numbers=pr_numbers)


def pr(**envs: EnvLanding) -> PullRequest:
    return PullRequest(
        project="p",
        number=7,
        url="u/7",
        title="Add x",
        merged_at="2026-10-01T00:00:00Z",
        merge_sha="m7",
        envs=envs,
    )


LANDED = EnvLanding(
    state="landed", deploy_sha="d1", first_seen_at="2026-10-02T00:00:00Z"
)


class TestStatusOf:
    """The highest step reached, in the order done → merged → uat → live."""

    def test_a_task_not_built_has_no_status(self):
        assert status_of(task(status="in-progress"), [pr()], UAT_AND_LIVE) is None

    def test_a_done_task_with_no_pr_is_done(self):
        assert status_of(task(pr_numbers=()), [], UAT_AND_LIVE) == "done"

    def test_an_unmerged_pr_leaves_the_task_done(self):
        assert status_of(task(), [replace(pr(), merged_at="")], UAT_AND_LIVE) == "done"

    def test_merged_waits_for_every_pr(self):
        two = task(pr_numbers=(7, 8))
        second = replace(pr(), number=8)
        unmerged = replace(second, merged_at="")
        assert status_of(two, [pr(), unmerged], UAT_AND_LIVE) == "done"
        assert status_of(two, [pr(), second], UAT_AND_LIVE) == "merged"

    def test_a_deploy_step_waits_for_every_pr(self):
        two = task(pr_numbers=(7, 8))
        second = replace(pr(), number=8)
        assert status_of(two, [pr(uat=LANDED), second], UAT_AND_LIVE) == "merged"
        landed = replace(second, envs={"uat": LANDED})
        assert status_of(two, [pr(uat=LANDED), landed], UAT_AND_LIVE) == "uat"

    @pytest.mark.parametrize(
        ("second", "expected"),
        [("landed", "landed"), ("not_yet", "not_yet"), ("unknown", "unknown")],
    )
    def test_the_least_landed_pr_decides_the_env(self, second, expected):
        other = replace(pr(), number=8, envs={"uat": EnvLanding(state=second)})
        assert env_state([pr(uat=LANDED), other], "uat") == expected

    def test_merged_then_uat_then_live(self):
        assert status_of(task(), [pr()], UAT_AND_LIVE) == "merged"
        assert status_of(task(), [pr(uat=LANDED)], UAT_AND_LIVE) == "uat"
        assert status_of(task(), [pr(uat=LANDED, live=LANDED)], UAT_AND_LIVE) == "live"

    def test_an_unknown_env_is_not_reached(self):
        unknown = EnvLanding(state="unknown")
        assert status_of(task(), [pr(uat=unknown)], UAT_AND_LIVE) == "merged"

    def test_a_step_waits_for_the_one_before_it(self):
        assert status_of(task(), [pr(live=LANDED)], UAT_AND_LIVE) == "merged"

    def test_no_deploy_block_stops_at_merged(self):
        assert status_of(task(), [pr(uat=LANDED, live=LANDED)], NO_DEPLOY) == "merged"

    def test_an_env_the_project_does_not_deploy_to_is_passed_over(self):
        live_only = MaelstromConfig(deploy_environments={"live": "production"})
        assert status_of(task(), [pr(live=LANDED)], live_only) == "live"


@pytest.fixture(params=["memory", "sqlite"])
async def stores(request):
    """Both backends, so the sqlite rows round-trip what the sync wrote."""
    if request.param == "memory":
        yield InMemoryPullRequestStore(), InMemoryTaskStepStore()
        return
    db = open_state_db(":memory:")
    await db.migrate()
    yield SqlitePullRequestStore(db), SqliteTaskStepStore(db)
    db.close()


async def run_sync(stores, signals, tracked, config=UAT_AND_LIVE, now="T1"):
    prs, steps = stores
    return await sync(prs, steps, signals, tracked, lambda project: config, now)


async def recorded(stores) -> list[tuple[str, str]]:
    return [(e.step, e.at) for e in await stores[1].list()]


class TestSync:
    """One tick: refresh the unsettled pull requests, then write the missing steps."""

    async def test_a_pr_moves_merged_then_uat_then_live(self, stores):
        signals = FakeSignals()
        await run_sync(stores, signals, [task()], now="T1")
        assert await recorded(stores) == [("done", "T1")]

        signals.merged[7] = MERGE
        await run_sync(stores, signals, [task()], now="T2")
        signals.deploys["uat"] = deploy("d1", UAT_START)
        await run_sync(stores, signals, [task()], now="T4")
        signals.deploys["prod"] = deploy("d2", LIVE_START)
        await run_sync(stores, signals, [task()], now="T6")

        assert await stores[1].list() == [
            StepEvent("p", "t1", "done", 7, at="T1", recorded_at="T1"),
            StepEvent("p", "t1", "merged", 7, at=MERGE.merged_at, recorded_at="T2"),
            StepEvent("p", "t1", "uat", 7, at=UAT_OK, recorded_at="T4"),
            StepEvent("p", "t1", "live", 7, at=LIVE_OK, recorded_at="T6"),
        ]
        assert await stores[0].read("p", 7) == PullRequest(
            project="p",
            number=7,
            url="u/7",
            title="Add x",
            merged_at=MERGE.merged_at,
            merge_sha="m7",
            state="MERGED",
            envs={
                "uat": EnvLanding("landed", "d1", UAT_OK),
                "live": EnvLanding("landed", "d2", LIVE_OK),
            },
            fetched_at="T6",
        )

    async def test_a_failed_deploy_read_is_unknown_and_not_reached(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys["uat"] = None
        await run_sync(stores, signals, [task()])
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.envs == {
            "uat": EnvLanding("unknown"),
            "live": EnvLanding("unknown"),
        }
        assert [s for s, _ in await recorded(stores)] == ["done", "merged"]

    async def test_a_deploy_created_before_the_merge_is_not_yet(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys["uat"] = deploy("d0", BEFORE_MERGE)
        await run_sync(stores, signals, [task()])
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.envs["uat"] == EnvLanding("not_yet", "d0")

    async def test_a_deploy_created_after_the_merge_lands_it_whatever_its_sha(
        self, stores
    ):
        """A tag deploy ships a sha that is not the merge's; its time decides."""
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys["uat"] = deploy("d0", BEFORE_MERGE)
        await run_sync(stores, signals, [task()], now="T1")
        signals.deploys["uat"] = deploy("tag-sha", UAT_START)
        await run_sync(stores, signals, [task()], now="T3")
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.envs["uat"] == EnvLanding(
            "landed", "tag-sha", UAT_OK
        )
        assert [s for s, _ in await recorded(stores)] == ["done", "merged", "uat"]

    async def test_live_waits_for_a_deploy_created_after_uat_succeeded(self, stores):
        """A prod deploy of the ``uat`` tag holds the merge only once the tag does."""
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys["uat"] = deploy("d1", UAT_START)
        # Created after the merge, but before the uat deploy succeeded.
        signals.deploys["prod"] = deploy("d1", "2026-10-02T00:05:00Z")
        await run_sync(stores, signals, [task()], now="T1")
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.envs["live"].state == "not_yet"

        signals.deploys["prod"] = deploy("d1", LIVE_START)
        await run_sync(stores, signals, [task()], now="T2")
        assert await recorded(stores) == [
            ("done", "T1"),
            ("merged", MERGE.merged_at),
            ("uat", UAT_OK),
            ("live", LIVE_OK),
        ]

    async def test_live_is_not_yet_while_uat_has_not_landed(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys["uat"] = None
        signals.deploys["prod"] = deploy("d1", LIVE_START)
        await run_sync(stores, signals, [task()])
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.envs["live"] == EnvLanding("not_yet", "d1")

    async def test_a_deploy_time_that_is_not_a_time_is_unknown(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys["uat"] = Deploy("d1", "soon", "")
        await run_sync(stores, signals, [task()])
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.envs["uat"] == EnvLanding("unknown", "d1")

    async def test_landed_is_final(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys = {
            "uat": deploy("d1", UAT_START),
            "prod": deploy("d1", LIVE_START),
        }
        await run_sync(stores, signals, [task()])
        signals.calls.clear()
        signals.deploys = {"uat": None, "prod": None}
        await run_sync(stores, signals, [task()])
        assert signals.calls == []
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.envs == {
            "uat": EnvLanding("landed", "d1", UAT_OK),
            "live": EnvLanding("landed", "d1", LIVE_OK),
        }

    async def test_a_pr_closed_unmerged_is_never_read_again(self, stores):
        signals = FakeSignals()
        signals.merged[7] = Merge(
            "u/7", "Add x", merged_at="", merge_sha="", state="CLOSED"
        )
        await run_sync(stores, signals, [task()])
        signals.calls.clear()
        await run_sync(stores, signals, [task()])
        assert signals.calls == []

    async def test_a_merge_with_no_commit_yet_is_read_again(self, stores):
        signals = FakeSignals()
        signals.merged[7] = replace(MERGE, merge_sha="")
        await run_sync(stores, signals, [task()])
        signals.merged[7] = MERGE
        signals.calls.clear()
        await run_sync(stores, signals, [task()])
        assert signals.calls[0] == ("merges", "p", (7,))
        stored = await stores[0].read("p", 7)
        assert stored is not None and stored.merge_sha == "m7"

    async def test_no_deploy_block_reads_no_deploys(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        await run_sync(stores, signals, [task()], config=NO_DEPLOY)
        assert signals.calls == [("merges", "p", (7,))]
        assert [s for s, _ in await recorded(stores)] == ["done", "merged"]

    async def test_each_step_is_written_once(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        await run_sync(stores, signals, [task()], now="T1")
        await run_sync(stores, signals, [task()], now="T2")
        assert await recorded(stores) == [
            ("done", "T1"),
            ("merged", "2026-10-01T00:00:00Z"),
        ]

    async def test_a_gap_catches_up_every_step_at_once(self, stores):
        """The server was down while the PR merged and reached both envs."""
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys = {
            "uat": deploy("d1", UAT_START),
            "prod": deploy("d1", LIVE_START),
        }
        await run_sync(stores, signals, [task()], now="T9")
        assert await recorded(stores) == [
            ("done", "T9"),
            ("merged", "2026-10-01T00:00:00Z"),
            ("uat", UAT_OK),
            ("live", LIVE_OK),
        ]

    async def test_a_task_not_done_writes_nothing(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        await run_sync(stores, signals, [task(status="in-progress")])
        assert await recorded(stores) == []

    async def test_each_project_is_read_once_under_its_own_config(self, stores):
        signals = FakeSignals()
        signals.merged = {7: MERGE, 8: replace(MERGE, url="u/8", merge_sha="m8")}
        signals.deploys["uat"] = deploy("d1", UAT_START)
        prs, steps = stores
        tracked = [
            TrackedTask("p", "t1", "built", (7,)),
            TrackedTask("p", "t2", "built", (8,)),
            TrackedTask("q", "t1", "built", (7,)),
        ]
        configs = {
            "p": MaelstromConfig(deploy_environments={"uat": "uat"}),
            "q": NO_DEPLOY,
        }
        await sync(prs, steps, signals, tracked, configs.__getitem__, "T9")

        assert [c for c in signals.calls if c[0] == "merges"] == [
            ("merges", "p", (7, 8)),
            ("merges", "q", (7,)),
        ]
        assert sorted((e.project, e.task_id, e.step) for e in await steps.list()) == [
            ("p", "t1", "done"),
            ("p", "t1", "merged"),
            ("p", "t1", "uat"),
            ("p", "t2", "done"),
            ("p", "t2", "merged"),
            ("p", "t2", "uat"),
            ("q", "t1", "done"),
            ("q", "t1", "merged"),
        ]


class RefusesT1Table(InMemoryTaskTable):
    """A task table that refuses to write ``t1`` once it holds it."""

    async def save(self, task) -> None:
        if task.id == "t1" and await self.load(task.project, task.id) is not None:
            raise OSError("disk full")
        await super().save(task)


class TestStatusFollowsTheMerge:
    """With the Task tracker, the sync moves a task as its landing moves.

    ``built`` goes to ``merged`` at the merge. ``built`` or ``merged`` goes to
    ``published`` when the landing reaches ``live``.
    """

    async def table_of(self, *rows: tuple[str, str, tuple[int, ...]], table=None):
        table = table if table is not None else InMemoryTaskTable()
        for task_id, status, numbers in rows:
            await table.save(
                task_model.Task(
                    id=task_id,
                    title=task_id,
                    project="p",
                    status=status,
                    prs=[task_model.LinkedPr(n) for n in numbers],
                    # Post-merge work does not stop the move to merged: merged is
                    # not Done for it. It does stop the move to published.
                    post_merge="Check the deploy." if task_id == "t3" else "",
                )
            )
        return table

    async def statuses(self, table) -> dict[str, str]:
        return {t.id: t.status for t in await table.list("p")}

    def landings(self, table, signals, merges=None, config=NO_DEPLOY) -> Landings:
        return Landings(
            signals=signals,
            tracked=lambda: tracked_tasks(table, ["p"], merges),
            config_for=lambda project: config,
            merges=merges,
            tasks=table,
        )

    def deployed(self) -> FakeSignals:
        """PR 7 merged, and deploys to uat and prod since."""
        signals = FakeSignals()
        signals.merged[7] = MERGE
        signals.deploys = {
            "uat": deploy("d1", UAT_START),
            "prod": deploy("d1", LIVE_START),
        }
        return signals

    async def test_a_landing_that_reaches_live_publishes_the_task(self):
        table = await self.table_of(
            ("t1", "built", (7,)), ("t2", "merged", (7,)), ("t3", "built", (7,))
        )
        await self.landings(table, self.deployed(), config=UAT_AND_LIVE).sync("T1")
        assert await self.statuses(table) == {
            "t1": "published",
            "t2": "published",
            # Post-merge work holds the task at merged.
            "t3": "merged",
        }

    async def test_a_landing_short_of_live_does_not_publish(self):
        table = await self.table_of(("t1", "merged", (7,)))
        signals = self.deployed()
        signals.deploys["prod"] = None
        await self.landings(table, signals, config=UAT_AND_LIVE).sync("T1")
        assert await self.statuses(table) == {"t1": "merged"}

    async def test_post_merge_work_holds_a_merged_task_at_merged(self):
        table = await self.table_of(("t3", "merged", (7,)))
        await self.landings(table, self.deployed(), config=UAT_AND_LIVE).sync("T1")
        assert await self.statuses(table) == {"t3": "merged"}

    async def test_a_task_moved_off_merged_during_the_sync_is_not_published(self):
        table = await self.table_of(("t1", "merged", (7,)))
        tracked = await tracked_tasks(table, ["p"])
        await task_model.move(table, "p", "t1", "in-progress")

        async def stale() -> list[TrackedTask]:
            return tracked

        landings = self.landings(table, self.deployed(), config=UAT_AND_LIVE)
        await replace(landings, tracked=stale).sync("T1")
        assert await self.statuses(table) == {"t1": "in-progress"}

    async def test_a_merged_pr_moves_built_to_merged_and_an_open_one_stays(self):
        table = await self.table_of(
            ("t1", "built", (7,)), ("t2", "built", (8,)), ("t3", "built", (7,))
        )
        signals = FakeSignals()
        signals.merged[7] = MERGE
        await self.landings(table, signals).sync("T1")
        assert await self.statuses(table) == {
            "t1": "merged",
            "t2": "built",
            "t3": "merged",
        }

    async def test_a_task_moved_off_built_during_the_sync_keeps_its_status(self):
        table = await self.table_of(("t1", "built", (7,)))
        signals = FakeSignals()
        signals.merged[7] = MERGE
        tracked = await tracked_tasks(table, ["p"])
        await task_model.move(table, "p", "t1", "in-progress")

        async def stale() -> list[TrackedTask]:
            return tracked

        await replace(self.landings(table, signals), tracked=stale).sync("T1")
        assert await self.statuses(table) == {"t1": "in-progress"}

    async def test_a_failed_move_leaves_the_other_tasks_to_move(self):
        table = await self.table_of(
            ("t1", "built", (7,)), ("t2", "built", (7,)), table=RefusesT1Table()
        )
        signals = FakeSignals()
        signals.merged[7] = MERGE
        landings = self.landings(table, signals)
        await landings.sync("T1")
        assert await self.statuses(table) == {"t1": "built", "t2": "merged"}
        assert {(e.task_id, e.step) for e in await landings.steps.list()} == {
            ("t1", "done"),
            ("t1", "merged"),
            ("t2", "done"),
            ("t2", "merged"),
        }

    async def test_a_task_not_built_keeps_its_status(self):
        table = await self.table_of(
            ("t1", "published", (7,)), ("t2", "cancelled", (7,))
        )
        signals = FakeSignals()
        signals.merged[7] = MERGE
        await self.landings(table, signals).sync("T1")
        assert await self.statuses(table) == {"t1": "published", "t2": "cancelled"}

    async def test_a_merge_recorded_before_moves_on_the_next_sync(self):
        table = await self.table_of(("t1", "built", (7,)))
        signals = FakeSignals()
        signals.merged[7] = MERGE
        landings = self.landings(table, signals)
        # A sync with no Task tracker records the step, and moves nothing.
        await replace(landings, tasks=None).sync("T1")
        assert await self.statuses(table) == {"t1": "built"}
        assert [e.step for e in await landings.steps.list()] == ["done", "merged"]
        await landings.sync("T2")
        assert await self.statuses(table) == {"t1": "merged"}

    async def test_a_merged_request_moves_a_task_with_no_pr(self):
        table = await self.table_of(("t1", "built", ()))
        merges = InMemoryMergeRequestStore()
        await merges.save(merged_request("t1"))
        await self.landings(table, FakeSignals(), merges).sync("T1")
        assert await self.statuses(table) == {"t1": "merged"}

    async def test_a_merged_request_that_reaches_live_publishes_a_task_with_no_pr(
        self,
    ):
        table = await self.table_of(("t1", "built", ()))
        merges = InMemoryMergeRequestStore()
        await merges.save(merged_request("t1"))
        signals = FakeSignals()
        signals.deploys = {
            "uat": deploy("d1", AFTER_MR_UAT),
            "prod": deploy("d1", AFTER_MR_LIVE),
        }
        await self.landings(table, signals, merges, UAT_AND_LIVE).sync("T1")
        assert await self.statuses(table) == {"t1": "published"}


#: In the form ``now_iso`` writes, which differs from GitHub's.
MERGED_AT = "2026-11-12T08:00:00.123456+00:00"
#: Deploys that start after the Merge request merged.
AFTER_MR_UAT = "2026-11-12T09:00:00Z"
AFTER_MR_LIVE = "2026-11-12T10:00:00Z"


def merged_request(task_id: str, state: str = "merged") -> MergeRequest:
    return MergeRequest(
        id=f"mr{task_id[1:]}",
        task=f"p/{task_id}",
        project="p",
        task_id=task_id,
        branch=f"feat/{task_id}",
        sha="a" * 40,
        base="c" * 40,
        state=state,  # type: ignore[arg-type]
        build="b1",
        opened="T0",
        updated=MERGED_AT,
        merged=MERGED_AT if state == "merged" else "",
    )


class TestMergedMergeRequest:
    """A ``merge: local`` task: no PR, but a Merge request the Build queue merged."""

    async def test_tracked_tasks_follow_a_merged_request_but_not_a_bare_task(self):
        table = InMemoryTaskTable()
        for task_id in ("t1", "t2", "t3"):
            await table.save(
                task_model.Task(id=task_id, title=task_id, project="p", status="built")
            )
        merges = InMemoryMergeRequestStore()
        await merges.save(merged_request("t1"))
        await merges.save(merged_request("t2", state="open"))

        assert await tracked_tasks(table, ["p"], merges) == [
            TrackedTask("p", "t1", "built", (), MERGED_AT)
        ]

    async def test_a_merged_request_reaches_each_deploy_timed_from_its_merge(
        self, stores
    ):
        tracked = TrackedTask("p", "t1", "built", (), MERGED_AT)
        signals = FakeSignals()
        signals.deploys = {
            "uat": deploy("d1", AFTER_MR_UAT),
            "prod": deploy("d0", "2026-11-12T07:00:00Z"),
        }
        await run_sync(stores, signals, [tracked], now="T1")
        assert await recorded(stores) == [
            ("done", "T1"),
            ("merged", MERGED_AT),
            ("uat", "2026-11-12T09:10:00Z"),
        ]
        # The uat step is recorded, so it is not read again.
        signals.calls.clear()
        signals.deploys["prod"] = deploy("d1", AFTER_MR_LIVE)
        await run_sync(stores, signals, [tracked], now="T2")
        assert signals.calls == [("deploy", "p", "prod")]
        assert (await recorded(stores))[-1] == ("live", "2026-11-12T10:10:00Z")

    async def test_one_sync_reads_each_environment_once(self, stores):
        signals = FakeSignals()
        signals.merged[7] = MERGE
        tracked = [
            TrackedTask("p", "t1", "built", (7,)),
            TrackedTask("p", "t2", "built", (), MERGED_AT),
            TrackedTask("p", "t3", "built", (), MERGED_AT),
        ]
        await run_sync(stores, signals, tracked)
        assert [c for c in signals.calls if c[0] == "deploy"] == [
            ("deploy", "p", "uat"),
            ("deploy", "p", "prod"),
        ]

    async def test_a_step_from_an_earlier_merge_does_not_count(self):
        """The task merged, landed, and merged again: the new merge is not deployed."""
        merges = InMemoryMergeRequestStore()
        await merges.save(merged_request("t1"))
        landings = Landings(config_for=lambda project: UAT_AND_LIVE, merges=merges)
        for step in ("done", "merged", "uat", "live"):
            await landings.steps.add(
                StepEvent("p", "t1", step, 0, "2026-11-01T00:00:00Z", "T0")
            )
        done = task_model.Task(id="t1", title="t", project="p", status="built")
        assert await landings.landing_of(done) == {
            "status": "merged",
            "envs": {"uat": "not_yet", "live": "not_yet"},
        }

    async def test_landing_of_reads_the_merged_request(self):
        merges = InMemoryMergeRequestStore()
        await merges.save(merged_request("t1"))
        landings = Landings(config_for=lambda project: UAT_AND_LIVE, merges=merges)
        done = task_model.Task(id="t1", title="t", project="p", status="built")
        bare = task_model.Task(id="t2", title="t", project="p", status="built")
        assert await landings.landing_of(done) == {
            "status": "merged",
            "envs": {"uat": "not_yet", "live": "not_yet"},
        }
        assert await landings.landing_of(bare) == {"status": "done", "envs": {}}


class TestLandingOf:
    """A task's landing as the wire carries it: the status, and each env's state."""

    async def landing(self, status="built", prs=(7,), stored=None):
        landings = Landings(config_for=lambda project: UAT_AND_LIVE)
        if stored is not None:
            await landings.prs.write(stored)
        task = task_model.Task(
            id="t1",
            title="t",
            project="p",
            status=status,
            prs=[task_model.LinkedPr(n) for n in prs],
        )
        return await landings.landing_of(task)

    async def test_a_task_not_built_has_none(self):
        assert await self.landing(status="in-progress", stored=pr()) is None

    async def test_a_done_task_with_no_pr_has_nothing_to_land(self):
        assert await self.landing(prs=()) == {"status": "done", "envs": {}}

    async def test_an_unmerged_pr_is_not_yet_everywhere(self):
        landing = await self.landing(stored=replace(pr(), merged_at=""))
        assert landing == {
            "status": "done",
            "envs": {"uat": "not_yet", "live": "not_yet"},
        }

    async def test_a_merged_pr_reports_each_env_it_was_read_for(self):
        landing = await self.landing(stored=pr(uat=LANDED))
        assert landing == {
            "status": "uat",
            "envs": {"uat": "landed", "live": "unknown"},
        }


class TestProjectConfig:
    def test_a_broken_config_reads_as_the_default(self, tmp_path):
        main = tmp_path / "p" / "_main"
        main.mkdir(parents=True)
        (main / ".maelstrom.yaml").write_text("deploy: [this is not a map\n")
        assert project_config(tmp_path, "p") == MaelstromConfig()

    def test_a_project_s_deploy_block_is_read(self, tmp_path):
        main = tmp_path / "p" / "_main"
        main.mkdir(parents=True)
        (main / ".maelstrom.yaml").write_text(
            "deploy:\n  environments:\n    live: production\n"
        )
        assert project_config(tmp_path, "p").deploy_environments == {
            "live": "production"
        }


@pytest.mark.parametrize(
    ("status", "tracked", "post_merge", "config", "moves"),
    [
        ("built", True, "", NO_DEPLOY, True),
        ("built", False, "", UAT_AND_LIVE, False),
        ("merged", True, "", UAT_AND_LIVE, True),
        ("merged", True, "", NO_DEPLOY, False),
        ("merged", True, "Run the backfill", UAT_AND_LIVE, False),
        ("in-progress", True, "", UAT_AND_LIVE, False),
        ("published", True, "", UAT_AND_LIVE, False),
    ],
)
def test_can_move_names_a_task_the_sync_can_still_move(
    status, tracked, post_merge, config, moves
):
    assert can_move(status, tracked, post_merge, config) is moves
