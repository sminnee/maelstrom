"""Machine metrics: read the machine, and each of its processes, through psutil.

This module is psutil's one caller. See CONTEXT.md, "Machine metrics" and "Machine
usage", and orchestrator-server.md, "Machine metrics".
``hubs.MetricsHub`` keeps the samples for the sockets.
"""

import logging
import os
import re
import subprocess
import time
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psutil

from .machine_usage import Process

log = logging.getLogger(__name__)

#: How often the sampler reads the machine.
METRICS_PERIOD_SECS = 15.0
#: The sensor groups that report the CPU, most specific first.
CPU_SENSORS = ("coretemp", "k10temp", "zenpower", "cpu_thermal", "acpitz")
#: Per group, the entry that is the whole package, when there is one.
PACKAGE_LABELS = {"coretemp": "Package id 0", "k10temp": "Tctl"}


@dataclass(frozen=True)
class MachineReading:
    """The machine's figures at one moment, before the gate jobs are added."""

    cpu_percent: float
    cpu_count: int
    memory_used_bytes: int
    memory_total_bytes: int
    cpu_temperature_c: float | None
    #: The mean run queue over the last minute.
    load: float


def pick_cpu_temperature(sensors: Mapping[str, Sequence[Any]]) -> float | None:
    """The CPU temperature from ``psutil.sensors_temperatures()``, or ``None``.

    The first group of ``CPU_SENSORS`` present wins. Its package entry is used
    when it has one; otherwise its highest ``current``.
    """
    for group in CPU_SENSORS:
        entries = [e for e in sensors.get(group) or [] if e.current is not None]
        if not entries:
            continue
        package = PACKAGE_LABELS.get(group)
        for entry in entries:
            if package is not None and entry.label == package:
                return float(entry.current)
        return float(max(e.current for e in entries))
    return None


_primed = False
#: Whether a sensor read has failed, so a lasting failure logs once.
_sensor_failed = False


def read_machine() -> MachineReading:
    """Read the machine through psutil. Blocking: run it off the loop.

    The CPU figure is the mean since the previous call. The first call has no
    previous one, so it waits half a second for a figure of its own.
    """
    global _primed  # noqa: PLW0603 — psutil itself keeps the previous reading
    cpu = psutil.cpu_percent(interval=None if _primed else 0.5)
    _primed = True
    memory = psutil.virtual_memory()
    return MachineReading(
        cpu_percent=cpu,
        cpu_count=psutil.cpu_count() or 1,
        memory_used_bytes=memory.total - memory.available,
        memory_total_bytes=memory.total,
        cpu_temperature_c=_temperature(),
        load=psutil.getloadavg()[0],
    )


def _temperature() -> float | None:
    read = getattr(psutil, "sensors_temperatures", None)
    if read is None:  # macOS has no sensors API
        return None
    global _sensor_failed  # noqa: PLW0603
    try:
        return pick_cpu_temperature(read())
    except Exception:  # noqa: BLE001 — a bad sensor must not stop the sample
        if not _sensor_failed:
            log.warning("CPU sensor read failed", exc_info=True)
        _sensor_failed = True
        return None


# -- the processes --

#: The container id in a cgroup path, as docker names its scope or its directory.
_CONTAINER_RE = re.compile(r"(?:docker-|/docker/)([0-9a-f]{64})")
#: How long ``docker ps`` may take.
DOCKER_TIMEOUT_SECS = 5.0


@dataclass(frozen=True)
class ProcessReading:
    """Every process at one moment."""

    processes: list[Process]
    #: The whole machine's CPU over the same span, per core as a process's is.
    #: ``None`` on the first read.
    cpu_percent: float | None


class ProcessReader:
    """Reads every process. Each CPU figure is the mean since the previous read.

    One caller at a time, off the loop: it holds the previous read.
    """

    def __init__(self) -> None:
        #: Each process's CPU seconds at the previous read, by pid and create time.
        self._cpu: dict[tuple[int, float], float] = {}
        self._busy = 0.0
        self._at: float | None = None
        self._read_at = 0.0
        #: Each container's name, by id. An id with no name keeps its short form.
        self._containers: dict[str, str] = {}

    def __call__(self, roots: Collection[int]) -> ProcessReading:
        """Read the processes. ``roots`` are the pids whose descendants need no
        environment or cwd, each a slow read."""
        now = time.monotonic()
        elapsed = now - self._at if self._at is not None else None
        busy = _busy_seconds()
        found: dict[int, tuple[psutil.Process, dict[str, Any]]] = {}
        cpu: dict[tuple[int, float], float] = {}
        for handle in psutil.process_iter():
            try:
                with handle.oneshot():
                    fields = self._fields(handle, elapsed, cpu)
            except (psutil.Error, OSError):
                continue  # gone, or not ours to read
            found[handle.pid] = (handle, fields)
        parents = {pid: fields["ppid"] for pid, (_, fields) in found.items()}
        self._name_containers(fields["cgroup"] for _, fields in found.values())
        processes = [
            Process(
                **fields,
                container=self._container(fields["cgroup"]),
                **({} if _descends(pid, parents, roots) else _details(handle)),
            )
            for pid, (handle, fields) in found.items()
        ]
        percent = (
            100 * max(0.0, busy - self._busy) / elapsed if elapsed is not None else None
        )
        self._cpu, self._busy, self._at, self._read_at = cpu, busy, now, time.time()
        return ProcessReading(processes, percent)

    def _fields(
        self,
        handle: psutil.Process,
        elapsed: float | None,
        cpu: dict[tuple[int, float], float],
    ) -> dict[str, Any]:
        pid = handle.pid
        created = handle.create_time()
        times = handle.cpu_times()
        seconds = times.user + times.system
        key = (pid, created)
        cpu[key] = seconds
        before = self._cpu.get(key)
        if before is None and created >= self._read_at:
            before = 0.0  # started since the previous read
        try:
            argv = tuple(handle.cmdline())
        except psutil.AccessDenied:
            argv = ()
        return {
            "pid": pid,
            "ppid": handle.ppid(),
            "name": handle.name(),
            "argv": argv,
            "pgid": os.getpgid(pid),
            "sid": os.getsid(pid),
            "created": created,
            "cpu_percent": (
                max(0.0, 100 * (seconds - before) / elapsed)
                if elapsed and before is not None
                else None
            ),
            "rss_bytes": handle.memory_info().rss,
            "cgroup": _cgroup(pid),
        }

    def _container(self, cgroup: str) -> str | None:
        match = _CONTAINER_RE.search(cgroup)
        if match is None:
            return None
        return self._containers.get(match.group(1), match.group(1)[:12])

    def _name_containers(self, cgroups: Iterable[str]) -> None:
        ids = {m.group(1) for c in cgroups if (m := _CONTAINER_RE.search(c))}
        if ids - self._containers.keys():
            names = _docker_names()
            if names is not None:  # else the next read asks again
                for container in ids - self._containers.keys():
                    self._containers[container] = names.get(container, container[:12])
        self._containers = {i: n for i, n in self._containers.items() if i in ids}


#: How long after its recorded start a service's process can start: an install
#: or a container can come first.
SPAWN_WINDOW_SECS = 600.0


def pid_reused(pid: int, started_at: str) -> bool:
    """Whether ``pid`` is now another process than the one started at
    ``started_at``, as after a reboot. A dead pid is not reused."""
    try:
        late = psutil.Process(pid).create_time() - _epoch(started_at)
    except (psutil.Error, ValueError):
        return False
    return not -SPAWN_WINDOW_SECS < late < SPAWN_WINDOW_SECS


def _epoch(iso: str) -> float:
    return datetime.fromisoformat(iso).timestamp()


def _busy_seconds() -> float:
    """The CPU seconds the machine has spent at work since it started."""
    times = psutil.cpu_times()
    idle = times.idle + getattr(times, "iowait", 0.0) + getattr(times, "steal", 0.0)
    # Guest time is inside user time on Linux.
    guest = getattr(times, "guest", 0.0) + getattr(times, "guest_nice", 0.0)
    return sum(times) - idle - guest


def _cgroup(pid: int) -> str:
    try:
        with open(f"/proc/{pid}/cgroup") as file:
            return file.readline().strip()
    except OSError:
        return ""  # macOS, or gone


def _descends(pid: int, parents: Mapping[int, int], roots: Collection[int]) -> bool:
    seen: set[int] = set()
    while pid in parents and pid not in seen:
        if pid in roots:
            return True
        seen.add(pid)
        pid = parents[pid]
    return False


def _details(handle: psutil.Process) -> dict[str, Any]:
    """The session tag and the cwd. Another user's process gives neither."""
    details: dict[str, Any] = {}
    try:
        details["session_id"] = handle.environ().get("CLAUDE_CODE_SESSION_ID")
        details["cwd"] = handle.cwd()
    except (psutil.Error, OSError):
        pass
    return details


def _docker_names() -> dict[str, str] | None:
    """Each running container's name by id, or ``None`` when docker gives no answer."""
    try:
        result = subprocess.run(
            ["docker", "ps", "--no-trunc", "--format", "{{.ID}} {{.Names}}"],
            capture_output=True,
            text=True,
            timeout=DOCKER_TIMEOUT_SECS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0:
        return None
    rows = [line.split(maxsplit=1) for line in result.stdout.splitlines()]
    return {row[0]: row[1] for row in rows if len(row) == 2}
