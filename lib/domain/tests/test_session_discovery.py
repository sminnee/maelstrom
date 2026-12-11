"""Tests for mael_domain.session_discovery: live claude processes → cwd → worktree.

Liveness is read from :mod:`mael_common.process_table`. These tests fake that
module's three readers at ``session_discovery``'s import of them, rather than
the shell: how ``ps`` and ``lsof`` output parses is ``test_process_table``'s
concern.
"""

import asyncio
from pathlib import Path

import pytest

from mael_common.process_table import ProcessInfo, ProcessTableUnavailable
from mael_domain import session_discovery


def fake_table(monkeypatch, commands: dict[int, str], cwds: dict[int, str]):
    """A process table of ``pid -> command``, where ``lsof`` can read ``cwds``.

    Every reader ``session_discovery`` uses answers from the same two maps, so
    a test states the machine once.
    """

    async def processes():
        return [ProcessInfo(pid, pid, command) for pid, command in commands.items()]

    async def cwds_for(pids):
        return {pid: Path(cwds[pid]) for pid in pids if pid in cwds}

    async def command_of(pid):
        return commands.get(pid)

    monkeypatch.setattr(session_discovery, "list_claude_processes", processes)
    monkeypatch.setattr(session_discovery, "cwds_for_pids", cwds_for)
    monkeypatch.setattr(session_discovery, "command_of", command_of)


SID_A = "97894d02-f335-5ea3-9d9f-050330a4902b"
SID_B = "94063899-7207-57ac-9629-4cc8d130667f"


def sweep():
    return asyncio.run(session_discovery.all_live_sessions())


class TestAllLiveSessions:
    def test_empty_when_no_claude(self, monkeypatch):
        fake_table(monkeypatch, {}, {})
        assert sweep() == []

    def test_pairs_each_pid_with_its_cwd(self, monkeypatch):
        fake_table(
            monkeypatch,
            {42: "claude", 99: "claude"},
            {42: "/w/alpha", 99: "/w/echo"},
        )
        assert sweep() == [
            session_discovery.LiveSession(pid=42, cwd=Path("/w/alpha")),
            session_discovery.LiveSession(pid=99, cwd=Path("/w/echo")),
        ]

    def test_skips_pid_without_cwd(self, monkeypatch):
        fake_table(monkeypatch, {42: "claude", 99: "claude"}, {42: "/w/alpha"})
        assert sweep() == [session_discovery.LiveSession(pid=42, cwd=Path("/w/alpha"))]

    def test_a_closed_process_table_reads_as_no_sessions(self, monkeypatch):
        """The sandbox refuses ``ps``; "is anything live?" gets "no", not a crash."""

        async def closed():
            raise ProcessTableUnavailable("pgrep exited 3")

        monkeypatch.setattr(session_discovery, "list_claude_processes", closed)
        assert sweep() == []

    def test_only_a_claude_executable_is_a_session(self, monkeypatch):
        """The table also holds processes that carry a driven agent's flags.

        A wrapper whose executable is not ``claude`` is not a session, which is
        the test ``pgrep -x claude`` makes.
        """
        fake_table(
            monkeypatch,
            {
                42: "/opt/homebrew/bin/claude --session-id " + SID_A,
                43: "node wrapper.js --permission-prompt-tool stdio",
            },
            {42: "/w/alpha", 43: "/w/alpha"},
        )
        assert [s.pid for s in sweep()] == [42]

    def test_captures_session_id_from_the_command(self, monkeypatch):
        fake_table(
            monkeypatch,
            {47519: f"claude --session-id {SID_A} --foo bar"},
            {47519: "/w/delta"},
        )
        assert sweep() == [
            session_discovery.LiveSession(
                pid=47519, cwd=Path("/w/delta"), session_id=SID_A
            )
        ]

    def test_captures_session_id_from_a_resumed_session(self, monkeypatch):
        # A resumed session carries `--resume <uuid>`, not `--session-id`. Miss
        # it and the run-guard lets a second launch of the same task through.
        fake_table(
            monkeypatch,
            {47519: f"claude -p --resume {SID_A} --verbose"},
            {47519: "/w/delta"},
        )
        assert sweep()[0].session_id == SID_A

    def test_session_id_none_when_flag_absent(self, monkeypatch):
        # A bare `claude` launched outside mael has no --session-id.
        fake_table(monkeypatch, {42: "claude --resume"}, {42: "/w/alpha"})
        assert sweep()[0].session_id is None

    def test_session_id_matched_per_pid(self, monkeypatch):
        fake_table(
            monkeypatch,
            {99: f"claude --session-id {SID_B}", 42: f"claude --session-id {SID_A}"},
            {42: "/w/alpha", 99: "/w/echo"},
        )
        assert {s.pid: s.session_id for s in sweep()} == {42: SID_A, 99: SID_B}


def _make_worktree(root: Path, name: str, *, bare: bool = False) -> Path:
    """Create a worktree dir under ``root`` with a ``.git`` marker.

    A linked worktree carries a ``.git`` *file* (the gitdir pointer); the main
    checkout carries a ``.git`` *dir*. :attr:`LiveSession.worktree` only checks
    existence, so ``bare`` picks which kind to lay down.
    """
    wt = root / name
    wt.mkdir(parents=True, exist_ok=True)
    if bare:
        (wt / ".git").mkdir()
    else:
        (wt / ".git").write_text("gitdir: /somewhere\n")
    return wt


class TestLiveSessionWorktree:
    def test_cwd_at_worktree_root(self, tmp_path):
        alpha = _make_worktree(tmp_path, "alpha")
        sess = session_discovery.LiveSession(pid=1, cwd=alpha)
        assert sess.worktree == alpha

    def test_cwd_in_subdir_walks_up(self, tmp_path):
        # A session cd'd into a subdir attributes to the worktree root.
        alpha = _make_worktree(tmp_path, "alpha")
        (alpha / "src").mkdir()
        sess = session_discovery.LiveSession(pid=1, cwd=alpha / "src")
        assert sess.worktree == alpha

    def test_nested_worktree_wins_over_parent(self, tmp_path):
        # A nested worktree has its own .git, so the nearest-.git walk stops
        # there rather than attributing to the parent worktree.
        main = _make_worktree(tmp_path, "_main", bare=True)
        nested = _make_worktree(main, "nested")
        sess = session_discovery.LiveSession(pid=1, cwd=nested)
        assert sess.worktree == nested

    def test_none_when_no_git_ancestor(self, tmp_path):
        loose = tmp_path / "loose"
        loose.mkdir()
        sess = session_discovery.LiveSession(pid=1, cwd=loose)
        assert sess.worktree is None


class TestLiveSessionSet:
    def test_all_for_returns_every_match(self, tmp_path):
        alpha = _make_worktree(tmp_path, "alpha")
        echo = _make_worktree(tmp_path, "echo")
        (alpha / "src").mkdir()
        sessions = [
            session_discovery.LiveSession(pid=1, cwd=alpha),
            session_discovery.LiveSession(pid=2, cwd=echo),
            session_discovery.LiveSession(pid=3, cwd=alpha / "src"),
        ]
        result = session_discovery.LiveSessionSet(sessions).all_for(alpha)
        assert [s.pid for s in result] == [1, 3]

    def test_active_for_returns_first_match(self, tmp_path):
        alpha = _make_worktree(tmp_path, "alpha")
        echo = _make_worktree(tmp_path, "echo")
        sessions = [
            session_discovery.LiveSession(pid=1, cwd=echo),
            session_discovery.LiveSession(pid=2, cwd=alpha),
        ]
        s = session_discovery.LiveSessionSet(sessions).active_for(alpha)
        assert s is not None and s.pid == 2

    def test_active_for_none_when_no_match(self, tmp_path):
        alpha = _make_worktree(tmp_path, "alpha")
        echo = _make_worktree(tmp_path, "echo")
        sessions = [session_discovery.LiveSession(pid=1, cwd=echo)]
        assert session_discovery.LiveSessionSet(sessions).active_for(alpha) is None

    def test_count_for(self, tmp_path):
        alpha = _make_worktree(tmp_path, "alpha")
        echo = _make_worktree(tmp_path, "echo")
        sessions = [
            session_discovery.LiveSession(pid=1, cwd=alpha),
            session_discovery.LiveSession(pid=2, cwd=alpha),
            session_discovery.LiveSession(pid=3, cwd=echo),
        ]
        assert session_discovery.LiveSessionSet(sessions).count_for(alpha) == 2

    def test_nested_worktree_not_attributed_to_parent(self, tmp_path):
        main = _make_worktree(tmp_path, "_main", bare=True)
        nested = _make_worktree(main, "nested")
        sessions = [session_discovery.LiveSession(pid=1, cwd=nested)]
        live = session_discovery.LiveSessionSet(sessions)
        assert live.count_for(main) == 0
        assert [s.pid for s in live.all_for(nested)] == [1]

    def test_for_session_id_finds_match(self):
        a = "97894d02-f335-5ea3-9d9f-050330a4902b"
        b = "94063899-7207-57ac-9629-4cc8d130667f"
        sessions = [
            session_discovery.LiveSession(pid=1, cwd=Path("/w/a"), session_id=a),
            session_discovery.LiveSession(pid=2, cwd=Path("/w/b"), session_id=b),
        ]
        live = session_discovery.LiveSessionSet(sessions)
        found_a = live.for_session_id(a)
        found_b = live.for_session_id(b)
        assert found_a is not None and found_a.pid == 1
        assert found_b is not None and found_b.pid == 2

    def test_for_session_id_none_when_no_match(self):
        sessions = [
            session_discovery.LiveSession(
                pid=1,
                cwd=Path("/w/a"),
                session_id="97894d02-f335-5ea3-9d9f-050330a4902b",
            ),
        ]
        live = session_discovery.LiveSessionSet(sessions)
        assert live.for_session_id("94063899-7207-57ac-9629-4cc8d130667f") is None

    def test_for_session_id_ignores_none_ids(self):
        # A session without a session-id must never match a None lookup key
        # (there is no None key), and must not be returned by any real lookup.
        sessions = [session_discovery.LiveSession(pid=1, cwd=Path("/w/a"))]
        live = session_discovery.LiveSessionSet(sessions)
        assert live.for_session_id("anything") is None

    def test_sweeps_lazily_when_no_sessions_passed(self, monkeypatch, tmp_path):
        alpha = _make_worktree(tmp_path, "alpha")
        calls = []

        async def sweep():
            calls.append(1)
            return [session_discovery.LiveSession(pid=1, cwd=alpha)]

        monkeypatch.setattr(session_discovery, "all_live_sessions", sweep)
        live = session_discovery.LiveSessionSet()
        assert live.count_for(alpha) == 1
        assert live.all_for(alpha)[0].pid == 1
        assert calls == [1]  # swept once, then reused

    def test_sweep_is_the_async_entry_point(self, monkeypatch, tmp_path):
        """``await sweep()`` fills the same cache the sync property would."""
        alpha = _make_worktree(tmp_path, "alpha")
        calls = []

        async def sweep():
            calls.append(1)
            return [session_discovery.LiveSession(pid=1, cwd=alpha)]

        monkeypatch.setattr(session_discovery, "all_live_sessions", sweep)
        live = session_discovery.LiveSessionSet()
        assert asyncio.run(live.sweep()) is live
        assert live.count_for(alpha) == 1
        assert calls == [1]  # the property reads the cache, it does not re-sweep


class TestResolve:
    """``LiveSessionSet.resolve`` — pid, full uuid, or unique uuid prefix.

    A handle is what a user types on the command line, so it has to cover both
    ids a session can be named by. A pid always resolves: a session started
    outside ``mael`` carries no ``--session-id``, and a session that has run
    ``/clear`` no longer carries its live id in argv.
    """

    _A = "97894d02-f335-5ea3-9d9f-050330a4902b"
    _B = "94063899-7207-57ac-9629-4cc8d130667f"

    def _set(self):
        return session_discovery.LiveSessionSet(
            [
                session_discovery.LiveSession(
                    pid=101, cwd=Path("/w/a"), session_id=self._A
                ),
                session_discovery.LiveSession(
                    pid=202, cwd=Path("/w/b"), session_id=self._B
                ),
                session_discovery.LiveSession(pid=303, cwd=Path("/w/c")),
            ]
        )

    def test_resolves_a_pid(self):
        assert self._set().resolve("202").pid == 202

    def test_resolves_a_pid_for_a_session_with_no_session_id(self):
        assert self._set().resolve("303").pid == 303

    def test_resolves_a_full_uuid(self):
        assert self._set().resolve(self._A).pid == 101

    def test_resolves_a_unique_prefix(self):
        assert self._set().resolve("97894d02").pid == 101

    def test_rejects_a_prefix_shorter_than_four_characters(self):
        # "b9c" prefixes exactly one session id, but three characters is below
        # the floor, so it is a miss rather than a match.
        live = session_discovery.LiveSessionSet(
            [
                session_discovery.LiveSession(
                    pid=1,
                    cwd=Path("/w/a"),
                    session_id="b9c4d02f-f335-5ea3-9d9f-050330a4902b",
                ),
            ]
        )
        with pytest.raises(KeyError):
            live.resolve("b9c")
        assert live.resolve("b9c4").pid == 1

    def test_ambiguous_prefix_raises_value_error_naming_candidates(self):
        live = session_discovery.LiveSessionSet(
            [
                session_discovery.LiveSession(
                    pid=1, cwd=Path("/w/a"), session_id="abcd1111"
                ),
                session_discovery.LiveSession(
                    pid=2, cwd=Path("/w/b"), session_id="abcd2222"
                ),
            ]
        )
        with pytest.raises(ValueError) as exc:
            live.resolve("abcd")
        assert "abcd1111" in str(exc.value)
        assert "abcd2222" in str(exc.value)

    def test_unknown_handle_raises_key_error(self):
        with pytest.raises(KeyError):
            self._set().resolve("zzzzzzzz")

    def test_unknown_pid_raises_key_error(self):
        with pytest.raises(KeyError):
            self._set().resolve("999")

    def test_a_full_uuid_wins_over_a_pid_shaped_lookup(self):
        # An all-digit handle is a pid, never a uuid prefix: uuids are hex with
        # dashes, and a pid is what a user reads off `session list`.
        live = session_discovery.LiveSessionSet(
            [
                session_discovery.LiveSession(
                    pid=1234,
                    cwd=Path("/w/a"),
                    session_id="1234abcd-0000-0000-0000-000000000000",
                ),
            ]
        )
        assert live.resolve("1234").pid == 1234


class TestSessionForPid:
    """``session_for_pid`` — a session read from one process, not from a sweep.

    The sweep misses the ``claude`` that runs ``mael`` on some setups, so a pid
    the caller already trusts is read directly. It answers ``None`` rather than
    guessing: a pid that is not a ``claude``, or whose cwd cannot be read, is not
    a session this can describe.
    """

    _CLAUDE = (
        "/opt/homebrew/bin/claude --session-id 1111abcd-0000-0000-0000-000000000000"
    )

    def _for(self, monkeypatch, command, cwd="/w/alpha"):
        fake_table(
            monkeypatch,
            {42: command} if command is not None else {},
            {42: cwd} if cwd is not None else {},
        )
        return asyncio.run(session_discovery.session_for_pid(42))

    def test_reads_cwd_and_session_id_from_the_process(self, monkeypatch):
        sess = self._for(monkeypatch, self._CLAUDE)
        assert sess == session_discovery.LiveSession(
            pid=42,
            cwd=Path("/w/alpha"),
            session_id="1111abcd-0000-0000-0000-000000000000",
        )

    def test_resolves_a_claude_started_without_a_session_id(self, monkeypatch):
        # A bare `claude` carries no --session-id. It is still a session.
        sess = self._for(monkeypatch, "/opt/homebrew/bin/claude")
        assert sess is not None
        assert sess.session_id is None

    def test_none_when_the_pid_is_not_a_claude(self, monkeypatch):
        # Ending a session signals the pid, so a pid that is not a claude must
        # not resolve — a typo would otherwise SIGTERM an unrelated process.
        assert self._for(monkeypatch, "/usr/local/bin/postgres -D /data") is None

    def test_none_when_the_process_is_gone(self, monkeypatch):
        assert self._for(monkeypatch, None) is None

    def test_none_when_the_cwd_cannot_be_read(self, monkeypatch):
        # Without a cwd there is no project or worktree to report, and the
        # caller's own cwd must never stand in for the session's.
        assert self._for(monkeypatch, self._CLAUDE, cwd=None) is None

    def test_a_claude_named_by_a_path_still_resolves(self, monkeypatch):
        # The command is a path, so match the executable name, not the whole line.
        assert (
            self._for(monkeypatch, "/Users/me/.local/bin/claude --resume x") is not None
        )

    def test_a_command_merely_mentioning_claude_does_not_resolve(self, monkeypatch):
        # `mael` itself has "claude" all over its argv; only the executable counts.
        assert self._for(monkeypatch, "python -m maelstrom session end claude") is None


class TestLiveSessionIds:
    def test_gives_each_id_in_a_command_line(self, monkeypatch):
        fake_table(
            monkeypatch, {1: f"claude --resume {SID_A}", 2: "claude --resume"}, {}
        )
        assert asyncio.run(session_discovery.live_session_ids()) == {SID_A}

    def test_a_closed_process_table_is_an_error(self, monkeypatch):
        async def closed():
            raise ProcessTableUnavailable("pgrep exited 3")

        monkeypatch.setattr(session_discovery, "list_claude_processes", closed)
        with pytest.raises(ProcessTableUnavailable):
            asyncio.run(session_discovery.live_session_ids())
