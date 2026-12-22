"""Configuration loading for maelstrom projects."""

import logging
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Literal

import yaml

from mael_agent.agent_wire import MODES

from .ports import (
    DYNAMIC_PORT_BASE_MAX,
    DYNAMIC_PORT_BASE_MIN,
    PORT_BASE_CEILING,
)
from .project_host_check import HostCheckEntry, parse_host_checks
from .secrets import SECRET_NAME

log = logging.getLogger(__name__)

CONFIG_FILENAME = ".maelstrom.yaml"

# Container engines maelstrom knows how to drive. Presence of an ``engine:`` key
# is what makes a service a container (vs a shell ``command`` service).
CONTAINER_ENGINES = ("docker", "apple-container")

#: The landing steps a deploy reaches, in order. ``deploy.environments`` maps
#: each to the GitHub environment that signals it — see ``CONTEXT.md``,
#: "Landing".
DEPLOY_STEPS = ("uat", "live")


@dataclass
class PortSpec:
    """A named port a service owns.

    ``name`` is the port-name (e.g. ``"FRONTEND"``) whose ``${FRONTEND_PORT}``
    the existing allocator generates.
    """

    name: str


@dataclass
class ServiceDef:
    """A structured service definition parsed from the ``services:`` map.

    Service *type* is inferred: an ``engine`` (docker / apple-container) makes it
    a container service; otherwise it is a shell ``command`` service.
    """

    name: str
    shared: bool = False
    optional: bool = False  # skipped by a default `env start`; started by name
    engine: str | None = None  # None=command, "docker", "apple-container"
    ports: list[PortSpec] = field(default_factory=list)
    publish: list[str] = field(default_factory=list)  # ["${DB_PORT}:5432"]
    env: dict[str, str] = field(default_factory=dict)
    # The Secret names this service gets at start. See "Declared secret".
    secrets: list[str] = field(default_factory=list)
    dir: str | None = None  # command service
    command: str | None = None  # command service
    image: str | None = None  # container service
    args: list[str] = field(default_factory=list)  # image arguments
    volume: str | None = None  # container mount path
    host_var: str | None = None  # apple-container VM-IP target var

    @property
    def is_container(self) -> bool:
        """Whether this is a container service (has an engine)."""
        return self.engine is not None


def _parse_bool(owner: str, data: dict, key: str) -> bool:
    """Read a bool key, rejecting anything that is not a YAML boolean.

    ``optional: "no"`` is a string, and ``bool()`` would read it as True.
    ``owner`` names where the key sits, for the error.

    Raises:
        ValueError: If the key holds a non-boolean value.
    """
    value = data.get(key, False)
    if not isinstance(value, bool):
        raise ValueError(f"{owner}: {key!r} must be true or false, got {value!r}")
    return value


def _parse_secrets(owner: str, data: dict) -> list[str]:
    """Read a ``secrets:`` key: each Secret name once, in order.

    Raises:
        ValueError: If the key is not a list of Secret names.
    """
    raw = data.get("secrets", [])
    if not isinstance(raw, list) or not all(
        isinstance(s, str) and SECRET_NAME.fullmatch(s) for s in raw
    ):
        raise ValueError(f"{owner}: 'secrets' must be a list of Secret names")
    return list(dict.fromkeys(raw))


def _parse_service(name: str, data: dict) -> ServiceDef:
    """Parse a single ``services:`` entry into a ServiceDef.

    Raises:
        ValueError: If the entry is malformed for its inferred type.
    """
    if not isinstance(data, dict):
        raise ValueError(f"Service {name!r}: definition must be a mapping")

    engine = data.get("engine")
    if engine is not None and engine not in CONTAINER_ENGINES:
        allowed = ", ".join(CONTAINER_ENGINES)
        raise ValueError(
            f"Service {name!r}: unknown engine {engine!r} (expected one of {allowed})"
        )

    raw_ports = data.get("ports", [])
    if not isinstance(raw_ports, list) or not all(
        isinstance(p, str) for p in raw_ports
    ):
        raise ValueError(f"Service {name!r}: 'ports' must be a list of names")
    ports = [PortSpec(name=p) for p in raw_ports]

    raw_args = data.get("args", [])
    if not isinstance(raw_args, list) or not all(isinstance(a, str) for a in raw_args):
        raise ValueError(f"Service {name!r}: 'args' must be a list of strings")

    svc = ServiceDef(
        name=name,
        shared=_parse_bool(f"Service {name!r}", data, "shared"),
        optional=_parse_bool(f"Service {name!r}", data, "optional"),
        engine=engine,
        ports=ports,
        publish=list(data.get("publish", [])),
        env=dict(data.get("env", {})),
        secrets=_parse_secrets(f"Service {name!r}", data),
        dir=data.get("dir"),
        command=data.get("command"),
        image=data.get("image"),
        args=list(raw_args),
        volume=data.get("volume"),
        host_var=data.get("host_var"),
    )

    if svc.shared and svc.optional:
        raise ValueError(
            f"Service {name!r}: cannot be both 'shared' and 'optional' — a shared "
            "service is reference-counted across worktrees, so it has no "
            "subscriber lifecycle when no default start ever starts it"
        )

    if svc.is_container:
        if not svc.image:
            raise ValueError(f"Service {name!r}: container service requires 'image'")
        if svc.host_var and svc.engine != "apple-container":
            raise ValueError(
                f"Service {name!r}: 'host_var' is only meaningful for "
                "apple-container services"
            )
    else:
        if not svc.command:
            raise ValueError(f"Service {name!r}: command service requires 'command'")
        if svc.args:
            raise ValueError(
                f"Service {name!r}: 'args' is only meaningful for a container service"
            )

    return svc


class ScriptType(StrEnum):
    SHELL = "shell"
    PNPM = "pnpm"
    UV = "uv"


@dataclass(frozen=True)
class ScriptDef:
    """A **Script**: a one-shot command that ``mael run`` starts by name.

    A ``shell`` script runs ``cmd``. A ``pnpm`` or ``uv`` script runs the
    script of its own name, in ``package`` or else in the worktree root.
    """

    name: str
    type: ScriptType = ScriptType.SHELL
    cmd: str = ""
    package: str | None = None
    # The Secret names this script gets. See "Declared secret".
    secrets: list[str] = field(default_factory=list)


def _parse_script(name: object, data: object) -> ScriptDef:
    """Parse a single ``scripts:`` entry into a ScriptDef.

    Raises:
        ValueError: If the entry is malformed for its type.
    """
    owner = f"Script {name!r}"
    # A leading dash reads as an option to `mael run`, `pnpm run` and `uv run`.
    if not isinstance(name, str) or not name or name.startswith("-"):
        raise ValueError(f"{owner}: the name must be text that does not start with '-'")
    if not isinstance(data, dict):
        raise ValueError(f"{owner}: definition must be a mapping")

    raw_type = data.get("type", ScriptType.SHELL)
    try:
        script_type = ScriptType(raw_type)
    except ValueError:
        raise ValueError(
            f"{owner}: unknown type {raw_type!r} "
            f"(expected one of {', '.join(ScriptType)})"
        ) from None
    cmd, package = data.get("cmd"), data.get("package")
    if script_type == ScriptType.SHELL:
        if not isinstance(cmd, str) or not cmd.strip():
            raise ValueError(f"{owner}: a shell script requires 'cmd'")
        if package is not None:
            raise ValueError(f"{owner}: 'package' is only for a pnpm or uv script")
    elif cmd is not None:
        raise ValueError(
            f"{owner}: 'cmd' is only for a shell script; "
            f"a {script_type} script runs the {script_type} script of its name"
        )
    if package is not None and (not isinstance(package, str) or not package):
        raise ValueError(f"{owner}: 'package' must be a package name")

    return ScriptDef(
        name=name,
        type=script_type,
        cmd=cmd or "",
        package=package,
        secrets=_parse_secrets(owner, data),
    )


def _parse_scripts(value: object) -> list[ScriptDef]:
    """``scripts:`` in config order; ``[]`` when unset.

    Raises:
        ValueError: If the value is not a mapping, or an entry is malformed.
    """
    if value is None:
        return []
    if not isinstance(value, dict):
        raise ValueError(f"scripts must be a mapping, not {value!r}")
    return [_parse_script(name, data) for name, data in value.items()]


def _parse_main_port_base(value: object) -> int | None:
    """Validate the reserved base for `_main`, or return None when unset.

    Raises:
        ValueError: If the value is not an integer, falls inside the floating
            pool, or derives a port outside the valid range.
    """
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValueError(f"main_port_base must be an integer, not {value!r}")
    if not 1 <= value <= PORT_BASE_CEILING:
        raise ValueError(
            f"main_port_base {value} derives ports outside the valid range. "
            f"Choose a base from 1 to {PORT_BASE_CEILING}."
        )
    if DYNAMIC_PORT_BASE_MIN <= value <= DYNAMIC_PORT_BASE_MAX:
        raise ValueError(
            f"main_port_base {value} is inside the floating pool "
            f"({DYNAMIC_PORT_BASE_MIN}-{DYNAMIC_PORT_BASE_MAX}), which a NATO "
            "worktree can be given. Choose a base outside that range."
        )
    return value


#: How a project's work merges. See ``CONTEXT.md``, "Merge request".
MergeMode = Literal["github", "local"]
MERGE_MODES: tuple[MergeMode, ...] = ("github", "local")


def _parse_merge(value: object) -> MergeMode:
    """The ``merge:`` mode; ``github`` when unset.

    Raises:
        ValueError: If the value is not a known mode.
    """
    if value is None:
        return "github"
    if value not in MERGE_MODES:
        raise ValueError(
            f"merge must be one of {', '.join(MERGE_MODES)}, not {value!r}"
        )
    return value  # type: ignore[return-value]


def _parse_build_slots(value: object) -> int:
    """The ``build_slots:`` count; 2 when unset.

    Raises:
        ValueError: If the value is not an integer of 1 or more.
    """
    if value is None:
        return 2
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise ValueError(f"build_slots must be an integer of 1 or more, not {value!r}")
    return value


def _parse_deploy_environments(value: object) -> dict[str, str]:
    """``deploy.environments`` as step -> GitHub environment.

    A key that is not a deploy step, or a value that is not a string, is
    dropped: the block is read on every worktree poll, so it must not raise.
    """
    environments = value.get("environments") if isinstance(value, dict) else None
    if not isinstance(environments, dict):
        return {}
    return {
        step: env
        for step, env in environments.items()
        if step in DEPLOY_STEPS and isinstance(env, str) and env
    }


@dataclass
class DiffGroup:
    """A **Diff group**: a named class of files the Changes tab draws together."""

    name: str
    #: Globs over the repo-relative path; see ``mael_domain.diff_groups``.
    paths: list[str]
    #: The group starts folded.
    collapsed: bool = False


def _parse_diff_groups(value: object) -> list[DiffGroup]:
    """``diff_groups:`` in config order, which is the match priority.

    An entry with no name, no list of string paths, or the name of an earlier
    entry is dropped: the diff route reads the block on each request, so it
    must not raise. ``Other`` alone may omit ``paths``, to set only its fold.
    """
    if not isinstance(value, list):
        return []
    groups: list[DiffGroup] = []
    for entry in value:
        if not isinstance(entry, dict):
            continue
        name = entry.get("name")
        paths = entry.get("paths", [] if name == "Other" else None)
        if not isinstance(name, str) or not name:
            continue
        if any(g.name == name for g in groups):
            continue
        if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
            continue
        groups.append(
            DiffGroup(name=name, paths=paths, collapsed=entry.get("collapsed") is True)
        )
    return groups


DocLayout = Literal["tree", "flat"]


@dataclass(frozen=True)
class DocSection:
    """A **Doc section**: a labelled class of markdown files the Docs tab lists."""

    label: str
    #: Globs over the repo-relative path; see ``mael_domain.diff_groups``.
    paths: list[str]
    #: Globs of files the section leaves out.
    exclude: list[str] = field(default_factory=list)
    #: ``tree`` shows folders; ``flat`` shows one list of titles.
    layout: DocLayout = "tree"


#: The one section of a project with no ``docs:`` key: the root README and ``docs/``.
DEFAULT_DOC_SECTIONS = (DocSection(label="Docs", paths=["/README.md", "docs/"]),)


def _string_list(value: object) -> list[str] | None:
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        return None
    return value


def _parse_docs(value: object) -> list[DocSection]:
    """``docs:`` in config order; the default section when the key is unset.

    An entry with no label or no list of string paths is dropped, and a bad
    ``exclude`` or ``layout`` reads as its default: the docs route reads the
    block on each request, so it must not raise.
    """
    if value is None:
        return list(DEFAULT_DOC_SECTIONS)
    if not isinstance(value, list):
        return []
    sections: list[DocSection] = []
    for entry in value:
        if not isinstance(entry, dict):
            continue
        label = entry.get("label")
        paths = _string_list(entry.get("paths"))
        if not isinstance(label, str) or not label or not paths:
            continue
        layout = entry.get("layout")
        sections.append(
            DocSection(
                label=label,
                paths=paths,
                exclude=_string_list(entry.get("exclude")) or [],
                layout=layout if layout in ("tree", "flat") else "tree",
            )
        )
    return sections


@dataclass(frozen=True)
class ProjectLink:
    """A **Project link**: a labelled URL the Project menu offers."""

    label: str
    url: str


def _parse_links(value: object) -> list[ProjectLink]:
    """``links:`` in config order. An entry with no label or no http(s) URL is dropped."""
    if not isinstance(value, list):
        return []
    links: list[ProjectLink] = []
    for entry in value:
        if not isinstance(entry, dict):
            continue
        label, url = entry.get("label"), entry.get("url")
        if not isinstance(label, str) or not label or not isinstance(url, str):
            continue
        if not url.startswith(("http://", "https://")):
            continue
        links.append(ProjectLink(label=label, url=url))
    return links


@dataclass(frozen=True)
class TaskSkill:
    """A **Task skill**: a command and mode pair the Planning field offers."""

    label: str
    command: str
    mode: str


def _parse_task_skills(value: object) -> list[TaskSkill]:
    """``task_skills:`` in config order; ``[]`` when unset.

    Raises:
        ValueError: If the value is not a list, or an entry has no ``label``
            or ``command``, a ``mode`` outside ``MODES``, or the command and
            mode of an earlier entry. Two radios with one pair could not both
            be chosen: the Planning field reads a pair as its first choice.
    """
    if value is None:
        return []
    if not isinstance(value, list):
        raise ValueError(f"task_skills must be a list, not {value!r}")
    skills: list[TaskSkill] = []
    for entry in value:
        if not isinstance(entry, dict):
            raise ValueError(f"task_skills entry must be a mapping, not {entry!r}")
        label, command, mode = (
            entry.get("label"),
            entry.get("command"),
            entry.get("mode"),
        )
        if not isinstance(label, str) or not label:
            raise ValueError(f"task_skills entry needs a label: {entry!r}")
        if not isinstance(command, str) or not command:
            raise ValueError(f"task_skills entry {label!r} needs a command")
        if mode not in MODES:
            raise ValueError(
                f"task_skills entry {label!r} mode must be one of "
                f"{', '.join(MODES)}, not {mode!r}"
            )
        if any(s.command == command and s.mode == mode for s in skills):
            raise ValueError(
                f"task_skills entry {label!r} repeats the command and mode "
                "of an earlier entry"
            )
        skills.append(TaskSkill(label=label, command=command, mode=mode))
    return skills


@dataclass(frozen=True)
class AwsProfile:
    """An **AWS profile** the project's agents may ask the user to log in to."""

    name: str
    # Who to log in as, shown on the Login prompt; ``""`` when unset.
    login_as: str = ""


def _parse_aws_profiles(value: object) -> list[AwsProfile]:
    """``aws: profiles:`` in config order; ``[]`` when ``aws:`` is unset.

    An entry is a profile name, or a mapping with ``name`` and an optional
    ``login_as`` text.

    Raises:
        ValueError: If ``aws:`` is not a mapping, ``profiles`` is not a list,
            an entry is malformed, or two entries have one name.
    """
    if value is None:
        return []
    if not isinstance(value, dict):
        raise ValueError(f"aws must be a mapping, not {value!r}")
    entries = value.get("profiles")
    if entries is None:
        return []
    if not isinstance(entries, list):
        raise ValueError(f"aws.profiles must be a list, not {entries!r}")
    profiles: list[AwsProfile] = []
    for entry in entries:
        if isinstance(entry, str):
            entry = {"name": entry}
        if not isinstance(entry, dict):
            raise ValueError(
                f"aws.profiles entry must be a name or a mapping: {entry!r}"
            )
        name, login_as = entry.get("name"), entry.get("login_as", "")
        if not isinstance(name, str) or not name:
            raise ValueError(f"aws.profiles entry needs a name: {entry!r}")
        if not isinstance(login_as, str):
            raise ValueError(f"aws.profiles entry {name!r} login_as must be text")
        if unknown := set(entry) - {"name", "login_as"}:
            raise ValueError(
                f"aws.profiles entry {name!r} has unknown keys: {', '.join(sorted(unknown))}"
            )
        if any(p.name == name for p in profiles):
            raise ValueError(f"aws.profiles entry {name!r} repeats an earlier entry")
        profiles.append(AwsProfile(name=name, login_as=login_as))
    return profiles


@dataclass
class MaelstromConfig:
    """Configuration for a maelstrom-managed project."""

    port_names: list[str] = field(default_factory=list)
    shared_port_names: list[str] = field(default_factory=list)
    start_cmd: str = ""
    install_cmd: str = ""
    # The project's host check — see "Project host check" in CONTEXT.md.
    host_checks: list[HostCheckEntry] = field(default_factory=list)
    # The project's pre-push check — see "Pre-push check" in CONTEXT.md.
    pre_push_cmd: str | None = None
    # Structured service definitions (preferred over Procfile / start_cmd).
    # Insertion order is preserved for deterministic port allocation.
    services: list[ServiceDef] = field(default_factory=list)
    # The one-shot commands `mael run` starts by name.
    scripts: list[ScriptDef] = field(default_factory=list)
    # The port base reserved for `_main`, the fixed environment. `None` means
    # the project does not opt in, so `_main` keeps no ports and no .env.
    main_port_base: int | None = None
    # Linear integration
    linear_team_id: str | None = None
    linear_workspace_labels: list[str] | None = None
    linear_product_label: str | None = None
    # Sentry integration
    sentry_org: str | None = None
    sentry_project: str | None = None
    # UptimeRobot integration
    uptimerobot_monitors: list[str] | None = None
    # Landing step -> the GitHub environment whose deploys signal it.
    deploy_environments: dict[str, str] = field(default_factory=dict)
    # The Changes tab's file classes, in match priority.
    diff_groups: list[DiffGroup] = field(default_factory=list)
    # The Docs tab's sections, in config order.
    docs: list[DocSection] = field(default_factory=lambda: list(DEFAULT_DOC_SECTIONS))
    # The Project menu's labelled URLs, in config order.
    links: list[ProjectLink] = field(default_factory=list)
    # How work merges: through a GitHub PR, or through the local Build queue.
    merge: MergeMode = "github"
    # How many Build worktrees the Build queue runs at once.
    build_slots: int = 2
    # The project's task skills, in the order the Planning field shows them.
    task_skills: list[TaskSkill] = field(default_factory=list)
    # The AWS profiles the project's agents may ask the user to log in to.
    aws_profiles: list[AwsProfile] = field(default_factory=list)

    def declared_secrets(self) -> list[str]:
        """Each Secret name a service or a script declares, once, in declaration order."""
        owners = [*self.services, *self.scripts]
        return list(dict.fromkeys(n for owner in owners for n in owner.secrets))

    @property
    def has_declared_secrets(self) -> bool:
        """Whether a service declares a secret, so the server starts the environment."""
        return any(svc.secrets for svc in self.services)

    @classmethod
    def from_dict(cls, data: dict) -> "MaelstromConfig":
        """Create a config from a dictionary.

        Raises:
            ValueError: If a ``services:`` or ``scripts:`` entry is malformed.
        """
        linear_config = data.get("linear", {})
        if not isinstance(linear_config, dict):
            linear_config = {}

        sentry_config = data.get("sentry", {})
        if not isinstance(sentry_config, dict):
            sentry_config = {}

        ur_config = data.get("uptimerobot", {})
        if not isinstance(ur_config, dict):
            ur_config = {}

        services_data = data.get("services", {}) or {}
        services = [
            _parse_service(name, svc_data) for name, svc_data in services_data.items()
        ]

        main_port_base = _parse_main_port_base(data.get("main_port_base"))

        return cls(
            port_names=data.get("port_names", []),
            shared_port_names=data.get("shared_port_names", []),
            start_cmd=data.get("start_cmd", ""),
            install_cmd=data.get("install_cmd", ""),
            host_checks=parse_host_checks(data.get("host_checks")),
            pre_push_cmd=data.get("pre_push_cmd"),
            services=services,
            scripts=_parse_scripts(data.get("scripts")),
            main_port_base=main_port_base,
            linear_team_id=linear_config.get("team_id"),
            linear_workspace_labels=linear_config.get("workspace_labels"),
            linear_product_label=linear_config.get("product_label"),
            sentry_org=sentry_config.get("org"),
            sentry_project=sentry_config.get("project_id"),
            uptimerobot_monitors=ur_config.get("monitors"),
            deploy_environments=_parse_deploy_environments(data.get("deploy")),
            diff_groups=_parse_diff_groups(data.get("diff_groups")),
            docs=_parse_docs(data.get("docs")),
            links=_parse_links(data.get("links")),
            merge=_parse_merge(data.get("merge")),
            build_slots=_parse_build_slots(data.get("build_slots")),
            task_skills=_parse_task_skills(data.get("task_skills")),
            aws_profiles=_parse_aws_profiles(data.get("aws")),
        )


def service_port_names(config: MaelstromConfig) -> list[str]:
    """Flat list of non-shared service port names, in declaration order.

    Reuses the existing port allocator unchanged: the returned list is the
    ordering the allocator maps onto ``${NAME_PORT}`` slots. Duplicates across
    services are dropped, keeping first-seen order.

    Optional services are *not* filtered out — see CONTEXT.md, "Optional service".
    """
    names: list[str] = []
    seen: set[str] = set()
    for svc in config.services:
        if svc.shared:
            continue
        for spec in svc.ports:
            if spec.name not in seen:
                seen.add(spec.name)
                names.append(spec.name)
    return names


def shared_service_port_names(config: MaelstromConfig) -> list[str]:
    """Flat list of shared service port names, in declaration order.

    See :func:`service_port_names`; this is the shared-service counterpart.
    """
    names: list[str] = []
    seen: set[str] = set()
    for svc in config.services:
        if not svc.shared:
            continue
        for spec in svc.ports:
            if spec.name not in seen:
                seen.add(spec.name)
                names.append(spec.name)
    return names


def find_config_file(path: Path) -> Path | None:
    """Find .maelstrom.yaml starting from the given path and searching upward.

    Args:
        path: Starting path (file or directory).

    Returns:
        Path to the config file, or None if not found.
    """
    if path.is_file():
        path = path.parent

    current = path.resolve()
    while current != current.parent:
        config_path = current / CONFIG_FILENAME
        if config_path.exists():
            return config_path
        current = current.parent

    return None


def load_config(worktree_path: Path) -> MaelstromConfig:
    """Load .maelstrom.yaml configuration from a worktree.

    Args:
        worktree_path: Path to the worktree directory.

    Returns:
        MaelstromConfig with the loaded configuration.

    Raises:
        FileNotFoundError: If no .maelstrom.yaml is found.
        yaml.YAMLError: If the YAML is invalid.
    """
    config_file = find_config_file(worktree_path)
    if config_file is None:
        raise FileNotFoundError(
            f"No {CONFIG_FILENAME} found in {worktree_path} or parent directories"
        )

    with open(config_file) as f:
        data = yaml.safe_load(f) or {}

    return MaelstromConfig.from_dict(data)


def load_config_or_default(worktree_path: Path) -> MaelstromConfig:
    """Load config or return default if not found.

    Args:
        worktree_path: Path to the worktree directory.

    Returns:
        MaelstromConfig with loaded or default configuration.
    """
    try:
        return load_config(worktree_path)
    except FileNotFoundError:
        return MaelstromConfig()


def project_configs(
    project_path: Path, worktrees: Iterable[Path]
) -> Iterator[MaelstromConfig]:
    """Each readable config of a project, worktrees first, read lazily.

    ``.maelstrom.yaml`` is tracked in the repo, so it lives in each worktree
    rather than at the project root, which is bare. The root comes last, for a
    project laid out flat. A reader stops at the first config that answers it.

    One unreadable config costs its own path, not the whole read: a project with
    a broken worktree still reports what its other worktrees name.
    """
    for path in [*worktrees, project_path]:
        try:
            yield load_config_or_default(path)
        except Exception as exc:  # noqa: BLE001 — one bad config is not the answer
            log.warning("could not read config at %s: %s", path, exc)


def linear_team_id(project_path: Path, worktrees: Iterable[Path]) -> str | None:
    """The Linear team a project names, or ``None`` if it names none."""
    return next(
        (
            c.linear_team_id
            for c in project_configs(project_path, worktrees)
            if c.linear_team_id
        ),
        None,
    )
