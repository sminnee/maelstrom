"""``check_project_host``: a worktree's ``host_checks:`` met on a fake host.

``which`` and ``run`` are fakes, so no test depends on the real host. The
Host check stamp lives under a temp ``~/.maelstrom``.
"""

import json
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path

import pytest
import yaml

from mael_domain.project_host_check import (
    UnmetEntry,
    check_project_host,
    install_command,
    parse_host_checks,
    run_bounded,
    stamp_path,
)


@pytest.fixture(autouse=True)
def maelstrom_dir(tmp_path, monkeypatch):
    path = tmp_path / "maelstrom"
    monkeypatch.setattr("mael_domain.context.get_maelstrom_dir", lambda: path)
    return path


@dataclass
class FakeHost:
    """Tools on PATH, and the exit code and output of each command."""

    tools: set[str] = field(default_factory=set)
    #: argv joined with spaces -> (exit code, stdout). Unlisted commands exit 1.
    replies: dict[str, tuple[int, str]] = field(default_factory=dict)
    ran: list[str] = field(default_factory=list)

    def which(self, name: str) -> str | None:
        return f"/bin/{name}" if name in self.tools else None

    def run(self, argv: list[str], cwd: Path) -> subprocess.CompletedProcess:
        joined = " ".join(argv)
        self.ran.append(joined)
        code, out = self.replies.get(joined, (1, ""))
        return subprocess.CompletedProcess(argv, code, out, "")

    def check(self, worktree: Path, platform: str = "linux", use_stamp: bool = False):
        return check_project_host(
            worktree,
            use_stamp=use_stamp,
            which=self.which,
            run=self.run,
            platform=platform,
        )


def worktree(tmp_path: Path, entries: list) -> Path:
    path = tmp_path / "wt"
    path.mkdir(exist_ok=True)
    (path / ".maelstrom.yaml").write_text(yaml.safe_dump({"host_checks": entries}))
    return path


def test_a_tool_on_path_is_met(tmp_path):
    host = FakeHost(tools={"jq"})
    assert host.check(worktree(tmp_path, [{"tool": "jq"}])).unmet == []


def test_a_missing_tool_is_unmet_with_its_install_command(tmp_path):
    wt = worktree(tmp_path, [{"tool": "jq", "apt": "jq", "hint": "Needed by ops."}])
    assert FakeHost().check(wt).unmet == [
        UnmetEntry(
            "jq", "jq is missing", "sudo apt-get install -y jq", "Needed by ops."
        )
    ]


@pytest.mark.parametrize(
    ("output", "met"),
    [
        pytest.param("v22.11.0\n", True, id="above"),
        pytest.param("v22\n", True, id="equal"),
        pytest.param("node v20.9.1", False, id="below"),
    ],
)
def test_a_version_below_min_version_is_unmet(tmp_path, output, met):
    host = FakeHost(tools={"node"}, replies={"node --version": (0, output)})
    unmet = host.check(
        worktree(tmp_path, [{"tool": "node", "min_version": "22"}])
    ).unmet
    assert (unmet == []) is met


def test_an_unreadable_version_is_unmet_and_says_so(tmp_path):
    host = FakeHost(tools={"node"}, replies={"node --version": (0, "unknown")})
    (unmet,) = host.check(
        worktree(tmp_path, [{"tool": "node", "min_version": "22"}])
    ).unmet
    assert "no version" in unmet.problem


@pytest.mark.parametrize(
    ("code", "problem"),
    [
        pytest.param(0, None, id="exit-0"),
        pytest.param(1, "`aws sts get-caller-identity` failed", id="exit-1"),
        pytest.param(124, "`aws sts get-caller-identity` timed out", id="timeout"),
    ],
)
def test_a_check_command_must_exit_0(tmp_path, code, problem):
    host = FakeHost(replies={"sh -c aws sts get-caller-identity": (code, "")})
    wt = worktree(tmp_path, [{"name": "aws", "check": "aws sts get-caller-identity"}])
    unmet = host.check(wt).unmet
    assert [u.problem for u in unmet] == ([] if problem is None else [problem])


def test_run_bounded_times_out_and_stops_what_the_command_started(
    tmp_path, monkeypatch
):
    monkeypatch.setattr("mael_domain.project_host_check.CHECK_TIMEOUT", 0.1)
    # The inner sh is a grandchild: killing only the outer sh misses it.
    result = run_bounded(["sh", "-c", "sh -c 'sleep 0.5; touch late'; true"], tmp_path)
    time.sleep(0.8)
    assert result.returncode == 124
    assert not (tmp_path / "late").exists()


@pytest.mark.parametrize(
    ("platform", "entry", "argv"),
    [
        pytest.param("darwin", {"brew": "a"}, "brew list --formula a", id="brew"),
        # A snap value can hold flags: the check names the package alone.
        pytest.param("linux", {"snap": "a --classic"}, "snap list a", id="snap-flags"),
    ],
)
def test_a_shorthand_only_entry_asks_its_package_manager(
    tmp_path, platform, entry, argv
):
    wt = worktree(tmp_path, [entry])
    assert FakeHost(replies={argv: (0, "")}).check(wt, platform).unmet == []
    (unmet,) = FakeHost().check(wt, platform).unmet
    assert "not installed" in unmet.problem


@pytest.mark.parametrize(
    ("states", "met"),
    [
        pytest.param(
            "install ok installed\ninstall ok installed\n", True, id="installed"
        ),
        # Removed, not purged: `dpkg -s` exits 0 for this state.
        pytest.param(
            "install ok installed\ndeinstall ok config-files\n", False, id="removed"
        ),
    ],
)
def test_an_apt_entry_is_met_only_when_each_package_is_installed(tmp_path, states, met):
    wt = worktree(tmp_path, [{"apt": ["a", "b"]}])
    argv = "dpkg-query -W -f=${Status}\\n a b"
    unmet = FakeHost(replies={argv: (0, states)}).check(wt).unmet
    assert (unmet == []) is met


def test_a_uv_tool_entry_is_met_when_uv_lists_it(tmp_path):
    wt = worktree(tmp_path, [{"uv_tool": "tangier"}])
    listed = "tangier v1.2.0\n- tangier\nruff v0.1\n- ruff\n"
    assert FakeHost(replies={"uv tool list": (0, listed)}).check(wt).unmet == []
    assert (
        len(FakeHost(replies={"uv tool list": (0, "ruff v0.1\n")}).check(wt).unmet) == 1
    )


def test_an_apt_only_entry_is_not_checked_on_macos(tmp_path):
    host = FakeHost()
    assert host.check(worktree(tmp_path, [{"apt": "libssl-dev"}]), "darwin").unmet == []
    assert host.ran == []


def test_an_entry_for_another_os_is_not_checked(tmp_path):
    wt = worktree(tmp_path, [{"tool": "xcode-select", "os": "darwin"}])
    assert FakeHost().check(wt, "linux").unmet == []


@pytest.mark.parametrize(
    ("platform", "entry", "command"),
    [
        pytest.param("linux", {"linux": "L", "apt": "a"}, "L", id="linux-first"),
        pytest.param("darwin", {"darwin": "D", "brew": "a"}, "D", id="darwin-first"),
        pytest.param(
            "linux", {"apt": "a", "npm": "n"}, "sudo apt-get install -y a", id="apt"
        ),
        pytest.param("darwin", {"brew": ["a", "b"]}, "brew install a b", id="brew"),
        pytest.param(
            "darwin", {"apt": "a", "npm": "n"}, "npm install -g n", id="npm-darwin"
        ),
        pytest.param("linux", {"npm": "n"}, "sudo npm install -g n", id="npm-linux"),
        pytest.param("linux", {"darwin": "D", "install": "I"}, "I", id="install"),
        pytest.param("linux", {"darwin": "D"}, None, id="none-for-this-os"),
        pytest.param("linux", {"fix": "F"}, "F", id="fix-last"),
    ],
)
def test_the_install_command_order(platform, entry, command):
    (parsed,) = parse_host_checks([{"tool": "t", **entry}])
    assert install_command(parsed, platform) == command


def test_a_stamped_config_is_met_without_a_check(tmp_path):
    wt = worktree(tmp_path, [{"tool": "jq"}])
    FakeHost(tools={"jq"}).check(wt)

    host = FakeHost()
    result = host.check(wt, use_stamp=True)

    assert result.unmet == [] and result.stamped
    # A caller that ignores the stamp checks again.
    assert len(host.check(wt).unmet) == 1


def test_a_pass_writes_the_stamp_and_a_failure_does_not(tmp_path):
    wt = worktree(tmp_path, [{"tool": "jq"}])
    FakeHost().check(wt)
    assert not stamp_path().exists()

    FakeHost(tools={"jq"}).check(wt)
    assert len(json.loads(stamp_path().read_text())) == 1
    assert stamp_path().stat().st_mode & 0o777 == 0o600


def test_a_changed_config_misses_the_stamp(tmp_path):
    FakeHost(tools={"jq"}).check(worktree(tmp_path, [{"tool": "jq"}]))

    wt = worktree(tmp_path, [{"tool": "jq"}, {"tool": "yq"}])
    result = FakeHost(tools={"jq"}).check(wt, use_stamp=True)

    assert not result.stamped
    assert [u.label for u in result.unmet] == ["yq"]


def test_entry_order_and_yaml_layout_do_not_change_the_stamp(tmp_path):
    FakeHost(tools={"jq", "yq"}).check(
        worktree(tmp_path, [{"tool": "jq"}, {"tool": "yq"}])
    )

    wt = tmp_path / "wt"
    (wt / ".maelstrom.yaml").write_text("host_checks:\n- {tool: yq}\n-   tool: jq\n")
    assert FakeHost().check(wt, use_stamp=True).stamped


def test_another_os_misses_the_stamp(tmp_path):
    wt = worktree(tmp_path, [{"tool": "jq"}])
    FakeHost(tools={"jq"}).check(wt, "linux")
    assert not FakeHost().check(wt, "darwin", use_stamp=True).stamped


def test_an_invalid_config_is_one_unmet_item(tmp_path):
    wt = tmp_path / "wt"
    wt.mkdir()
    (wt / ".maelstrom.yaml").write_text("host_checks: [{tool: a, pkg: b}]\n")
    (unmet,) = FakeHost().check(wt).unmet
    assert unmet.label == ".maelstrom.yaml" and "unknown keys" in unmet.problem
