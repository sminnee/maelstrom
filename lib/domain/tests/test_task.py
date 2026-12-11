"""Tests for the task notebook core model, against an InMemoryTaskTable."""

import pytest

from mael_domain import task as model
from mael_domain.task import LinkedPr, Task
from mael_domain.task_table import InMemoryTaskTable

# --- a recording store to assert mutation counts/messages ---


NOW = "2026-06-08T12:00:00+00:00"
NOW2 = "2026-06-09T12:00:00+00:00"

# Both id orders for a pair of tasks: order comes from ``created``, so the
# older task must win whichever way the two ids sort.
BOTH_ID_ORDERS = pytest.mark.parametrize(
    ("older_id", "newer_id"), [("aaaa", "zzzz"), ("zzzz", "aaaa")]
)


# --- frontmatter round-trip ---


class TestRoundTrip:
    def test_basic_round_trip(self):
        t = Task(
            id="2026-06-08.1",
            title="Hello world",
            project="maelstrom",
            command="claude",
            mode="normal",
            parent="",
            follows=["2026-06-08.2", "2026-06-08.3"],
            created=NOW,
            updated=NOW,
            content="Some content.",
            log="- did the thing",
            status="todo",
        )
        text = t.to_markdown()
        back = Task.from_markdown(text, status="todo")
        assert back == t

    def test_all_frontmatter_keys_emitted(self):
        t = Task(id="x", title="t", project="p")
        text = t.to_markdown()
        for key in model.FRONTMATTER_KEYS:
            assert f"\n{key}:" in "\n" + text

    def test_every_field_spec_maps_to_a_task_attr(self):
        # TASK_FIELDS is the single declaration the key tables derive from, so a
        # spec whose attr doesn't exist on Task would silently serialize nothing.
        t = Task(id="x", title="t", project="p")
        for f in model.TASK_FIELDS:
            assert hasattr(t, f.attr), f.key

    def test_branch_round_trips(self):
        t = Task(id="x", title="t", project="p", branch="fix/login")
        back = Task.from_markdown(t.to_markdown())
        assert back.branch == "fix/login"

    @pytest.mark.parametrize("value", ["opus", "claude-opus-5"])
    def test_model_round_trips(self, value):
        # Free-form passthrough: an alias and a full id must both survive
        # unchanged (no validation, nothing to keep in sync as models ship).
        t = Task(id="x", title="t", project="p", model=value)
        back = Task.from_markdown(t.to_markdown())
        assert back.model == value

    def test_missing_model_defaults_to_empty(self):
        # An old/hand-edited file with no ``model`` key must still load; empty
        # means "inherit the user's Claude Code default" (no --model emitted).
        text = (
            "---\n"
            'id: x\ntitle: t\nproject: p\ncommand: ""\nmode: normal\n'
            "created: c\nupdated: u\n"
            "---\n\n## Content\n\n"
        )
        assert Task.from_markdown(text).model == ""

    def test_new_fields_append_to_the_frontmatter_order(self):
        # Field order is load-bearing for stable diffs, so a new field appends.
        assert model.FRONTMATTER_KEYS[-4:] == (
            "comms",
            "prs",
            "post-merge",
            "sensitive",
        )

    def test_sensitive_round_trips(self):
        # `mael task edit` writes back what it read: a lost flag would stop the Purge.
        t = Task(id="x", title="t", project="p", sensitive=True)
        assert Task.from_markdown(t.to_markdown()).sensitive is True

    def test_comms_round_trip(self):
        # The comms a task feeds, an inline list like ``follows``.
        t = Task(id="x", title="t", project="p", comms=["c3", "c7"])
        assert Task.from_markdown(t.to_markdown()).comms == ["c3", "c7"]

    def test_execute_model_round_trips(self):
        # The model the session switches to when its plan is approved. Free-form
        # like ``model``, and kebab-case in the frontmatter.
        t = Task(id="x", title="t", project="p", execute_model="sonnet")
        back = Task.from_markdown(t.to_markdown())
        assert back.execute_model == "sonnet"

    def test_missing_execute_model_defaults_to_empty(self):
        # Empty means "no switch" -- the pre-feature behaviour. There is no
        # inheritance from ``model`` and no fallback to ``DEFAULT_MODEL``.
        text = (
            "---\n"
            'id: x\ntitle: t\nproject: p\ncommand: ""\nmode: normal\n'
            "created: c\nupdated: u\n"
            "---\n\n## Content\n\n"
        )
        assert Task.from_markdown(text).execute_model == ""

    @pytest.mark.parametrize("priority", ["critical", "high", "low"])
    def test_priority_round_trips(self, priority):
        t = Task(id="x", title="t", project="p", priority=priority)
        back = Task.from_markdown(t.to_markdown())
        assert back.priority == priority

    def test_missing_priority_defaults_to_medium(self):
        # A frontmatter block with no ``priority`` key is the back-compat case:
        # old/hand-edited files must still load and report medium.
        text = (
            "---\n"
            'id: x\ntitle: t\nproject: p\ncommand: ""\nmode: normal\n'
            "created: c\nupdated: u\n"
            "---\n\n## Content\n\n"
        )
        back = Task.from_markdown(text)
        assert back.priority == model.DEFAULT_PRIORITY == "medium"

    def test_blank_priority_defaults_to_medium(self):
        text = (
            "---\n"
            'id: x\ntitle: t\nproject: p\npriority: ""\n'
            "created: c\nupdated: u\n"
            "---\n\n## Content\n\n"
        )
        assert Task.from_markdown(text).priority == "medium"

    def test_body_line_that_looks_like_heading_preserved(self):
        # A "## Something" line inside Content that isn't a known section.
        t = Task(
            id="x",
            title="t",
            project="p",
            content="intro\n\n## Not a section\n\nmore",
        )
        back = Task.from_markdown(t.to_markdown())
        assert "## Not a section" in back.content
        assert back.content == "intro\n\n## Not a section\n\nmore"

    def test_empty_sections_round_trip(self):
        t = Task(id="x", title="t", project="p")
        back = Task.from_markdown(t.to_markdown())
        assert back.content == ""
        assert back.log == ""

    @pytest.mark.parametrize(
        ("log", "body"),
        [
            ("", "## Content\n\nc\n"),
            ("- did it", "## Content\n\nc\n\n## Log\n\n- did it\n"),
        ],
    )
    def test_the_log_heading_is_written_only_with_entries(self, log, body):
        text = Task(id="x", title="t", project="p", content="c", log=log).to_markdown()
        assert text.split("---\n\n", 1)[1] == body

    def test_an_old_steps_heading_stays_in_content(self):
        # Kept as text, so nothing under an old heading is lost silently.
        text = (
            "---\nid: x\ntitle: t\nproject: p\n---\n\n"
            "## Content\n\nc\n\n## Steps\n\n1. a\n\n## Log\n\n- l\n"
        )
        back = Task.from_markdown(text)
        assert back.content == "c\n\n## Steps\n\n1. a"
        assert back.log == "- l"

    def test_follows_scalar_coerced_to_list(self):
        text = (
            "---\n"
            'id: x\ntitle: t\nproject: p\ncommand: ""\nmode: normal\n'
            'parent: ""\nfollows: only-one\ncreated: c\nupdated: u\n'
            "---\n\n## Content\n\n"
        )
        back = Task.from_markdown(text)
        assert back.follows == ["only-one"]

    def test_follows_empty_is_list(self):
        back = Task.from_markdown(Task(id="x", title="t", project="p").to_markdown())
        assert back.follows == []

    def test_title_with_colon_round_trips(self):
        t = Task(id="x", title="feat: do thing", project="p")
        back = Task.from_markdown(t.to_markdown())
        assert back.title == "feat: do thing"

    def test_status_not_serialized(self):
        t = Task(id="x", title="t", project="p", status="in-progress")
        assert "status:" not in t.to_markdown()

    def test_lifecycle_actions_round_trip_as_kebab_keys(self):
        t = Task(
            id="x",
            title="t",
            project="p",
            pre_action="linear.in-progress",
            post_action="linear.done",
        )
        text = t.to_markdown()
        # Frontmatter keys are kebab-case; attrs are snake_case.
        assert "pre-action: linear.in-progress" in text
        assert "post-action: linear.done" in text
        assert "pre_action:" not in text
        back = Task.from_markdown(text)
        assert back.pre_action == "linear.in-progress"
        assert back.post_action == "linear.done"

    def test_missing_actions_default_to_empty(self):
        # Back-compat: a task file without the action keys parses to "".
        t = Task(id="x", title="t", project="p")
        back = Task.from_markdown(t.to_markdown())
        assert back.pre_action == ""
        assert back.post_action == ""


# --- draft files ---


class TestDraftMarkdown:
    def test_recipe_fields_round_trip(self):
        text = model.draft_markdown(
            title="Execute: demo",
            command="plan-next-step",
            mode="auto",
            model="opus",
            priority="high",
            pre_action="linear.in-progress",
            post_action="linear.done",
            content="The plan body.",
        )
        back = Task.from_markdown(text)
        assert back.title == "Execute: demo"
        assert back.command == "plan-next-step"
        assert back.mode == "auto"
        assert back.model == "opus"
        assert back.priority == "high"
        assert back.pre_action == "linear.in-progress"
        assert back.post_action == "linear.done"
        assert back.content == "The plan body."

    def test_identity_fields_are_empty(self):
        # A draft is not in the notebook: no id/project/timestamps, and no
        # follows — chain wiring happens at promote time.
        text = model.draft_markdown(title="T")
        back = Task.from_markdown(text)
        assert back.id == ""
        assert back.project == ""
        assert back.created == ""
        assert back.updated == ""
        assert back.follows == []

    def test_unset_mode_and_priority_take_defaults(self):
        back = Task.from_markdown(model.draft_markdown(title="T"))
        assert back.mode == model.DEFAULT_MODE
        assert back.priority == model.DEFAULT_PRIORITY

    def test_invalid_priority_rejected(self):
        with pytest.raises(ValueError):
            model.draft_markdown(title="T", priority="urgent")


class TestParseDraft:
    def test_parses_a_drafted_file(self):
        text = model.draft_markdown(title="T", mode="auto")
        t = model.parse_draft(text)
        assert t.title == "T"
        assert t.mode == "auto"

    def test_minimal_hand_written_draft_loads(self):
        # from_markdown tolerates missing keys, so a hand-written draft with
        # only a title still parses; unset fields take their defaults.
        t = model.parse_draft("---\ntitle: Quick fix\n---\n\n## Content\n\nBody.\n")
        assert t.title == "Quick fix"
        assert t.mode == model.DEFAULT_MODE
        assert t.content == "Body."

    def test_missing_title_raises(self):
        with pytest.raises(ValueError, match="title"):
            model.parse_draft("---\nmode: auto\n---\n\n## Content\n\nBody.\n")

    def test_bad_frontmatter_raises(self):
        with pytest.raises(ValueError):
            model.parse_draft('---\ntitle: "unclosed\n---\n\nBody.\n')


class TestPromoteChain:
    """The promote step the CLI and the orchestrator share.

    A draft set becomes one chain; ``after`` splices it in behind a task.
    """

    def _drafts(self, *titles):
        return [
            (f"{i}.md", model.draft_markdown(title=title))
            for i, title in enumerate(titles)
        ]

    async def _follows(self, store, *tasks):
        return [(await model.load(store, "p", t.id)).follows for t in tasks]

    def _draft(self, **fields):
        return ("d.md", model.draft_markdown(**fields))

    async def test_load_tasks_E10_the_task_is_what_the_draft_describes(self, store):
        draft = self._draft(
            title="Execute: demo",
            command="plan-next-step",
            mode="auto",
            model="opus",
            pre_action="linear.in-progress",
            content="The plan body.",
        )
        [task] = await model.promote_chain(store, project="p", drafts=[draft])
        loaded = await model.load(store, "p", task.id)
        assert loaded.title == "Execute: demo"
        assert loaded.command == "plan-next-step"
        assert loaded.mode == "auto"
        assert loaded.model == "opus"
        assert loaded.pre_action == "linear.in-progress"
        assert loaded.content == "The plan body."
        assert loaded.status == model.STATUS_TODO

    @pytest.mark.parametrize(
        ("override", "mode"), [("normal", "normal"), (None, "auto")]
    )
    async def test_load_tasks_E10_an_override_wins_unless_it_is_none(
        self, store, override, mode
    ):
        # The CLI passes None for a flag the user did not give.
        draft = self._draft(title="T", mode="auto")
        [task] = await model.promote_chain(
            store, project="p", drafts=[draft], overrides={"mode": override}
        )
        assert (await model.load(store, "p", task.id)).mode == mode

    @pytest.mark.parametrize(
        ("draft_parent", "override", "argument"),
        [("A", None, "B"), ("B", "A", "B"), ("", None, "A")],
        ids=["the draft's parent", "the override", "the argument"],
    )
    async def test_load_tasks_E9_a_wildcard_resolves_under_the_chain_parent(
        self, store, draft_parent, override, argument
    ):
        for parent in ("A", "B"):
            await model.create(store, project="p", title=parent, id=parent)
            await model.create(store, project="p", title="leaf", parent=parent)
        [new] = await model.promote_chain(
            store,
            project="p",
            drafts=[self._draft(title="N", parent=draft_parent)],
            parent=argument,
            overrides={"parent": override},
            follow_ends=["*"],
        )
        assert await self._follows(store, new) == [["A.1"]]

    async def test_load_tasks_E9_follows_and_follow_ends_join_without_a_repeat(
        self, store
    ):
        await model.create(store, project="p", title="A", id="A")
        leaf = await model.create(store, project="p", title="leaf", parent="A")
        other = await model.create(store, project="p", title="other")
        [new] = await model.promote_chain(
            store,
            project="p",
            drafts=self._drafts("N"),
            parent="A",
            follows=[other.id, leaf.id],
            follow_ends=["*"],
        )
        assert await self._follows(store, new) == [[other.id, leaf.id]]

    async def test_load_tasks_E6_a_planner_with_no_followers_heads_the_chain(
        self, store
    ):
        planner = await model.create(store, project="p", title="P")
        n1, n2 = await model.promote_chain(
            store,
            project="p",
            drafts=self._drafts("N1", "N2"),
            after=planner.id,
        )
        assert await self._follows(store, n1, n2) == [[planner.id], [n1.id]]
        assert [t.title for t in (n1, n2)] == ["N1", "N2"]

    async def test_load_tasks_E7_followers_of_the_planner_move_behind_the_new_tasks(
        self, store
    ):
        a = await model.create(store, project="p", title="A")
        p = await model.create(store, project="p", title="P", follows=[a.id])
        c = await model.create(store, project="p", title="C", follows=[p.id])
        n1, n2 = await model.promote_chain(
            store, project="p", drafts=self._drafts("N1", "N2"), after=p.id
        )
        # A -> P -> N1 -> N2 -> C
        assert await self._follows(store, p, n1, n2, c) == [
            [a.id],
            [p.id],
            [n1.id],
            [n2.id],
        ]

    async def test_load_tasks_E7_a_done_follower_stays_and_other_follows_stay(
        self, store
    ):
        p = await model.create(store, project="p", title="P")
        x = await model.create(store, project="p", title="X")
        c1 = await model.create(store, project="p", title="C1", follows=[p.id])
        c2 = await model.create(store, project="p", title="C2", follows=[p.id, x.id])
        # A follower that already ran stays as history recorded it.
        ran = await model.create(store, project="p", title="Ran", follows=[p.id])
        await model.move(store, "p", ran.id, model.STATUS_DONE)
        _, n2 = await model.promote_chain(
            store, project="p", drafts=self._drafts("N1", "N2"), after=p.id
        )
        assert await self._follows(store, c1, c2, ran) == [
            [n2.id],
            [n2.id, x.id],
            [p.id],
        ]

    async def test_load_tasks_E6_named_follows_win_over_after(self, store):
        p = await model.create(store, project="p", title="P")
        x = await model.create(store, project="p", title="X")
        c = await model.create(store, project="p", title="C", follows=[p.id])
        [n1] = await model.promote_chain(
            store,
            project="p",
            drafts=self._drafts("N1"),
            follows=[x.id],
            after=p.id,
        )
        assert await self._follows(store, n1, c) == [[x.id], [p.id]]

    async def test_load_tasks_E6_no_after_follows_nothing(self, store):
        [n1] = await model.promote_chain(store, project="p", drafts=self._drafts("N1"))
        assert n1.follows == []

    @pytest.mark.parametrize("after", ["other-project", "missing", "../x"])
    async def test_an_after_that_names_no_task_here_is_ignored(self, store, after):
        # A session's $MAEL_TASK_ID names a task in its own project only.
        other = await model.create(store, project="q", title="Q")
        after = other.id if after == "other-project" else after
        [n1] = await model.promote_chain(
            store, project="p", drafts=self._drafts("N1"), after=after
        )
        assert n1.follows == []

    async def test_task_I2_priority_a_refused_load_override_names_no_file(self, store):
        # The flag is at fault, not the draft the user would go and edit.
        with pytest.raises(ValueError) as caught:
            await model.promote_chain(
                store,
                project="p",
                drafts=self._drafts("N1"),
                overrides={"priority": "urgnet"},
            )
        assert "urgnet" in str(caught.value)
        assert "0.md" not in str(caught.value)

    async def test_load_tasks_E4_a_bad_draft_creates_nothing_and_moves_nothing(
        self, store
    ):
        p = await model.create(store, project="p", title="P")
        c = await model.create(store, project="p", title="C", follows=[p.id])
        good, _ = self._drafts("N1", "N2")
        bad = ("1.md", '---\ntitle: "unclosed\n---\n\nBody.\n')
        with pytest.raises(ValueError, match="1.md"):
            await model.promote_chain(
                store, project="p", drafts=[good, bad], after=p.id
            )
        assert [t.id for t in await model.list_tasks(store, project="p")] == [
            p.id,
            c.id,
        ]
        assert (await model.load(store, "p", c.id)).follows == [p.id]


# --- id allocation ---


class TestIdAllocation:
    async def test_create_task_E4_id_with_no_parent_is_not_a_child_id(self, store):
        t = await model.create(store, project="p", title="a", now=NOW)
        assert "." not in t.id

    async def test_create_task_E4_id_skips_a_taken_id(self, store):
        await model.create(store, project="p", title="first", id="k3f9", now=NOW)
        draws = iter(["k3f9", "x7q2"])
        id = await model.allocate_orphan_id(store, "p", draw=lambda: next(draws))
        assert id == "x7q2"

    @pytest.mark.parametrize("misread", ["0123", "0x1f", "true", "null", "1234"])
    async def test_create_task_E4_id_skips_one_that_yaml_misreads(self, store, misread):
        # A task draft passes ``parent:`` and ``follow:`` through YAML, which
        # reads ``0123`` as 83 and ``true`` as a bool.
        draws = iter([misread, "x7q2"])
        id = await model.allocate_orphan_id(store, "p", draw=lambda: next(draws))
        assert id == "x7q2"

    async def test_create_task_E4_id_is_free_in_another_project(self, store):
        await model.create(store, project="other", title="a", id="k3f9", now=NOW)
        assert await model.allocate_orphan_id(store, "p", draw=lambda: "k3f9") == "k3f9"

    async def test_create_task_E4_id_of_the_first_child(self, store):
        parent = await model.create(store, project="p", title="a", now=NOW)
        child = await model.create(
            store, project="p", title="b", parent=parent.id, now=NOW
        )
        assert child.id == f"{parent.id}.1"

    async def test_create_task_E4_id_each_parent_has_its_own_counter(self, store):
        p = await model.create(store, project="p", title="a", now=NOW)
        c1 = await model.create(store, project="p", title="b", parent=p.id, now=NOW)
        c2 = await model.create(store, project="p", title="c", parent=p.id, now=NOW)
        assert c2.id == f"{p.id}.2"
        # A grandchild under c1 starts its own counter at 1.
        gc = await model.create(store, project="p", title="d", parent=c1.id, now=NOW)
        assert gc.id == f"{c1.id}.1"
        # Adding the grandchild did not bump the direct-child counter.
        c3 = await model.create(store, project="p", title="e", parent=p.id, now=NOW)
        assert c3.id == f"{p.id}.3"


# --- follow_end_leaves ---


class TestFollowEndLeaves:
    async def test_no_followers_returns_self(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        assert await model.follow_end_leaves(store, "p", a.id) == [a.id]

    async def test_linear_chain(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        c = await model.create(store, project="p", title="c", follows=[b.id], now=NOW)
        assert await model.follow_end_leaves(store, "p", a.id) == [c.id]

    async def test_branched_chain(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        c = await model.create(store, project="p", title="c", follows=[a.id], now=NOW)
        assert await model.follow_end_leaves(store, "p", a.id) == sorted([b.id, c.id])

    async def test_cycle_safe(self, store):
        # Construct a cycle manually: a follows b, b follows a.
        a = Task(
            id="a", title="a", project="p", follows=["b"], created=NOW, updated=NOW
        )
        b = Task(
            id="b", title="b", project="p", follows=["a"], created=NOW, updated=NOW
        )
        await store.save(a)
        await store.save(b)
        # Should terminate; both nodes are part of the cycle so no leaves emerge.
        result = await model.follow_end_leaves(store, "p", "a")
        assert result == []  # cycle, no terminal leaf


# --- child_chain_leaves ---


class TestChildChainLeaves:
    async def test_no_children_is_empty(self, store):
        assert await model.child_chain_leaves(store, "p", "linear.X") == []

    async def test_single_child_is_leaf(self, store):
        a = await model.create(
            store, project="p", title="a", parent="linear.X", now=NOW
        )
        assert await model.child_chain_leaves(store, "p", "linear.X") == [a.id]

    async def test_chained_children_only_tail_is_leaf(self, store):
        a = await model.create(
            store, project="p", title="a", parent="linear.X", now=NOW
        )
        b = await model.create(
            store, project="p", title="b", parent="linear.X", follows=[a.id], now=NOW
        )
        # b follows a, so only b is the end of the sibling chain.
        assert await model.child_chain_leaves(store, "p", "linear.X") == [b.id]

    async def test_branched_children_multiple_leaves(self, store):
        a = await model.create(
            store, project="p", title="a", parent="linear.X", now=NOW
        )
        b = await model.create(
            store, project="p", title="b", parent="linear.X", follows=[a.id], now=NOW
        )
        c = await model.create(
            store, project="p", title="c", parent="linear.X", follows=[a.id], now=NOW
        )
        # b and c both follow a; neither is followed -> both are leaves.
        assert await model.child_chain_leaves(store, "p", "linear.X") == sorted(
            [b.id, c.id]
        )

    async def test_ignores_other_parents(self, store):
        mine = await model.create(
            store, project="p", title="m", parent="linear.X", now=NOW
        )
        await model.create(
            store, project="p", title="other", parent="linear.Y", now=NOW
        )
        assert await model.child_chain_leaves(store, "p", "linear.X") == [mine.id]


# --- next_follower / running_follower ---


class TestNextFollower:
    async def test_linear_chain_returns_follower(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        nxt = await model.next_follower(store, "p", a.id)
        assert nxt is not None and nxt.id == b.id

    async def test_follower_not_actionable_returns_none(self, store):
        # b follows a and a second dep that is still todo -> not actionable.
        a = await model.create(store, project="p", title="a", now=NOW)
        dep2 = await model.create(store, project="p", title="dep2", now=NOW)
        await model.create(
            store, project="p", title="b", follows=[a.id, dep2.id], now=NOW
        )
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        assert await model.next_follower(store, "p", a.id) is None

    async def test_a_follower_in_another_project_is_not_launched(self, store):
        """``mael task done`` launches nothing in another project's worktree."""
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(
            store, project="q", title="b", follows=[f"p/{a.id}"], now=NOW
        )
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        assert await model.next_follower(store, "p", a.id) is None
        await model.move(store, "q", b.id, model.STATUS_IN_PROGRESS, now=NOW2)
        assert await model.running_follower(store, "p", a.id) is None

    async def test_nothing_follows_returns_none(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.create(store, project="p", title="b", now=NOW)
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        assert await model.next_follower(store, "p", a.id) is None

    @BOTH_ID_ORDERS
    async def test_branching_returns_oldest_first(self, store, older_id, newer_id):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.create(
            store, project="p", title="c", id=newer_id, follows=[a.id], now=NOW2
        )
        await model.create(
            store, project="p", title="b", id=older_id, follows=[a.id], now=NOW
        )
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        nxt = await model.next_follower(store, "p", a.id)
        assert nxt is not None and nxt.id == older_id

    async def test_non_todo_follower_excluded(self, store):
        # A follower already in-progress is not a todo, so next_follower skips it.
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        await model.move(store, "p", b.id, model.STATUS_IN_PROGRESS, now=NOW2)
        assert await model.next_follower(store, "p", a.id) is None


class TestRunningFollower:
    async def test_returns_in_progress_follower(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        await model.move(store, "p", b.id, model.STATUS_IN_PROGRESS, now=NOW2)
        running = await model.running_follower(store, "p", a.id)
        assert running is not None and running.id == b.id

    async def test_todo_follower_not_returned(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        assert await model.running_follower(store, "p", a.id) is None

    async def test_unrelated_in_progress_not_returned(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        other = await model.create(store, project="p", title="other", now=NOW)
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        await model.move(store, "p", other.id, model.STATUS_IN_PROGRESS, now=NOW2)
        assert await model.running_follower(store, "p", a.id) is None

    @BOTH_ID_ORDERS
    async def test_branching_returns_oldest_first(self, store, older_id, newer_id):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.create(
            store, project="p", title="c", id=newer_id, follows=[a.id], now=NOW2
        )
        await model.create(
            store, project="p", title="b", id=older_id, follows=[a.id], now=NOW
        )
        await model.move(store, "p", a.id, model.STATUS_DONE, now=NOW2)
        await model.move(store, "p", older_id, model.STATUS_IN_PROGRESS, now=NOW2)
        await model.move(store, "p", newer_id, model.STATUS_IN_PROGRESS, now=NOW2)
        running = await model.running_follower(store, "p", a.id)
        assert running is not None and running.id == older_id


# --- is_actionable / terminal ---


class TestActionable:
    async def test_no_deps_is_actionable(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        assert await model.is_actionable(await model.load(store, "p", a.id), store)

    async def test_blocked_by_undone_dep(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        assert not await model.is_actionable(await model.load(store, "p", b.id), store)

    async def test_unblocked_when_dep_done(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", a.id, "done", now=NOW)
        assert await model.is_actionable(await model.load(store, "p", b.id), store)

    @pytest.mark.parametrize(
        ("status", "released"),
        [
            ("in-progress", False),
            ("built", True),
            ("merged", True),
            ("published", True),
            ("cancelled", False),
        ],
    )
    async def test_a_follower_waits_until_the_dep_s_build_ends(
        self, store, status, released
    ):
        # Post-merge work does not matter: the build ends at built.
        a = await model.create(
            store, project="p", title="a", post_merge="Check the deploy.", now=NOW
        )
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", a.id, status, now=NOW)
        b_now = await model.load(store, "p", b.id)
        assert await model.is_actionable(b_now, store) is released

    async def test_blocked_by_undone_dep_in_another_project(self, store):
        a = await model.create(store, project="q", title="a", now=NOW)
        b = await model.create(
            store, project="p", title="b", follows=[f"q/{a.id}"], now=NOW
        )
        assert not await model.is_actionable(await model.load(store, "p", b.id), store)
        await model.move(store, "q", a.id, "done", now=NOW)
        assert await model.is_actionable(await model.load(store, "p", b.id), store)

    async def test_a_bare_dep_reads_the_task_s_own_project(self, store):
        """A done task with the same id in another project does not unblock it."""
        a = await model.create(store, project="p", title="a", id="x", now=NOW)
        await model.create(store, project="q", title="a", id="x", now=NOW)
        await model.move(store, "q", "x", "done", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        assert not await model.is_actionable(await model.load(store, "p", b.id), store)

    async def test_terminal_not_actionable(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.move(store, "p", a.id, "done", now=NOW)
        assert not await model.is_actionable(await model.load(store, "p", a.id), store)
        await model.move(store, "p", a.id, "cancelled", now=NOW)
        assert not await model.is_actionable(await model.load(store, "p", a.id), store)


class TestCanStartNewSession:
    """A New session may reopen a done task, and nothing else that is shut."""

    async def test_a_done_task_takes_a_new_session(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.move(store, "p", a.id, "done", now=NOW)
        loaded = await model.load(store, "p", a.id)
        assert await model.can_start_new_session(loaded, store)
        assert loaded.status == "merged"

    async def test_a_cancelled_task_does_not(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.move(store, "p", a.id, "cancelled", now=NOW)
        loaded = await model.load(store, "p", a.id)
        assert not await model.can_start_new_session(loaded, store)

    async def test_a_done_task_that_follows_unfinished_work_does_not(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", b.id, "done", now=NOW)
        loaded = await model.load(store, "p", b.id)
        assert not await model.can_start_new_session(loaded, store)


# --- status moves ---


class TestMove:
    async def test_set_task_status_E2_the_same_status_changes_nothing(self, store):
        t = await model.create(store, project="p", title="hi", now=NOW)
        await model.move(store, "p", t.id, "todo", now=NOW2)
        assert (await model.load(store, "p", t.id)).updated == NOW

    async def test_set_task_status_E1_a_move_changes_the_status(self, store):
        """Status is a column, so a move is an update rather than a relocation."""
        a = await model.create(store, project="p", title="a", now=NOW)
        assert (await model.load(store, "p", a.id)).status == "todo"
        await model.move(
            store, "p", a.id, "in-progress", now="2026-06-09T00:00:00+00:00"
        )
        assert (await model.load(store, "p", a.id)).status == "in-progress"
        assert [t.id for t in await model.list_tasks(store, project="p")] == [a.id]

    async def test_task_I5_a_move_sets_updated_and_keeps_created(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        moved = await model.move(
            store, "p", a.id, "in-progress", now="2026-06-09T00:00:00+00:00"
        )
        assert moved.updated == "2026-06-09T00:00:00+00:00"
        assert moved.created == NOW

    @pytest.mark.parametrize(
        ("post_merge", "resolved"), [("", "merged"), ("Check the deploy.", "published")]
    )
    async def test_set_task_status_E1_done_moves_to_the_done_status_of_the_task(
        self, store, post_merge, resolved
    ):
        a = await model.create(
            store, project="p", title="a", post_merge=post_merge, now=NOW
        )
        moved = await model.move(store, "p", a.id, "done", now=NOW)
        assert moved.status == resolved
        assert model.is_done(moved)

    async def test_set_task_status_E1_done_leaves_a_published_task_published(
        self, store
    ):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.move(store, "p", a.id, "published", now=NOW)
        moved = await model.move(store, "p", a.id, "done", now=NOW2)
        assert (moved.status, moved.updated) == ("published", NOW)

    async def test_task_I2_status_a_move_refuses_an_unknown_value(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        with pytest.raises(ValueError):
            await model.move(store, "p", a.id, "bogus", now=NOW)


class TestRegisterPr:
    """A task's **Registered PR**: what put a PR on its card."""

    async def test_register_then_read_back(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.register_pr(
            store, "p", a.id, 118, "https://github.com/o/r/pull/118", now=NOW2
        )
        back = await model.load(store, "p", a.id)
        assert back.prs == [LinkedPr(118, "https://github.com/o/r/pull/118")]
        assert back.updated == NOW2

    async def test_a_later_registration_appends(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "https://x/pull/1", now=NOW)
        await model.register_pr(store, "p", a.id, 2, "https://x/pull/2", now=NOW2)
        assert [pr.number for pr in (await model.load(store, "p", a.id)).prs] == [1, 2]

    async def test_a_linked_pr_is_not_linked_twice(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "https://x/pull/1", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "https://x/pull/1", now=NOW2)
        back = await model.load(store, "p", a.id)
        assert (len(back.prs), back.updated) == (1, NOW)

    async def test_a_url_fills_in_a_link_that_has_none(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "https://x/pull/1", now=NOW2)
        back = await model.load(store, "p", a.id)
        assert back.prs == [LinkedPr(1, "https://x/pull/1")]

    async def test_register_on_a_missing_task(self, store):
        with pytest.raises(KeyError):
            await model.register_pr(store, "p", "nope", 1, "https://x/pull/1")

    async def test_withdraw_unlinks_the_newest_pr_by_default(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "https://x/pull/1", now=NOW)
        await model.register_pr(store, "p", a.id, 2, "https://x/pull/2", now=NOW)
        _, gone = await model.withdraw_pr(store, "p", a.id, now=NOW2)
        back = await model.load(store, "p", a.id)
        assert gone.number == 2
        assert ([pr.number for pr in back.prs], back.updated) == ([1], NOW2)

    async def test_withdraw_unlinks_the_named_pr(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "https://x/pull/1", now=NOW)
        await model.register_pr(store, "p", a.id, 2, "https://x/pull/2", now=NOW)
        await model.withdraw_pr(store, "p", a.id, 1, now=NOW2)
        assert [pr.number for pr in (await model.load(store, "p", a.id)).prs] == [2]

    async def test_withdraw_with_no_registered_pr_raises(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        with pytest.raises(ValueError):
            await model.withdraw_pr(store, "p", a.id, now=NOW)

    async def test_withdraw_of_a_pr_not_linked_raises(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.register_pr(store, "p", a.id, 1, "https://x/pull/1", now=NOW)
        with pytest.raises(ValueError):
            await model.withdraw_pr(store, "p", a.id, 9, now=NOW)

    def test_the_prs_round_trip_the_frontmatter(self):
        prs = [
            LinkedPr(118, "https://x/pull/118"),
            LinkedPr(120),
            LinkedPr(7, "https://x/merge-requests/7"),
        ]
        t = Task(id="x", title="t", project="p", prs=prs)
        assert Task.from_markdown(t.to_markdown()).prs == prs

    def test_a_prs_entry_with_no_number_is_refused(self):
        text = "---\nid: x\ntitle: t\nproject: p\nprs:\n- https://x/pull/1/files\n---\n"
        with pytest.raises(ValueError):
            Task.from_markdown(text)

    def test_a_task_with_no_registration_reads_none(self):
        text = "---\nid: x\ntitle: t\nproject: p\n---\n\n## Content\n\n"
        assert Task.from_markdown(text).prs == []


# --- is_safe_id ---


class TestSafeId:
    @pytest.mark.parametrize(
        "good", ["a", "2026-06-08.1", "linear.NORT-123.1", "a_b.c-d"]
    )
    def test_task_I2_id_safe_ids_pass(self, good):
        assert model.is_safe_id(good)

    @pytest.mark.parametrize(
        "bad",
        # `:` `@` `#` delimit a Task document reference: see docs/specs/tasks/CONTEXT.md, "Task document".
        ["", ".", "..", "a/b", "../x", "a b", "a\tb", "a/../b", "a:b", "a@b", "a#b"],
    )
    def test_task_I2_id_unsafe_ids_fail(self, bad):
        assert not model.is_safe_id(bad)

    async def test_load_rejects_traversal(self, store):
        with pytest.raises(ValueError):
            await model.load(store, "p", "../escape")


# --- Task log entry: revision count and message ---


class TestMutationAccounting:
    """What a Task log entry costs, counted in revisions."""

    async def test_append_log_is_one_revision(self, store):
        t = await model.create(store, project="p", title="hi", now=NOW)
        before = await store.revision()
        await model.append_log(store, "p", t.id, "a note", now=NOW)
        assert await store.revision() == before + 1

    async def test_append_log_records_message(self, store):
        t = await model.create(store, project="p", title="hi", now=NOW)
        logged = await model.append_log(store, "p", t.id, "a note", now=NOW)
        assert "a note" in logged.log
        assert NOW in logged.log


@pytest.mark.parametrize(
    "command",
    [
        pytest.param(
            lambda s: model.move(s, "p", "nope", "in-progress", now=NOW),
            id="set-status",
        ),
        pytest.param(lambda s: model.update(s, "p", "nope", branch="x"), id="update"),
        pytest.param(lambda s: model.rename(s, "p", "nope", "new-id"), id="rename"),
        pytest.param(lambda s: model.delete(s, "p", "nope"), id="delete"),
    ],
)
async def test_task_I4_a_command_on_a_missing_task_is_refused(store, command):
    with pytest.raises(KeyError):
        await command(store)


# --- delete ---


class TestDelete:
    async def test_delete_task_E2_a_follower_loses_the_follow(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.delete(store, "p", a.id)
        assert (await model.load(store, "p", b.id)).follows == []

    async def test_delete_task_E2_the_other_follows_stay(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", now=NOW)
        c = await model.create(
            store, project="p", title="c", follows=[a.id, b.id], now=NOW
        )
        await model.delete(store, "p", a.id)
        assert (await model.load(store, "p", c.id)).follows == [b.id]

    async def test_delete_task_E2_a_done_follower_is_unchanged(self, store):
        # A done task that follows the deleted id is left untouched.
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", b.id, "done", now=NOW)
        await model.delete(store, "p", a.id)
        # b is terminal; its historical follows is preserved.
        assert (await model.load(store, "p", b.id)).follows == [a.id]

    async def test_delete_task_E3_the_task_goes_and_each_follower_changes(self, store):
        """The row goes, and every non-terminal dependent loses the edge."""
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        c = await model.create(store, project="p", title="c", follows=[a.id], now=NOW)
        await model.delete(store, "p", a.id)
        assert await store.load("p", a.id) is None
        assert (await model.load(store, "p", b.id)).follows == []
        assert (await model.load(store, "p", c.id)).follows == []

    async def test_delete_task_E2_a_follower_in_another_project_loses_the_follow(
        self, store
    ):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(
            store, project="q", title="b", follows=[f"p/{a.id}"], now=NOW
        )
        done = await model.create(
            store, project="q", title="d", follows=[f"p/{a.id}"], now=NOW
        )
        await model.move(store, "q", done.id, "done", now=NOW)
        await model.delete(store, "p", a.id)
        assert (await model.load(store, "q", b.id)).follows == []
        assert (await model.load(store, "q", done.id)).follows == [f"p/{a.id}"]

    async def test_delete_task_E2_an_unrelated_task_is_unchanged(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", now=NOW)
        before = await model.load(store, "p", b.id)
        await model.delete(store, "p", a.id)
        assert await model.load(store, "p", b.id) == before


# --- rename ---


class TestRename:
    async def test_rename_task_E3_status_content_and_log_stay(self, store):
        a = await model.create(
            store, project="p", title="a", content="body text", now=NOW
        )
        await model.move(store, "p", a.id, "in-progress", now=NOW)
        await model.append_log(store, "p", a.id, "did a thing", now=NOW)
        await model.rename(store, "p", a.id, "new-id")
        loaded = await model.load(store, "p", "new-id")
        assert loaded.status == "in-progress"
        assert loaded.content.strip() == "body text"
        assert "did a thing" in loaded.log

    async def test_task_I5_a_rename_sets_updated(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        later = "2026-07-02T00:00:00Z"
        await model.rename(store, "p", a.id, "new-id", now=later)
        assert (await model.load(store, "p", "new-id")).updated == later

    async def test_rename_task_E4_a_follower_follows_the_new_id(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.rename(store, "p", a.id, "new-id")
        assert (await model.load(store, "p", b.id)).follows == ["new-id"]

    async def test_rename_task_E4_the_other_follows_and_the_order_stay(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", now=NOW)
        c = await model.create(
            store, project="p", title="c", follows=[a.id, b.id], now=NOW
        )
        await model.rename(store, "p", a.id, "new-id")
        assert (await model.load(store, "p", c.id)).follows == ["new-id", b.id]

    async def test_rename_task_E4_a_follower_in_another_project_follows_the_new_id(
        self, store
    ):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(
            store, project="q", title="b", follows=[f"p/{a.id}"], now=NOW
        )
        done = await model.create(
            store, project="q", title="d", follows=[f"p/{a.id}"], now=NOW
        )
        await model.move(store, "q", done.id, "done", now=NOW)
        await model.rename(store, "p", a.id, "new-id")
        assert (await model.load(store, "q", b.id)).follows == ["p/new-id"]
        assert (await model.load(store, "q", done.id)).follows == [f"p/{a.id}"]

    async def test_rename_task_E4_a_child_has_the_new_id_as_parent(self, store):
        parent = await model.create(store, project="p", title="parent", now=NOW)
        child = await model.create(
            store, project="p", title="child", parent=parent.id, now=NOW
        )
        await model.rename(store, "p", parent.id, "new-parent")
        loaded = await model.load(store, "p", child.id)
        assert loaded.parent == "new-parent"
        # Child's own id is NOT cascaded.
        assert loaded.id == child.id

    async def test_rename_task_E4_a_done_follower_is_unchanged(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        await model.move(store, "p", b.id, "done", now=NOW)
        await model.rename(store, "p", a.id, "new-id")
        # b is terminal; its historical follows is preserved.
        assert (await model.load(store, "p", b.id)).follows == [a.id]

    async def test_task_I2_id_a_rename_refuses_an_unsafe_id(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        with pytest.raises(ValueError):
            await model.rename(store, "p", a.id, "../escape")

    async def test_rename_task_R1_a_taken_id_is_refused(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", now=NOW)
        with pytest.raises(ValueError):
            await model.rename(store, "p", a.id, b.id)

    async def test_rename_task_R6_a_sensitive_task_is_refused(self, store):
        await model.create(store, project="p", title="a", id="a", sensitive=True)
        with pytest.raises(ValueError, match="sensitive"):
            await model.rename(store, "p", "a", "x")
        assert (await model.load(store, "p", "a")).id == "a"

    async def test_rename_task_R1_a_rename_to_the_same_id_changes_nothing(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        before = await store.revision()
        result = await model.rename(store, "p", a.id, a.id)
        assert result.id == a.id
        assert await store.revision() == before

    async def test_rename_task_E5_each_reference_moves(self, store):
        """The row re-keys, and both kinds of reference follow it."""
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        child = await model.create(
            store, project="p", title="c", parent=a.id, follows=[a.id], now=NOW
        )
        await model.rename(store, "p", a.id, "new-id")
        assert await store.load("p", a.id) is None
        assert (await model.load(store, "p", b.id)).follows == ["new-id"]
        # The child kept its own id, and both of its references moved.
        renamed_child = await model.load(store, "p", child.id)
        assert (renamed_child.parent, renamed_child.follows) == ("new-id", ["new-id"])


# --- load / list ---


class TestLoadList:
    async def test_load_round_trip(self, store):
        t = await model.create(
            store, project="p", title="hi", command="claude", now=NOW
        )
        loaded = await model.load(store, "p", t.id)
        assert loaded.id == t.id
        assert loaded.title == "hi"
        assert loaded.command == "claude"
        assert loaded.status == "todo"

    async def test_load_missing(self, store):
        with pytest.raises(KeyError):
            await model.load(store, "p", "nope")

    async def test_list_filters_by_status(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.create(store, project="p", title="b", now=NOW)
        await model.move(store, "p", a.id, "done", now=NOW)
        todo = await model.list_tasks(store, project="p", status="todo")
        done = await model.list_tasks(store, project="p", status="merged")
        assert [t.id for t in todo] == [t.id for t in todo if t.status == "todo"]
        assert len(todo) == 1
        assert len(done) == 1
        assert done[0].id == a.id

    async def test_list_filters_by_parent(self, store):
        p = await model.create(store, project="p", title="a", now=NOW)
        await model.create(store, project="p", title="b", parent=p.id, now=NOW)
        await model.create(store, project="p", title="c", now=NOW)
        children = await model.list_tasks(store, project="p", parent=p.id)
        assert len(children) == 1
        assert children[0].parent == p.id

    async def test_list_does_not_leak_across_projects(self, store):
        await model.create(store, project="p", title="a", now=NOW)
        await model.create(store, project="other", title="b", now=NOW)
        assert len(await model.list_tasks(store, project="p")) == 1


# --- branch defaulting on create ---


class TestBranchDefault:
    # The conftest autouse fixture forces branch generation down the
    # deterministic fallback (the naming model is a SlugGenerator in tests), so
    # these assertions cover the offline shapes. Model-path generation is
    # covered in ``test_task_metadata_generator.py`` with a fake generator.

    def test_create_task_E4_branch_with_no_title_comes_from_the_parent_or_id(self):
        assert model.default_branch("x", "linear.NORT-123") == "feat/123"
        assert model.default_branch("x") == "task/x"

    async def test_create_task_E4_branch_is_generated_from_the_title(self, store):
        # With the model call failing (autouse fixture), an orphan task falls
        # back to ``<default_type>/<slugify(title)>``.
        t = await model.create(store, project="p", title="Fix flaky port test", now=NOW)
        assert t.branch == "feat/fix-flaky-port-test"
        assert (await model.load(store, "p", t.id)).branch == "feat/fix-flaky-port-test"

    async def test_create_task_E4_branch_a_named_one_is_kept(self, store):
        t = await model.create(
            store, project="p", title="a", branch="fix/login", now=NOW
        )
        assert t.branch == "fix/login"
        assert (await model.load(store, "p", t.id)).branch == "fix/login"

    async def test_create_task_E4_branch_a_linear_parent_gives_the_issue_number_first(
        self, store
    ):
        # Generic title + failing model call → the new deterministic Linear
        # fallback splices the bare number into the desc (no NORT- prefix).
        t = await model.create(
            store,
            project="p",
            title="a",
            parent="linear.NORT-123",
            now=NOW,
        )
        assert t.branch == "feat/123-a"
        assert (await model.load(store, "p", t.id)).branch == "feat/123-a"

    async def test_create_task_E4_branch_a_task_takes_the_branch_of_its_sibling(
        self, store
    ):
        a = await model.create(
            store,
            project="p",
            title="a",
            parent="linear.NORT-123",
            now=NOW,
        )
        b = await model.create(
            store,
            project="p",
            title="b",
            parent="linear.NORT-123",
            now=NOW,
        )
        # Both fall back to the same number-led branch (one PR per parent).
        assert a.branch == b.branch == "feat/123-a"

    async def test_create_task_E4_branch_another_parent_gives_a_task_branch(
        self, store
    ):
        a = await model.create(
            store,
            project="p",
            title="a",
            parent="2026-06-09.3",
            now=NOW,
        )
        b = await model.create(
            store,
            project="p",
            title="b",
            parent="2026-06-09.3",
            now=NOW,
        )
        assert a.branch == b.branch == "task/2026-06-09.3"

    async def test_create_task_E4_branch_a_first_child_takes_the_branch_of_its_parent(
        self,
    ):
        # A real parent task owns a branch; its FIRST child (no sibling yet)
        # must inherit that branch, not regenerate a divergent task/<parent>.
        store = InMemoryTaskTable()
        parent = await model.create(
            store,
            project="p",
            title="daily maintenance",
            id="daily.maintenance.2026-07-03",
            branch="chore/daily-maintenance",
            now=NOW,
        )
        child = await model.create(
            store,
            project="p",
            title="warehouse writes",
            parent=parent.id,
            now=NOW,
        )
        assert child.branch == "chore/daily-maintenance"
        assert (
            await model.load(store, "p", child.id)
        ).branch == "chore/daily-maintenance"

    async def test_create_task_E4_branch_a_named_one_wins_over_the_parent_branch(self):
        store = InMemoryTaskTable()
        await model.create(
            store,
            project="p",
            title="p0",
            id="grp.2",
            branch="chore/grp",
            now=NOW,
        )
        child = await model.create(
            store,
            project="p",
            title="c",
            parent="grp.2",
            branch="fix/override",
            now=NOW,
        )
        assert child.branch == "fix/override"


class TestSensitiveInheritance:
    @pytest.mark.parametrize(
        ("made", "sensitive"),
        [
            ({"parent": "s"}, True),
            ({"source": "s"}, True),
            ({"follows": ["s"]}, False),
            ({"parent": "s", "sensitive": False}, False),
        ],
        ids=["parent", "session", "follows", "the-caller-says-no"],
    )
    async def test_create_task_E4_sensitive_a_new_task_is_sensitive_as_its_sources_are(
        self, store, made, sensitive
    ):
        await model.create(store, project="p", title="s", id="s", sensitive=True)
        task = await model.create(store, project="p", title="t", now=NOW, **made)
        assert (await model.load(store, "p", task.id)).sensitive is sensitive

    async def test_create_task_E4_sensitive_a_copy_is_sensitive(self, store):
        await model.create(store, project="p", title="s", id="s", sensitive=True)
        assert (await model.duplicate(store, "p", "s", now=NOW)).sensitive is True


class TestCommInheritance:
    # A new task feeds the comms of every task it is made from: its parent, its
    # follows tasks, and the task whose session made it.
    async def _parent(self, store):
        return await model.create(
            store, project="p", title="par", id="par", comms=["c1", "c2"], now=NOW
        )

    async def test_create_task_E4_comm_links_a_child_takes_the_comms_of_its_parent(
        self,
    ):
        store = InMemoryTaskTable()
        parent = await self._parent(store)
        child = await model.create(
            store, project="p", title="c", parent=parent.id, now=NOW
        )
        assert (await model.load(store, "p", child.id)).comms == ["c1", "c2"]

    async def test_create_task_E4_comm_links_a_named_list_wins(self):
        store = InMemoryTaskTable()
        parent = await self._parent(store)
        child = await model.create(
            store, project="p", title="c", parent=parent.id, comms=["c9"], now=NOW
        )
        assert child.comms == ["c9"]

    async def test_create_task_E4_comm_links_an_empty_list_opts_out(self):
        store = InMemoryTaskTable()
        parent = await self._parent(store)
        child = await model.create(
            store, project="p", title="c", parent=parent.id, comms=[], now=NOW
        )
        assert child.comms == []

    async def test_create_task_E4_comm_links_a_follow_in_another_project_gives_its_comms(
        self,
    ):
        store = InMemoryTaskTable()
        await model.create(store, project="q", title="o", id="o", comms=["c3"], now=NOW)
        t = await model.create(store, project="p", title="c", follows=["q/o"], now=NOW)
        assert t.comms == ["c3"]

    async def test_create_task_E4_comm_links_a_parent_that_is_no_task_gives_no_comms(
        self,
    ):
        store = InMemoryTaskTable()
        t = await model.create(
            store, project="p", title="c", parent="linear.NORT-1", now=NOW
        )
        assert t.comms == []

    async def test_load_tasks_E11_a_block_takes_the_comms_of_the_default_parent(self):
        store = InMemoryTaskTable()
        await self._parent(store)
        blocks = [
            {"name": "a", "args": {"title": "A"}, "content": ""},
            {"name": "b", "args": {"title": "B", "comms": ["c5"]}, "content": ""},
        ]
        a, b = await model.load_many(
            store, project="p", blocks=blocks, default_parent="par", now=NOW
        )
        assert a.comms == ["c1", "c2"]
        assert b.comms == ["c5"]

    async def test_create_task_E4_comm_links_parent_follows_and_source_comms_join(self):
        # First seen first, with no repeat; a missing task gives nothing.
        store = InMemoryTaskTable()
        await self._parent(store)
        for id, comms in [("f1", ["c3", "c1"]), ("f2", []), ("src", ["c4", "c3"])]:
            await model.create(store, project="p", title=id, id=id, comms=comms)
        t = await model.create(
            store,
            project="p",
            title="t",
            parent="par",
            follows=["f1", "f2", "gone"],
            source="src",
            now=NOW,
        )
        assert t.comms == ["c1", "c2", "c3", "c4"]

    async def test_create_task_E4_comm_links_an_empty_list_opts_out_of_those_of_the_source(
        self,
    ):
        store = InMemoryTaskTable()
        await self._parent(store)
        t = await model.create(
            store, project="p", title="t", source="par", comms=[], now=NOW
        )
        assert t.comms == []

    async def test_load_tasks_E11_a_block_takes_the_comms_of_the_session_task(self):
        store = InMemoryTaskTable()
        await self._parent(store)
        await model.create(store, project="p", title="s", id="s", comms=["c7"])
        [a] = await model.load_many(
            store,
            project="p",
            blocks=[{"name": "a", "args": {"title": "A"}, "content": ""}],
            default_parent="par",
            source="s",
        )
        assert a.comms == ["c1", "c2", "c7"]

    async def test_load_tasks_E11_a_chain_takes_the_comms_of_the_task_it_is_after(self):
        # The planning task is not the chain's parent, but its comms carry on.
        store = InMemoryTaskTable()
        await self._parent(store)
        await model.create(
            store, project="p", title="plan", id="plan", parent="par", comms=["c8"]
        )
        drafts = [("a.md", model.draft_markdown(title=t)) for t in ("A", "B")]
        a, b = await model.promote_chain(
            store, project="p", drafts=drafts, parent="par", after="plan"
        )
        assert a.comms == ["c1", "c2", "c8"]
        # The second task follows the first, so it takes the same comms.
        assert b.comms == ["c1", "c2", "c8"]

    async def test_update_task_E2_comms_are_replaced_whole(self):
        store = InMemoryTaskTable()
        parent = await self._parent(store)
        await model.update(store, "p", parent.id, comms=["c4"], now=NOW2)
        assert (await model.load(store, "p", parent.id)).comms == ["c4"]


# --- build_prompt ---


class TestBuildPrompt:
    def test_command_title_and_content(self):
        t = Task(
            id="x",
            title="Do thing",
            project="p",
            command="plan-task",
            content="Details here.",
        )
        assert model.build_prompt(t) == "/plan-task Do thing\n\nDetails here."

    def test_a_command_may_carry_arguments(self):
        t = Task(
            id="x",
            title="Redo the settings page",
            project="p",
            mode="plan",
            command="review-codebase lib/domain",
        )
        assert (
            model.build_prompt(t)
            == "/review-codebase lib/domain Redo the settings page"
        )

    def test_no_command_omits_leading_space(self):
        t = Task(id="x", title="Do thing", project="p", mode="auto", content="Details.")
        assert model.build_prompt(t) == "Do thing\n\nDetails."

    def test_a_plan_mode_task_opens_with_planning(self):
        t = Task(id="x", title="Do thing", project="p", mode="plan", content="Details.")
        assert model.build_prompt(t) == "/planning Do thing\n\nDetails."

    def test_no_content_omits_trailing_block(self):
        t = Task(id="x", title="Do thing", project="p", command="plan-task")
        assert model.build_prompt(t) == "/plan-task Do thing"

    def test_title_only(self):
        t = Task(id="x", title="Just a title", project="p", mode="auto")
        assert model.build_prompt(t) == "Just a title"

    def test_a_codex_prompt_names_the_skill_in_words(self):
        """Codex reads a leading ``/plan-task`` as literal text."""
        t = Task(
            id="x",
            title="Redo the settings page",
            project="p",
            mode="auto",
            command="review-codebase lib/domain",
            content="Details.",
        )
        assert model.build_prompt(t, harness="codex") == (
            "Load the `review-codebase` skill with the arguments `lib/domain`, then: "
            "Redo the settings page\n\nDetails."
        )

    def test_a_codex_plan_mode_prompt_asks_for_a_plan_document(self):
        """Codex has no ExitPlanMode: the plan reaches review as a document."""
        t = Task(id="x", title="Do thing", project="p", mode="plan", content="Why.")
        assert model.build_prompt(t, harness="codex") == (
            "Load the `planning` skill, then: Do thing\n\n"
            "Codex has no ExitPlanMode tool. Write the plan to `.drafts/plan.md`, "
            'then show it with `<doc-file kind="other" filename=".drafts/plan.md" '
            'title="Plan" review="true">` and end your turn. Approval takes you out '
            "of plan mode and tells you to build.\n\nWhy."
        )

    def test_expands_task_dir_token(self, tmp_path, monkeypatch):
        monkeypatch.setattr(model, "attachments_root", lambda: tmp_path / "attachments")
        t = Task(
            id="x",
            title="Do thing",
            project="proj",
            mode="auto",
            content="See ![img]({{MAEL_TASK_DIR}}/images/NORT-1/a.png)",
        )
        expected_dir = tmp_path / "attachments" / "proj"
        assert model.build_prompt(t) == (
            f"Do thing\n\nSee ![img]({expected_dir}/images/NORT-1/a.png)"
        )

    def test_content_without_token_unchanged(self, tmp_path, monkeypatch):
        monkeypatch.setattr(model, "attachments_root", lambda: tmp_path / "attachments")
        t = Task(
            id="x",
            title="Do thing",
            project="proj",
            mode="auto",
            content="No token here.",
        )
        assert model.build_prompt(t) == "Do thing\n\nNo token here."


# --- permission_mode_for ---


class TestPermissionMode:
    def test_plan_maps_to_plan(self):
        assert model.permission_mode_for("plan") == "plan"

    def test_auto_maps_to_auto(self):
        assert model.permission_mode_for("auto") == "auto"

    def test_normal_maps_to_none(self):
        assert model.permission_mode_for("normal") is None

    def test_unknown_maps_to_none(self):
        assert model.permission_mode_for("anything-else") is None


# --- mode_for_command ---


class TestModeForCommand:
    def test_execute_task_runs_unattended(self):
        assert model.mode_for_command("") == "auto"

    @pytest.mark.parametrize(
        "command", ["plan-task", "plan-next-step", "setup-project"]
    )
    def test_a_skill_that_owns_its_plan_step_runs_normal(self, command):
        assert model.mode_for_command(command) == "normal"

    def test_unknown_command_keeps_the_default(self):
        assert model.mode_for_command("anything-else") == model.DEFAULT_MODE


# --- next_task ---


class TestNextTask:
    async def test_none_when_empty(self, store):
        assert await model.next_task(store, "p") is None

    @BOTH_ID_ORDERS
    async def test_returns_oldest_actionable(self, store, older_id, newer_id):
        await model.create(store, project="p", title="b", id=newer_id, now=NOW2)
        await model.create(store, project="p", title="a", id=older_id, now=NOW)
        assert (await model.next_task(store, "p")).id == older_id

    async def test_skips_blocked_by_unfinished_dep(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        b = await model.create(store, project="p", title="b", follows=[a.id], now=NOW)
        # a is actionable, b is not (follows undone a) -> next is a.
        assert (await model.next_task(store, "p")).id == a.id
        # With a done, b becomes the next actionable.
        await model.move(store, "p", a.id, "done", now=NOW)
        assert (await model.next_task(store, "p")).id == b.id

    async def test_excludes_in_progress(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.move(store, "p", a.id, "in-progress", now=NOW)
        # An in-progress (already-running) task is not re-offered.
        assert await model.next_task(store, "p") is None
        # A todo task is still returned alongside an unrelated in-progress one.
        b = await model.create(store, project="p", title="b", now=NOW)
        assert (await model.next_task(store, "p")).id == b.id

    async def test_excludes_terminal(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        await model.move(store, "p", a.id, "done", now=NOW)
        assert await model.next_task(store, "p") is None

    async def test_filters_by_parent(self, store):
        p = await model.create(store, project="p", title="parent", now=NOW)
        child = await model.create(
            store, project="p", title="child", parent=p.id, now=NOW
        )
        # Without filter, the parent comes first: same ``created``, shorter id.
        assert (await model.next_task(store, "p")).id == p.id
        # Filtered to the parent's children, only the child qualifies.
        assert (await model.next_task(store, "p", parent=p.id)).id == child.id

    async def test_branch_match_beats_older_task_on_other_branch(self, store):
        # a is older but is on another branch; b is on the wanted one.
        await model.create(store, project="p", title="a", branch="other", now=NOW)
        b = await model.create(store, project="p", title="b", branch="feat/x", now=NOW2)
        assert (await model.next_task(store, "p", branch="feat/x")).id == b.id

    async def test_branch_no_match_falls_back_to_global(self, store):
        a = await model.create(store, project="p", title="a", branch="other", now=NOW)
        # No actionable task on feat/x -> fall back to the global next (a).
        assert (
            await model.next_task(store, "p", branch="feat/x", fallback=True)
        ).id == a.id

    async def test_branch_no_match_no_fallback_returns_none(self, store):
        await model.create(store, project="p", title="a", branch="other", now=NOW)
        assert (
            await model.next_task(store, "p", branch="feat/x", fallback=False) is None
        )

    async def test_branch_none_unchanged(self, store):
        a = await model.create(store, project="p", title="a", branch="other", now=NOW)
        await model.create(store, project="p", title="b", branch="feat/x", now=NOW2)
        # No branch preference -> the oldest actionable.
        assert (await model.next_task(store, "p", branch=None)).id == a.id


# --- priority ordering in selectors ---


class TestPriorityOrdering:
    async def test_next_task_prefers_higher_priority(self, store):
        # low is created first, but critical outranks it.
        await model.create(store, project="p", title="low", priority="low", now=NOW)
        crit = await model.create(
            store, project="p", title="crit", priority="critical", now=NOW2
        )
        assert (await model.next_task(store, "p")).id == crit.id

    async def test_next_task_same_created_broken_by_id(self, store):
        await model.create(store, project="p", title="b", id="zzzz", now=NOW)
        await model.create(store, project="p", title="a", id="aaaa", now=NOW)
        assert (await model.next_task(store, "p")).id == "aaaa"

    async def test_default_medium_outranks_low(self, store):
        await model.create(store, project="p", title="low", priority="low", now=NOW)
        med = await model.create(store, project="p", title="med", now=NOW)
        assert (await model.next_task(store, "p")).id == med.id

    async def test_next_follower_prefers_higher_priority(self, store):
        a = await model.create(store, project="p", title="a", now=NOW)
        # Two followers of a, differing priority; the higher one is chosen.
        await model.create(
            store,
            project="p",
            title="lo",
            priority="low",
            follows=[a.id],
            now=NOW,
        )
        hi = await model.create(
            store,
            project="p",
            title="hi",
            priority="high",
            follows=[a.id],
            now=NOW,
        )
        await model.move(store, "p", a.id, "done", now=NOW)
        assert (await model.next_follower(store, "p", a.id)).id == hi.id


# --- parse_task_blocks ---


class TestParseTaskBlocks:
    def test_preamble_ignored(self):
        text = (
            "This is human-readable preamble.\n"
            "    mael task load-many <file>\n"
            "\n"
            "---CREATE TASK iter1---\n"
            "title: Do the thing\n"
            "---\n"
            "## Scope\n"
            "the body\n"
        )
        blocks, _ = model.parse_task_blocks(text)
        assert len(blocks) == 1
        assert blocks[0]["name"] == "iter1"
        assert blocks[0]["args"]["title"] == "Do the thing"
        assert "the body" in blocks[0]["content"]
        assert blocks[0]["content"].startswith("## Scope")

    def test_open_marker_only_closure(self):
        # No END marker — block A runs until block B's open marker.
        text = (
            "---CREATE TASK a---\n"
            "title: A\n"
            "---\n"
            "body a\n"
            "---CREATE TASK b---\n"
            "title: B\n"
            "---\n"
            "body b\n"
        )
        blocks, _ = model.parse_task_blocks(text)
        assert [b["name"] for b in blocks] == ["a", "b"]
        assert blocks[0]["content"] == "body a"
        assert blocks[1]["content"] == "body b"

    def test_explicit_end_marker_closure(self):
        # Text between END and the next open marker is ignored (preamble again).
        text = (
            "---CREATE TASK a---\n"
            "title: A\n"
            "---\n"
            "body a\n"
            "---END TASK a---\n"
            "ignored interstitial text\n"
            "---CREATE TASK b---\n"
            "title: B\n"
            "---\n"
            "body b\n"
        )
        blocks, _ = model.parse_task_blocks(text)
        assert [b["name"] for b in blocks] == ["a", "b"]
        assert blocks[0]["content"] == "body a"
        assert "ignored" not in blocks[1]["content"]

    def test_multiple_blocks(self):
        text = (
            "---CREATE TASK one---\n"
            "title: One\n"
            "---\n"
            "c1\n"
            "---CREATE TASK two---\n"
            "title: Two\n"
            "command: plan-next-step\n"
            "---\n"
            "c2\n"
            "---CREATE TASK three---\n"
            "title: Three\n"
            "---\n"
            "c3\n"
        )
        blocks, _ = model.parse_task_blocks(text)
        assert len(blocks) == 3
        assert blocks[1]["args"]["command"] == "plan-next-step"

    def test_no_blocks_raises(self):
        with pytest.raises(ValueError, match="No task blocks"):
            model.parse_task_blocks("just some preamble, no markers")

    def test_duplicate_name_raises(self):
        text = (
            "---CREATE TASK a---\n"
            "title: A\n"
            "---\n"
            "x\n"
            "---CREATE TASK a---\n"
            "title: A2\n"
            "---\n"
            "y\n"
        )
        with pytest.raises(ValueError, match="Duplicate block name"):
            model.parse_task_blocks(text)

    def test_missing_title_raises(self):
        text = "---CREATE TASK a---\ncommand: plan-task\n---\nbody\n"
        with pytest.raises(ValueError, match="missing a title"):
            model.parse_task_blocks(text)

    def test_unknown_key_raises(self):
        # A typo like `follows:` (should be `follow:`) must fail loudly.
        text = "---CREATE TASK a---\ntitle: A\nfollows: b\n---\nbody\n"
        with pytest.raises(ValueError, match="Unknown key"):
            model.parse_task_blocks(text)

    def test_mode_is_an_accepted_key(self):
        text = "---CREATE TASK a---\ntitle: A\nmode: normal\n---\nbody\n"
        blocks, _ = model.parse_task_blocks(text)
        assert blocks[0]["args"]["mode"] == "normal"

    def test_action_keys_are_accepted(self):
        text = (
            "---CREATE TASK a---\n"
            "title: A\n"
            "pre-action: linear.in-progress\n"
            "post-action: linear.done\n"
            "---\nbody\n"
        )
        blocks, _ = model.parse_task_blocks(text)
        assert blocks[0]["args"]["pre-action"] == "linear.in-progress"
        assert blocks[0]["args"]["post-action"] == "linear.done"

    def test_model_is_block_settable(self):
        # ``model`` joined _BLOCK_KEYS via TASK_FIELDS, so a block may set it —
        # this is the vocabulary the plan templates write.
        text = "---CREATE TASK a---\ntitle: A\nmodel: opus\n---\nbody\n"
        blocks, _ = model.parse_task_blocks(text)
        assert blocks[0]["args"]["model"] == "opus"

    def test_hyphenated_marker_name_parses(self):
        # A hyphenated name is now valid (block names share is_safe_id's
        # character class, [A-Za-z0-9._-]+) — it must parse, not be rejected.
        text = "---CREATE TASK iter-1---\ntitle: A\n---\nbody\n"
        blocks, _ = model.parse_task_blocks(text)
        assert blocks[0]["name"] == "iter-1"

    def test_malformed_marker_name_raises(self):
        # A name with a space still fails the strict pattern; it must error
        # rather than silently becoming prose.
        text = "---CREATE TASK bad name---\ntitle: A\n---\nbody\n"
        with pytest.raises(ValueError, match="Malformed task marker"):
            model.parse_task_blocks(text)

    def test_escaped_wildcard_follow_end_tolerated(self):
        # `follow-end: "\*"` is invalid YAML (bad escape) but the canonical form
        # is `"*"`; we salvage it and warn rather than hard-fail.
        text = '---CREATE TASK a---\ntitle: A\nfollow-end: "\\*"\n---\nbody\n'
        blocks, warnings = model.parse_task_blocks(text)
        assert blocks[0]["args"]["follow-end"] == "*"
        assert warnings
        assert any("a" in w for w in warnings)

    def test_invalid_yaml_raises_precise_error(self):
        # A *different* invalid escape must error precisely (naming the block and
        # the YAML problem), not the misleading "missing a title".
        text = '---CREATE TASK a---\ntitle: "x \\q"\n---\nbody\n'
        with pytest.raises(ValueError, match="invalid frontmatter") as exc:
            model.parse_task_blocks(text)
        assert "missing a title" not in str(exc.value)

    def test_reported_file_regression(self):
        # The exact failing frontmatter from the reported plan file: a real
        # title plus the escaped wildcard. Title survives, wildcard normalises.
        text = (
            "---CREATE TASK step---\n"
            'title: "Execute: ... (view + unlink + attach file)"\n'
            'follow-end: "\\*"\n'
            "---\n"
            "do the work\n"
        )
        blocks, warnings = model.parse_task_blocks(text)
        assert (
            blocks[0]["args"]["title"] == "Execute: ... (view + unlink + attach file)"
        )
        assert blocks[0]["args"]["follow-end"] == "*"
        assert warnings


# --- load_many ---


class TestLoadMany:
    async def test_load_tasks_E10_a_task_file_sets_mode_and_actions(self, store):
        args = {
            "title": "E",
            "mode": "normal",
            "pre-action": "linear.in-progress",
            "post-action": "linear.done",
            "post-merge": "Check the deploy.",
        }
        blocks = [{"name": "exec", "args": args, "content": ""}]
        (task,) = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        assert task.mode == "normal"
        assert task.pre_action == "linear.in-progress"
        assert task.post_action == "linear.done"
        assert task.post_merge == "Check the deploy."

    async def test_load_tasks_E10_a_bare_task_file_gets_the_defaults(self, store):
        blocks = [{"name": "a", "args": {"title": "A"}, "content": ""}]
        (task,) = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        assert task.status == model.STATUS_TODO
        assert task.mode == model.DEFAULT_MODE
        assert (task.pre_action, task.post_action, task.model) == ("", "", "")
        assert task.branch == "feat/a"

    async def test_load_tasks_E8_a_follow_by_name_gets_the_new_id(self, store):
        blocks = [
            {"name": "a", "args": {"title": "A"}, "content": "ca"},
            {"name": "b", "args": {"title": "B", "follow": "a"}, "content": "cb"},
        ]
        created = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        assert len(created) == 2
        a, b = created
        # B's follows points at A's allocated id, not the block name "a".
        assert b.follows == [a.id]
        assert "a" not in b.follows

    async def test_load_tasks_E9_a_follow_end_by_task_id(self, store):
        seed = await model.create(store, project="p", title="seed", now=NOW)
        blocks = [
            {"name": "x", "args": {"title": "X", "follow-end": seed.id}, "content": ""},
        ]
        created = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        assert created[0].follows == [seed.id]

    async def test_load_tasks_E10_a_block_value_reaches_the_task(self, store):
        blocks = [
            {
                "name": "a",
                "args": {"title": "A", "model": "opus"},
                "content": "",
            },
            {"name": "b", "args": {"title": "B"}, "content": ""},
        ]
        created = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        a, b = created
        assert a.model == "opus"
        # An omitted key leaves the task inheriting the user's default.
        assert b.model == ""

    async def test_load_tasks_E10_a_block_branch_wins_over_the_sibling_branch(
        self, store
    ):
        # A sibling under the same parent already owns a branch (one PR per
        # parent), but an explicit `branch:` opts this task out of it.
        sibling = await model.create(
            store, project="p", title="sib", parent="par", now=NOW
        )
        assert sibling.branch
        blocks = [
            {
                "name": "a",
                "args": {"title": "A", "parent": "par", "branch": "own-branch"},
                "content": "",
            }
        ]
        created = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        assert created[0].branch == "own-branch"
        assert created[0].branch != sibling.branch

    async def test_load_tasks_E8_a_name_that_is_no_block_is_a_task_id(self, store):
        seed = await model.create(store, project="p", title="seed", now=NOW)
        blocks = [
            {"name": "x", "args": {"title": "X", "follow": seed.id}, "content": ""},
        ]
        created = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        assert created[0].follows == [seed.id]

    async def test_create_task_E4_id_counts_up_in_one_load(self, store):
        blocks = [
            {"name": "a", "args": {"title": "A", "parent": "linear.X"}, "content": ""},
            {"name": "b", "args": {"title": "B", "parent": "linear.X"}, "content": ""},
        ]
        created = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        ids = [t.id for t in created]
        assert ids == ["linear.X.1", "linear.X.2"]

    async def test_load_tasks_E8_a_list_of_a_name_and_a_task_id(self, store):
        # A list-valued follow with one block-name and one real id.
        seed = await model.create(store, project="p", title="seed", now=NOW)
        blocks = [
            {"name": "a", "args": {"title": "A"}, "content": ""},
            {
                "name": "b",
                "args": {"title": "B", "follow": ["a", seed.id]},
                "content": "",
            },
        ]
        created = await model.load_many(store, project="p", blocks=blocks, now=NOW)
        a, b = created
        assert b.follows == [a.id, seed.id]

    async def test_load_tasks_E10_a_block_with_no_parent_takes_the_default(self, store):
        blocks = [{"name": "a", "args": {"title": "A"}, "content": ""}]
        created = await model.load_many(
            store, project="p", blocks=blocks, default_parent="linear.X", now=NOW
        )
        assert created[0].parent == "linear.X"
        assert created[0].id == "linear.X.1"  # nested child id

    async def test_load_tasks_E10_a_parent_in_the_block_wins(self, store):
        blocks = [
            {"name": "a", "args": {"title": "A", "parent": "linear.Y"}, "content": ""}
        ]
        created = await model.load_many(
            store, project="p", blocks=blocks, default_parent="linear.X", now=NOW
        )
        assert created[0].parent == "linear.Y"

    async def test_load_tasks_E9_a_wildcard_follows_the_end_of_the_sibling_chain(
        self, store
    ):
        # An existing child of linear.X; a new block with follow-end: * should
        # follow it (the end of the parent's child-chain).
        existing = await model.create(
            store, project="p", title="existing", parent="linear.X", now=NOW
        )
        blocks = [
            {
                "name": "step",
                "args": {"title": "Step", "follow-end": "*"},
                "content": "",
            },
        ]
        created = await model.load_many(
            store, project="p", blocks=blocks, default_parent="linear.X", now=NOW
        )
        assert created[0].follows == [existing.id]

    async def test_load_tasks_E9_a_wildcard_with_no_sibling_follows_nothing(
        self, store
    ):
        blocks = [
            {
                "name": "step",
                "args": {"title": "Step", "follow-end": "*"},
                "content": "",
            },
        ]
        created = await model.load_many(
            store, project="p", blocks=blocks, default_parent="linear.X", now=NOW
        )
        # No existing siblings -> nothing to follow.
        assert created[0].follows == []


# --- create() priority ---


class TestCreatePriority:
    async def test_create_task_E4_priority_is_medium_by_default(self, store):
        t = await model.create(store, project="p", title="t", now=NOW)
        assert t.priority == "medium"
        assert (await model.load(store, "p", t.id)).priority == "medium"

    async def test_create_task_E4_priority_a_named_one_is_kept(self, store):
        t = await model.create(store, project="p", title="t", priority="high", now=NOW)
        assert t.priority == "high"
        assert (await model.load(store, "p", t.id)).priority == "high"

    async def test_task_I2_priority_a_create_refuses_an_unknown_value(self, store):
        with pytest.raises(ValueError):
            await model.create(store, project="p", title="t", priority="bogus", now=NOW)


# --- update() ---


class TestUpdate:
    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("mode", "normal"),
            ("priority", "critical"),
            ("model", "opus"),
            ("post_action", "linear.done"),
            ("post_merge", "Check the deploy."),
            ("sensitive", True),
        ],
    )
    async def test_update_task_E2_each_field_is_set_and_then_left(
        self, store, field, value
    ):
        t = await model.create(store, project="p", title="t", now=NOW)
        await model.update(store, "p", t.id, **{field: value}, now=NOW2)
        assert getattr(await model.load(store, "p", t.id), field) == value
        await model.update(store, "p", t.id, branch="b", now=NOW2)
        assert getattr(await model.load(store, "p", t.id), field) == value

    @pytest.mark.parametrize("field", ["model", "post_action", "post_merge"])
    async def test_update_task_E2_an_empty_value_clears_the_field(self, store, field):
        t = await model.create(store, project="p", title="t", now=NOW)
        await model.update(store, "p", t.id, **{field: "x"}, now=NOW2)
        await model.update(store, "p", t.id, **{field: ""}, now=NOW2)
        assert getattr(await model.load(store, "p", t.id), field) == ""

    async def test_update_task_E2_the_named_fields_change(self, store):
        t = await model.create(store, project="p", title="old", now=NOW)
        updated = await model.update(
            store, "p", t.id, title="new", branch="feat/x", content="body", now=NOW2
        )
        assert updated.title == "new"
        assert updated.branch == "feat/x"
        assert updated.content == "body"
        assert updated.updated == NOW2
        reloaded = await model.load(store, "p", t.id)
        assert reloaded.title == "new"
        assert reloaded.branch == "feat/x"
        assert reloaded.content == "body"

    async def test_update_task_E2_the_fields_not_named_stay(self, store):
        t = await model.create(
            store, project="p", title="keep", branch="b", content="body", now=NOW
        )
        await model.update(store, "p", t.id, branch="b2", now=NOW2)
        reloaded = await model.load(store, "p", t.id)
        assert reloaded.title == "keep"
        assert reloaded.content == "body"
        assert reloaded.branch == "b2"

    async def test_update_task_E2_an_empty_string_clears_a_field(self, store):
        t = await model.create(
            store, project="p", title="t", command="plan-task", now=NOW
        )
        await model.update(store, "p", t.id, command="", now=NOW2)
        assert (await model.load(store, "p", t.id)).command == ""

    async def test_task_I2_priority_an_update_refuses_an_unknown_value(self, store):
        t = await model.create(store, project="p", title="t", now=NOW)
        with pytest.raises(ValueError):
            await model.update(store, "p", t.id, priority="bogus", now=NOW2)

    async def test_update_task_E2_follows_are_replaced_whole(self, store):
        t = await model.create(store, project="p", title="t", now=NOW)
        await model.update(store, "p", t.id, follows=["a", "b"], now=NOW2)
        assert (await model.load(store, "p", t.id)).follows == ["a", "b"]

    async def test_update_task_E2_an_empty_list_clears_follows(self, store):
        t = await model.create(store, project="p", title="t", follows=["a"], now=NOW)
        await model.update(store, "p", t.id, follows=[], now=NOW2)
        assert (await model.load(store, "p", t.id)).follows == []

    async def test_update_task_E2_the_status_stays(self, store):
        t = await model.create(store, project="p", title="t", now=NOW)
        await model.move(store, "p", t.id, model.STATUS_IN_PROGRESS, now=NOW)
        await model.update(store, "p", t.id, branch="b", now=NOW2)
        assert (await model.load(store, "p", t.id)).status == model.STATUS_IN_PROGRESS


# --- edit_in_editor() ---


def _editor_script(tmp_path, py_body: str):
    """Write an executable fake-editor (Python) script and return its path.

    ``py_body`` runs with ``sys.argv[1]`` bound to the task file path, so it can
    rewrite or leave the file untouched to simulate a real editor session.
    Python keeps the fake editor OS-portable (no sed/`-i ''` quirks).
    """
    import sys as _sys

    script = tmp_path / "fake_editor.py"
    script.write_text(f"#!{_sys.executable}\nimport sys\n" + py_body + "\n")
    script.chmod(0o755)
    return str(script)


class TestEditInEditor:
    """The one ``$EDITOR`` round trip.

    The row is rendered to a temp file for the editor and re-parsed afterwards,
    so these need no on-disk store — only a table and a fake editor.
    """

    async def test_changed_save_bumps_updated_and_keeps_the_sessions(
        self, store, tmp_path
    ):
        t = await model.create(store, project="p", title="orig", now=NOW)
        await model.add_session(store, "p", t.id, "c-1", "claude")
        before_updated = (await model.load(store, "p", t.id)).updated
        # Insert text under the ## Content heading so the edit lands in a
        # section the model parses back, mimicking a real editor change.
        editor = _editor_script(
            tmp_path,
            "p = sys.argv[1]\n"
            "t = open(p).read().replace('## Content\\n', '## Content\\nedited\\n')\n"
            "open(p, 'w').write(t)\n",
        )
        task, changed = await model.edit_in_editor(store, "p", t.id, editor=editor)
        assert changed is True
        assert task.updated != before_updated
        # The row stays canonical and the edit reached the Content section.
        reloaded = await model.load(store, "p", t.id)
        assert "edited" in reloaded.content
        # The sessions are not in the markdown, so the save must not wipe them.
        assert reloaded.sessions == [model.TaskSession("c-1", "claude")]

    async def test_noop_save_writes_nothing(self, store, tmp_path):
        t = await model.create(store, project="p", title="orig", now=NOW)
        before = await model.load(store, "p", t.id)
        editor = _editor_script(tmp_path, "pass")  # no-op: open + quit, no change
        _task, changed = await model.edit_in_editor(store, "p", t.id, editor=editor)
        assert changed is False
        after = await model.load(store, "p", t.id)
        assert after.updated == before.updated
        assert after.content == before.content

    async def test_update_task_E2_an_edit_cannot_change_the_id(self, store, tmp_path):
        """Identity is the table's: an edited ``id`` must not orphan the task."""
        t = await model.create(store, project="p", title="orig", now=NOW)
        editor = _editor_script(
            tmp_path,
            "p = sys.argv[1]\n"
            "t = open(p).read().replace('id: ', 'id: hijacked-', 1)\n"
            "open(p, 'w').write(t)\n",
        )
        edited, changed = await model.edit_in_editor(store, "p", t.id, editor=editor)
        assert changed is True
        assert edited.id == t.id
        assert await store.load("p", t.id) is not None

    async def test_unknown_id_raises(self, store):
        with pytest.raises(KeyError):
            await model.edit_in_editor(store, "p", "nope", editor="true")

    async def test_missing_editor_raises_runtimeerror(self, store):
        t = await model.create(store, project="p", title="orig", now=NOW)
        with pytest.raises(RuntimeError):
            await model.edit_in_editor(
                store, "p", t.id, editor="definitely-not-an-editor-xyz"
            )

    async def test_editor_nonzero_exit_raises_runtimeerror(self, store, tmp_path):
        t = await model.create(store, project="p", title="orig", now=NOW)
        editor = _editor_script(tmp_path, "sys.exit(1)")
        with pytest.raises(RuntimeError):
            await model.edit_in_editor(store, "p", t.id, editor=editor)

    async def test_the_editor_gets_the_terminal(self, store, monkeypatch):
        # The editor must inherit the terminal (``stream=True``) so a full-screen
        # editor like ``vi`` can draw its screen; without it ``run_cmd`` captures
        # stdout/stderr into pipes and the editor is unusable. Spy on ``run_cmd``
        # to pin this contract — a non-interactive fake editor can't exercise it.
        from unittest.mock import MagicMock

        t = await model.create(store, project="p", title="orig", now=NOW)
        spy = MagicMock()
        monkeypatch.setattr(model, "run_cmd", spy)
        # The mocked run_cmd leaves the file untouched, so edit_in_editor returns
        # early with changed=False — irrelevant here; we only assert on the spy.
        await model.edit_in_editor(store, "p", t.id, editor="some-editor")
        spy.assert_called_once()
        assert spy.call_args.kwargs.get("stream") is True


# --- duplicate + run-id (model-level) ---


class TestDuplicate:
    async def test_create_task_E5_the_priority_is_copied_and_a_named_one_wins(
        self, store
    ):
        await model.create(store, project="p", title="Src", priority="high", id="s")
        assert (await model.duplicate(store, "p", "s")).priority == "high"
        named = await model.duplicate(store, "p", "s", priority="low")
        assert named.priority == "low"

    async def test_create_task_E4_comm_links_a_copy_takes_the_comms_of_its_source(
        self, store
    ):
        # A scheduled run duplicates its template with parent="".
        await model.create(
            store, project="p", title="T", id="tmpl", comms=["c2"], now=NOW
        )
        run = await model.duplicate(store, "p", "tmpl", parent="", id="tmpl.1")
        assert run.comms == ["c2"]

    async def test_create_task_E4_comm_links_the_comms_of_the_copy_source_join_last(
        self, store
    ):
        await model.create(store, project="p", title="T", id="tmpl", comms=["c2"])
        await model.create(store, project="p", title="P", id="par", comms=["c5"])
        await model.create(store, project="p", title="S", id="s", comms=["c7", "c2"])
        dup = await model.duplicate(store, "p", "tmpl", parent="par", source="s")
        assert dup.comms == ["c5", "c7", "c2"]

    async def test_create_task_E5_a_copy_of_a_template_is_todo_with_its_recipe(
        self, store
    ):
        src = await model.create(
            store,
            project="p",
            title="Src",
            command="plan-task",
            mode="auto",
            content="body",
            pre_action="a",
            post_action="b",
            post_merge="c",
            status=model.STATUS_TEMPLATE,
            id="tmpl",
        )
        dup = await model.duplicate(store, "p", src.id)
        assert dup.id != src.id
        assert dup.status == model.STATUS_TODO
        assert dup.title == "Src"
        assert dup.command == "plan-task"
        assert dup.mode == "auto"
        assert dup.content == "body"
        assert dup.pre_action == "a"
        assert dup.post_action == "b"
        assert dup.post_merge == "c"

    async def test_create_task_E5_a_copy_takes_no_session(self, store):
        await model.create(store, project="p", title="T", id="tmpl")
        await model.add_session(store, "p", "tmpl", "c-1", "claude")
        dup = await model.duplicate(store, "p", "tmpl")
        assert dup.sessions == []
        assert (await model.load(store, "p", dup.id)).sessions == []

    async def test_create_task_E5_a_copy_takes_no_schedule_and_no_last_run(self, store):
        await model.create(
            store,
            project="p",
            title="T",
            schedule="0 9 * * *",
            last_run="2026-01-01T00:00:00+00:00",
            status=model.STATUS_TEMPLATE,
            id="tmpl",
        )
        dup = await model.duplicate(store, "p", "tmpl")
        assert dup.schedule == ""
        assert dup.last_run == ""

    async def test_create_task_E5_a_named_value_wins(self, store):
        await model.create(store, project="p", title="Src", command="c1", id="s")
        dup = await model.duplicate(store, "p", "s", title="New", command="c2")
        assert dup.title == "New"
        assert dup.command == "c2"

    async def test_create_task_E5_the_source_is_unchanged(self, store):
        await model.create(store, project="p", title="Src", content="x", id="s")
        await model.duplicate(store, "p", "s", title="other")
        assert (await model.load(store, "p", "s")).title == "Src"

    async def test_run_id_names_run_under_template_but_parent_is_blank(self, store):
        # A scheduled run is duplicated with parent="" and id=allocate_run_id:
        # the dot-id names/dedups it under the template, while the empty parent
        # lets it root its own chain (see docs/dev/tasks.md).
        await model.create(
            store,
            project="p",
            title="Maint",
            status=model.STATUS_TEMPLATE,
            id="maintenance",
        )
        run_id = model.allocate_run_id("maintenance", "2026-06-18")
        assert run_id == "maintenance.2026-06-18"
        dup = await model.duplicate(store, "p", "maintenance", parent="", id=run_id)
        assert dup.id == "maintenance.2026-06-18"
        assert dup.parent == ""
        # With no branch override and no parent, create() generates a descriptive
        # <type>/<desc> branch from the title (an accepted consequence of blanking
        # the parent: each firing gets its own branch/PR — see docs/dev/tasks.md).
        assert dup.branch == model.default_branch(
            run_id, "", title="Maint", generate=True
        )


class TestTemplateStatus:
    async def test_template_I1_a_template_is_not_actionable(self, store):
        t = await model.create(
            store, project="p", title="T", status=model.STATUS_TEMPLATE, id="t"
        )
        assert not await model.is_actionable(t, store)

    async def test_template_invisible_to_next_task(self, store):
        await model.create(
            store, project="p", title="T", status=model.STATUS_TEMPLATE, id="t"
        )
        assert await model.next_task(store, "p") is None


class TestSessions:
    async def test_a_claude_launch_makes_its_id_once(self, store):
        t = await model.create(store, project="p", title="t", id="t1")
        first = await model.ensure_session(store, t, "claude")
        again = await model.ensure_session(
            store, await model.load(store, "p", "t1"), "claude"
        )
        assert first and again == first
        stored = await model.load(store, "p", "t1")
        assert stored.sessions == [model.TaskSession(first, "claude")]

    async def test_a_codex_launch_makes_no_id(self, store):
        t = await model.create(store, project="p", title="t", id="t1")
        assert await model.ensure_session(store, t, "codex") == ""
        assert (await model.load(store, "p", "t1")).sessions == []

    async def test_a_claude_id_is_appended_after_a_codex_thread(self, store):
        t = await model.create(store, project="p", title="t", id="t1")
        await model.add_session(store, "p", "t1", "thread-1", "codex")
        t = await model.load(store, "p", "t1")
        made = await model.ensure_session(store, t, "claude")
        assert (await model.load(store, "p", "t1")).sessions == [
            model.TaskSession("thread-1", "codex"),
            model.TaskSession(made, "claude"),
        ]

    def test_current_session_is_the_newest_entry_for_the_harness(self):
        t = Task(
            id="t1",
            title="t",
            project="p",
            sessions=[
                model.TaskSession("c-1", "claude"),
                model.TaskSession("thread-1", "codex"),
                model.TaskSession("c-2", "claude"),
                model.TaskSession("thread-2", "codex"),
            ],
        )
        assert model.current_session(t, "claude") == "c-2"
        assert model.current_session(t, "codex") == "thread-2"
        assert (
            model.current_session(Task(id="x", title="x", project="p"), "claude") == ""
        )

    async def test_add_session_adds_no_duplicate(self, store):
        await model.create(store, project="p", title="t", id="t1")
        await model.add_session(store, "p", "t1", "thread-1", "codex")
        await model.add_session(store, "p", "t1", "thread-1", "codex")
        await model.add_session(store, "p", "t1", "thread-2", "codex")
        assert (await model.load(store, "p", "t1")).sessions == [
            model.TaskSession("thread-1", "codex"),
            model.TaskSession("thread-2", "codex"),
        ]

    async def test_rename_task_E3_the_sessions_stay(self, store):
        await model.create(store, project="p", title="t", id="t1")
        await model.add_session(store, "p", "t1", "c-1", "claude")
        await model.rename(store, "p", "t1", "t2")
        assert (await model.load(store, "p", "t2")).sessions == [
            model.TaskSession("c-1", "claude")
        ]
        found = await store.find_by_session_id("c-1")
        assert found is not None and found.id == "t2"


class TestReconcile:
    async def _in_progress(self, store, project, title, **kw):
        t = await model.create(store, project=project, title=title, **kw)
        await model.move(store, project, t.id, model.STATUS_IN_PROGRESS)
        return t

    async def test_ok_row_for_in_progress_with_session(self, store):
        t = await self._in_progress(store, "p", "a", id="t1")
        rows = await model.reconcile(store, "p", session_task_ids={t.id: {"pid": 1}})
        assert len(rows) == 1
        assert rows[0].state == model.RECONCILE_OK
        assert rows[0].fix_status is None

    async def test_stale_that_ran_is_finished_suggests_done(self, store):
        # A stale in-progress task whose transcript exists ran at some point;
        # stopped = finished, so it is closed.
        t = await self._in_progress(store, "p", "a", id="t1")
        rows = await model.reconcile(store, "p", session_task_ids={}, ran_ids={t.id})
        assert len(rows) == 1
        assert rows[0].state == model.RECONCILE_FINISHED
        assert rows[0].fix_status == model.STATUS_DONE

    async def test_stale_that_ran_with_a_pr_suggests_built(self, store):
        # Its PR may not have merged, so it is not Done yet.
        t = await self._in_progress(store, "p", "a", id="t1")
        await model.register_pr(store, "p", t.id, 1, "https://x/pull/1")
        rows = await model.reconcile(store, "p", session_task_ids={}, ran_ids={t.id})
        assert rows[0].fix_status == model.STATUS_BUILT

    async def test_stale_that_never_ran_suggests_todo(self, store):
        # A stale in-progress task with no transcript never launched; its
        # in-progress status is bogus, so it goes back to todo to be run.
        await self._in_progress(store, "p", "a", id="t1")
        rows = await model.reconcile(store, "p", session_task_ids={}, ran_ids=set())
        assert len(rows) == 1
        assert rows[0].state == model.RECONCILE_NEVER_RAN
        assert rows[0].fix_status == model.STATUS_TODO

    async def test_a_parked_task_gets_no_row(self, store):
        # An in-progress task that follows unfinished work waits for the user
        # to resume it: --fix must not close it.
        await model.create(store, project="p", title="h", id="h1")
        await self._in_progress(store, "p", "a", id="t1", follows=["h1"])
        rows = await model.reconcile(store, "p", session_task_ids={}, ran_ids={"t1"})
        assert rows == []

    async def test_ran_ids_only_affects_stale_rows(self, store):
        # An OK row (live session) is unaffected even if its id is in ran_ids.
        t = await self._in_progress(store, "p", "a", id="t1")
        rows = await model.reconcile(
            store,
            "p",
            session_task_ids={t.id: {"pid": 1}},
            ran_ids={t.id},
        )
        assert rows[0].state == model.RECONCILE_OK
        assert rows[0].fix_status is None

    async def test_orphan_session_on_todo_task(self, store):
        t = await model.create(store, project="p", title="a", id="t1")  # stays todo
        rows = await model.reconcile(store, "p", session_task_ids={t.id: {"pid": 9}})
        assert len(rows) == 1
        assert rows[0].state == model.RECONCILE_ORPHAN
        assert rows[0].fix_status == model.STATUS_IN_PROGRESS

    async def test_done_task_with_session_listed_but_not_flipped(self, store):
        t = await model.create(store, project="p", title="a", id="t1")
        await model.move(store, "p", t.id, model.STATUS_DONE)
        rows = await model.reconcile(store, "p", session_task_ids={t.id: {"pid": 9}})
        assert len(rows) == 1
        assert rows[0].state == model.RECONCILE_ORPHAN
        assert rows[0].fix_status is None  # finished window — not a corruption

    async def test_missing_task_with_session_not_flipped(self, store):
        rows = await model.reconcile(store, "p", session_task_ids={"ghost": {"pid": 9}})
        assert len(rows) == 1
        assert rows[0].state == model.RECONCILE_ORPHAN
        assert rows[0].task_status == "(missing)"
        assert rows[0].fix_status is None

    async def test_mixed_rows_sorted_by_task_id(self, store):
        await self._in_progress(store, "p", "a", id="t1")  # stale (no session)
        t2 = await self._in_progress(store, "p", "b", id="t2")  # ok
        rows = await model.reconcile(store, "p", session_task_ids={t2.id: {"pid": 2}})
        assert [r.task_id for r in rows] == ["t1", "t2"]
        assert rows[0].state == model.RECONCILE_NEVER_RAN
        assert rows[1].state == model.RECONCILE_OK

    async def test_reads_every_in_progress_task(self, store):
        """The listing comes from the table, so nothing can serve it from empty."""
        await self._in_progress(store, "p", "a", id="t1")
        rows = await model.reconcile(store, "p", session_task_ids={})
        assert len(rows) == 1
        assert rows[0].state == model.RECONCILE_NEVER_RAN
