"""Process lifecycle engine for maelstrom environments.

Manages starting, stopping, and monitoring development services
defined in Procfiles or via start_cmd configuration.
"""

import os
import signal
import subprocess
import time
from collections.abc import Callable, Iterable
from contextlib import suppress
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from string import Template
from subprocess import DEVNULL, STDOUT
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from mael_common.shell.command import (
    Command,
    RawShell,
    describe,
    with_env,
    with_secrets,
)
from mael_common.shell.env import Env, resolve_env, with_values
from mael_common.shell.run import run_cmd, spawn
from mael_common.util import STRIPPED_CHILD_ENV, now_iso

from . import context
from .config import (
    ServiceDef,
    load_config_or_default,
)
from .dev_cert import TLS_ENV_VARS, dev_env_vars, ensure_configured_dev_cert
from .env_store import EnvStore
from .install_status import log_dir, wait_for_install
from .live_feedback_key import sign
from .notebook_root import NotebookRootUnset
from .protocol import EnvStateName
from .secrets import SecretResolver
from .services import (
    ENGINES,
    build_command_service,
    build_container_run,
    container_name,
    discover_container_ip,
)
from .session_discovery import LiveSession
from .worktree import (
    copy_back_new_env_vars,
    read_env_file,
    regenerate_env_file,
    run_install_cmd,
)
from .worktree_model import CopyBackResult

# --- Dataclasses ---


@dataclass
class ProcfileEntry:
    """A single service entry from a Procfile."""

    name: str
    command: str


@dataclass
class ResolvedService:
    """A service ready to spawn, unified across config styles.

    Both the structured ``services:`` builders and the legacy ``ProcfileEntry``
    map into this so ``_spawn_services`` consumes a single shape. ``engine`` and
    ``container_name`` are set only for container services; ``host_var`` only for
    apple-container services that receive a polled VM IP. ``env`` holds
    per-service overrides (from a structured service's ``env:``), set on the
    service's ``Command`` at start time.
    """

    name: str
    command: RawShell
    """What runs: the user's text. A start gives it the folder and the env."""
    shared: bool = False
    optional: bool = False
    engine: str | None = None
    container_name: str | None = None
    host_var: str | None = None
    env: dict[str, str] = field(default_factory=dict)
    # The Secret names the service declares, and their values once a start
    # resolves them. The values never reach a state file.
    secrets: list[str] = field(default_factory=list)
    secret_values: dict[str, str] = field(default_factory=dict)


@dataclass
class ServiceState:
    """Persisted state of a running service."""

    name: str
    command: str
    pid: int
    log_file: str
    started_at: str  # ISO 8601
    engine: str | None = None
    container_name: str | None = None
    # The service version at spawn, or None. See "Service version" in CONTEXT.md.
    version: str | None = None


@dataclass
class EnvState:
    """Persisted state of a running environment."""

    project: str
    worktree: str
    worktree_path: str
    started_at: str  # ISO 8601
    services: list[ServiceState]


@dataclass
class SharedEnvState:
    """Persisted state of shared services for a project."""

    project: str
    # Where the project's shared environment first came up. A service started
    # later runs from the worktree that started it, so this names the first one,
    # not every one.
    worktree_path: str
    started_at: str  # ISO 8601
    services: list[ServiceState]
    subscribers: list[str]  # worktree names currently using these
    # Dynamic host vars (e.g. an apple-container VM IP) discovered at start time
    # and reused by late subscribers instead of re-inspecting.
    host_vars: dict[str, str] = field(default_factory=dict)


@dataclass
class ServiceStatus:
    """Live status of a service (state + liveness check)."""

    name: str
    pid: int
    alive: bool
    command: str
    log_file: str
    started_at: str


@dataclass(frozen=True)
class WorktreeService:
    """One per-worktree service as the world shows it."""

    name: str
    optional: bool
    running: bool  # its tracked pid is alive
    url: str  # "" unless it has a web-facing port


@dataclass(frozen=True)
class DeclaredSecret:
    """One **Declared secret** of a worktree, and the services that need it."""

    name: str
    #: Each service that lists it, shared ones too, in config order.
    services: list[str]
    #: Only optional services need it, so a default start does not.
    optional: bool


@dataclass(frozen=True)
class EnvSummary:
    """The env state of a worktree, its services, and its Declared secrets.

    ``services`` holds the per-worktree services only. ``shared_services`` holds the
    names of the shared services, in config order.
    """

    state: EnvStateName
    services: list[WorktreeService]
    secrets: list[DeclaredSecret] = field(default_factory=list)
    shared_services: list[str] = field(default_factory=list)


# --- Helpers ---


def is_shared_service(name: str) -> bool:
    """Return True if the service name indicates a shared service.

    Legacy suffix convention used only on the Procfile / start_cmd fallback path;
    structured ``services:`` partition on the explicit ``shared:`` field instead.
    """
    return name.endswith("-shared")


def _service_state_from_dict(data: dict) -> ServiceState:
    """Build a ServiceState from a persisted dict, tolerant of older records.

    ``engine`` / ``container_name`` / ``version`` are read via ``.get`` so state
    written before those fields existed still loads.
    """
    return ServiceState(
        name=data["name"],
        command=data["command"],
        pid=data["pid"],
        log_file=data["log_file"],
        started_at=data["started_at"],
        engine=data.get("engine"),
        container_name=data.get("container_name"),
        version=data.get("version"),
    )


# --- Procfile Parsing ---


def parse_procfile(procfile_path: Path) -> list[ProcfileEntry]:
    """Parse a standard Procfile into service entries.

    Format: `name: command` per line. Comments (#) and empty lines are skipped.
    Splits on the first colon only, so commands may contain colons.

    Raises:
        FileNotFoundError: If the Procfile doesn't exist.
        ValueError: If a non-empty, non-comment line has no colon.
    """
    entries = []
    for line in procfile_path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if ":" not in line:
            raise ValueError(f"Invalid Procfile line (no colon): {line!r}")
        name, command = line.split(":", 1)
        name = name.strip()
        command = command.strip()
        if not name:
            raise ValueError(f"Invalid Procfile line (empty name): {line!r}")
        entries.append(ProcfileEntry(name=name, command=command))
    return entries


def _resolve_service_def(svc: ServiceDef, project: str) -> ResolvedService:
    """Map a structured ServiceDef to a spawnable ResolvedService.

    Container services get the synthesised ``run`` boilerplate and their
    container name; command services get ``cd <dir> && <command>``. A service's
    ``env:`` overrides ride along in ``env``.
    """
    if svc.is_container:
        cname = container_name(project, svc.name)
        return ResolvedService(
            name=svc.name,
            command=RawShell(build_container_run(svc, cname)),
            shared=svc.shared,
            optional=svc.optional,
            engine=svc.engine,
            container_name=cname,
            host_var=svc.host_var,
            env=dict(svc.env),
            secrets=list(svc.secrets),
        )
    return ResolvedService(
        name=svc.name,
        command=RawShell(build_command_service(svc)),
        shared=svc.shared,
        optional=svc.optional,
        env=dict(svc.env),
        secrets=list(svc.secrets),
    )


def get_services(
    worktree_path: Path,
    project: str = "",
    *,
    names: list[str] | None = None,
) -> list[ResolvedService]:
    """Get resolved service definitions for a worktree.

    Precedence: structured ``services:`` in ``.maelstrom.yaml`` → Procfile →
    ``start_cmd`` → RuntimeError. Structured services partition into local/shared
    by ``ServiceDef.shared``; the legacy suffix rule (:func:`is_shared_service`)
    applies only on the Procfile / start_cmd fallback paths.

    ``project`` names the container-name prefix for structured container
    services; it is unused on the fallback paths.

    With ``names`` omitted, optional services are left out on the structured
    path. With ``names`` given, exactly those services come back, in declaration
    order, optional or not.

    Raises:
        ValueError: If ``names`` holds an undeclared service, or the project has
            no ``services:`` block to select from.
        RuntimeError: If the project declares no services at all.
    """
    config = load_config_or_default(worktree_path)
    if config.services:
        if names is None:
            return [
                _resolve_service_def(svc, project)
                for svc in config.services
                if not svc.optional
            ]
        _refuse_undeclared(config.services, names)
        wanted = set(names)
        return [
            _resolve_service_def(svc, project)
            for svc in config.services
            if svc.name in wanted
        ]

    if names is not None:
        raise ValueError(
            f"Cannot start or stop a service by name in {worktree_path}: the "
            "project uses a Procfile. Add a `services:` block to .maelstrom.yaml."
        )

    procfile = worktree_path / "Procfile"
    if procfile.exists():
        return [
            ResolvedService(
                name=e.name,
                command=RawShell(e.command),
                shared=is_shared_service(e.name),
            )
            for e in parse_procfile(procfile)
        ]

    if config.start_cmd:
        return [ResolvedService(name="app", command=RawShell(config.start_cmd))]

    raise RuntimeError(
        f"No Procfile found in {worktree_path} and no start_cmd configured"
    )


# --- State File Persistence ---


def _refuse_undeclared(declared: list[ServiceDef], names: list[str]) -> None:
    """Raise ``ValueError`` naming each of ``names`` that ``declared`` lacks."""
    known = {svc.name for svc in declared}
    unknown = [n for n in names if n not in known]
    if unknown:
        raise ValueError(
            f"Unknown service(s): {', '.join(unknown)}. "
            f"Declared services: {', '.join(svc.name for svc in declared)}"
        )


def _env_key(project: str, worktree: str) -> str:
    """Build the store key for a worktree's environment state."""
    return f"{project}/{worktree}.json"


def _get_log_dir(project: str, worktree: str) -> Path:
    """Return the directory for service log files."""
    return log_dir(project, worktree)


def load_env_state(store: EnvStore, project: str, worktree: str) -> EnvState | None:
    """Load environment state from the store.

    Returns None if the state is missing or corrupt.
    """
    data = store.read(_env_key(project, worktree))
    if data is None:
        return None
    try:
        return EnvState(
            project=data["project"],
            worktree=data["worktree"],
            worktree_path=data["worktree_path"],
            started_at=data["started_at"],
            services=[_service_state_from_dict(s) for s in data["services"]],
        )
    except (KeyError, TypeError):
        return None


def save_env_state(store: EnvStore, state: EnvState) -> None:
    """Write environment state through the store."""
    store.write(_env_key(state.project, state.worktree), asdict(state))


def remove_env_state(store: EnvStore, project: str, worktree: str) -> None:
    """Delete an environment state entry if it exists."""
    store.delete(_env_key(project, worktree))


# --- Shared State Persistence ---

SHARED_STATE_FILENAME = "_shared.json"


def _shared_key(project: str) -> str:
    """Build the store key for a project's shared services state."""
    return f"{project}/{SHARED_STATE_FILENAME}"


def _get_shared_log_dir(project: str) -> Path:
    """Return the directory for shared service log files."""
    return context.get_maelstrom_dir() / "logs" / project / "_shared"


def load_shared_state(store: EnvStore, project: str) -> SharedEnvState | None:
    """Load shared services state from the store.

    Returns None if the state is missing or corrupt.
    """
    data = store.read(_shared_key(project))
    if data is None:
        return None
    try:
        return SharedEnvState(
            project=data["project"],
            worktree_path=data["worktree_path"],
            started_at=data["started_at"],
            services=[_service_state_from_dict(s) for s in data["services"]],
            subscribers=data["subscribers"],
            host_vars=data.get("host_vars", {}),
        )
    except (KeyError, TypeError):
        return None


def save_shared_state(store: EnvStore, state: SharedEnvState) -> None:
    """Write shared services state through the store."""
    store.write(_shared_key(state.project), asdict(state))


def remove_shared_state(store: EnvStore, project: str) -> None:
    """Delete the shared services state entry if it exists."""
    store.delete(_shared_key(project))


# --- Environment Building & Liveness ---


def live_feedback_url() -> str | None:
    """Where the notebook's orchestrator serves as a **Live feedback provider**.

    The ``orchestrator_url:`` the notebook names, as a WebSocket URL. The
    agents run under that orchestrator, whichever worktree's dev server the
    client is in. ``None`` when no URL is set.
    """
    url = context.load_global_config().orchestrator_url
    if not url:
        return None
    scheme, rest = url.split("://", 1)
    ws_scheme = "wss" if scheme == "https" else "ws"
    return f"{ws_scheme}://{rest.rstrip('/')}/api/live-feedback"


def _with_query(url: str, **params: str) -> str:
    """``url`` with ``params`` added to its query. The query it holds is kept."""
    parts = urlsplit(url)
    query = urlencode(
        [*parse_qsl(parts.query, keep_blank_values=True), *params.items()]
    )
    return urlunsplit(parts._replace(query=query))


def _signed_feedback_url(url: str, service: str) -> str:
    """``url`` for ``service``, with the ``sig`` the provider checks.

    The ``path`` signed is the one the URL carries, so a ``.env`` URL with a
    ``path`` of its own is signed too. With no notebook root there is no key:
    the URL goes unsigned, and the provider's ``4403`` names the fix, rather
    than the whole start failing for a convenience.
    """
    path = dict(parse_qsl(urlsplit(url).query)).get("path", "")
    try:
        return _with_query(url, service=service, sig=sign(path, service))
    except NotebookRootUnset:
        return _with_query(url, service=service)


#: What a Service or Script the orchestrator server starts does not inherit from
#: the server: the roots name the server's own notebook and agents, and a dev
#: orchestrator or daemon must name its own in its ``.env``.
SERVER_ROOT_ENV = ("MAEL_NOTEBOOK_ROOT", "MAEL_AGENT_ROOT", "MAEL_PRODUCTION")


def service_env(
    worktree_path: Path, *, withheld: Iterable[str] = (), server: bool = False
) -> Env:
    """The environment of a spawned service or script.

    The inherited environment, minus the variables no child should inherit,
    with ``MAEL_FEEDBACK_URL`` set to name the worktree's ``path``, and the
    worktree's .env file set over both. The .env wins: it can restore a
    stripped variable, and an empty ``MAEL_FEEDBACK_URL`` switches **Live
    feedback** off.

    ``withheld`` names the project's Declared secrets: none is in the result,
    from the ``.env`` or the process. The caller adds the values that the
    Service or Script declares. ``server`` removes :data:`SERVER_ROOT_ENV` from
    the inherited environment, so only the ``.env`` can name them.

    The dev variables go in beneath the ``.env``, so a ``.env`` written before
    one of them existed still expands ``${DEV_SCHEME}`` in a service's ``env:``.
    The certificate paths go only with ``DEV_SCHEME=https``. A ``.env`` written
    while ``dev_https:`` was off says ``http``, and a server that read the
    filled-in paths would serve TLS to clients that dial plain HTTP.
    """
    # The URL names a worktree and a service, so an inherited one names
    # another's: a `mael env start` run from inside a service would pass it on.
    unset = {*STRIPPED_CHILD_ENV, "MAEL_FEEDBACK_URL"}
    if server:
        unset.update(SERVER_ROOT_ENV)
    values = dev_env_vars()
    feedback_url = live_feedback_url()
    if feedback_url:
        values["MAEL_FEEDBACK_URL"] = _with_query(feedback_url, path=str(worktree_path))
    values.update(read_env_file(worktree_path))
    removed = set(withheld)
    if values["DEV_SCHEME"] != "https":
        removed.update(TLS_ENV_VARS)
    return Env(
        set={k: v for k, v in values.items() if k not in removed},
        unset=frozenset(unset | removed),
    )


class ServerStartsSecrets(RuntimeError):
    """A start with no resolver, of a Service that declares secrets."""

    def __init__(self, services: list[str]) -> None:
        super().__init__(
            f"{', '.join(services)} declare secrets, so the orchestrator server "
            "starts them. Run `mael env start`, or start them from the UI."
        )


def resolve_service_secrets(
    services: list[ResolvedService], project: str, secrets: SecretResolver | None
) -> dict[str, dict[str, str]]:
    """The values of each Service's Declared secrets, by Service name.

    One resolve covers every name, so one refusal names each missing secret.

    Raises:
        ServerStartsSecrets: A Service declares secrets and ``secrets`` is ``None``.
        SecretError: The store is locked, or a secret has no value.
    """
    declaring = [s for s in services if s.secrets]
    if not declaring:
        return {}
    if secrets is None:
        raise ServerStartsSecrets([s.name for s in declaring])
    values = secrets(
        list(dict.fromkeys(n for s in declaring for n in s.secrets)), project
    )
    return {s.name: {n: values[n] for n in s.secrets} for s in declaring}


def check_secrets(
    store: EnvStore,
    worktree_path: Path,
    project: str,
    services: list[str] | None,
    secrets: SecretResolver | None,
) -> None:
    """Refuse as the start after a restart's stop of ``services`` would, and change nothing.

    A restart calls it before its stop, so a missing secret never leaves the
    environment down.

    Raises:
        ServerStartsSecrets, SecretError: As :func:`resolve_service_secrets`.
    """
    # Lenient: a restart must still stop a service that a pull renamed, and
    # the start after it makes the refusal.
    local, shared = _start_selection(worktree_path, project, services, strict=False)
    if services is not None and not any(s.name in services for s in shared):
        # A named restart keeps its shared subscription, so a live shared
        # Service stays up and needs no secret.
        shared = _not_live_shared(store, project, shared)
    resolve_service_secrets(local + shared, project, secrets)


def _not_live_shared(
    store: EnvStore, project: str, shared: list[ResolvedService]
) -> list[ResolvedService]:
    """The shared Services of ``shared`` that do not run, so a start spawns them."""
    state = load_shared_state(store, project)
    if state is None:
        return shared
    live = {s.name for s in state.services if is_service_alive(s.pid)}
    return [s for s in shared if s.name not in live]


def _start_selection(
    worktree_path: Path, project: str, names: list[str] | None, *, strict: bool
) -> tuple[list[ResolvedService], list[ResolvedService]]:
    """The local and the shared Services that a start of ``names`` brings up.

    A named request that holds no shared service still gets the project's
    shared services, so the named service can reach the database. ``strict``
    refuses an undeclared name as :func:`get_services` does; without it, an
    undeclared name selects nothing.
    """
    if strict:
        selected = get_services(worktree_path, project, names=names)
    else:
        selected = [
            _resolve_service_def(svc, project)
            for svc in load_config_or_default(worktree_path).services
            if (svc.name in names if names is not None else not svc.optional)
        ]
    local = [s for s in selected if not s.shared]
    shared = [s for s in selected if s.shared]
    if names is not None and not shared:
        shared = [s for s in get_services(worktree_path, project) if s.shared]
    return local, shared


def is_service_alive(pid: int) -> bool:
    """Check if a process is alive using signal 0.

    Returns True if the process exists (even if we lack permission to signal it).
    """
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


# --- Service versions ---

#: Seconds ``tangier changemap sha --all`` may take. A start must not hang on it.
TANGIER_SHA_TIMEOUT = 60

#: The tangier config. A worktree that has one gets service versions.
PIPELINE_FILE = "pipeline.toml"


def has_service_versions(worktree_path: Path) -> bool:
    """Whether the worktree's services get a version: it has a ``pipeline.toml``."""
    return (worktree_path / PIPELINE_FILE).is_file()


def _version_var(name: str) -> str:
    """The variable tangier prints a SHA bucket's hash under: ``agent-daemon`` gives
    ``AGENT_DAEMON_VERSION``."""
    return f"{name.upper().replace('-', '_')}_VERSION"


class ServiceVersionError(RuntimeError):
    """tangier could not hash the SHA buckets."""


def service_versions(worktree_path: Path, names: list[str]) -> dict[str, str]:
    """The service version of each of ``names`` that has a SHA bucket.

    See "Service version" in CONTEXT.md. One ``tangier changemap sha --all``
    call hashes every SHA bucket at ``HEAD``. A name with no SHA bucket of the
    same name is left out.

    Raises:
        ServiceVersionError: If ``tangier`` is missing, times out or fails. An
            empty answer would read as "no service has a SHA bucket".
    """
    try:
        result = run_cmd(
            Command(["tangier", "changemap", "sha", "--all"], cwd=worktree_path),
            quiet=True,
            check=False,
            timeout=TANGIER_SHA_TIMEOUT,
        )
    except FileNotFoundError as e:
        raise ServiceVersionError("tangier is not on PATH") from e
    except (OSError, subprocess.TimeoutExpired) as e:
        raise ServiceVersionError(f"tangier changemap sha failed: {e}") from e
    if result.returncode != 0:
        output = (result.stderr or result.stdout).strip()
        raise ServiceVersionError(
            f"tangier changemap sha failed (exit {result.returncode}): {output}"
        )
    printed = dict(
        line.split("=", 1) for line in result.stdout.splitlines() if "=" in line
    )
    return {
        name: printed[_version_var(name)]
        for name in names
        if _version_var(name) in printed
    }


@dataclass(frozen=True)
class VersionChange:
    """A service whose version moved since it started."""

    name: str
    old: str | None
    new: str


def changed_services(
    services: list[ServiceState], current: dict[str, str]
) -> list[VersionChange]:
    """The services whose recorded version differs from ``current``.

    A service with no entry in ``current`` has no SHA bucket, so it never
    changes.
    A recorded None counts as a change, so the first update records a version.
    """
    return [
        VersionChange(s.name, s.version, current[s.name])
        for s in services
        if s.name in current and s.version != current[s.name]
    ]


# --- Start / Stop / Status ---


#: How large a service log may grow before a restart rolls it over.
MAX_LOG_BYTES = 20 * 1024 * 1024


def _roll_over_if_large(log_file: Path) -> None:
    """Move an oversized log aside, so appending cannot grow one forever.

    The previous run is what a crash investigation needs, so the old file is
    kept as ``.log.1`` rather than deleted. Two files is the whole history:
    the one before that is dropped.
    """
    try:
        if log_file.stat().st_size <= MAX_LOG_BYTES:
            return
    except OSError:
        return
    with suppress(OSError):
        log_file.replace(log_file.with_suffix(".log.1"))


def _spawn_services(
    services: list[ResolvedService],
    cwd: Path,
    env: Env,
    log_dir: Path,
    now: str,
    versions: dict[str, str] | None = None,
) -> list[ServiceState]:
    """Spawn a list of services and return their states.

    ``versions`` maps a service name to the service version recorded on its
    state.

    Each service is started via ``sh -c`` in a new session, with
    stdout/stderr redirected to a log file. A service's own ``env`` overrides are
    set over the base ``env`` for its spawn only, with the service's name added
    to a non-empty ``MAEL_FEEDBACK_URL``. Its secrets beat both.
    ``${VAR}`` references in those overrides are expanded against the base env, so
    a value like ``PGHOST: ${DB_HOST}`` resolves to the dynamic host var that
    phase 1 injected (unknown vars are left intact, matching shell behaviour).
    """
    log_dir.mkdir(parents=True, exist_ok=True)
    service_states = []

    for svc in services:
        command = Command(svc.command, cwd=cwd, env=env)
        # The URL is the live feedback client's identity, so it names the
        # service: the client dials it as it is.
        feedback_url = env.set.get("MAEL_FEEDBACK_URL")
        if feedback_url:
            command = with_env(
                command,
                {"MAEL_FEEDBACK_URL": _signed_feedback_url(feedback_url, svc.name)},
            )
        if svc.env:
            # The secrets too, so ``URL: x://u:${PASSWORD}@h`` composes one.
            scope = {**resolve_env(env, os.environ), **svc.secret_values}
            command = with_env(
                command,
                {k: Template(v).safe_substitute(scope) for k, v in svc.env.items()},
            )
        # A secret beats every value, so a Service's env: cannot override one.
        command = with_secrets(command, svc.secret_values)
        log_file = log_dir / f"{svc.name}.log"
        _roll_over_if_large(log_file)
        # Appended, not truncated: a service is usually restarted right after
        # it dies, and truncating here destroys the log of the crash that
        # prompted the restart.
        log_fh = open(log_file, "a")  # noqa: SIM115
        log_fh.write(f"\n=== Service started: {now} ===\n")
        log_fh.flush()
        proc = spawn(command, stdin=DEVNULL, stdout=log_fh, stderr=STDOUT)
        log_fh.close()
        service_states.append(
            ServiceState(
                name=svc.name,
                command=describe(Command(svc.command)),
                pid=proc.pid,
                log_file=str(log_file),
                started_at=now,
                engine=svc.engine,
                container_name=svc.container_name,
                version=(versions or {}).get(svc.name),
            )
        )

    return service_states


ContainerRunner = Callable[[list[str]], str]


def _default_container_runner(argv: list[str]) -> str:
    """Run a container CLI command and return its stdout (for IP discovery)."""
    return run_cmd(Command(argv), quiet=True).stdout


def _discover_host_vars(
    services: list[ResolvedService],
    runner: ContainerRunner,
) -> dict[str, str]:
    """Discover apple-container VM IPs, as ``{host_var: ip}``.

    For each apple-container service carrying a ``host_var`` and a
    ``container_name``, poll ``container inspect`` for the VM IP, so sibling
    command services resolve ``${host_var}`` to the live address.

    Raises:
        TimeoutError: If a container never reports an address (start aborts).
    """
    discovered: dict[str, str] = {}
    for svc in services:
        if svc.engine != "apple-container" or not svc.host_var:
            continue
        assert svc.container_name is not None
        discovered[svc.host_var] = discover_container_ip(svc.container_name, runner)
    return discovered


def _spawn_phased(
    services: list[ResolvedService],
    cwd: Path,
    env: Env,
    log_dir: Path,
    now: str,
    runner: ContainerRunner,
    versions: dict[str, str] | None = None,
) -> tuple[list[ServiceState], dict[str, str]]:
    """Spawn ``services`` container-first, injecting host vars before commands.

    Phase 1 spawns container services and discovers any apple-container VM IPs;
    phase 2 spawns command services with them set in ``env``.
    Returns (all service states in original order, discovered host_vars).
    """
    containers = [s for s in services if s.engine is not None]
    commands = [s for s in services if s.engine is None]

    container_states = _spawn_services(containers, cwd, env, log_dir, now, versions)
    host_vars = _discover_host_vars(containers, runner)
    command_states = _spawn_services(
        commands, cwd, with_values(env, host_vars), log_dir, now, versions
    )

    # Re-order states to match input order for deterministic state files.
    by_name = {s.name: s for s in container_states + command_states}
    ordered = [by_name[s.name] for s in services]
    return ordered, host_vars


def _start_or_subscribe_shared(
    store: EnvStore,
    project: str,
    worktree: str,
    worktree_path: Path,
    shared_services: list[ResolvedService],
    env: Env,
    now: str,
    runner: ContainerRunner,
) -> dict[str, str]:
    """Start the requested shared services the record does not hold, and subscribe.

    Returns the host vars of the shared services, for the local ones to see.

    Three cases: no record, so start everything requested; a record holding every
    requested service, so only subscribe; or a record holding some of them, so
    start the rest and extend it.

    That third case is what keeps the record from freezing at whatever subset was
    written first, which is reachable without declaring a service late: starting
    shared services one at a time writes a subset to begin with.

    On subscribe, host vars already discovered by the first starter are read back
    from ``SharedEnvState.host_vars`` (rather than re-inspecting), so a later
    starter's command services still resolve ``${host_var}``.
    """
    if not shared_services:
        return {}

    cleanup_stale_shared(store, project)
    shared_state = load_shared_state(store, project)

    if shared_state is None:
        # Nothing running for this project yet: start everything requested.
        log_dir = _get_shared_log_dir(project)
        service_states, host_vars = _spawn_phased(
            shared_services,
            worktree_path,
            env,
            log_dir,
            now,
            runner,
        )
        save_shared_state(
            store,
            SharedEnvState(
                project=project,
                worktree_path=str(worktree_path),
                started_at=now,
                services=service_states,
                subscribers=[worktree],
                host_vars=host_vars,
            ),
        )
        return host_vars

    # Recorded vars first, so a service started below resolves a running
    # sibling's ${host_var} rather than an empty string.
    env = with_values(env, shared_state.host_vars)

    # Liveness decides, not the record: a service whose process died is missing
    # even though its entry survives, so the next start brings it back.
    live = {s.name for s in shared_state.services if is_service_alive(s.pid)}
    missing = [s for s in shared_services if s.name not in live]

    changed = _subscribe(shared_state, worktree)
    if missing:
        service_states, host_vars = _spawn_phased(
            missing,
            worktree_path,
            env,
            _get_shared_log_dir(project),
            now,
            runner,
        )
        # The record keeps its own worktree_path and started_at: they say where
        # and when the project's shared environment came up, not this start.
        # Merging replaces a dead entry in place rather than duplicating its name.
        shared_state.services = _merge_service_states(
            shared_state.services, service_states
        )
        shared_state.host_vars.update(host_vars)
        changed = True

    if changed:
        save_shared_state(store, shared_state)
    return shared_state.host_vars


def _subscribe(shared_state: SharedEnvState, worktree: str) -> bool:
    """Record ``worktree`` as a user of the shared services.

    Returns whether anything changed, so one save can cover a new subscriber, a
    newly started service, or both.
    """
    if worktree in shared_state.subscribers:
        return False
    shared_state.subscribers.append(worktree)
    return True


def _merge_service_states(
    existing: list[ServiceState],
    new: list[ServiceState],
) -> list[ServiceState]:
    """Merge freshly started services into an existing service list.

    A same-named entry is replaced in place, so a restarted service keeps its
    position; the rest are appended.
    """
    by_name = {s.name: s for s in new}
    merged = [by_name.pop(s.name, s) for s in existing]
    merged.extend(s for s in new if s.name in by_name)
    return merged


def _should_install(
    skip_install: bool | None,
    services: list[str] | None,
    project: str,
    worktree: str,
) -> bool:
    """Whether a start runs ``install_cmd``.

    An explicit ``skip_install`` wins. Else a full start always installs, and a
    named start installs unless the last install passed. Either waits for a
    running install to end first, so two installs never share the tree.
    """
    if skip_install is not None:
        return not skip_install
    status = wait_for_install(project, worktree)
    return services is None or status is None or not status.passed


def _with_secrets(
    svc: ResolvedService, values: dict[str, dict[str, str]]
) -> ResolvedService:
    return replace(svc, secret_values=values[svc.name]) if svc.name in values else svc


def start_env(
    store: EnvStore,
    project: str,
    worktree: str,
    worktree_path: Path,
    *,
    skip_install: bool | None = None,
    services: list[str] | None = None,
    runner: ContainerRunner = _default_container_runner,
    secrets: SecretResolver | None = None,
) -> EnvState:
    """Start services for a worktree environment.

    1. Cleans up stale state
    2. Skips services already running — locally, or anywhere in the project for
       a shared one
    3. Runs install_cmd, as :func:`_should_install` decides
    4. Splits services into local and shared (by ``ResolvedService.shared``)
    5. Starts or subscribes to shared services (container-first, injecting IPs)
    6. Spawns local services container-first, injecting any host vars before
       command services so ``${host_var}`` resolves to the live address
    7. Saves and returns state (local services only)

    A start reconciles: it brings up what is declared and not running, so
    calling it twice is harmless and a service that died comes back.

    ``services`` names a subset to start; omit it to start every non-optional
    service. A named start subscribes to the project's shared services, and
    merges into any existing state rather than replacing it.

    ``runner`` is the container-CLI invoker used for ``container inspect`` VM-IP
    discovery; tests inject a fake.

    ``secrets`` resolves the Declared secrets; the orchestrator server passes
    its vault's. Each Service gets its own, and no other Service gets a
    declared name. A resolver makes the start a server start: see
    :data:`SERVER_ROOT_ENV`.

    Raises:
        ServerStartsSecrets: If a Service to start declares secrets and there
            is no resolver. Nothing starts.
        SecretError: If the store is locked or a secret has no value. Nothing
            starts.
        RuntimeError: If the project defines no services.
        ValueError: If a named service is not declared.
        TimeoutError: If an apple-container host var never resolves (start aborts).
        DevCertError: If ``dev_https:`` is on and the certificate is refused.
    """
    # Before anything spawns: an app that reads a missing key fails later and
    # less clearly.
    ensure_configured_dev_cert()
    cleanup_stale_env(store, project, worktree)

    local_services, shared_services = _start_selection(
        worktree_path, project, services, strict=True
    )

    # A start reconciles rather than refuses: whatever is already up is left
    # alone and the rest is started, so running it twice is harmless.
    #
    # Only local services are filtered here. The shared list is passed on whole,
    # because _start_or_subscribe_shared runs the same liveness test against the
    # project's record — and it still has to subscribe this worktree to the
    # services it finds already running.
    running = {
        s.name for s in (get_env_status(store, project, worktree) or []) if s.alive
    }
    local_services = [s for s in local_services if s.name not in running]

    # Before the install and each spawn: one refusal names each missing secret.
    # A shared Service that runs already is only subscribed to: it needs none.
    values = resolve_service_secrets(
        local_services + _not_live_shared(store, project, shared_services),
        project,
        secrets,
    )
    local_services = [_with_secrets(s, values) for s in local_services]
    shared_services = [_with_secrets(s, values) for s in shared_services]

    if _should_install(skip_install, services, project, worktree):
        run_install_cmd(worktree_path, (project, worktree))

    env = service_env(
        worktree_path,
        withheld=load_config_or_default(worktree_path).declared_secrets(),
        server=secrets is not None,
    )
    now = now_iso()

    # Handle shared services (gives their host vars to the local ones)
    shared_host_vars = _start_or_subscribe_shared(
        store,
        project,
        worktree,
        worktree_path,
        shared_services,
        env,
        now,
        runner,
    )

    versions: dict[str, str] = {}
    if local_services and has_service_versions(worktree_path):
        # Fail open: a service with no version still starts, and the next
        # `restart --changed` restarts it to record one.
        with suppress(ServiceVersionError):
            versions = service_versions(worktree_path, [s.name for s in local_services])

    # Start local services (container-first, injecting any local host vars)
    log_dir = _get_log_dir(project, worktree)
    service_states, _ = _spawn_phased(
        local_services,
        worktree_path,
        with_values(env, shared_host_vars),
        log_dir,
        now,
        runner,
        versions,
    )

    existing = load_env_state(store, project, worktree)
    if existing is None and not service_states:
        # Only shared services were named, so this worktree has no local state to
        # write. An empty state file would read as a running environment.
        return EnvState(
            project=project,
            worktree=worktree,
            worktree_path=str(worktree_path),
            started_at=now,
            services=[],
        )
    if existing is not None:
        state = EnvState(
            project=project,
            worktree=worktree,
            worktree_path=str(worktree_path),
            started_at=existing.started_at,
            services=_merge_service_states(existing.services, service_states),
        )
    else:
        state = EnvState(
            project=project,
            worktree=worktree,
            worktree_path=str(worktree_path),
            started_at=now,
            services=service_states,
        )
    save_env_state(store, state)
    return state


def _cleanup_container(svc: ServiceState) -> None:
    """Best-effort force-remove a service's container after its shell is stopped.

    Foreground ``--rm`` runs normally clean themselves up when killpg tears down
    the shell, but a container that outlived its shell would linger and block the
    next start (name clash). This is the safety net: it fires the engine's
    force-remove verb and swallows every failure — a missing binary, an
    already-gone container, or a stopped engine must never break ``stop``.
    """
    if not svc.engine or not svc.container_name:
        return
    engine = ENGINES.get(svc.engine)
    if engine is None:
        return
    argv = [engine.binary, *engine.rm_force, svc.container_name]
    try:
        run_cmd(Command(argv), quiet=True, check=False, timeout=10)
    except (OSError, subprocess.SubprocessError):
        pass


def _stop_services(
    services: list[ServiceState],
    *,
    timeout: float = 10.0,
    label: str = "",
) -> list[str]:
    """Send SIGTERM, wait, then SIGKILL to a list of services.

    After the shell is torn down, container services get a best-effort
    force-remove (:func:`_cleanup_container`) to catch a container that outlived
    its shell.

    Returns a list of status messages per service.
    """
    stop_time = now_iso()

    # Write stop marker to log files
    for svc in services:
        try:
            with open(svc.log_file, "a") as f:
                f.write(f"\n=== Service stopped: {stop_time} ===\n")
        except OSError:
            pass

    # Send SIGTERM to each process group
    for svc in services:
        try:
            os.killpg(svc.pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass

    # Poll until all dead or timeout
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if all(not is_service_alive(s.pid) for s in services):
            break
        time.sleep(0.1)

    # SIGKILL survivors
    tag = f" ({label})" if label else ""
    messages = []
    for svc in services:
        if is_service_alive(svc.pid):
            try:
                os.killpg(svc.pid, signal.SIGKILL)
                messages.append(f"{svc.name}{tag} (pid {svc.pid}): killed (SIGKILL)")
            except (ProcessLookupError, PermissionError):
                messages.append(f"{svc.name}{tag} (pid {svc.pid}): stopped")
        else:
            messages.append(f"{svc.name}{tag} (pid {svc.pid}): stopped")

    # Best-effort container cleanup for any container services.
    for svc in services:
        _cleanup_container(svc)

    return messages


def _signal_and_wait(
    sessions: list[LiveSession],
    sig: signal.Signals,
    timeout: float,
) -> None:
    """Send ``sig`` to every still-live session, then poll up to ``timeout``.

    Only signals sessions still alive at call time, so a survivor list from an
    earlier stage isn't re-signalled needlessly. ``ProcessLookupError`` (already
    gone) and ``PermissionError`` (not ours to signal) are swallowed.
    """
    for s in sessions:
        if not is_service_alive(s.pid):
            continue
        try:
            os.kill(s.pid, sig)
        except (ProcessLookupError, PermissionError):
            pass

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if all(not is_service_alive(s.pid) for s in sessions):
            break
        time.sleep(0.1)


def stop_sessions(
    sessions: list[LiveSession],
    *,
    interrupt_grace: float = 5.0,
    timeout: float = 10.0,
) -> list[str]:
    """Gracefully stop live Claude CLI sessions before a worktree is closed.

    Escalates SIGINT -> SIGTERM, never SIGKILL. A single external SIGINT only
    *cancels* a busy Claude session's in-flight turn (its Ctrl-C is a double-press
    gesture), so we send SIGINT first to let a busy session wind down cleanly, wait
    ``interrupt_grace`` seconds, then SIGTERM any survivors (which does terminate
    the process) and wait up to ``timeout``. Survivors after that are reported and
    left running — SIGKILL would risk a half-written transcript.

    These pids are *not* ours, so we use ``os.kill`` (not ``os.killpg`` — we don't
    own their process groups) and never signal our own pid. Returns one status
    message per session; empty input (or only our own pid) -> ``[]`` (silent).
    """
    my_pid = os.getpid()
    targets = [s for s in sessions if s.pid != my_pid]
    if not targets:
        return []

    _signal_and_wait(targets, signal.SIGINT, interrupt_grace)
    _signal_and_wait(targets, signal.SIGTERM, timeout)

    messages = []
    for s in targets:
        if is_service_alive(s.pid):
            messages.append(
                f"claude session (pid {s.pid}): still running after SIGTERM"
            )
        else:
            messages.append(f"claude session (pid {s.pid}): stopped")
    return messages


def _unsubscribe_shared(
    store: EnvStore,
    project: str,
    worktree: str,
    *,
    timeout: float = 10.0,
) -> list[str]:
    """Unsubscribe a worktree from shared services.

    If this was the last subscriber, stops the shared services.
    Returns a list of status messages.
    """
    shared_state = load_shared_state(store, project)
    if shared_state is None:
        return []

    if worktree not in shared_state.subscribers:
        return []

    shared_state.subscribers.remove(worktree)

    if shared_state.subscribers:
        # Other worktrees still using shared services
        save_shared_state(store, shared_state)
        remaining = len(shared_state.subscribers)
        return [f"Shared services still used by {remaining} other environment(s)"]

    # Last subscriber — stop shared services
    messages = _stop_services(
        shared_state.services,
        timeout=timeout,
        label="shared",
    )
    remove_shared_state(store, project)
    return messages


def stop_shared_services(
    store: EnvStore, project: str, *, timeout: float = 10.0
) -> list[str]:
    """Stop a project's shared services outright, whatever the subscriber list.

    :func:`_unsubscribe_shared` only stops them when the *last* subscriber
    leaves, so it cannot help a caller that must guarantee nothing is running —
    notably ``mael project mv``, which is about to move the directory the
    services run in. Returns one status message per service; a project with no
    shared state returns ``[]``.
    """
    shared_state = load_shared_state(store, project)
    if shared_state is None:
        return []
    messages = _stop_services(shared_state.services, timeout=timeout, label="shared")
    remove_shared_state(store, project)
    return messages


def stop_env(
    store: EnvStore,
    project: str,
    worktree: str,
    *,
    timeout: float = 10.0,
    services: list[str] | None = None,
    worktree_path: Path | None = None,
) -> list[str]:
    """Stop services for a worktree environment.

    Sends SIGTERM to each process group, waits up to `timeout` seconds,
    then sends SIGKILL to survivors. Removes the state file afterwards.
    Also unsubscribes from shared services (stopping them if last subscriber).

    ``services`` names a subset to stop; omit it to stop the whole environment.
    A partial stop saves the shortened state and keeps the shared subscription,
    because the remaining services still need the database. Stopping the last
    running service by name lands on the full-stop path.

    A named stop checks the names against the services ``.maelstrom.yaml``
    declares. The worktree comes from the saved state, or from
    ``worktree_path`` when nothing local runs. A running service passes even
    when it is no longer declared, because a pull can rename one that is still
    up. A project with no ``services:`` block has no list to check against, so
    its names pass through.

    Returns a list of status messages per service.

    Raises:
        ValueError: If ``services`` holds a service that is neither declared
            nor running. Nothing stops.
    """
    state = load_env_state(store, project, worktree)
    config_path = Path(state.worktree_path) if state else worktree_path
    if services is not None and config_path is not None:
        declared = load_config_or_default(config_path).services
        if declared:
            shared_state = load_shared_state(store, project)
            running = {s.name for s in state.services} if state else set()
            running |= (
                {s.name for s in shared_state.services} if shared_state else set()
            )
            _refuse_undeclared(declared, [n for n in services if n not in running])

    if state is None:
        # Still try to unsubscribe from shared services
        shared_msgs = _unsubscribe_shared(store, project, worktree, timeout=timeout)
        if not shared_msgs:
            return [f"No running environment for {project}/{worktree}"]
        return shared_msgs

    if services is not None:
        wanted = set(services)
        targets = [s for s in state.services if s.name in wanted]
        remainder = [s for s in state.services if s.name not in wanted]

        # A named shared service is not in the local state — it lives in the
        # project's shared state, and leaving it means unsubscribing.
        shared_state = load_shared_state(store, project)
        shared_names = (
            {s.name for s in shared_state.services} if shared_state else set()
        )
        named_shared = wanted & shared_names

        known = {s.name for s in state.services} | shared_names
        missing = [n for n in services if n not in known]

        messages: list[str] = []
        if targets:
            messages.extend(_stop_services(targets, timeout=timeout))
        messages.extend(
            f"No running service {n!r} for {project}/{worktree}" for n in missing
        )

        if not targets and not named_shared:
            return messages

        if remainder:
            # Local services survive, so the worktree keeps its own state and its
            # shared subscription; only a named shared service unsubscribes.
            state.services = remainder
            save_env_state(store, state)
            if named_shared:
                messages.extend(
                    _unsubscribe_shared(store, project, worktree, timeout=timeout)
                )
            return messages

        # No local service is left, so this is a full stop after all.
        remove_env_state(store, project, worktree)
        messages.extend(_unsubscribe_shared(store, project, worktree, timeout=timeout))
        return messages

    messages = _stop_services(state.services, timeout=timeout)
    remove_env_state(store, project, worktree)

    # Handle shared services
    shared_msgs = _unsubscribe_shared(store, project, worktree, timeout=timeout)
    messages.extend(shared_msgs)

    return messages


@dataclass
class EnvRefresh:
    """Outcome of :func:`refresh_env`."""

    copy_back: CopyBackResult
    changed: bool
    stop_messages: list[str] = field(default_factory=list)
    new_state: EnvState | None = None


def refresh_env(
    store: EnvStore,
    project: str,
    worktree: str,
    project_path: Path,
    worktree_path: Path,
    *,
    force_restart: bool = False,
    secrets: SecretResolver | None = None,
    restart: Callable[[], list[str]] | None = None,
) -> EnvRefresh:
    """Rebuild a worktree's ``.env`` from the parent template.

    Worktree-only vars go to the parent first, so the rebuild loses nothing.
    Running services restart only when the content changed: a reopen that
    changes nothing must not bounce a running env. ``force_restart`` restarts
    them anyway, for an explicit ``mael env reset``.

    ``secrets`` goes to the restart. ``restart`` replaces it: the CLI passes a
    restart on the orchestrator server for an environment that declares
    secrets. Its lines are the stop messages, and there is no new state.

    Raises:
        RestartFailed: If the services stopped and could not start again.
    """
    copy_back = copy_back_new_env_vars(project_path, worktree_path)
    env_file = worktree_path / ".env"
    before = env_file.read_bytes() if env_file.exists() else None
    regenerate_env_file(project_path, worktree_path, worktree)
    changed = env_file.read_bytes() != before

    state = load_env_state(store, project, worktree)
    if not (changed or force_restart) or state is None:
        return EnvRefresh(copy_back, changed)
    if not any(is_service_alive(s.pid) for s in state.services):
        return EnvRefresh(copy_back, changed)

    if restart is not None:
        return EnvRefresh(copy_back, changed, restart())
    # stop_env reads no .env, so stopping after the rewrite is safe.
    stop_messages, new_state = restart_services(
        store, project, worktree, worktree_path, secrets=secrets
    )
    return EnvRefresh(copy_back, changed, stop_messages, new_state)


class RestartFailed(RuntimeError):
    """A restart stopped services, then could not start them again."""

    def __init__(self, services: list[str] | None, cause: Exception):
        stopped = ", ".join(services) if services else "the environment"
        super().__init__(
            f"Stopped {stopped} but could not start it again: {cause}. "
            "Run `mael env start` to start it."
        )


def restart_services(
    store: EnvStore,
    project: str,
    worktree: str,
    worktree_path: Path,
    services: list[str] | None = None,
    *,
    skip_install: bool = True,
    secrets: SecretResolver | None = None,
) -> tuple[list[str], EnvState]:
    """Stop ``services``, then start them. Omit ``services`` for the whole environment.

    An environment that is not running only starts. Returns the stop messages
    and the new state.

    Raises:
        RestartFailed: If the start fails after the stop, so the services are down.
        ValueError: If a named service is not declared, and nothing was stopped.
        RuntimeError: If the project defines no services, and nothing was stopped.
        ServerStartsSecrets, SecretError: If a secret refuses, and nothing was
            stopped.
    """
    check_secrets(store, worktree_path, project, services, secrets)
    messages: list[str] = []
    if load_env_state(store, project, worktree) is not None:
        messages = stop_env(
            store, project, worktree, services=services, worktree_path=worktree_path
        )
    try:
        state = start_env(
            store,
            project,
            worktree,
            worktree_path,
            skip_install=skip_install,
            services=services,
            secrets=secrets,
        )
    except (RuntimeError, ValueError, TimeoutError) as e:
        if messages:
            raise RestartFailed(services, e) from e
        raise
    return messages, state


def restart_changed(
    store: EnvStore,
    project: str,
    worktree: str,
    worktree_path: Path,
) -> list[VersionChange]:
    """Restart the running services whose service version moved.

    A service that is not running is left stopped. A service with no SHA bucket is
    left alone. Returns the changes, in state order; an empty list restarted
    nothing.

    Raises:
        ValueError: If the worktree has no ``pipeline.toml``.
        ServiceVersionError: If tangier cannot hash the SHA buckets.
    """
    if not has_service_versions(worktree_path):
        raise ValueError(f"Service versions need a {PIPELINE_FILE} in {worktree_path}.")
    state = load_env_state(store, project, worktree)
    if state is None:
        return []
    running = [s for s in state.services if is_service_alive(s.pid)]
    changes = changed_services(
        running, service_versions(worktree_path, [s.name for s in running])
    )
    if changes:
        restart_services(
            store, project, worktree, worktree_path, [c.name for c in changes]
        )
    return changes


def get_env_status(
    store: EnvStore, project: str, worktree: str
) -> list[ServiceStatus] | None:
    """Get the live status of all services in an environment.

    Returns None if no state file exists.
    """
    state = load_env_state(store, project, worktree)
    if state is None:
        return None

    return [
        ServiceStatus(
            name=svc.name,
            pid=svc.pid,
            alive=is_service_alive(svc.pid),
            command=svc.command,
            log_file=svc.log_file,
            started_at=svc.started_at,
        )
        for svc in state.services
    ]


def cleanup_stale_env(store: EnvStore, project: str, worktree: str) -> bool:
    """Remove state file if all tracked processes are dead.

    Returns True if stale state was cleaned up, False otherwise.
    """
    status = get_env_status(store, project, worktree)
    if status is None:
        return False

    if all(not s.alive for s in status):
        remove_env_state(store, project, worktree)
        return True

    return False


def get_shared_status(store: EnvStore, project: str) -> list[ServiceStatus] | None:
    """Get the live status of shared services for a project.

    Returns None if no shared state file exists.
    """
    state = load_shared_state(store, project)
    if state is None:
        return None

    return [
        ServiceStatus(
            name=svc.name,
            pid=svc.pid,
            alive=is_service_alive(svc.pid),
            command=svc.command,
            log_file=svc.log_file,
            started_at=svc.started_at,
        )
        for svc in state.services
    ]


def summarise_env(
    declared: list[ServiceDef],
    urls: dict[str, str],
    tracked: list[ServiceStatus] | None,
    shared: list[ServiceStatus] | None,
) -> EnvSummary:
    """Summarise a worktree's environment for the world.

    ``urls`` maps a service name to its web-facing URL. The state is the
    **Env state** in ``CONTEXT.md``. A project with no declared services
    (Procfile or ``start_cmd``) lists its tracked services, and its one URL
    goes on a synthetic ``app`` service.
    """
    alive = {s.name for s in (tracked or []) + (shared or []) if s.alive}

    if declared:
        core = [svc.name for svc in declared if not svc.optional]
        services = [
            WorktreeService(
                svc.name, svc.optional, svc.name in alive, urls.get(svc.name, "")
            )
            for svc in declared
            if not svc.shared
        ]
    else:
        core = [s.name for s in tracked or []]
        services = [WorktreeService(name, False, name in alive, "") for name in core]

    running = sum(name in alive for name in core)
    state: EnvStateName = (
        "stopped" if running == 0 else "running" if running == len(core) else "partial"
    )

    if not declared and "app" in urls:
        services.append(WorktreeService("app", False, state != "stopped", urls["app"]))

    return EnvSummary(
        state,
        services,
        declared_secrets(declared),
        [svc.name for svc in declared if svc.shared],
    )


def declared_secrets(declared: list[ServiceDef]) -> list[DeclaredSecret]:
    """Each Secret name the services list, in first-seen order. Shared services count."""
    needed: dict[str, list[ServiceDef]] = {}
    for svc in declared:
        for name in svc.secrets:
            needed.setdefault(name, []).append(svc)
    return [
        DeclaredSecret(
            name, [svc.name for svc in svcs], all(svc.optional for svc in svcs)
        )
        for name, svcs in needed.items()
    ]


def cleanup_stale_shared(store: EnvStore, project: str) -> bool:
    """Remove shared state if all tracked shared processes are dead.

    Returns True if stale state was cleaned up, False otherwise.
    """
    state = load_shared_state(store, project)
    if state is None:
        return False

    if all(not is_service_alive(s.pid) for s in state.services):
        remove_shared_state(store, project)
        return True

    return False


# --- Listing & Utilities ---


def list_project_envs(store: EnvStore, project: str) -> list[EnvState]:
    """List all running environments for a project.

    Enumerates state keys under ``<project>/``, cleans up stale entries, and
    returns the remaining live states.
    """
    results = []
    for key in sorted(store.list_dir(f"{project}/")):
        filename = key.split("/")[-1]
        if filename == SHARED_STATE_FILENAME:
            continue
        worktree = filename.removesuffix(".json")
        cleanup_stale_env(store, project, worktree)
        state = load_env_state(store, project, worktree)
        if state is not None:
            results.append(state)
    return results


def list_all_envs(store: EnvStore) -> list[EnvState]:
    """List all running environments across all projects."""
    projects = sorted({key.split("/")[0] for key in store.list_dir("") if "/" in key})
    results = []
    for project in projects:
        results.extend(list_project_envs(store, project))
    return results


def stop_all_envs(
    store: EnvStore, *, timeout: float = 10.0
) -> list[tuple[str, str, list[str]]]:
    """Stop all running environments across all projects.

    Returns a list of (project, worktree, messages) tuples.
    """
    results = []
    for state in list_all_envs(store):
        messages = stop_env(store, state.project, state.worktree, timeout=timeout)
        results.append((state.project, state.worktree, messages))
    return results


def get_log_files(store: EnvStore, project: str, worktree: str) -> dict[str, Path]:
    """Get log file paths for an environment's services.

    First tries loading state to get paths from ServiceState.log_file,
    then falls back to scanning the log directory for *.log files.
    Returns {service_name: log_file_path}, empty dict if nothing found.
    """
    state = load_env_state(store, project, worktree)
    if state is not None:
        result = {}
        for svc in state.services:
            path = Path(svc.log_file)
            if path.exists():
                result[svc.name] = path
        if result:
            return result

    # Fallback: scan log directory
    log_dir = _get_log_dir(project, worktree)
    if not log_dir.is_dir():
        return {}
    return {p.stem: p for p in sorted(log_dir.glob("*.log"))}


#: How much of a log file's end to read per attempt when tailing it.
TAIL_CHUNK_BYTES = 64 * 1024


def tail_log_file(log_path: Path, n: int = 100) -> list[str]:
    """Read the last N lines from a log file.

    Reads from the end rather than the whole file: the logs are appended and
    never truncated, so one of a long-lived service reaches hundreds of MB, and
    reading it whole to print a screenful costs that much memory.

    Returns empty list if the file is missing, empty, or unreadable.
    """
    try:
        with log_path.open("rb") as handle:
            handle.seek(0, os.SEEK_END)
            end = handle.tell()
            size = 0
            chunks: list[bytes] = []
            # Widen until the tail holds n newlines, or the file runs out.
            while size < end:
                size = min(size + TAIL_CHUNK_BYTES, end)
                handle.seek(end - size)
                chunks = [handle.read(size)]
                if chunks[0].count(b"\n") > n:
                    break
        lines = b"".join(chunks).decode("utf-8", "replace").splitlines()
        return lines[-n:] if lines else []
    except OSError:
        return []


def read_service_logs(
    store: EnvStore,
    project: str,
    worktree: str,
    service: str | None = None,
    n: int = 100,
) -> list[tuple[str, str]]:
    """Read log lines for one or all services.

    Returns list of (service_name, line) tuples.
    If service is specified, reads only that service's log.
    If service is None, reads all services grouped by service.

    Raises:
        ValueError: If no logs found or service not recognized.
    """
    log_files = get_log_files(store, project, worktree)
    if not log_files:
        raise ValueError(f"No logs found for {project}/{worktree}")

    if service is not None:
        if service not in log_files:
            available = ", ".join(sorted(log_files.keys()))
            raise ValueError(f"Service '{service}' not found. Available: {available}")
        lines = tail_log_file(log_files[service], n)
        return [(service, line) for line in lines]

    result: list[tuple[str, str]] = []
    for svc_name, log_path in sorted(log_files.items()):
        lines = tail_log_file(log_path, n)
        result.extend((svc_name, line) for line in lines)
    return result
