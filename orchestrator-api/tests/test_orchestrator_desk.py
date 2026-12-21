"""The desk: which tasks the user has put on the canvas.

Pure table maths. Every function returns a new table, so the caller decides
when a change is published and saved.
"""

import pytest

from mael_orchestrator.desk import (
    active_branches,
    add,
    desk_id_for_agent,
    desk_id_for_task,
    drop_unknown_agents,
    live_cards,
    prune,
    remove,
    split_desk_id,
    task_ids,
)

NOW = "2026-09-04T09:00:00Z"
LATER = "2026-09-05T09:00:00Z"


TASK_1 = "task:a/1"
TASK_2 = "task:a/2"


def test_add_puts_an_entry_on_the_desk_with_the_time_it_arrived():
    assert add({}, "task:askastro/2026-06-11.1", NOW) == {
        "task:askastro/2026-06-11.1": {
            "id": "task:askastro/2026-06-11.1",
            "addedAt": NOW,
        }
    }


def test_add_is_idempotent_and_keeps_the_first_time():
    once = add({}, TASK_1, NOW)
    assert add(once, TASK_1, LATER) == once


def test_add_does_not_mutate_the_table_it_is_given():
    table = {}
    add(table, TASK_1, NOW)
    assert table == {}


def test_remove_takes_an_entry_off_the_desk():
    assert remove(add({}, TASK_1, NOW), TASK_1) == {}


def test_remove_raises_for_an_entry_that_is_not_on_the_desk():
    with pytest.raises(KeyError):
        remove({}, TASK_1)


def test_remove_does_not_mutate_the_table_it_is_given():
    table = add({}, TASK_1, NOW)
    remove(table, TASK_1)
    assert TASK_1 in table


def test_prune_drops_entries_for_tasks_that_are_gone():
    table = add(add({}, TASK_1, NOW), TASK_2, NOW)
    assert prune(table, {"a/2"}, ["a"]) == {TASK_2: {"id": TASK_2, "addedAt": NOW}}


def test_prune_keeps_the_entries_of_a_project_the_reading_missed():
    """A project the scan did not see said nothing about its tasks."""
    table = add(add({}, TASK_1, NOW), "task:b/1", NOW)
    assert prune(table, {"a/1"}, ["a"]) == table


def test_prune_does_not_mutate_the_table_it_is_given():
    table = add({}, TASK_1, NOW)
    prune(table, set(), ["a"])
    assert TASK_1 in table


def test_prune_never_drops_a_free_agent_entry():
    """Nothing removes an agent from the world, so the entry always draws."""
    table = add({}, "agent:ag-1", NOW)
    assert prune(table, set(), ["a"]) == table


class TestDropUnknownAgents:
    """The load-time rule: an entry naming an agent the world lost is dropped."""

    def test_drops_an_agent_entry_the_world_has_no_agent_for(self):
        table = add({}, "agent:gone", NOW)
        assert drop_unknown_agents(table, set()) == {}

    def test_keeps_an_agent_entry_whose_agent_is_in_the_world(self):
        table = add({}, "agent:ag1", NOW)
        assert drop_unknown_agents(table, {"ag1"}) == table

    def test_keeps_every_task_entry_whatever_the_agents_are(self):
        table = add({}, TASK_1, NOW)
        assert drop_unknown_agents(table, set()) == table

    def test_does_not_mutate_the_table_it_is_given(self):
        table = add({}, "agent:gone", NOW)
        drop_unknown_agents(table, set())
        assert "agent:gone" in table


class TestDeskIds:
    """The prefixed id scheme: a desk entry names a task or a free agent."""

    def test_a_task_desk_id_carries_the_task_prefix(self):
        assert desk_id_for_task("a/1") == "task:a/1"

    def test_an_agent_desk_id_carries_the_agent_prefix(self):
        assert desk_id_for_agent("ag-1") == "agent:ag-1"

    def test_split_gives_back_the_kind_and_the_id(self):
        assert split_desk_id("task:a/1") == ("task", "a/1")
        assert split_desk_id("agent:ag-1") == ("agent", "ag-1")

    def test_split_raises_for_an_id_with_no_kind(self):
        with pytest.raises(ValueError):
            split_desk_id("a/1")

    def test_split_raises_for_an_unknown_kind(self):
        with pytest.raises(ValueError):
            split_desk_id("worktree:a-alpha")


class TestActiveBranches:
    """Which branches are worth asking GitHub about.

    GitHub charges by node count and the budget refills hourly, so the poll
    asks only about branches someone is working on. What counts is an agent on
    the desk: the desk is what the user put on the canvas, and it is kept by
    the task and agent polls, neither of which reads GitHub.
    """

    def _worktree(self, wt_id, branch, *, path="/p/alpha", pr_state="ready"):
        return {"id": wt_id, "path": path, "branch": branch, "prState": pr_state}

    def _agent(
        self,
        agent_id,
        *,
        worktree_id="w1",
        cwd="/p/alpha",
        task_id="",
        parent="",
        state="idle",
    ):
        """An agent row as the world holds it, keyed by agent id.

        ``task_id`` is how a task reaches its own agent: the world keys agents
        by their own id, and a launch pins the task it runs on the agent.
        ``parent`` and ``state`` carry the two facts that decide which agent a
        task with several of them resolves to.
        """
        return {
            "id": agent_id,
            "worktreeId": worktree_id,
            "cwd": cwd,
            "taskId": task_id,
            "parent": parent,
            "state": state,
        }

    def test_a_desk_agents_branch_is_asked_about(self):
        table = add({}, desk_id_for_agent("a1"), NOW)
        branches = active_branches(
            table,
            agents={"a1": self._agent("a1")},
            worktrees={"w1": self._worktree("w1", "feat/orders")},
            tasks={},
        )
        assert branches == {"feat/orders"}

    def test_a_branch_with_nobody_at_it_is_not_asked_about(self):
        """The whole point: a project nobody is working on costs nothing."""
        branches = active_branches(
            {},
            agents={"a1": self._agent("a1")},
            worktrees={"w1": self._worktree("w1", "feat/orders")},
            tasks={},
        )
        assert branches == set()

    def test_a_new_worktree_is_asked_about_through_its_cwd(self):
        """An agent links to its worktree through the worktrees table a
        previous poll built, so a brand-new worktree has no `worktreeId` yet.
        Dropping it would skip the branch that just started work — the one case
        that matters most."""
        table = add({}, desk_id_for_agent("a1"), NOW)
        branches = active_branches(
            table,
            agents={"a1": self._agent("a1", worktree_id="", cwd="/p/bravo")},
            worktrees={"w2": self._worktree("w2", "feat/new", path="/p/bravo")},
            tasks={},
        )
        assert branches == {"feat/new"}

    def test_a_desk_tasks_branch_is_asked_about(self):
        """A task on the desk names its branch in the notebook, which the task
        poll reads. No agent has to be running yet."""
        table = add({}, desk_id_for_task("a/1"), NOW)
        branches = active_branches(
            table,
            agents={},
            worktrees={},
            tasks={"a/1": {"id": "a/1", "branch": "feat/planned"}},
        )
        assert branches == {"feat/planned"}

    def test_a_task_is_asked_about_where_its_agent_actually_works(self):
        """A task that recorded no branch is given a generated one, so the name
        in the notebook is a guess. The node draws the worktree its agent runs
        in, so a guess that missed would leave the row asking about one branch
        and drawing another — and the PR chip would never appear.

        Both are asked about: the guess costs nothing when it was right.
        """
        table = add({}, desk_id_for_task("a/1"), NOW)
        branches = active_branches(
            table,
            agents={"ag-7": self._agent("ag-7", worktree_id="w1", task_id="a/1")},
            worktrees={"w1": self._worktree("w1", "fix/real-branch")},
            tasks={"a/1": {"id": "a/1", "branch": "task/a.1"}},
        )
        assert branches == {"task/a.1", "fix/real-branch"}

    def test_a_relaunched_task_asks_about_the_agent_running_now(self):
        """An exited agent stays in the world, and a second launch mints a new
        id rather than reusing it — so a task can carry two. Taking whichever
        sorts last would ask about the worktree the old one ran in and miss the
        branch being worked on now, which is this whole rule's failure mode."""
        table = add({}, desk_id_for_task("a/1"), NOW)
        old = self._agent("old", worktree_id="w1", task_id="a/1", state="exited")
        new = self._agent("new", worktree_id="w2", task_id="a/1", state="processing")
        worktrees = {
            "w1": self._worktree("w1", "fix/abandoned"),
            "w2": self._worktree("w2", "fix/live", path="/p/bravo"),
        }
        # Both orders: the live agent wins by the rule, never by dict order.
        for agents in (
            {"old": old, "new": new},
            {"new": new, "old": old},
        ):
            branches = active_branches(
                table,
                agents=agents,
                worktrees=worktrees,
                tasks={"a/1": {"id": "a/1", "branch": "task/a.1"}},
            )
            assert "fix/live" in branches

    def test_a_subagent_does_not_stand_in_for_its_parent(self):
        """A subagent carries its parent's task, so it would otherwise displace
        the parent as the task's agent. It runs in the parent's worktree, so
        the branch it gives is never news."""
        table = add({}, desk_id_for_task("a/1"), NOW)
        branches = active_branches(
            table,
            agents={
                "ag-7": self._agent("ag-7", worktree_id="w1", task_id="a/1"),
                "ag-7.1": self._agent(
                    "ag-7.1", worktree_id="w2", task_id="a/1", parent="ag-7"
                ),
            },
            worktrees={
                "w1": self._worktree("w1", "fix/real-branch"),
                "w2": self._worktree("w2", "fix/not-a-branch", path="/p/bravo"),
            },
            tasks={"a/1": {"id": "a/1", "branch": "task/a.1"}},
        )
        assert branches == {"task/a.1", "fix/real-branch"}

    def test_a_tasks_new_worktree_is_reached_through_its_cwd_too(self):
        """The same gap as for a free agent: between a worktree appearing and
        the agent poll relinking it, `worktreeId` is empty and only `cwd`
        names the branch that just started work."""
        table = add({}, desk_id_for_task("a/1"), NOW)
        branches = active_branches(
            table,
            agents={
                "ag-7": self._agent(
                    "ag-7", worktree_id="", cwd="/p/bravo", task_id="a/1"
                )
            },
            worktrees={"w2": self._worktree("w2", "feat/new", path="/p/bravo")},
            tasks={"a/1": {"id": "a/1", "branch": "task/a.1"}},
        )
        assert branches == {"task/a.1", "feat/new"}


def test_task_ids_names_each_task_on_the_desk_and_no_agent():
    table = add(add(add({}, TASK_1, NOW), "agent:a1", NOW), TASK_2, NOW)
    assert task_ids(table) == ["a/1", "a/2"]


def _place(wt_id, branch, *, closed=False, project="a"):
    return {
        "id": wt_id,
        "project": project,
        "path": f"/p/{wt_id}",
        "branch": branch,
        "isClosed": closed,
    }


def _runs(agent_id, worktree_id, *, task_id="", state="idle", cwd=""):
    return {
        "id": agent_id,
        "worktreeId": worktree_id,
        "cwd": cwd,
        "taskId": task_id,
        "parent": "",
        "state": state,
    }


def _task(status="in-progress", *, done=False, branch="feat/one"):
    return {"project": "a", "branch": branch, "status": status, "done": done}


ALPHA_ONE = _place("alpha", "feat/one")
BRAVO_TWO = _place("bravo", "feat/two")


@pytest.mark.parametrize(
    ("card", "agents", "worktrees", "task", "expected"),
    [
        pytest.param(
            TASK_1,
            [_runs("x", "bravo", task_id="a/1")],
            [ALPHA_ONE, BRAVO_TWO],
            _task(),
            "bravo",
            id="a task by its agent",
        ),
        pytest.param(
            TASK_1,
            [
                _runs("old", "alpha", task_id="a/1", state="exited"),
                _runs("new", "bravo", task_id="a/1"),
            ],
            [ALPHA_ONE, BRAVO_TWO],
            _task(),
            "bravo",
            id="a live agent over an exited one",
        ),
        pytest.param(
            TASK_1,
            [],
            [ALPHA_ONE, BRAVO_TWO],
            _task(),
            "alpha",
            id="a task by its branch",
        ),
        pytest.param(
            TASK_1,
            [],
            [_place("other", "feat/one", project="b"), ALPHA_ONE],
            _task(),
            "alpha",
            id="another project has the same branch",
        ),
        pytest.param(
            TASK_1,
            [_runs("x", "bravo", task_id="a/1", state="exited")],
            [ALPHA_ONE, _place("bravo", "", closed=True)],
            _task(),
            "alpha",
            id="the agent's worktree is closed",
        ),
        pytest.param(
            TASK_1,
            [],
            [ALPHA_ONE],
            _task(branch=""),
            None,
            id="a task with no branch",
        ),
        pytest.param(
            "agent:x",
            [_runs("x", "alpha")],
            [ALPHA_ONE],
            None,
            "alpha",
            id="a free agent",
        ),
        pytest.param(
            "agent:x",
            [_runs("x", "", cwd="/p/alpha")],
            [ALPHA_ONE],
            None,
            "alpha",
            id="an agent not yet linked, by its cwd",
        ),
        pytest.param(
            TASK_1,
            [_runs("x", "alpha", task_id="a/1")],
            [ALPHA_ONE],
            _task("merged", done=True),
            None,
            id="a done task",
        ),
        pytest.param(
            TASK_1,
            [_runs("x", "alpha", task_id="a/1")],
            [ALPHA_ONE],
            _task("cancelled"),
            None,
            id="a cancelled task",
        ),
    ],
)
def test_a_live_card_is_placed_on_a_worktree(card, agents, worktrees, task, expected):
    placed = live_cards(
        add({}, card, NOW),
        agents={a["id"]: a for a in agents},
        worktrees={w["id"]: w for w in worktrees},
        tasks={"a/1": task} if task else {},
    )
    assert placed == ({expected: frozenset({card})} if expected else {})


@pytest.mark.parametrize(
    ("worktree", "tasks", "kept"),
    [
        pytest.param(_place("alpha", ""), {"a/1": _task()}, True, id="mid-rebase"),
        pytest.param(ALPHA_ONE, {}, True, id="the task is not in the world"),
        pytest.param(
            _place("alpha", "feat/other"), {"a/1": _task()}, False, id="a new branch"
        ),
        pytest.param(
            _place("alpha", "", closed=True), {"a/1": _task()}, False, id="closed"
        ),
    ],
)
def test_a_card_that_nothing_places_for_a_moment_keeps_its_worktree(
    worktree, tasks, kept
):
    last = {"alpha": frozenset({TASK_1})}
    placed = live_cards(
        add({}, TASK_1, NOW),
        agents={},
        worktrees={"alpha": worktree},
        tasks=tasks,
        last=last,
    )
    assert placed == (last if kept else {})
