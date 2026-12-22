"""Tests for the pure half of mael_common.shell: Command, normalise, Env, describe."""

from pathlib import Path

import pytest

from mael_common.shell.command import (
    Command,
    Pipeline,
    RawShell,
    describe,
    normalise,
    with_env,
    with_secrets,
    without_env,
)
from mael_common.shell.env import Env, resolve_env


def _launch_pipeline() -> Pipeline:
    return Pipeline(
        [
            Command(["mael", "task", "prompt", "t1", "--project", "proj"]),
            Command(
                ["claude", "--permission-mode", "plan"],
                env=Env(set={"MAEL_TASK_ID": "t1"}),
            ),
        ]
    )


class TestDescribe:
    @pytest.mark.parametrize(
        "cmd,expected",
        [
            (Command(["git", "status"]), "git status"),
            (Command(["echo", "hi there"]), "echo 'hi there'"),
            (Command(RawShell("echo a | tr a b")), "echo a | tr a b"),
            (Command(RawShell("ls", args=("a b",))), "ls 'a b'"),
        ],
    )
    def test_describe(self, cmd, expected):
        assert describe(cmd) == expected

    def test_the_outer_env_shows_names_with_masked_values(self):
        cmd = with_secrets(
            with_env(Command(["gh", "pr", "list"]), {"A": "1"}), {"GH_TOKEN": "s3cret"}
        )

        assert describe(cmd) == "A=*** GH_TOKEN=*** gh pr list"
        assert "s3cret" not in repr(cmd)

    def test_a_stage_env_shows_its_value_on_its_stage_only(self):
        left, right = describe(Command(_launch_pipeline())).split(" | ", 1)

        assert left == "mael task prompt t1 --project proj"
        assert right == "MAEL_TASK_ID=t1 claude --permission-mode plan"


class TestNormalise:
    @pytest.mark.parametrize(
        "env",
        [
            pytest.param(Env(), id="no-env"),
            pytest.param(Env(set={"X": "1"}), id="set"),
            pytest.param(Env(inherit=False, secret={"X": "1"}), id="whole"),
        ],
    )
    def test_a_lone_command_never_takes_a_shell(self, env, tmp_path):
        cmd = Command(["git", "a; whoami"], cwd=tmp_path, env=env)

        assert normalise(cmd) is cmd
        assert normalise(cmd, replace_process=True) is cmd

    def test_a_pipeline_runs_through_sh_and_keeps_cwd_and_env(self, tmp_path):
        env = Env(set={"OUTER": "1"})
        cmd = Command(_launch_pipeline(), cwd=tmp_path, env=env)

        n = normalise(cmd)

        assert n.run == [
            "sh",
            "-c",
            "mael task prompt t1 --project proj "
            "| MAEL_TASK_ID=t1 claude --permission-mode plan",
        ]
        assert (n.cwd, n.env) == (tmp_path, env)

    def test_replace_process_prefixes_exec_to_a_pipeline(self):
        assert (
            normalise(Command(_launch_pipeline()), replace_process=True)
            .argv[2]
            .startswith("exec mael task prompt")
        )

    def test_replace_process_keeps_raw_text_whole(self):
        """A script can hold more than one statement: ``exec`` would break it."""
        raw = RawShell("read line; echo $line")
        assert normalise(Command(raw), replace_process=True).argv == [
            "sh",
            "-c",
            "read line; echo $line",
            "sh",
        ]

    def test_raw_shell_args_reach_dollar_at_unparsed(self):
        cmd = Command(RawShell("pytest", args=("a; whoami", "$X"), name="test"))

        assert cmd.argv == ["sh", "-c", 'pytest "$@"', "test", "a; whoami", "$X"]


class TestPipeline:
    @pytest.mark.parametrize(
        "stage",
        [
            pytest.param(Command(["b"], cwd=Path("/x")), id="folder"),
            pytest.param(Command(["b"], env=Env(secret={"S": "1"})), id="secret"),
            pytest.param(Command(["b"], env=Env(unset=frozenset({"U"}))), id="unset"),
            pytest.param(Command(["b"], env=Env(inherit=False)), id="whole-env"),
            pytest.param(Command(RawShell("b")), id="raw-shell"),
        ],
    )
    def test_a_pipeline_refuses_a_bad_stage_when_built(self, stage):
        with pytest.raises(ValueError):
            Pipeline([Command(["a"]), stage])


class TestEnv:
    BASE = {"KEEP": "base", "DROP": "base", "OVER": "base", "SECRET": "base"}

    def test_resolution_order_is_inherit_unset_set_secret(self):
        env = Env(
            set={"OVER": "set", "SECRET": "set", "NEW": "set"},
            unset=frozenset({"DROP", "OVER"}),
            secret={"SECRET": "secret"},
        )

        assert resolve_env(env, self.BASE) == {
            "KEEP": "base",
            "OVER": "set",
            "SECRET": "secret",
            "NEW": "set",
        }

    def test_a_whole_env_inherits_nothing(self):
        env = Env(inherit=False, set={"A": "1"})

        assert resolve_env(env, self.BASE) == {"A": "1"}

    def test_with_env_cannot_beat_a_secret(self):
        cmd = with_env(with_secrets(Command(["x"]), {"T": "secret"}), {"T": "plain"})

        assert resolve_env(cmd.env, {})["T"] == "secret"

    def test_without_env_removes_inherited_and_earlier_values(self):
        cmd = without_env(with_env(Command(["x"]), {"NEW": "1"}), ["NEW", "DROP"])

        assert resolve_env(cmd.env, self.BASE).keys() == {"KEEP", "OVER", "SECRET"}

    def test_a_later_with_env_sets_a_removed_name_again(self):
        cmd = with_env(without_env(Command(["x"]), ["DROP"]), {"DROP": "again"})

        assert resolve_env(cmd.env, self.BASE)["DROP"] == "again"
