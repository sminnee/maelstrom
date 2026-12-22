"""Tests for mael_domain.config module."""

import re
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

from mael_domain.config import (
    CONFIG_FILENAME,
    AwsProfile,
    DiffGroup,
    DocSection,
    MaelstromConfig,
    PortSpec,
    ProjectLink,
    TaskSkill,
    find_config_file,
    linear_team_id,
    load_config,
    load_config_or_default,
    service_port_names,
    shared_service_port_names,
)
from mael_domain.project_host_check import HostCheckEntry


class TestMaelstromConfig:
    """Tests for MaelstromConfig dataclass."""

    def test_default_values(self):
        """Test default configuration values."""
        config = MaelstromConfig()
        assert config.port_names == []
        assert config.start_cmd == ""
        assert config.install_cmd == ""

    def test_from_dict(self):
        """Test creating config from dictionary."""
        data = {
            "port_names": ["FRONTEND", "SERVER", "DB"],
            "start_cmd": "ult",
            "install_cmd": "npm install",
            "pre_push_cmd": "bin/pre-push-gates",
        }
        config = MaelstromConfig.from_dict(data)
        assert config.port_names == ["FRONTEND", "SERVER", "DB"]
        assert config.start_cmd == "ult"
        assert config.install_cmd == "npm install"
        assert config.pre_push_cmd == "bin/pre-push-gates"

    def test_from_dict_partial(self):
        """Test creating config from partial dictionary."""
        data = {"port_names": ["WEB"]}
        config = MaelstromConfig.from_dict(data)
        assert config.port_names == ["WEB"]
        assert config.start_cmd == ""
        assert config.install_cmd == ""

    def test_from_dict_empty(self):
        """Test creating config from empty dictionary."""
        config = MaelstromConfig.from_dict({})
        assert config.port_names == []
        assert config.start_cmd == ""
        assert config.install_cmd == ""
        assert config.host_checks == []
        assert config.pre_push_cmd is None

    def test_from_dict_uptimerobot_monitors(self):
        """Test parsing uptimerobot.monitors list."""
        data = {"uptimerobot": {"monitors": ["111", "222"]}}
        config = MaelstromConfig.from_dict(data)
        assert config.uptimerobot_monitors == ["111", "222"]

    def test_from_dict_uptimerobot_missing(self):
        """Test that missing uptimerobot block leaves monitors as None."""
        config = MaelstromConfig.from_dict({})
        assert config.uptimerobot_monitors is None

    def test_from_dict_uptimerobot_invalid_block(self):
        """Test that a non-dict uptimerobot block is ignored gracefully."""
        config = MaelstromConfig.from_dict({"uptimerobot": "garbage"})
        assert config.uptimerobot_monitors is None


class TestDocs:
    """`docs:` names the Doc sections of the Docs tab."""

    def test_unset_is_one_docs_section_of_the_readme_and_docs_folder(self):
        assert MaelstromConfig.from_dict({}).docs == [
            DocSection(label="Docs", paths=["/README.md", "docs/"])
        ]

    def test_an_empty_list_is_no_sections(self):
        assert MaelstromConfig.from_dict({"docs": []}).docs == []

    def test_parsed_in_order(self):
        config = MaelstromConfig.from_dict(
            {
                "docs": [
                    {"label": "Guides", "paths": ["docs/"], "exclude": ["docs/adr/"]},
                    {"label": "Code", "layout": "flat", "paths": ["*/README.md"]},
                ]
            }
        )
        assert config.docs == [
            DocSection(label="Guides", paths=["docs/"], exclude=["docs/adr/"]),
            DocSection(label="Code", paths=["*/README.md"], layout="flat"),
        ]

    @pytest.mark.parametrize(
        "entry",
        [
            "Guides",
            {"paths": ["docs/"]},
            {"label": "", "paths": ["docs/"]},
            {"label": "Guides"},
            {"label": "Guides", "paths": []},
            {"label": "Guides", "paths": "docs/"},
            {"label": "Guides", "paths": [3]},
        ],
    )
    def test_skips_a_bad_entry(self, entry):
        config = MaelstromConfig.from_dict(
            {"docs": [entry, {"label": "ADRs", "paths": ["docs/adr/"]}]}
        )
        assert config.docs == [DocSection(label="ADRs", paths=["docs/adr/"])]

    @pytest.mark.parametrize(
        "bad", [{"layout": "grid"}, {"exclude": "docs/adr/"}], ids=["layout", "exclude"]
    )
    def test_a_bad_field_reads_as_its_default(self, bad):
        config = MaelstromConfig.from_dict(
            {"docs": [{"label": "Docs", "paths": ["docs/"], **bad}]}
        )
        assert config.docs == [DocSection(label="Docs", paths=["docs/"])]

    def test_a_docs_key_that_is_not_a_list_gives_no_sections(self):
        assert MaelstromConfig.from_dict({"docs": "docs/"}).docs == []


class TestLinks:
    """`links:` names the Project links of the Project menu."""

    def test_absent_by_default(self):
        assert MaelstromConfig.from_dict({}).links == []

    def test_parsed_in_order(self):
        config = MaelstromConfig.from_dict(
            {
                "links": [
                    {"label": "Live", "url": "https://example.com"},
                    {"label": "UAT", "url": "http://uat.example.com"},
                ]
            }
        )
        assert config.links == [
            ProjectLink(label="Live", url="https://example.com"),
            ProjectLink(label="UAT", url="http://uat.example.com"),
        ]

    @pytest.mark.parametrize(
        "entry",
        [
            "Live",
            {"url": "https://example.com"},
            {"label": "", "url": "https://example.com"},
            {"label": "Live"},
            {"label": "Live", "url": "javascript:alert(1)"},
            {"label": "Live", "url": "example.com"},
        ],
    )
    def test_skips_a_bad_entry(self, entry):
        config = MaelstromConfig.from_dict(
            {"links": [entry, {"label": "UAT", "url": "https://uat.example.com"}]}
        )
        assert config.links == [ProjectLink(label="UAT", url="https://uat.example.com")]


class TestDiffGroups:
    """`diff_groups:` names classes of files for the Changes tab."""

    def test_absent_by_default(self):
        assert MaelstromConfig.from_dict({}).diff_groups == []

    def test_parsed_in_order(self):
        config = MaelstromConfig.from_dict(
            {
                "diff_groups": [
                    {"name": "Tests", "paths": ["**/tests/**"]},
                    {"name": "Lockfiles", "paths": ["uv.lock"], "collapsed": True},
                ]
            }
        )
        assert config.diff_groups == [
            DiffGroup(name="Tests", paths=["**/tests/**"], collapsed=False),
            DiffGroup(name="Lockfiles", paths=["uv.lock"], collapsed=True),
        ]

    @pytest.mark.parametrize(
        "entry",
        [
            "Tests",
            {"paths": ["*.py"]},
            {"name": "", "paths": ["*.py"]},
            {"name": "Tests"},
            {"name": "Tests", "paths": "*.py"},
            {"name": "Tests", "paths": [3]},
        ],
    )
    def test_skips_a_bad_entry(self, entry):
        config = MaelstromConfig.from_dict(
            {"diff_groups": [entry, {"name": "Docs", "paths": ["*.md"]}]}
        )
        assert config.diff_groups == [DiffGroup(name="Docs", paths=["*.md"])]

    def test_other_needs_no_paths(self):
        config = MaelstromConfig.from_dict(
            {"diff_groups": [{"name": "Other", "collapsed": True}]}
        )
        assert config.diff_groups == [DiffGroup(name="Other", paths=[], collapsed=True)]

    def test_a_later_entry_with_the_same_name_is_dropped(self):
        config = MaelstromConfig.from_dict(
            {
                "diff_groups": [
                    {"name": "Docs", "paths": ["*.md"]},
                    {"name": "Docs", "paths": ["*.rst"], "collapsed": True},
                ]
            }
        )
        assert config.diff_groups == [DiffGroup(name="Docs", paths=["*.md"])]

    def test_a_block_that_is_not_a_list_gives_no_groups(self):
        assert MaelstromConfig.from_dict({"diff_groups": {"a": 1}}).diff_groups == []


class TestMainPortBase:
    """`main_port_base:` reserves a base for `_main`, the fixed environment."""

    def test_absent_by_default(self):
        """No key means `_main` keeps no ports — the opt-out path."""
        assert MaelstromConfig.from_dict({}).main_port_base is None

    def test_parsed_when_set(self):
        config = MaelstromConfig.from_dict({"main_port_base": 277})
        assert config.main_port_base == 277

    @pytest.mark.parametrize("base", [300, 650, 999])
    def test_rejects_a_base_inside_the_dynamic_range(self, base):
        """A base the allocator scans is not reserved; the clash would be silent."""
        with pytest.raises(ValueError, match="main_port_base"):
            MaelstromConfig.from_dict({"main_port_base": base})

    @pytest.mark.parametrize("base", [100, 299, 1000, 5000])
    def test_accepts_a_base_outside_the_dynamic_range(self, base):
        assert (
            MaelstromConfig.from_dict({"main_port_base": base}).main_port_base == base
        )

    @pytest.mark.parametrize("base", [0, -1, 6554, 10000])
    def test_rejects_a_base_whose_ports_would_not_bind(self, base):
        """`base * 10 + index` must land in the port range, or nothing can bind."""
        with pytest.raises(ValueError, match="main_port_base"):
            MaelstromConfig.from_dict({"main_port_base": base})

    def test_accepts_the_highest_base_whose_ports_still_fit(self):
        """6553 * 10 + 9 is 65539, one over the limit, so 6552 is the ceiling."""
        assert (
            MaelstromConfig.from_dict({"main_port_base": 6552}).main_port_base == 6552
        )

    def test_rejects_a_non_integer(self):
        with pytest.raises(ValueError, match="main_port_base"):
            MaelstromConfig.from_dict({"main_port_base": "277"})


class TestMergeConfig:
    """`merge:` and `build_slots:` choose how a project's work merges."""

    def test_defaults_are_github_and_two_slots(self):
        config = MaelstromConfig.from_dict({})
        assert (config.merge, config.build_slots) == ("github", 2)

    def test_local_with_slots_is_read(self):
        config = MaelstromConfig.from_dict({"merge": "local", "build_slots": 3})
        assert (config.merge, config.build_slots) == ("local", 3)

    def test_an_unknown_mode_is_refused(self):
        with pytest.raises(ValueError, match="merge"):
            MaelstromConfig.from_dict({"merge": "gitlab"})

    @pytest.mark.parametrize("slots", [0, "2", True])
    def test_a_bad_slot_count_is_refused(self, slots):
        with pytest.raises(ValueError, match="build_slots"):
            MaelstromConfig.from_dict({"build_slots": slots})


class TestTaskSkills:
    """`task_skills:` names the extra choices of the Planning field."""

    def _load(self, tmp_path, body):
        (tmp_path / CONFIG_FILENAME).write_text(body)
        return load_config(tmp_path)

    def test_entries_are_read_in_file_order(self, tmp_path):
        config = self._load(
            tmp_path,
            "task_skills:\n"
            "  - label: Provision project\n"
            "    command: provision-project\n"
            "    mode: normal\n"
            "  - label: Audit\n"
            "    command: audit\n"
            "    mode: auto\n",
        )
        assert config.task_skills == [
            TaskSkill(
                label="Provision project", command="provision-project", mode="normal"
            ),
            TaskSkill(label="Audit", command="audit", mode="auto"),
        ]

    def test_a_missing_key_gives_no_skills(self, tmp_path):
        assert self._load(tmp_path, "start_cmd: x\n").task_skills == []

    @pytest.mark.parametrize(
        "entry",
        [
            pytest.param("{command: c, mode: plan}", id="no-label"),
            pytest.param("{label: '', command: c, mode: plan}", id="empty-label"),
            pytest.param("{label: L, mode: plan}", id="no-command"),
            pytest.param("{label: L, command: c}", id="no-mode"),
            pytest.param("{label: L, command: c, mode: fast}", id="unknown-mode"),
            pytest.param("just-a-string", id="not-a-mapping"),
            pytest.param(
                "{label: A, command: c, mode: plan}\n  - {label: B, command: c, mode: plan}",
                id="repeated-pair",
            ),
        ],
    )
    def test_a_malformed_entry_is_refused(self, tmp_path, entry):
        with pytest.raises(ValueError, match="task_skills"):
            self._load(tmp_path, f"task_skills:\n  - {entry}\n")

    def test_a_value_that_is_not_a_list_is_refused(self, tmp_path):
        with pytest.raises(ValueError, match="task_skills"):
            self._load(tmp_path, "task_skills: provision-project\n")


class TestHostChecks:
    """`host_checks:` lists what the host needs for the project."""

    def test_entries_are_read_in_file_order(self):
        config = MaelstromConfig.from_dict(
            {
                "host_checks": [
                    {
                        "tool": "node",
                        "min_version": 22,
                        "brew": "node",
                        "apt": "nodejs",
                    },
                    {"apt": ["libssl-dev", "pkg-config"]},
                    {
                        "name": "aws sign-in",
                        "check": "aws sts get-caller-identity",
                        "hint": "Run aws sso login.",
                    },
                ]
            }
        )
        assert config.host_checks == [
            HostCheckEntry(
                label="node",
                tool="node",
                min_version="22",
                brew=("node",),
                apt=("nodejs",),
            ),
            HostCheckEntry(
                label="libssl-dev pkg-config", apt=("libssl-dev", "pkg-config")
            ),
            HostCheckEntry(
                label="aws sign-in",
                check="aws sts get-caller-identity",
                hint="Run aws sso login.",
            ),
        ]

    def test_a_config_that_sets_check_host_cmd_still_loads(self):
        config = MaelstromConfig.from_dict({"check_host_cmd": "bin/check-host"})
        assert config.host_checks == []

    def test_a_free_form_install_with_tool_is_accepted(self):
        (entry,) = MaelstromConfig.from_dict(
            {"host_checks": [{"tool": "bantasy", "install": "go install x@latest"}]}
        ).host_checks
        assert entry.install == "go install x@latest"

    @pytest.mark.parametrize(
        ("entries", "refusal"),
        [
            pytest.param("node", "must be a list", id="not-a-list"),
            pytest.param(["node"], "must be a mapping", id="entry-not-a-mapping"),
            pytest.param(
                [{"tool": "node", "pkg": "x"}], "unknown keys: pkg", id="unknown-key"
            ),
            pytest.param(
                [{"name": "x", "hint": "y"}],
                "needs tool, check, or a package",
                id="no-check-no-shorthand",
            ),
            pytest.param(
                [{"apt": "a", "install": "curl x | sh"}],
                "free-form install",
                id="free-form-no-check",
            ),
            pytest.param(
                [{"brew": "a", "linux": "curl x | sh"}],
                "free-form install",
                id="linux-no-check",
            ),
            pytest.param([{"check": "true"}], "needs a name", id="check-without-name"),
            pytest.param(
                [{"tool": "a"}, {"name": "a", "check": "true"}],
                "repeats an earlier entry",
                id="repeated-label",
            ),
            pytest.param(
                [{"tool": "a", "apt": "a", "snap": "a"}],
                "both apt and snap",
                id="apt-and-snap",
            ),
            pytest.param(
                [{"tool": "a", "brew": "a", "cask": "a"}],
                "both brew and cask",
                id="brew-and-cask",
            ),
            pytest.param(
                [{"tool": "a", "npm": "a", "uv_tool": "a"}],
                "more than one of",
                id="npm-and-uv-tool",
            ),
            pytest.param(
                [{"tool": "a", "npm": "a", "install": "x"}],
                "more than one of",
                id="npm-and-install",
            ),
            pytest.param(
                [{"tool": "a", "os": "windows"}], "os must be one of", id="unknown-os"
            ),
            pytest.param(
                [{"tool": "a", "min_version": "v2"}],
                "must be a dotted version",
                id="bad-min-version",
            ),
            # YAML reads an unquoted 3.10 as 3.1.
            pytest.param(
                [{"tool": "a", "min_version": 3.1}], "quote it", id="float-min-version"
            ),
            pytest.param(
                [{"name": "a", "apt": "a", "min_version": "2"}],
                "which needs tool",
                id="min-version-no-tool",
            ),
            pytest.param(
                [{"tool": "a", "apt": []}],
                "apt must be a package name",
                id="empty-package-list",
            ),
            pytest.param([{"tool": ""}], "must be non-empty", id="empty-tool"),
        ],
    )
    def test_a_malformed_entry_is_refused(self, entries, refusal):
        with pytest.raises(ValueError, match=f"host_checks.*{re.escape(refusal)}"):
            MaelstromConfig.from_dict({"host_checks": entries})


class TestAwsProfiles:
    """`aws: profiles:` names the AWS profiles an agent may ask to log in to."""

    def test_entries_are_read_in_file_order(self):
        config = MaelstromConfig.from_dict(
            {
                "aws": {
                    "profiles": [
                        {"name": "askastro-dev", "login_as": "the agent user"},
                        "mgmt-admin",
                    ]
                }
            }
        )
        assert config.aws_profiles == [
            AwsProfile(name="askastro-dev", login_as="the agent user"),
            AwsProfile(name="mgmt-admin", login_as=""),
        ]

    def test_a_missing_key_gives_no_profiles(self):
        assert MaelstromConfig.from_dict({}).aws_profiles == []

    @pytest.mark.parametrize(
        "aws",
        [
            pytest.param("dev", id="aws-not-a-mapping"),
            pytest.param({"profiles": "dev"}, id="profiles-not-a-list"),
            pytest.param({"profiles": [{"login_as": "x"}]}, id="no-name"),
            pytest.param({"profiles": [{"name": ""}]}, id="empty-name"),
            pytest.param(
                {"profiles": [{"name": "a", "login_as": 3}]}, id="login-as-not-text"
            ),
            pytest.param({"profiles": [{"name": "a", "role": "x"}]}, id="unknown-key"),
            pytest.param({"profiles": [3]}, id="not-a-name-or-mapping"),
            pytest.param({"profiles": ["a", {"name": "a"}]}, id="repeated-name"),
        ],
    )
    def test_a_malformed_entry_is_refused(self, aws):
        with pytest.raises(ValueError, match="aws"):
            MaelstromConfig.from_dict({"aws": aws})


class TestServicesConfig:
    """Tests for structured `services:` parsing and derived helpers."""

    def test_parse_command_service(self):
        """A command service infers type and keeps dir/command."""
        data = {
            "services": {
                "frontend": {
                    "dir": "frontend",
                    "command": "node server.ts",
                    "ports": ["FRONTEND", "FRONTEND_HMR"],
                },
            }
        }
        config = MaelstromConfig.from_dict(data)
        assert len(config.services) == 1
        svc = config.services[0]
        assert svc.name == "frontend"
        assert svc.engine is None
        assert svc.is_container is False
        assert svc.dir == "frontend"
        assert svc.command == "node server.ts"
        assert svc.ports == [PortSpec(name="FRONTEND"), PortSpec(name="FRONTEND_HMR")]

    def test_parse_docker_service(self):
        """A docker service infers container type."""
        data = {
            "services": {
                "db": {
                    "shared": True,
                    "engine": "docker",
                    "image": "postgres:16",
                    "ports": ["DB"],
                    "publish": ["${DB_PORT}:5432"],
                    "volume": "/var/lib/postgresql/data",
                },
            }
        }
        config = MaelstromConfig.from_dict(data)
        svc = config.services[0]
        assert svc.engine == "docker"
        assert svc.is_container is True
        assert svc.shared is True
        assert svc.image == "postgres:16"
        assert svc.publish == ["${DB_PORT}:5432"]
        assert svc.volume == "/var/lib/postgresql/data"

    def test_parse_apple_container_service(self):
        """An apple-container service parses host_var and env."""
        data = {
            "services": {
                "db": {
                    "shared": True,
                    "engine": "apple-container",
                    "image": "pgvector/pgvector:pg16",
                    "ports": ["DB"],
                    "host_var": "DB_HOST",
                    "env": {"POSTGRES_PASSWORD": "${POSTGRES_PASSWORD}"},
                },
            }
        }
        config = MaelstromConfig.from_dict(data)
        svc = config.services[0]
        assert svc.engine == "apple-container"
        assert svc.host_var == "DB_HOST"
        assert svc.env == {"POSTGRES_PASSWORD": "${POSTGRES_PASSWORD}"}

    def test_shared_defaults_false(self):
        """shared defaults to False when omitted."""
        data = {"services": {"worker": {"command": "serve"}}}
        config = MaelstromConfig.from_dict(data)
        assert config.services[0].shared is False

    def test_parse_secrets(self):
        """secrets: lists the Secret names a service gets; the config collects them."""
        data = {
            "services": {
                "api": {"command": "serve", "secrets": ["STRIPE_KEY", "DB_PASSWORD"]},
                "worker": {"command": "work", "secrets": ["DB_PASSWORD"]},
                "web": {"command": "web"},
            }
        }
        config = MaelstromConfig.from_dict(data)
        assert config.services[0].secrets == ["STRIPE_KEY", "DB_PASSWORD"]
        assert config.declared_secrets() == ["STRIPE_KEY", "DB_PASSWORD"]
        assert config.has_declared_secrets is True

    def test_secrets_defaults_empty(self):
        """A service with no secrets: key declares none."""
        config = MaelstromConfig.from_dict({"services": {"w": {"command": "serve"}}})
        assert config.services[0].secrets == []
        assert config.has_declared_secrets is False

    @pytest.mark.parametrize(
        "secrets", ["STRIPE_KEY", ["STRIPE-KEY"], [1], {"STRIPE_KEY": "x"}]
    )
    def test_secrets_must_be_a_list_of_secret_names(self, secrets):
        """A secrets: value that is not a list of Secret names fails, naming the service."""
        data = {"services": {"api": {"command": "serve", "secrets": secrets}}}
        with pytest.raises(ValueError, match="'api'.*secrets"):
            MaelstromConfig.from_dict(data)

    def test_a_script_makes_a_declared_secret(self):
        """A secret that only a script names is declared, and the CLI starts the services."""
        config = MaelstromConfig.from_dict(
            {
                "services": {"api": {"command": "serve"}},
                "scripts": {
                    "eval:tutor": {
                        "type": "pnpm",
                        "package": "@northwind/api",
                        "secrets": ["API_KEY"],
                    },
                    "greet": {"cmd": "echo hello"},
                },
            }
        )
        assert [(s.name, s.type) for s in config.scripts] == [
            ("eval:tutor", "pnpm"),
            ("greet", "shell"),
        ]
        assert config.declared_secrets() == ["API_KEY"]
        assert config.has_declared_secrets is False

    @pytest.mark.parametrize(
        "definition",
        [
            {"type": "make", "cmd": "x"},
            {},
            {"type": "shell", "cmd": "x", "package": "api"},
            {"type": "pnpm", "cmd": "x"},
            {"type": "uv", "cmd": "x"},
            {"cmd": "x", "secrets": "API_KEY"},
            {"cmd": "x", "secrets": ["API-KEY"]},
            {"type": "pnpm", "package": ""},
            "echo hello",
        ],
        ids=[
            "unknown-type",
            "shell-without-cmd",
            "shell-with-package",
            "pnpm-with-cmd",
            "uv-with-cmd",
            "secrets-not-a-list",
            "secrets-not-names",
            "empty-package",
            "not-a-mapping",
        ],
    )
    def test_a_malformed_script_is_refused_by_name(self, definition):
        with pytest.raises(ValueError, match="'eval:tutor'"):
            MaelstromConfig.from_dict({"scripts": {"eval:tutor": definition}})

    @pytest.mark.parametrize(
        "scripts",
        [{"-w": {"cmd": "x"}}, {1: {"cmd": "x"}}, {"": {"cmd": "x"}}, ["seed"]],
        ids=["leading-dash", "name-not-text", "empty-name", "not-a-mapping"],
    )
    def test_malformed_scripts_are_refused(self, scripts):
        with pytest.raises(ValueError, match="(?i)script"):
            MaelstromConfig.from_dict({"scripts": scripts})

    def test_parse_optional_service(self):
        """optional: true parses onto the service."""
        data = {"services": {"ladle": {"command": "ladle serve", "optional": True}}}
        config = MaelstromConfig.from_dict(data)
        assert config.services[0].optional is True

    def test_optional_defaults_false(self):
        """optional defaults to False when omitted."""
        data = {"services": {"worker": {"command": "serve"}}}
        config = MaelstromConfig.from_dict(data)
        assert config.services[0].optional is False

    def test_optional_with_shared_rejected(self):
        """optional cannot combine with shared."""
        data = {
            "services": {
                "db": {
                    "shared": True,
                    "optional": True,
                    "engine": "docker",
                    "image": "postgres:16",
                }
            }
        }
        with pytest.raises(ValueError, match="cannot be both 'shared' and 'optional'"):
            MaelstromConfig.from_dict(data)

    def test_optional_service_ports_still_allocated(self):
        """An optional service keeps its ports, in declaration order."""
        data = {
            "services": {
                "frontend": {"command": "x", "ports": ["FRONTEND"]},
                "ladle": {"command": "y", "ports": ["LADLE"], "optional": True},
                "server": {"command": "z", "ports": ["SERVER"]},
            }
        }
        config = MaelstromConfig.from_dict(data)
        assert service_port_names(config) == ["FRONTEND", "LADLE", "SERVER"]

    def test_no_services_key(self):
        """Absent services key yields an empty list, legacy fields intact."""
        config = MaelstromConfig.from_dict({"port_names": ["APP"]})
        assert config.services == []
        assert config.port_names == ["APP"]

    def test_command_service_requires_command(self):
        """A non-container service with no command is rejected."""
        data = {"services": {"broken": {"dir": "x"}}}
        with pytest.raises(ValueError, match="requires 'command'"):
            MaelstromConfig.from_dict(data)

    def test_container_service_requires_image(self):
        """A container service with no image is rejected."""
        data = {"services": {"db": {"engine": "docker"}}}
        with pytest.raises(ValueError, match="requires 'image'"):
            MaelstromConfig.from_dict(data)

    def test_unknown_engine_rejected(self):
        """An unrecognised engine is rejected."""
        data = {"services": {"db": {"engine": "podman", "image": "x"}}}
        with pytest.raises(ValueError, match="unknown engine"):
            MaelstromConfig.from_dict(data)

    def test_ports_must_be_list_of_strings(self):
        """A non-list (or non-string-element) `ports` is rejected clearly."""
        data = {"services": {"a": {"command": "x", "ports": "FRONTEND"}}}
        with pytest.raises(ValueError, match="'ports' must be a list"):
            MaelstromConfig.from_dict(data)

    def test_args_parsed_on_container_service(self):
        """`args` on a container service parses into ServiceDef.args."""
        data = {
            "services": {
                "db": {
                    "engine": "docker",
                    "image": "postgres:16",
                    "args": ["-c", "max_locks_per_transaction=1024"],
                }
            }
        }
        cfg = MaelstromConfig.from_dict(data)
        assert cfg.services[0].args == ["-c", "max_locks_per_transaction=1024"]

    def test_args_defaults_to_empty(self):
        """A container service with no `args` gets an empty list."""
        data = {"services": {"db": {"engine": "docker", "image": "postgres:16"}}}
        cfg = MaelstromConfig.from_dict(data)
        assert cfg.services[0].args == []

    @pytest.mark.parametrize("value", ["-c max_locks=1024", ["-c", 1024]])
    def test_args_must_be_list_of_strings(self, value):
        """A non-list (or non-string-element) `args` is rejected clearly."""
        data = {
            "services": {
                "db": {"engine": "docker", "image": "postgres:16", "args": value}
            }
        }
        with pytest.raises(ValueError, match="'args' must be a list of strings"):
            MaelstromConfig.from_dict(data)

    def test_args_only_on_container_service(self):
        """`args` on a command service is rejected — it has no image."""
        data = {"services": {"a": {"command": "x", "args": ["-c", "y"]}}}
        with pytest.raises(ValueError, match="only meaningful for a container service"):
            MaelstromConfig.from_dict(data)

    def test_host_var_only_on_apple_container(self):
        """host_var on a docker service is rejected (apple-container only)."""
        data = {
            "services": {
                "db": {"engine": "docker", "image": "postgres", "host_var": "DB_HOST"}
            }
        }
        with pytest.raises(ValueError, match="host_var"):
            MaelstromConfig.from_dict(data)

    def test_service_port_names_declaration_order(self):
        """Non-shared port names come out in declaration order, deduped."""
        data = {
            "services": {
                "frontend": {"command": "x", "ports": ["FRONTEND", "FRONTEND_HMR"]},
                "server": {"command": "y", "ports": ["SERVER"]},
                "db": {
                    "shared": True,
                    "engine": "docker",
                    "image": "z",
                    "ports": ["DB"],
                },
            }
        }
        config = MaelstromConfig.from_dict(data)
        assert service_port_names(config) == ["FRONTEND", "FRONTEND_HMR", "SERVER"]

    def test_shared_service_port_names(self):
        """Only shared service ports appear in the shared list."""
        data = {
            "services": {
                "frontend": {"command": "x", "ports": ["FRONTEND"]},
                "db": {
                    "shared": True,
                    "engine": "docker",
                    "image": "z",
                    "ports": ["DB"],
                },
                "redis": {
                    "shared": True,
                    "engine": "docker",
                    "image": "r",
                    "ports": ["REDIS"],
                },
            }
        }
        config = MaelstromConfig.from_dict(data)
        assert shared_service_port_names(config) == ["DB", "REDIS"]

    def test_port_names_deduped(self):
        """A port name owned by two services appears once, first-seen order."""
        data = {
            "services": {
                "a": {"command": "x", "ports": ["SHARED_PORT", "A"]},
                "b": {"command": "y", "ports": ["SHARED_PORT", "B"]},
            }
        }
        config = MaelstromConfig.from_dict(data)
        assert service_port_names(config) == ["SHARED_PORT", "A", "B"]

    def test_load_from_yaml(self):
        """A services block round-trips through the YAML loader."""
        yaml_text = (
            "services:\n"
            "  worker:\n"
            "    command: serve worker\n"
            "  db:\n"
            "    shared: true\n"
            "    engine: apple-container\n"
            "    image: postgres:16\n"
            "    ports: [DB]\n"
            "    host_var: DB_HOST\n"
        )
        with TemporaryDirectory() as tmpdir:
            wt = Path(tmpdir)
            (wt / CONFIG_FILENAME).write_text(yaml_text)
            config = load_config(wt)
        names = [s.name for s in config.services]
        assert names == ["worker", "db"]
        assert config.services[1].engine == "apple-container"


class TestFindConfigFile:
    """Tests for find_config_file function."""

    def test_finds_config_in_current_dir(self):
        """Test finding config in current directory."""
        with TemporaryDirectory() as tmpdir:
            tmpdir_resolved = Path(tmpdir).resolve()
            config_path = tmpdir_resolved / CONFIG_FILENAME
            config_path.write_text("port_names: []")

            result = find_config_file(tmpdir_resolved)
            assert result == config_path

    def test_finds_config_in_parent_dir(self):
        """Test finding config in parent directory."""
        with TemporaryDirectory() as tmpdir:
            parent = Path(tmpdir).resolve()
            child = parent / "subdir"
            child.mkdir()

            config_path = parent / CONFIG_FILENAME
            config_path.write_text("port_names: []")

            result = find_config_file(child)
            assert result == config_path

    def test_returns_none_when_not_found(self):
        """Test returning None when config not found."""
        with TemporaryDirectory() as tmpdir:
            result = find_config_file(Path(tmpdir))
            assert result is None

    def test_handles_file_path(self):
        """Test finding config when given a file path."""
        with TemporaryDirectory() as tmpdir:
            parent = Path(tmpdir).resolve()
            config_path = parent / CONFIG_FILENAME
            config_path.write_text("port_names: []")

            some_file = parent / "some_file.txt"
            some_file.write_text("content")

            result = find_config_file(some_file)
            assert result == config_path


class TestLoadConfig:
    """Tests for load_config function."""

    def test_loads_valid_config(self):
        """Test loading a valid configuration file."""
        with TemporaryDirectory() as tmpdir:
            config_path = Path(tmpdir) / CONFIG_FILENAME
            config_path.write_text(
                """
port_names:
  - FRONTEND
  - SERVER
  - DB
start_cmd: ult
install_cmd: npm install
"""
            )

            config = load_config(Path(tmpdir))
            assert config.port_names == ["FRONTEND", "SERVER", "DB"]
            assert config.start_cmd == "ult"
            assert config.install_cmd == "npm install"

    def test_raises_on_missing_config(self):
        """Test that FileNotFoundError is raised when config missing."""
        with TemporaryDirectory() as tmpdir:
            with pytest.raises(FileNotFoundError):
                load_config(Path(tmpdir))

    def test_handles_empty_file(self):
        """Test loading an empty config file."""
        with TemporaryDirectory() as tmpdir:
            config_path = Path(tmpdir) / CONFIG_FILENAME
            config_path.write_text("")

            config = load_config(Path(tmpdir))
            assert config.port_names == []
            assert config.start_cmd == ""
            assert config.install_cmd == ""


class TestLoadConfigOrDefault:
    """Tests for load_config_or_default function."""

    def test_loads_existing_config(self):
        """Test loading existing config."""
        with TemporaryDirectory() as tmpdir:
            config_path = Path(tmpdir) / CONFIG_FILENAME
            config_path.write_text("port_names: [WEB]")

            config = load_config_or_default(Path(tmpdir))
            assert config.port_names == ["WEB"]

    def test_returns_default_when_missing(self):
        """Test returning default config when file missing."""
        with TemporaryDirectory() as tmpdir:
            config = load_config_or_default(Path(tmpdir))
            assert config.port_names == []
            assert config.start_cmd == ""
            assert config.install_cmd == ""


class TestOptionalPortAllocation:
    """An optional service must not renumber the services declared after it.

    The end-to-end workflow asserts this against a real `.env`, but that test is
    marked slow and the documented dev run skips it. This is the fast tripwire.
    """

    def test_optional_service_keeps_its_slot(self):
        """Every declared service holds its slot, optional or not."""
        data = {
            "services": {
                "frontend": {"command": "x", "ports": ["FRONTEND", "HMR"]},
                "ladle": {"command": "y", "ports": ["LADLE_APP"], "optional": True},
                "server": {"command": "z", "ports": ["SERVER"]},
            }
        }
        config = MaelstromConfig.from_dict(data)
        names = service_port_names(config)
        assert names == ["FRONTEND", "HMR", "LADLE_APP", "SERVER"]
        assert names.index("SERVER") == 3

    def test_removing_optional_would_renumber(self):
        """Without the optional service, SERVER moves — which is what we prevent."""
        data = {
            "services": {
                "frontend": {"command": "x", "ports": ["FRONTEND", "HMR"]},
                "server": {"command": "z", "ports": ["SERVER"]},
            }
        }
        config = MaelstromConfig.from_dict(data)
        assert service_port_names(config).index("SERVER") == 2


class TestBoolKeyParsing:
    """Bool service keys reject non-bool YAML rather than coercing it."""

    def test_string_optional_rejected(self):
        """`optional: "no"` is rejected, not silently read as True."""
        data = {"services": {"ladle": {"command": "x", "optional": "no"}}}
        with pytest.raises(ValueError, match="'optional' must be true or false"):
            MaelstromConfig.from_dict(data)

    def test_string_shared_rejected(self):
        """The same rule covers `shared`."""
        data = {"services": {"db": {"command": "x", "shared": "yes"}}}
        with pytest.raises(ValueError, match="'shared' must be true or false"):
            MaelstromConfig.from_dict(data)

    def test_real_bools_still_parse(self):
        """Genuine YAML booleans are unaffected."""
        data = {"services": {"ladle": {"command": "x", "optional": True}}}
        assert MaelstromConfig.from_dict(data).services[0].optional is True

    def test_absent_key_defaults_false(self):
        """An omitted key still defaults to False."""
        data = {"services": {"web": {"command": "x"}}}
        svc = MaelstromConfig.from_dict(data).services[0]
        assert svc.optional is False
        assert svc.shared is False


class TestAgentDaemonService:
    """The daemon as an env service — the only way one is started.

    A worktree testing a protocol change must not drive the production daemon:
    its agents run different code. Every environment declares the service, and
    its root comes from `MAEL_AGENT_ROOT` in the worktree's `.env`, so the
    daemon a worktree starts is its own.
    """

    def test_the_daemon_service_takes_its_root_from_the_environment(self, tmp_path):
        """No `--root` flag: a daemon on the wrong root through a mistyped
        flag is what the environment variable exists to prevent."""
        (tmp_path / ".maelstrom.yaml").write_text(
            "env:\n"
            "  MAEL_AGENT_ROOT: ${HOME}/.maelstrom/daemons/${WORKTREE}\n"
            "services:\n"
            "  agent-daemon:\n"
            "    command: uv run mael-agent-daemon serve\n"
        )
        config = load_config(tmp_path)
        daemon = next(s for s in config.services if s.name == "agent-daemon")
        assert daemon.command == "uv run mael-agent-daemon serve"
        # No ports: the socket is a path, not an allocation.
        assert daemon.ports == []
        # Not optional: an environment without its daemon has no agent host.
        assert daemon.optional is False
        # The root reaches it through the environment's `.env`, not a service
        # `env:` block, which would reach this service alone.
        assert daemon.env == {}


class TestLinearTeamId:
    """The one read of ``linear.team_id``, shared by `list-all` and the server."""

    def test_reads_the_team_from_a_worktree(self, tmp_path):
        # `.maelstrom.yaml` is tracked in the repo, so it lives in each
        # worktree; the project root of a real project is bare and holds none.
        project = tmp_path / "proj"
        worktree = project / "proj-alpha"
        worktree.mkdir(parents=True)
        (worktree / ".maelstrom.yaml").write_text("linear:\n  team_id: t-1\n")

        assert linear_team_id(project, [worktree]) == "t-1"

    def test_falls_back_to_the_project_root(self, tmp_path):
        project = tmp_path / "proj"
        project.mkdir()
        (project / ".maelstrom.yaml").write_text("linear:\n  team_id: t-2\n")

        assert linear_team_id(project, []) == "t-2"

    def test_no_team_configured_reads_as_none(self, tmp_path):
        project = tmp_path / "proj"
        project.mkdir()
        assert linear_team_id(project, []) is None

    def test_a_malformed_config_reads_as_no_team(self, tmp_path):
        """One broken worktree must not fail the read for the whole project."""
        project = tmp_path / "proj"
        broken = project / "proj-alpha"
        good = project / "proj-bravo"
        broken.mkdir(parents=True)
        good.mkdir(parents=True)
        (broken / ".maelstrom.yaml").write_text("linear: [this is not a map\n")
        (good / ".maelstrom.yaml").write_text("linear:\n  team_id: t-3\n")

        assert linear_team_id(project, [broken, good]) == "t-3"


class TestDeployEnvironments:
    """``deploy.environments`` maps a landing step to a GitHub environment."""

    def test_a_step_maps_to_its_github_environment(self):
        config = MaelstromConfig.from_dict(
            {"deploy": {"environments": {"uat": "uat", "live": "production"}}}
        )
        assert config.deploy_environments == {"uat": "uat", "live": "production"}

    def test_no_block_maps_nothing(self):
        assert MaelstromConfig.from_dict({}).deploy_environments == {}

    @pytest.mark.parametrize(
        "deploy",
        [
            {"environments": {"staging": "s", "live": "production"}},
            {"environments": {"uat": 3, "live": "production"}},
        ],
    )
    def test_a_key_that_is_not_a_step_or_a_bad_value_is_dropped(self, deploy):
        config = MaelstromConfig.from_dict({"deploy": deploy})
        assert config.deploy_environments == {"live": "production"}

    @pytest.mark.parametrize("deploy", ["production", {"environments": ["uat"]}])
    def test_a_block_of_the_wrong_shape_maps_nothing(self, deploy):
        config = MaelstromConfig.from_dict({"deploy": deploy})
        assert config.deploy_environments == {}
