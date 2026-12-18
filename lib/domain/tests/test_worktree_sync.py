"""Real-git tests for syncing a worktree: rebase, push, close.

Covers ``rebase_worktree`` and ``sync_worktree`` with their ``abort_on_conflict``
and ``close_if_empty`` flags, and the sync ``setup_worktree_for_branch`` runs
when it opens a worktree. The repo follows the
source → bare-remote → working-clone pattern of ``project_with_worktree``. The
``mael sync`` flag handling is tested in ``cli/tests/test_sync_flags.py``.
"""

import math
import subprocess
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from git_helpers import (
    branch_exists,
    create_commit,
    is_detached,
    make_conflict,
    push_branch,
    push_to_origin_main,
    rev_parse,
    run_git,
)

from mael_domain.ports import get_port_allocation, record_port_allocation
from mael_domain.task_launch import LaunchBlocked, check_synced
from mael_domain.worktree import (
    find_worktree_by_branch,
    get_current_branch,
    merged_sync,
    rebase_in_progress,
    rebase_worktree,
    setup_worktree_for_branch,
    sync_worktree,
)
from mael_domain.worktree_config import ConfigWrite

# ---------------------------------------------------------------------------
# rebase_worktree(abort_on_conflict=…)
# ---------------------------------------------------------------------------


class TestSquashAbort:
    """`rebase_worktree(abort_on_conflict=…)`."""

    def test_conflict_with_abort_restores_worktree(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        make_conflict(project_path, worktree_path, remote_path)
        head_before = rev_parse(worktree_path)

        result = rebase_worktree(
            worktree_path, max_age=math.inf, abort_on_conflict=True
        )

        assert result.success is False
        assert result.had_conflicts is True
        assert result.aborted is True
        assert not rebase_in_progress(worktree_path)
        assert rev_parse(worktree_path) == head_before

    def test_conflict_default_leavesrebase_in_progress(self, project_with_worktree):
        """Regression guard: without the flag, the rebase is left in progress."""
        project_path, worktree_path, remote_path = project_with_worktree
        make_conflict(project_path, worktree_path, remote_path)

        result = rebase_worktree(worktree_path, max_age=math.inf)

        assert result.success is False
        assert result.had_conflicts is True
        assert result.aborted is False
        assert rebase_in_progress(worktree_path)

        # Clean up the in-progress rebase so the fixture teardown is happy.
        run_git(worktree_path, "rebase", "--abort", check=False)

    def test_clean_rebase_with_abort_still_succeeds(self, project_with_worktree):
        """abort_on_conflict is a no-op when there is no conflict."""
        project_path, worktree_path, remote_path = project_with_worktree
        # A non-conflicting feature commit + an unrelated upstream commit.
        create_commit(worktree_path, "feature.txt", "feature\n", "Feature commit")
        push_to_origin_main(project_path, remote_path)

        result = rebase_worktree(
            worktree_path, max_age=math.inf, abort_on_conflict=True
        )

        assert result.success is True
        assert result.aborted is False
        assert not rebase_in_progress(worktree_path)


# ---------------------------------------------------------------------------
# sync_worktree(close_if_empty=…)
# ---------------------------------------------------------------------------


class TestSyncClose:
    """`sync_worktree(close_if_empty=…)` against a real remote."""

    def test_empty_branch_with_remote_is_deleted_and_closed(
        self, project_with_worktree
    ):
        project_path, worktree_path, remote_path = project_with_worktree
        # Branch is empty (HEAD == origin/main) and exists on the remote.
        push_branch(worktree_path, "feature/work")
        record_port_allocation(project_path, "alpha", 350)

        result = sync_worktree(worktree_path, max_age=math.inf, close_if_empty=True)

        assert result.success is True
        assert result.closed is True
        assert result.deleted_remote is True
        # Local + remote branch gone.
        assert not branch_exists(project_path, "feature/work")
        assert not branch_exists(project_path, "origin/feature/work")
        # HEAD detached at origin/main, ports freed.
        assert is_detached(worktree_path)
        assert rev_parse(worktree_path) == rev_parse(project_path, "origin/main")
        assert get_port_allocation(project_path, "alpha") is None

    def test_empty_local_only_branch_is_never_pushed(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        # Branch empty, NOT on the remote (only main was ever pushed).
        record_port_allocation(project_path, "alpha", 350)

        result = sync_worktree(worktree_path, max_age=math.inf, close_if_empty=True)

        assert result.success is True
        assert result.closed is True
        assert result.deleted_remote is False
        # Local branch deleted; remote only ever had main.
        assert not branch_exists(project_path, "feature/work")
        assert not branch_exists(project_path, "origin/feature/work")
        assert get_port_allocation(project_path, "alpha") is None

    def test_non_empty_branch_is_pushed_not_closed(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        # Push the branch, then add a real commit so it's ahead of origin/main.
        push_branch(worktree_path, "feature/work")
        create_commit(worktree_path, "feature.txt", "feature\n", "Feature commit")

        result = sync_worktree(worktree_path, max_age=math.inf, close_if_empty=True)

        assert result.success is True
        assert result.closed is False
        assert result.pushed is True
        # Branch + HEAD intact (still on feature/work, not detached).
        assert not is_detached(worktree_path)
        assert (
            run_git(worktree_path, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
            == "feature/work"
        )
        # The commit reached the remote.
        run_git(project_path, "fetch", "origin")
        assert branch_exists(project_path, "origin/feature/work")

    def test_failed_local_delete_is_reported(self, project_with_worktree):
        """A failed `git branch -D` is surfaced, not silently claimed as deleted."""
        project_path, worktree_path, remote_path = project_with_worktree

        with patch("mael_domain.worktree.delete_branch", return_value=(False, False)):
            result = sync_worktree(worktree_path, max_age=math.inf, close_if_empty=True)

        assert result.success is False
        # Worktree still closed (detach already happened before the delete).
        assert result.closed is True
        assert "deleting the local branch failed" in result.message
        assert is_detached(worktree_path)

    def test_failed_remote_delete_is_reported(self, project_with_worktree):
        """A failed remote delete (when a remote branch existed) is surfaced."""
        project_path, worktree_path, remote_path = project_with_worktree
        push_branch(worktree_path, "feature/work")  # so delete_remote is attempted

        with patch("mael_domain.worktree.delete_branch", return_value=(True, False)):
            result = sync_worktree(worktree_path, max_age=math.inf, close_if_empty=True)

        assert result.success is False
        assert result.closed is True
        assert result.deleted_remote is False
        assert "origin/feature/work" in result.message
        assert "failed" in result.message

    def test_empty_branch_without_flag_is_preserved(self, project_with_worktree):
        """Default (close_if_empty=False) preserves current behaviour."""
        project_path, worktree_path, remote_path = project_with_worktree
        push_branch(worktree_path, "feature/work")

        result = sync_worktree(worktree_path, max_age=math.inf)

        assert result.closed is False
        # Branch still present, not detached.
        assert not is_detached(worktree_path)
        assert branch_exists(project_path, "feature/work")


# ---------------------------------------------------------------------------
# setup_worktree_for_branch: sync when the worktree is opened
# ---------------------------------------------------------------------------


class TestSetupWorktreeSyncOnOpen:
    """`setup_worktree_for_branch` syncs when it opens a worktree, not when it reuses one."""

    def _stale_branch(
        self, project_path, worktree_path, remote_path, branch="feature/stale"
    ):
        """Push ``branch`` from the alpha worktree, then advance origin/main past it.

        Leaves the branch checked out nowhere: the alpha worktree goes back to a
        detached HEAD so ``setup_worktree_for_branch`` is free to claim the branch.
        """
        run_git(worktree_path, "checkout", "-b", branch)
        create_commit(worktree_path, "work.txt", "work\n", "Branch work")
        push_branch(worktree_path, branch)
        run_git(worktree_path, "checkout", "--detach", "origin/main")
        run_git(worktree_path, "branch", "-D", branch)
        run_git(worktree_path, "fetch", "origin")
        push_to_origin_main(project_path, remote_path)
        return branch

    def test_created_worktree_is_rebased_and_pushed(
        self, project_with_worktree, quiet_finalize
    ):
        project_path, worktree_path, remote_path = project_with_worktree
        branch = self._stale_branch(project_path, worktree_path, remote_path)

        result = setup_worktree_for_branch(
            project_path,
            "test-repo",
            branch,
            no_recycle=True,
            run_install=False,
        )

        assert result.action == "created"
        assert result.sync is not None
        assert result.sync.success is True, result.sync.message
        # origin/main is now an ancestor of the branch tip: it was rebased.
        merged = run_git(
            result.path,
            "merge-base",
            "--is-ancestor",
            "origin/main",
            "HEAD",
            check=False,
        )
        assert merged.returncode == 0
        assert result.sync.pushed is True

    def test_an_open_announces_the_move_of_local_main(
        self, project_with_worktree, quiet_finalize
    ):
        """The open's fetch moved local main, and the open says so."""
        project_path, worktree_path, remote_path = project_with_worktree
        branch = self._stale_branch(project_path, worktree_path, remote_path)
        lines: list[str] = []

        setup_worktree_for_branch(
            project_path,
            "test-repo",
            branch,
            no_recycle=True,
            run_install=False,
            announce=lines.append,
        )

        assert any("Fast-forwarded main" in line for line in lines), lines

    def test_recycled_worktree_is_rebased(self, project_with_worktree, quiet_finalize):
        project_path, worktree_path, remote_path = project_with_worktree
        branch = self._stale_branch(project_path, worktree_path, remote_path)
        # The alpha worktree is detached, clean and at origin/main → recyclable.

        result = setup_worktree_for_branch(
            project_path,
            "test-repo",
            branch,
            run_install=False,
        )

        assert result.action == "recycled"
        assert result.sync is not None
        assert result.sync.success is True, result.sync.message
        merged = run_git(
            result.path,
            "merge-base",
            "--is-ancestor",
            "origin/main",
            "HEAD",
            check=False,
        )
        assert merged.returncode == 0

    def test_reused_worktree_is_rebased_without_pushing(
        self, project_with_worktree, quiet_finalize
    ):
        """Reopening a worktree puts its branch on current code, and stops there.

        The remote is left alone: an agent may be live in the worktree, and a
        force-push would rewrite history under it.
        """
        project_path, worktree_path, remote_path = project_with_worktree
        # The fixture's alpha worktree already has feature/work checked out.
        create_commit(worktree_path, "work.txt", "work\n", "Branch work")
        push_branch(worktree_path, "feature/work")
        remote_before = run_git(
            worktree_path, "rev-parse", "origin/feature/work"
        ).stdout.strip()
        push_to_origin_main(project_path, remote_path)

        result = setup_worktree_for_branch(
            project_path,
            "test-repo",
            "feature/work",
            run_install=False,
        )

        assert result.action == "reused"
        assert result.sync is not None
        assert result.sync.success is True, result.sync.message
        assert result.sync.pushed is False
        merged = run_git(
            result.path,
            "merge-base",
            "--is-ancestor",
            "origin/main",
            "HEAD",
            check=False,
        )
        assert merged.returncode == 0
        # The remote branch is untouched.
        assert (
            run_git(worktree_path, "rev-parse", "origin/feature/work").stdout.strip()
            == remote_before
        )

    def test_a_live_session_skips_the_reuse_rebase(
        self, project_with_worktree, quiet_finalize
    ):
        """A rebase under a running agent rewrites the commits it is building on."""
        project_path, worktree_path, remote_path = project_with_worktree
        create_commit(worktree_path, "work.txt", "work\n", "Branch work")
        push_to_origin_main(project_path, remote_path)
        head_before = rev_parse(worktree_path)
        live = MagicMock()
        live.all_for.return_value = [MagicMock()]
        lines: list[str] = []

        result = setup_worktree_for_branch(
            project_path,
            "test-repo",
            "feature/work",
            run_install=False,
            live=live,
            announce=lines.append,
        )

        assert result.action == "reused"
        assert result.sync is None
        assert rev_parse(worktree_path) == head_before
        assert any("live session" in line for line in lines), lines

    def test_reuse_does_not_autosquash_fixup_commits(
        self, project_with_worktree, quiet_finalize
    ):
        """A reopen is not a squash: a pending fixup! survives as its own commit."""
        project_path, worktree_path, remote_path = project_with_worktree
        create_commit(worktree_path, "work.txt", "work\n", "Branch work")
        create_commit(worktree_path, "more.txt", "more\n", "fixup! Branch work")
        push_to_origin_main(project_path, remote_path)

        result = setup_worktree_for_branch(
            project_path,
            "test-repo",
            "feature/work",
            run_install=False,
        )

        assert result.sync is not None and result.sync.success is True
        subjects = run_git(
            result.path, "log", "--format=%s", "origin/main..HEAD"
        ).stdout.split("\n")
        assert "fixup! Branch work" in subjects

    def test_reuse_keeps_uncommitted_work(self, project_with_worktree, quiet_finalize):
        """The rebase autostashes, so a dirty worktree is rebased, not refused."""
        project_path, worktree_path, remote_path = project_with_worktree
        create_commit(worktree_path, "work.txt", "work\n", "Branch work")
        push_to_origin_main(project_path, remote_path)
        scratch = worktree_path / "scratch.txt"
        scratch.write_text("work in progress\n")

        result = setup_worktree_for_branch(
            project_path,
            "test-repo",
            "feature/work",
            run_install=False,
        )

        assert result.sync is not None
        assert result.sync.success is True, result.sync.message
        assert scratch.read_text() == "work in progress\n"
        merged = run_git(
            result.path,
            "merge-base",
            "--is-ancestor",
            "origin/main",
            "HEAD",
            check=False,
        )
        assert merged.returncode == 0

    def test_brand_new_branch_is_synced_but_never_closed(
        self, project_with_worktree, quiet_finalize
    ):
        """A branch with no commits is 'empty' — close_if_empty must stay off."""
        project_path, worktree_path, remote_path = project_with_worktree

        result = setup_worktree_for_branch(
            project_path,
            "test-repo",
            "feature/brand-new",
            no_recycle=True,
            run_install=False,
        )

        assert result.sync is not None
        assert result.sync.success is True, result.sync.message
        assert result.sync.closed is False
        assert result.sync.pushed is False  # no origin/<branch> to push to
        assert get_current_branch(result.path) == "feature/brand-new"

    def test_a_conflict_on_open_stays_in_progress_and_is_reported(
        self, project_with_worktree
    ):
        project_path, worktree_path, remote_path = project_with_worktree
        branch = self._conflicting_branch(project_path, worktree_path, remote_path)

        with (
            patch("mael_domain.worktree.setup_claude_memory_symlink"),
            patch("mael_domain.worktree.run_install_cmd") as install,
            patch(
                "mael_domain.worktree.apply_worktree_config",
                return_value=ConfigWrite(False, False, []),
            ) as local_md,
        ):
            result = setup_worktree_for_branch(
                project_path, "test-repo", branch, no_recycle=True
            )

        assert result.sync is not None and result.sync.success is False
        assert rebase_in_progress(result.path)
        assert result.conflict is not None
        assert rev_parse(result.path).startswith(result.conflict.head)
        assert "could not apply" in result.conflict.message
        # The agent the launch starts takes the conflict; install waits.
        install.assert_not_called()
        # The agent never writes the config, so the open writes the untracked part:
        # a tracked edit would stay dirty and fold into a replayed commit.
        assert local_md.call_args.kwargs == {"tracked": False}
        check_synced("t1", branch, result)

    def test_a_conflict_on_reuse_stays_in_progress_and_is_reported(
        self, project_with_worktree, quiet_finalize
    ):
        project_path, worktree_path, remote_path = project_with_worktree
        # Conflict the alpha worktree's own branch against origin/main.
        make_conflict(project_path, worktree_path, remote_path)

        result = setup_worktree_for_branch(
            project_path, "test-repo", "feature/work", run_install=False
        )

        assert result.action == "reused"
        assert rebase_in_progress(worktree_path)
        assert result.conflict is not None
        assert rev_parse(worktree_path).startswith(result.conflict.head)
        check_synced("t1", "feature/work", result)

    def test_a_failed_fetch_on_reuse_blocks_the_launch(
        self, project_with_worktree, quiet_finalize
    ):
        """No rebase ran, so no conflict: the launch must not start on stale code."""
        project_path, _, _ = project_with_worktree

        with patch("mael_domain.worktree.ensure_fetched") as fetch:
            fetch.side_effect = subprocess.CalledProcessError(1, ["git", "fetch"])
            result = setup_worktree_for_branch(
                project_path, "test-repo", "feature/work", run_install=False
            )

        assert result.sync is not None and result.sync.success is False
        assert result.conflict is None
        with pytest.raises(LaunchBlocked):
            check_synced("t1", "feature/work", result)

    def test_a_rebase_that_refused_to_start_blocks_the_launch(
        self, project_with_worktree, quiet_finalize
    ):
        """A locked index fails the rebase before it starts: nothing is left to resolve."""
        project_path, worktree_path, remote_path = project_with_worktree
        make_conflict(project_path, worktree_path, remote_path)
        lock = Path(
            run_git(
                worktree_path, "rev-parse", "--git-path", "index.lock"
            ).stdout.strip()
        )
        if not lock.is_absolute():
            lock = worktree_path / lock
        lock.touch()

        result = setup_worktree_for_branch(
            project_path, "test-repo", "feature/work", run_install=False
        )

        assert result.sync is not None and result.sync.success is False
        assert not rebase_in_progress(worktree_path)
        assert result.conflict is None
        with pytest.raises(LaunchBlocked):
            check_synced("t1", "feature/work", result)

    def test_a_rebase_in_progress_is_not_rebased_again(
        self, project_with_worktree, quiet_finalize
    ):
        """A free agent's open, started on a sync's conflict, finds it unmoved."""
        project_path, worktree_path, remote_path = project_with_worktree
        make_conflict(project_path, worktree_path, remote_path)
        run_git(worktree_path, "rebase", "origin/main", check=False)
        assert rebase_in_progress(worktree_path)

        result = setup_worktree_for_branch(
            project_path, "test-repo", "feature/work", run_install=False
        )

        assert (result.action, result.path, result.sync, result.conflict) == (
            "reused",
            worktree_path,
            None,
            None,
        )
        assert rebase_in_progress(worktree_path)

    def _conflicting_branch(self, project_path, worktree_path, remote_path):
        """A pushed branch whose README edit conflicts with a later origin/main edit."""
        branch = "feature/conflicting"
        run_git(worktree_path, "checkout", "-b", branch)
        create_commit(
            worktree_path, "README.md", "# Feature version\n", "Feature README"
        )
        push_branch(worktree_path, branch)
        run_git(worktree_path, "checkout", "--detach", "origin/main")
        run_git(worktree_path, "branch", "-D", branch)
        # Upstream edits the same line.
        push_to_origin_main(
            project_path, remote_path, "README.md", "# Upstream version\n"
        )
        return branch


class TestSyncNoPushAgainstRealGit:
    """`mael sync --no-push` against a real remote: rebases, publishes nothing."""

    def test_no_push_rebases_and_leaves_origin_where_it_was(
        self, project_with_worktree
    ):
        project_path, worktree_path, remote_path = project_with_worktree
        create_commit(worktree_path, "work.txt", "work\n", "Branch work")
        push_branch(worktree_path, "feature/work")
        remote_before = run_git(
            worktree_path, "rev-parse", "origin/feature/work"
        ).stdout.strip()
        push_to_origin_main(project_path, remote_path)

        result = rebase_worktree(worktree_path, squash=False)

        assert result.success is True, result.message
        assert result.pushed is False
        merged = run_git(
            worktree_path,
            "merge-base",
            "--is-ancestor",
            "origin/main",
            "HEAD",
            check=False,
        )
        assert merged.returncode == 0
        assert (
            run_git(worktree_path, "rev-parse", "origin/feature/work").stdout.strip()
            == remote_before
        )


# ---------------------------------------------------------------------------
# merged_sync
# ---------------------------------------------------------------------------


class TestMergedSync:
    """The **Merged sync**: onto origin/main, past the merged PR's head."""

    def _squash_merged(self, project_path, worktree_path, remote_path) -> str:
        """Two commits on the branch, squash-merged into origin's main.

        A plain rebase replays the first commit onto the squash and conflicts.
        Returns the merged head.
        """
        create_commit(worktree_path, "work.txt", "one\n", "Work, part one")
        head = create_commit(worktree_path, "work.txt", "two\n", "Work, part two")
        push_branch(worktree_path, "feature/work")
        push_to_origin_main(project_path, remote_path, "work.txt", "two\n")
        return head

    def test_a_branch_with_nothing_new_ends_at_origin_main(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        head = self._squash_merged(project_path, worktree_path, remote_path)

        result = merged_sync(worktree_path, head, max_age=math.inf)

        assert result.success, result.message
        assert rev_parse(worktree_path) == rev_parse(worktree_path, "origin/main")
        assert get_current_branch(worktree_path) == "feature/work"

    def test_a_commit_after_the_merged_head_stays(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        head = self._squash_merged(project_path, worktree_path, remote_path)
        create_commit(worktree_path, "later.txt", "later\n", "Later work")

        result = merged_sync(worktree_path, head, max_age=math.inf)

        assert result.success, result.message
        assert rev_parse(worktree_path, "HEAD~1") == rev_parse(
            worktree_path, "origin/main"
        )
        assert (worktree_path / "later.txt").read_text() == "later\n"

    def test_dirty_files_survive(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        head = self._squash_merged(project_path, worktree_path, remote_path)
        (worktree_path / "notes.txt").write_text("draft\n")
        (worktree_path / "work.txt").write_text("three\n")

        result = merged_sync(worktree_path, head, max_age=math.inf)

        assert result.success, result.message
        assert (worktree_path / "notes.txt").read_text() == "draft\n"
        assert (worktree_path / "work.txt").read_text() == "three\n"

    def test_a_conflict_stays_in_progress(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        head = self._squash_merged(project_path, worktree_path, remote_path)
        create_commit(worktree_path, "README.md", "# Feature\n", "Feature README")
        push_to_origin_main(project_path, remote_path, "README.md", "# Upstream\n")

        result = merged_sync(worktree_path, head, max_age=math.inf)

        assert (result.success, result.had_conflicts) == (False, True)
        assert "CONFLICT" in result.message
        assert rebase_in_progress(worktree_path)

    def test_a_worktree_mid_rebase_is_not_touched(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        make_conflict(project_path, worktree_path, remote_path)
        run_git(worktree_path, "rebase", "origin/main", check=False)
        stopped_at = rev_parse(worktree_path)

        result = merged_sync(worktree_path, "0" * 40, max_age=math.inf)

        assert (result.success, result.had_conflicts) == (False, False)
        assert rev_parse(worktree_path) == stopped_at

    def test_nothing_is_pushed(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        head = self._squash_merged(project_path, worktree_path, remote_path)

        merged_sync(worktree_path, head, max_age=math.inf)

        run_git(worktree_path, "fetch", "origin")
        assert rev_parse(worktree_path, "origin/feature/work") == head

    def test_a_head_not_in_the_branch_is_a_plain_rebase(self, project_with_worktree):
        project_path, worktree_path, remote_path = project_with_worktree
        create_commit(worktree_path, "work.txt", "work\n", "Branch work")
        push_to_origin_main(project_path, remote_path)

        result = merged_sync(worktree_path, "0" * 40, max_age=math.inf)

        assert result.success, result.message
        assert rev_parse(worktree_path, "HEAD~1") == rev_parse(
            worktree_path, "origin/main"
        )


def test_a_worktree_mid_rebase_is_found_by_its_branch(project_with_worktree):
    """Git lists it as detached; the open must still find it, not make another."""
    project_path, worktree_path, remote_path = project_with_worktree
    make_conflict(project_path, worktree_path, remote_path)
    run_git(worktree_path, "rebase", "origin/main", check=False)
    assert rebase_in_progress(worktree_path)

    assert find_worktree_by_branch(project_path, "feature/work") == worktree_path
