"""The **Project host check**: a project's ``host_checks:`` list, met on this host.

An entry names what the project needs: a tool on PATH, a check command, or a
package that a package manager installs. This module parses the list, checks
each entry, picks its install command for the OS, and keeps the **Host check
stamp**: the config hashes that passed on this host.

See ``host_checks:`` in ``docs/reference/configuration.md``.
"""

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
from collections.abc import Callable, Sequence
from contextlib import suppress
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path

import yaml

from mael_common.util import atomic_write_json, harden_path

from . import context

#: Package shorthands. Each value is one package name or a list of them.
SHORTHANDS = ("apt", "snap", "brew", "cask", "uv_tool", "npm")
#: Free-form install commands. Maelstrom cannot derive a check from them.
FREE_FORM = ("install", "linux", "darwin")
_KEYS = {"name", "tool", "check", "min_version", "os", "hint", "fix"}
_KEYS |= set(SHORTHANDS) | set(FREE_FORM)
#: Pairs of keys that one entry may not set together.
_EXCLUSIVE = (("apt", "snap"), ("brew", "cask"))
_ONE_OF = ("uv_tool", "npm", "install")
OSES = ("linux", "darwin")

#: How long one ``check:`` or version command may run.
CHECK_TIMEOUT = 20.0
#: How many passed hashes the stamp keeps.
STAMP_LIMIT = 100
STAMP_FILENAME = "host-check-stamps.json"

_VERSION = re.compile(r"\d+(?:\.\d+)+|\d+")
_MIN_VERSION = re.compile(r"^\d+(?:\.\d+)*$")


@dataclass(frozen=True)
class HostCheckEntry:
    """One item of ``host_checks:``. Unset fields are ``None`` or empty."""

    label: str
    tool: str | None = None
    check: str | None = None
    min_version: str | None = None
    os: str | None = None
    hint: str = ""
    fix: str | None = None
    apt: tuple[str, ...] = ()
    snap: tuple[str, ...] = ()
    brew: tuple[str, ...] = ()
    cask: tuple[str, ...] = ()
    uv_tool: tuple[str, ...] = ()
    npm: tuple[str, ...] = ()
    install: str | None = None
    linux: str | None = None
    darwin: str | None = None

    def packages(self, shorthand: str) -> tuple[str, ...]:
        """The packages the entry names under one of :data:`SHORTHANDS`."""
        return {
            "apt": self.apt,
            "snap": self.snap,
            "brew": self.brew,
            "cask": self.cask,
            "uv_tool": self.uv_tool,
            "npm": self.npm,
        }[shorthand]


def parse_host_checks(value: object) -> list[HostCheckEntry]:
    """``host_checks:`` in config order; ``[]`` when unset.

    Raises:
        ValueError: If the list or an entry breaks a rule of ``host_checks:``.
            The message names the entry.
    """
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError(f"host_checks must be a list, not {value!r}")
    entries: list[HostCheckEntry] = []
    for raw in value:
        entry = _parse_entry(raw)
        if any(e.label == entry.label for e in entries):
            raise ValueError(
                f"host_checks entry {entry.label!r} repeats an earlier entry"
            )
        entries.append(entry)
    return entries


def _parse_entry(raw: object) -> HostCheckEntry:
    if not isinstance(raw, dict):
        raise ValueError(f"host_checks entry must be a mapping: {raw!r}")
    if unknown := set(raw) - _KEYS:
        raise ValueError(
            f"host_checks entry {raw!r} has unknown keys: {', '.join(sorted(unknown))}"
        )
    text = {
        k: _text(raw, k) for k in ("name", "tool", "check", "hint", "fix", *FREE_FORM)
    }
    packages = {k: _packages(raw, k) for k in SHORTHANDS}
    label = (
        text["name"]
        or text["tool"]
        or next((" ".join(p) for p in packages.values() if p), None)
    )
    if label is None:
        raise ValueError(f"host_checks entry {raw!r} needs a name, a tool or a package")
    where = f"host_checks entry {label!r}"
    has_check = bool(text["tool"] or text["check"])
    if not has_check and not any(packages.values()):
        raise ValueError(f"{where} needs tool, check, or a package shorthand")
    if not has_check and any(text[k] for k in FREE_FORM):
        raise ValueError(
            f"{where} has a free-form install, so it needs tool or check: "
            "maelstrom cannot derive a check from a command"
        )
    for a, b in _EXCLUSIVE:
        if packages[a] and packages[b]:
            raise ValueError(f"{where} sets both {a} and {b}")
    if sum(bool(packages.get(k) or text.get(k)) for k in _ONE_OF) > 1:
        raise ValueError(f"{where} sets more than one of {', '.join(_ONE_OF)}")
    os_name = raw.get("os")
    if os_name is not None and os_name not in OSES:
        raise ValueError(
            f"{where} os must be one of {', '.join(OSES)}, not {os_name!r}"
        )
    min_version = raw.get("min_version")
    if min_version is not None:
        if isinstance(min_version, float):
            # YAML reads 3.10 as the float 3.1.
            raise ValueError(
                f"{where} min_version {min_version!r} is a number: quote it"
            )
        min_version = str(min_version)
        if not _MIN_VERSION.match(min_version):
            raise ValueError(
                f"{where} min_version must be a dotted version: {min_version!r}"
            )
        if not text["tool"]:
            raise ValueError(f"{where} sets min_version, which needs tool")
    return HostCheckEntry(
        label=label,
        tool=text["tool"],
        check=text["check"],
        min_version=min_version,
        os=os_name,
        hint=text["hint"] or "",
        fix=text["fix"],
        install=text["install"],
        linux=text["linux"],
        darwin=text["darwin"],
        **packages,
    )


def _text(raw: dict, key: str) -> str | None:
    value = raw.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"host_checks entry {raw!r}: {key} must be non-empty text")
    return value


def _packages(raw: dict, key: str) -> tuple[str, ...]:
    value = raw.get(key)
    if value is None:
        return ()
    names = [value] if isinstance(value, str) else value
    if (
        not isinstance(names, list)
        or not names
        or not all(isinstance(n, str) and n.strip() for n in names)
    ):
        raise ValueError(
            f"host_checks entry {raw!r}: {key} must be a package name or a list of them"
        )
    return tuple(names)


def os_of(platform: str) -> str:
    """``darwin`` on macOS, else ``linux``: the two OSes an entry names."""
    return "darwin" if platform == "darwin" else "linux"


def _manager_shorthands(os_name: str) -> tuple[str, ...]:
    """The shorthands this OS installs with, in the order they are picked."""
    first = ("brew", "cask") if os_name == "darwin" else ("apt", "snap")
    return (*first, "uv_tool", "npm")


def _shorthand(entry: HostCheckEntry, os_name: str) -> str | None:
    """The first shorthand the entry sets for this OS, or ``None``."""
    return next((k for k in _manager_shorthands(os_name) if entry.packages(k)), None)


def applies_on(entry: HostCheckEntry, platform: str) -> bool:
    """Whether the entry is checked on this OS.

    An entry for another ``os:`` is not, nor one that only a package manager
    of another OS checks, such as ``apt:`` alone on macOS.
    """
    os_name = os_of(platform)
    if entry.os is not None and entry.os != os_name:
        return False
    return bool(entry.tool or entry.check or _shorthand(entry, os_name))


def install_command(entry: HostCheckEntry, platform: str) -> str | None:
    """The command that meets the entry on this OS, or ``None``."""
    os_name = os_of(platform)
    own = entry.darwin if os_name == "darwin" else entry.linux
    if own:
        return own
    sudo = "sudo " if os_name == "linux" else ""
    shorthand = _shorthand(entry, os_name)
    if shorthand is not None:
        pkgs = " ".join(entry.packages(shorthand))
        return {
            "apt": f"sudo apt-get install -y {pkgs}",
            "snap": f"sudo snap install {pkgs}",
            "brew": f"brew install {pkgs}",
            "cask": f"brew install --cask {pkgs}",
            "uv_tool": f"uv tool install {pkgs}",
            "npm": f"{sudo}npm install -g {pkgs}",
        }[shorthand]
    return entry.install or entry.fix


def install_needs(entry: HostCheckEntry, platform: str) -> str | None:
    """The tool the install command runs, when it is not a given: node or uv."""
    os_name = os_of(platform)
    if entry.darwin if os_name == "darwin" else entry.linux:
        return None
    return {"npm": "node", "uv_tool": "uv"}.get(_shorthand(entry, os_name) or "")


Which = Callable[[str], str | None]
#: Runs argv in a directory, and never raises on exit or on a hang.
Runner = Callable[[list[str], Path], subprocess.CompletedProcess]


def run_bounded(argv: list[str], cwd: Path) -> subprocess.CompletedProcess:
    """Run ``argv`` in ``cwd`` for at most :data:`CHECK_TIMEOUT` seconds.

    A timeout kills the command's whole process group, so a hung tool it
    started stops too, and exits 124. A missing command exits 127.
    """
    try:
        proc = subprocess.Popen(
            argv,
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            start_new_session=True,
        )
    except (FileNotFoundError, NotADirectoryError) as exc:
        return subprocess.CompletedProcess(argv, 127, str(exc), "")
    try:
        output, _ = proc.communicate(timeout=CHECK_TIMEOUT)
    except subprocess.TimeoutExpired:
        with suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
        proc.communicate()
        return subprocess.CompletedProcess(
            argv, 124, f"timed out after {CHECK_TIMEOUT:g}s", ""
        )
    return subprocess.CompletedProcess(argv, proc.returncode, output, "")


@dataclass(frozen=True)
class EntryFinding:
    """What one entry's check found: met or not, and the line that says so."""

    met: bool
    text: str


def check_entry(
    entry: HostCheckEntry, worktree: Path, which: Which, run: Runner, platform: str
) -> EntryFinding:
    """Check one entry on this host. Call it only when :func:`applies_on`."""
    met_parts: list[str] = []
    if entry.tool:
        if not which(entry.tool):
            return EntryFinding(False, f"{entry.tool} is missing")
        met_parts.append(entry.tool)
        if entry.min_version:
            found = _version(run([entry.tool, "--version"], worktree).stdout)
            if found is None:
                return EntryFinding(
                    False, f"{entry.tool} --version gives no version to compare"
                )
            if _parts(found) < _parts(entry.min_version):
                return EntryFinding(
                    False, f"{entry.tool} {found} is older than {entry.min_version}"
                )
            met_parts[-1] = f"{entry.tool} {found}"
    if entry.check:
        result = run(["sh", "-c", entry.check], worktree)
        if result.returncode == 124:
            return EntryFinding(False, f"`{entry.check}` timed out")
        if result.returncode != 0:
            return EntryFinding(False, f"`{entry.check}` failed")
        met_parts.append(f"`{entry.check}` passes")
    if not met_parts:
        return _package_check(entry, worktree, run, os_of(platform))
    return EntryFinding(True, ", ".join(met_parts))


def _package_check(
    entry: HostCheckEntry, worktree: Path, run: Runner, os_name: str
) -> EntryFinding:
    shorthand = _shorthand(entry, os_name)
    assert shorthand is not None, "check_entry needs an entry that applies"
    pkgs = list(entry.packages(shorthand))
    names = " ".join(pkgs)
    if shorthand == "uv_tool":
        listed = run(["uv", "tool", "list"], worktree)
        have = {line.split()[0] for line in listed.stdout.splitlines() if line.strip()}
        met = listed.returncode == 0 and all(p in have for p in pkgs)
    else:
        argv = {
            "snap": ["snap", "list"],
            "brew": ["brew", "list", "--formula"],
            "cask": ["brew", "list", "--cask"],
            "npm": ["npm", "ls", "-g"],
        }.get(shorthand)
        if argv is None:
            # `dpkg -s` also passes a removed package that left its config files.
            listed = run(["dpkg-query", "-W", "-f=${Status}\\n", *pkgs], worktree)
            states = listed.stdout.splitlines()
            met = listed.returncode == 0 and states == ["install ok installed"] * len(
                pkgs
            )
        else:
            # A snap value can hold flags, such as `kubectl --classic`.
            names_only = [p.split()[0] for p in pkgs] if shorthand == "snap" else pkgs
            met = run([*argv, *names_only], worktree).returncode == 0
    if met:
        return EntryFinding(True, f"{names} installed")
    return EntryFinding(False, f"{names} ({shorthand}) is not installed")


def _version(output: str) -> str | None:
    match = _VERSION.search(output)
    return match.group(0) if match else None


def _parts(version: str) -> tuple[int, ...]:
    return tuple(int(p) for p in version.split("."))


@dataclass(frozen=True)
class UnmetEntry:
    """An entry this host does not meet, and how to meet it."""

    label: str
    #: The line that says what is wrong.
    problem: str
    #: The install command for this OS, if the entry has one.
    command: str | None = None
    hint: str = ""

    def lines(self) -> list[str]:
        """The entry as lines of text: the problem, then the remedy."""
        lines = [f"{self.label}: {self.problem}"]
        if self.command:
            lines.append(f"  Install it with: {self.command}")
        if self.hint:
            lines.append(f"  {self.hint}")
        return lines


@dataclass(frozen=True)
class ProjectHostResult:
    """The result of one project host check."""

    unmet: list[UnmetEntry]
    #: True when the stamp held the config hash, so no entry was checked.
    stamped: bool = False


def check_project_host(
    worktree_path: Path,
    *,
    use_stamp: bool,
    which: Which = shutil.which,
    run: Runner = run_bounded,
    platform: str = sys.platform,
) -> ProjectHostResult:
    """Check the worktree's ``host_checks:`` against this host.

    With ``use_stamp``, a config hash the stamp holds is met at once. A result
    with no unmet entry adds the hash to the stamp. An invalid
    ``.maelstrom.yaml`` is one unmet item that names the error.
    """
    from .config import load_config_or_default

    try:
        entries = load_config_or_default(worktree_path).host_checks
    except (yaml.YAMLError, ValueError) as e:
        return ProjectHostResult([UnmetEntry(".maelstrom.yaml", f"invalid: {e}")])
    if not entries:
        return ProjectHostResult([])
    digest = config_hash(entries, platform)
    if use_stamp and digest in read_stamps():
        return ProjectHostResult([], stamped=True)
    unmet: list[UnmetEntry] = []
    for entry in entries:
        if not applies_on(entry, platform):
            continue
        finding = check_entry(entry, worktree_path, which, run, platform)
        if not finding.met:
            unmet.append(
                UnmetEntry(
                    entry.label,
                    finding.text,
                    install_command(entry, platform),
                    entry.hint,
                )
            )
    if not unmet:
        add_stamp(digest)
    return ProjectHostResult(unmet)


def config_hash(entries: Sequence[HostCheckEntry], platform: str) -> str:
    """The sha256 of the parsed entries, in label order, and the OS: the stamp key."""
    body = json.dumps(
        {
            "os": os_of(platform),
            "entries": [asdict(e) for e in sorted(entries, key=lambda e: e.label)],
        },
        sort_keys=True,
    )
    return hashlib.sha256(body.encode()).hexdigest()


def stamp_path() -> Path:
    return context.get_maelstrom_dir() / STAMP_FILENAME


def read_stamps() -> dict[str, str]:
    """The **Host check stamp**: each passed config hash, and when it passed."""
    try:
        data = json.loads(stamp_path().read_text())
    except (OSError, ValueError):
        return {}
    return {str(k): str(v) for k, v in data.items()} if isinstance(data, dict) else {}


def add_stamp(digest: str) -> None:
    """Add a passed config hash to the stamp, and keep the newest only."""
    stamps = read_stamps()
    stamps[digest] = datetime.now(timezone.utc).isoformat()
    newest = sorted(stamps.items(), key=lambda kv: kv[1], reverse=True)[:STAMP_LIMIT]
    path = stamp_path()
    try:
        atomic_write_json(path, dict(newest))
        harden_path(path, 0o600)
    except OSError:
        # Without the stamp, the next setup checks again.
        pass
