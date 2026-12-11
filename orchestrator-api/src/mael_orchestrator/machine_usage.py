"""**Machine usage**: which worktree, or what else, each process of the machine belongs to.

Pure: ``machine_metrics.ProcessReader`` reads the processes, and the ``Orchestrator``
passes what it knows of the owners. See CONTEXT.md, "Machine usage", and orchestrator-server.md, "Machine usage".
"""

import os
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from mael_agent.harness_model import HARNESS_CODEX
from mael_domain.env import TrackedService
from mael_domain.protocol import UsagePart, UsageProcess, UsageRow

#: How many of its processes a row lists.
TOP_PROCESSES = 5
#: The machine is under pressure below this share of its memory, or above this
#: load per core. See CONTEXT.md, "Machine usage".
PRESSURE_FREE_MEMORY = 0.10
PRESSURE_LOAD_PER_CORE = 2.0

PartKind = Literal["services", "agent", "gate", "other"]
RowKind = Literal[
    "worktree", "project", "agent", "codex", "maelstrom", "left-behind", "outside"
]


@dataclass(frozen=True)
class Process:
    """One process, as ``machine_metrics.ProcessReader`` reads it.

    ``argv`` stays on the server: only :func:`display_name` reaches a client.
    ``session_id`` and ``cwd`` are read only for a process no root accounts for.
    """

    pid: int
    ppid: int
    name: str
    argv: Sequence[str] = ()
    pgid: int = 0
    sid: int = 0
    created: float = 0.0
    cpu_percent: float | None = None
    rss_bytes: int = 0
    cgroup: str = ""
    #: The container it runs in: its name, or its short id.
    container: str | None = None
    #: ``CLAUDE_CODE_SESSION_ID`` in its environment.
    session_id: str | None = None
    cwd: str | None = None


@dataclass(frozen=True)
class Owner:
    """Where a process counts: a row, and the part of it."""

    row: RowKind
    label: str
    part: PartKind | None = None
    part_label: str = ""

    @property
    def row_id(self) -> str:
        return f"{self.row}:{self.label}"


MAELSTROM = Owner("maelstrom", "Maelstrom")
CODEX = Owner("codex", "Codex")


@dataclass
class Owners:
    """What the server knows of the machine: each process that roots an owner."""

    #: Each root's pid: a dev service, a gate job, an agent.
    roots: dict[int, Owner] = field(default_factory=dict)
    containers: dict[str, Owner] = field(default_factory=dict)
    #: Each live agent's session.
    sessions: dict[str, Owner] = field(default_factory=dict)
    #: Each managed worktree's real path.
    worktrees: dict[str, Owner] = field(default_factory=dict)
    orchestrator_pid: int = 0

    def add_services(self, services: Iterable[TrackedService]) -> None:
        for service in services:
            if service.worktree is None:
                row, label = "project", f"{service.project} shared"
            else:
                row, label = "worktree", f"{service.project}/{service.worktree}"
            owner = Owner(row, label, "services", "Dev services")
            self.roots[service.pid] = owner
            if service.container_name:
                self.containers[service.container_name] = owner


def owners_of(
    *,
    agents: Iterable[Mapping[str, Any]],
    worktrees: Mapping[str, Mapping[str, Any]],
    worktree_ids: Mapping[str, str],
    gate_jobs: Iterable[Mapping[str, Any]],
    orchestrator_pid: int,
) -> Owners:
    """The owners of everything but the dev services.

    ``agents`` are this server's own: a merged agent's pid is on its own host.
    ``worktree_ids`` gives each own worktree's id by its real path, and
    ``gate_jobs`` are tangier's own rows.
    """
    owners = Owners(orchestrator_pid=orchestrator_pid)

    def worktree_row(worktree_id: str) -> str:
        row = worktrees[worktree_id]
        return f"{row['project']}/{row['nato']}"

    for path, worktree_id in worktree_ids.items():
        owners.worktrees[path] = Owner(
            "worktree", worktree_row(worktree_id), "other", "Other"
        )
    for agent in agents:
        if agent["parent"] or agent["state"] == "exited":
            continue
        label = f"Agent {agent['id']}"
        if agent["harness"] == HARNESS_CODEX:
            owner = CODEX  # one proxy process carries every Codex agent
        elif agent["worktreeId"] in worktrees:
            owner = Owner("worktree", worktree_row(agent["worktreeId"]), "agent", label)
        else:
            owner = Owner("agent", label)
        if agent["pid"] is not None:
            owners.roots[agent["pid"]] = owner
        if agent["session"]:
            owners.sessions[agent["session"]] = owner
    for job in gate_jobs:
        pid = job.get("pid")
        if not isinstance(pid, int) or job.get("state") == "queued":
            continue
        path = str(job.get("worktree") or "")
        worktree_id = worktree_ids.get(path)
        owners.roots[pid] = Owner(
            "worktree",
            # A Build worktree is not in the world.
            worktree_row(worktree_id) if worktree_id else os.path.basename(path),
            "gate",
            f"Gate job {job['id']}",
        )
    return owners


# -- names --

_INTERPRETER_RE = re.compile(
    r"^(python[\d.]*|node|nodejs|bun|deno|ruby|perl|sh|bash|dash|zsh)$", re.IGNORECASE
)
#: A flag whose value is code, so nothing after it is a script.
_CODE_FLAG_RE = re.compile(r"^(-[A-Za-z]*[cepE][A-Za-z]*|--eval|--print)(=.*)?$")
_SCRIPT_RE = re.compile(r"^[\w.@+-]{1,64}$")
_SCRIPT_EXTENSIONS = (".py", ".js", ".mjs", ".cjs", ".ts", ".rb", ".pl", ".sh")


def program_name(process: Process) -> str:
    """The program's own name. A process can rewrite its title to hold its
    arguments, so a title of one string is cut at its first space."""
    # A title written over the arguments leaves empty ones after it.
    argv = [arg for arg in process.argv if arg]
    argv0 = argv[0] if argv else ""
    if not argv0:
        return process.name.split(" ")[0].rstrip(":") or "unknown"
    base = os.path.basename(argv0)
    # A program in "/Applications/Google Chrome.app" holds a space of its own.
    whole = len(argv) > 1 or (argv0.startswith("/") and base == process.name)
    if not whole:
        base = os.path.basename(argv0.split()[0]) if argv0.split() else ""
    return base.lstrip("-").rstrip(":") or process.name.split(" ")[0] or "unknown"


def display_name(process: Process) -> str:
    """The program, and the script it runs. Never another argument."""
    program = program_name(process)
    script = (
        _script(process.argv[1:]) if _INTERPRETER_RE.match(program) is not None else ""
    )
    return f"{program} {script}".rstrip()


def _script(args: Sequence[str]) -> str:
    """The script or module an interpreter runs, or ``""`` for anything in doubt."""
    for index, arg in enumerate(args):
        if arg == "-m":
            module = args[index + 1] if index + 1 < len(args) else ""
            return module if _SCRIPT_RE.match(module) else ""
        if arg.startswith("-"):
            if _CODE_FLAG_RE.match(arg):
                return ""
            continue
        base = os.path.basename(arg)
        pathlike = arg.startswith(("/", "./", "../")) or arg.endswith(
            _SCRIPT_EXTENSIONS
        )
        return base if pathlike and _SCRIPT_RE.match(base) else ""
    return ""


# -- attribution --

_SERVICE_CGROUP_RE = re.compile(r"/maelstrom-[\w-]+\.service(/|$)")
#: The scheduler, and an **Update job**: maelstrom's own, and not below the server.
_OWN_JOB_CGROUP_RE = re.compile(r"/maelstrom-(schedule|update)\.service(/|$)")


def _is_daemon(process: Process) -> bool:
    """Whether it is an agent daemon: ``mael-agent-daemon serve``, however it is run."""
    names = [os.path.basename(arg) for arg in process.argv[:3]]
    return "mael-agent-daemon" in names and "serve" in process.argv[1:4]


def _is_codex_server(process: Process) -> bool:
    names = [os.path.basename(arg) for arg in process.argv[:2]]
    return "codex" in names and "app-server" in process.argv[1:5]


def _is_kernel(process: Process) -> bool:
    return process.pid == 0 or (2 in (process.pid, process.ppid) and not process.argv)


class _Attribution:
    """The owner of each process. The rules run in order, and the first match wins."""

    def __init__(self, processes: Iterable[Process], owners: Owners) -> None:
        self.table = {p.pid: p for p in processes}
        self.owners = owners
        self.maelstrom_pids = {owners.orchestrator_pid} | {
            p.pid for p in self.table.values() if _is_daemon(p)
        }
        self.codex_pids = {p.pid for p in self.table.values() if _is_codex_server(p)}
        # A gate job runs in a systemd scope of its own. A login's scope holds
        # everything, so it names no job.
        self.scopes: dict[str, Owner] = {}
        for pid, owner in owners.roots.items():
            if owner.part != "gate":
                continue
            leader = self.table.get(pid)
            unit = leader.cgroup.rsplit("/", 1)[-1] if leader else ""
            if (
                leader
                and unit.endswith(".scope")
                and not unit.startswith(("session-", "init."))
            ):
                self.scopes[leader.cgroup] = owner
        # A claude that a user runs in a terminal tags its children too, and is not
        # maelstrom's. One child still below it clears the session's lost ones.
        self.user_sessions = {
            p.session_id
            for p in self.table.values()
            if any(program_name(a) == "claude" for a in self.ancestry(p)[1:])
        }

    def ancestry(self, process: Process) -> list[Process]:
        """The process and its ancestors, nearest first."""
        line = [process]
        seen = {process.pid}
        parent = self.table.get(process.ppid)
        while parent is not None and parent.pid not in seen:
            line.append(parent)
            seen.add(parent.pid)
            parent = self.table.get(parent.ppid)
        return line

    def owner(self, process: Process) -> Owner:
        owners = self.owners
        line = self.ancestry(process)
        root = self._root(process, line)
        if root is not None:
            return root
        for leader in (process.pgid, process.sid):
            led = owners.roots.get(leader)
            # An agent can be in its daemon's group, so it claims none.
            if led is not None and led.part in ("services", "gate"):
                return led
        if process.cgroup in self.scopes:
            return self.scopes[process.cgroup]
        if process.container is not None and process.container in owners.containers:
            return owners.containers[process.container]
        if process.session_id in owners.sessions:
            return owners.sessions[process.session_id]
        program = process.container or program_name(process)
        if _OWN_JOB_CGROUP_RE.search(process.cgroup):
            return MAELSTROM
        if _SERVICE_CGROUP_RE.search(process.cgroup) or (
            process.session_id and process.session_id not in self.user_sessions
        ):
            return Owner("left-behind", program)
        return self._by_cwd(process) or Owner("outside", program)

    def _root(self, process: Process, line: Sequence[Process]) -> Owner | None:
        for ancestor in line:
            if ancestor.pid in self.owners.roots:
                return self.owners.roots[ancestor.pid]
        if any(p.pid in self.codex_pids for p in line):
            return CODEX
        if not any(p.pid in self.maelstrom_pids for p in line):
            return None
        # A language server runs under the orchestrator, for one worktree.
        under_orchestrator = any(p.pid == self.owners.orchestrator_pid for p in line)
        by_cwd = self._by_cwd(process) if under_orchestrator else None
        if process.pid == self.owners.orchestrator_pid:
            return MAELSTROM
        return by_cwd or MAELSTROM

    def _by_cwd(self, process: Process) -> Owner | None:
        path = process.cwd
        while path and path != "/":
            if path in self.owners.worktrees:
                return self.owners.worktrees[path]
            parent = os.path.dirname(path)
            if parent == path:
                return None
            path = parent
        return None


def attribute(processes: Iterable[Process], owners: Owners) -> list[UsageRow]:
    """The usage rows, largest memory first. Each process is in one row only."""
    attribution = _Attribution(processes, owners)
    groups: dict[str, list[tuple[Owner, Process]]] = {}
    for process in attribution.table.values():
        if _is_kernel(process):
            continue
        owner = attribution.owner(process)
        groups.setdefault(owner.row_id, []).append((owner, process))
    rows = [_row(row_id, members) for row_id, members in groups.items()]
    return sorted(rows, key=lambda r: (-r["rssBytes"], r["id"]))


def _row(row_id: str, members: Sequence[tuple[Owner, Process]]) -> UsageRow:
    owner = members[0][0]
    processes = [p for _, p in members]
    parts: dict[tuple[PartKind, str], list[Process]] = {}
    for member, process in members:
        if member.part is not None:
            parts.setdefault((member.part, member.part_label), []).append(process)
    shown: list[UsagePart] = [
        {
            "kind": kind,
            "label": label,
            "cpuPercent": _cpu(of_part),
            "rssBytes": sum(p.rss_bytes for p in of_part),
        }
        for (kind, label), of_part in parts.items()
    ]
    largest = sorted(processes, key=lambda p: (-p.rss_bytes, p.pid))[:TOP_PROCESSES]
    top: list[UsageProcess] = [
        {
            "pid": p.pid,
            "name": display_name(p),
            "cpuPercent": p.cpu_percent,
            "rssBytes": p.rss_bytes,
        }
        for p in largest
    ]
    return {
        "id": row_id,
        "kind": owner.row,
        "label": owner.label,
        "cpuPercent": _cpu(processes),
        "rssBytes": sum(p.rss_bytes for p in processes),
        "processes": len(processes),
        "parts": sorted(shown, key=lambda part: -part["rssBytes"]),
        "top": top,
    }


def _cpu(processes: Iterable[Process]) -> float | None:
    known = [p.cpu_percent for p in processes if p.cpu_percent is not None]
    return round(sum(known), 1) if known else None


def under_pressure(
    *, memory_used: int, memory_total: int, load: float, cpu_count: int
) -> bool:
    free = 1 - memory_used / (memory_total or 1)
    return free < PRESSURE_FREE_MEMORY or load > PRESSURE_LOAD_PER_CORE * cpu_count


def log_words(rows: Sequence[UsageRow], limit: int) -> str:
    """The largest rows on one line, for the pressure log."""
    return "; ".join(
        f"{r['kind']} {r['label']} {r['rssBytes'] / 1e9:.1f} GB "
        f"{'-' if r['cpuPercent'] is None else round(r['cpuPercent'] / 100, 1)} cores"
        for r in rows[:limit]
    )
