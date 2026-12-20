"""Tests for context resolution module."""

from pathlib import Path

import pytest

from mael_domain.context import (
    GlobalConfig,
    RemoteHostEntry,
    ResolvedContext,
    detect_context_from_cwd,
    load_global_config,
    parse_target_arg,
    resolve_context,
    set_update_channel,
    validate_project_name,
)


class TestGlobalConfig:
    """Tests for GlobalConfig class."""

    def test_default(self):
        """Test default global config."""
        config = GlobalConfig.default()
        assert config.projects_dir == Path.home() / "Projects"
        assert config.open_command == "code"

    @pytest.mark.parametrize(
        ("fields", "name"),
        [
            ({"host_name": "cobalt", "dev_host": "x.tail.ts.net"}, "cobalt"),
            ({"dev_host": "monolith.tailbaef49.ts.net"}, "monolith"),
            ({"dev_host": "100.64.0.7"}, "box"),
            ({}, "box"),
        ],
    )
    def test_server_name(self, monkeypatch, fields, name):
        """``host_name`` wins, then the ``dev_host`` label, then the machine name."""
        monkeypatch.setattr("socket.gethostname", lambda: "box.local")
        config = GlobalConfig(projects_dir=Path("/tmp"), **fields)
        assert config.server_name() == name

    def test_from_dict_with_projects_dir(self):
        """Test creating from dict with projects_dir."""
        config = GlobalConfig.from_dict({"projects_dir": "/custom/path"})
        assert config.projects_dir == Path("/custom/path")

    def test_from_dict_expands_tilde(self):
        """Test that ~ in projects_dir is expanded."""
        config = GlobalConfig.from_dict({"projects_dir": "~/CustomProjects"})
        assert config.projects_dir == Path.home() / "CustomProjects"

    def test_from_dict_empty(self):
        """Test creating from empty dict uses default."""
        config = GlobalConfig.from_dict({})
        assert config.projects_dir == Path.home() / "Projects"
        assert config.open_command == "code"

    def test_from_dict_with_open_command(self):
        """Test creating from dict with custom open_command."""
        config = GlobalConfig.from_dict({"open_command": "cursor"})
        assert config.open_command == "cursor"

    def test_from_dict_with_dev_host(self):
        """The dev host is read stripped; a blank value is no host."""
        config = GlobalConfig.from_dict({"dev_host": " desk.tailnet.ts.net "})
        assert config.dev_host == "desk.tailnet.ts.net"
        assert GlobalConfig.from_dict({"dev_host": "  "}).dev_host is None
        assert GlobalConfig.from_dict({}).dev_host is None

    @pytest.mark.parametrize(
        ("value", "expected"), [(True, True), ("yes", False), (1, False), (None, False)]
    )
    def test_from_dict_reads_dev_https_only_when_true(self, value, expected):
        """Only a YAML ``true`` turns HTTPS on; a string or number is not consent."""
        assert GlobalConfig.from_dict({"dev_https": value}).dev_https is expected

    @pytest.mark.parametrize(
        "value",
        ["http://desk.ts.net", "desk.ts.net:8080", "desk.ts.net/", "a b", ["a"], True],
    )
    def test_from_dict_ignores_a_dev_host_that_is_not_a_host_name(self, value):
        """A scheme, a port, a path or a non-string would break every URL."""
        assert GlobalConfig.from_dict({"dev_host": value}).dev_host is None

    def test_from_dict_with_all_fields(self):
        """Test creating from dict with all fields."""
        config = GlobalConfig.from_dict(
            {
                "projects_dir": "/custom/path",
                "open_command": "vim",
                "openai": {"api_key": "sk-test"},
            }
        )
        assert config.projects_dir == Path("/custom/path")
        assert config.open_command == "vim"
        assert config.openai_api_key == "sk-test"


class TestGlobalConfigSlackWebhooks:
    """The ``slack.webhooks`` map in the global config."""

    def test_parses_webhooks_map(self):
        cfg = GlobalConfig.from_dict(
            {"slack": {"webhooks": {"weekly": "https://a", "alerts": "https://b"}}}
        )
        assert cfg.slack_webhooks == {"weekly": "https://a", "alerts": "https://b"}
        # Insertion order preserved (relied on for "first = default").
        assert next(iter(cfg.slack_webhooks)) == "weekly"

    def test_missing_slack_block(self):
        assert GlobalConfig.from_dict({}).slack_webhooks == {}

    def test_non_dict_slack_block(self):
        assert GlobalConfig.from_dict({"slack": "nope"}).slack_webhooks == {}

    def test_non_dict_webhooks(self):
        assert (
            GlobalConfig.from_dict({"slack": {"webhooks": ["a", "b"]}}).slack_webhooks
            == {}
        )

    def test_coerces_values_to_str(self):
        cfg = GlobalConfig.from_dict({"slack": {"webhooks": {"a": 123}}})
        assert cfg.slack_webhooks == {"a": "123"}

    def test_default_is_empty(self):
        assert GlobalConfig.default().slack_webhooks == {}


class TestLoadGlobalConfigDoesNotChmod:
    """Loading the config is a pure read — it must never touch perms."""

    def test_load_leaves_loose_perms_untouched(self, tmp_path, monkeypatch):
        import os
        import stat

        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        mael_dir = tmp_path / ".maelstrom"
        mael_dir.mkdir()
        os.chmod(mael_dir, 0o755)
        config = mael_dir / "config.yaml"
        config.write_text("linear:\n  api_key: secret\n")
        os.chmod(config, 0o644)

        loaded = load_global_config()

        # Parsed normally, but perms left exactly as found.
        assert loaded.linear_api_key == "secret"
        assert stat.S_IMODE(os.stat(config).st_mode) == 0o644
        assert stat.S_IMODE(os.stat(mael_dir).st_mode) == 0o755


class TestHardenGlobalConfig:
    """harden_global_config is the explicit opt-in tightening path."""

    def test_tightens_loose_config_and_dir(self, tmp_path, monkeypatch):
        import os
        import stat

        from mael_domain.context import harden_global_config

        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        mael_dir = tmp_path / ".maelstrom"
        mael_dir.mkdir()
        os.chmod(mael_dir, 0o755)
        config = mael_dir / "config.yaml"
        config.write_text("linear:\n  api_key: secret\n")
        os.chmod(config, 0o644)

        messages = harden_global_config()

        assert stat.S_IMODE(os.stat(config).st_mode) == 0o600
        assert stat.S_IMODE(os.stat(mael_dir).st_mode) == 0o700
        # Reports what it tightened.
        assert any("config.yaml" in m for m in messages)
        assert any("~/.maelstrom" in m for m in messages)

    def test_noop_when_already_tight_returns_no_messages(self, tmp_path, monkeypatch):
        import os

        from mael_domain.context import harden_global_config

        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        mael_dir = tmp_path / ".maelstrom"
        mael_dir.mkdir()
        os.chmod(mael_dir, 0o700)
        config = mael_dir / "config.yaml"
        config.write_text("x: 1\n")
        os.chmod(config, 0o600)

        assert harden_global_config() == []


class TestResolvedContext:
    """Tests for ResolvedContext class."""

    def test_project_path_with_project(self):
        """Test project_path property when project is set."""
        ctx = ResolvedContext(
            projects_dir=Path("/Projects"),
            project="myproject",
            worktree=None,
        )
        assert ctx.project_path == Path("/Projects/myproject")

    def test_project_path_without_project(self):
        """Test project_path property when project is None."""
        ctx = ResolvedContext(
            projects_dir=Path("/Projects"),
            project=None,
            worktree=None,
        )
        assert ctx.project_path is None

    def test_worktree_path_with_both(self):
        """Test worktree_path when project and worktree are set."""
        ctx = ResolvedContext(
            projects_dir=Path("/Projects"),
            project="myproject",
            worktree="alpha",
        )
        # Folder name is now <project>-<worktree>
        assert ctx.worktree_path == Path("/Projects/myproject/myproject-alpha")

    def test_worktree_path_for_main(self):
        """`_main` is a real worktree, so it resolves as an env target."""
        ctx = ResolvedContext(
            projects_dir=Path("/Projects"),
            project="myproject",
            worktree="_main",
        )
        assert ctx.worktree_path == Path("/Projects/myproject/_main")

    def test_worktree_path_without_project(self):
        """Test worktree_path when project is None."""
        ctx = ResolvedContext(
            projects_dir=Path("/Projects"),
            project=None,
            worktree="feature-branch",
        )
        assert ctx.worktree_path is None

    def test_worktree_path_without_worktree(self):
        """Test worktree_path when worktree is None."""
        ctx = ResolvedContext(
            projects_dir=Path("/Projects"),
            project="myproject",
            worktree=None,
        )
        assert ctx.worktree_path is None


class TestValidateProjectName:
    """Tests for validate_project_name function."""

    def test_valid_simple_name(self):
        """Test valid simple project name."""
        validate_project_name("myproject")  # Should not raise

    def test_valid_name_with_dashes(self):
        """Test valid project name with dashes."""
        validate_project_name("my-project")  # Should not raise

    def test_valid_name_with_underscores(self):
        """Test valid project name with underscores."""
        validate_project_name("my_project")  # Should not raise

    def test_valid_name_with_numbers(self):
        """Test valid project name with numbers."""
        validate_project_name("MyProject123")  # Should not raise

    def test_dot_raises_error(self):
        """Test that dot in name raises error."""
        with pytest.raises(ValueError, match="cannot contain dots"):
            validate_project_name("my.project")

    def test_multiple_dots_raises_error(self):
        """Test that multiple dots raise error."""
        with pytest.raises(ValueError, match="cannot contain dots"):
            validate_project_name("my.project.name")

    def test_underscore_names_are_allowed(self):
        validate_project_name("_wiki")  # Should not raise

    @pytest.mark.parametrize("name", ["a:b", "a@b", "a#b"])
    def test_a_reference_delimiter_raises_error(self, name):
        """`:` `@` `#` delimit a Task document reference."""
        with pytest.raises(ValueError, match="cannot contain"):
            validate_project_name(name)

    def test_empty_raises_error(self):
        """Test that empty name raises error."""
        with pytest.raises(ValueError, match="cannot be empty"):
            validate_project_name("")


class TestParseTargetArg:
    """Tests for parse_target_arg function."""

    def test_none_returns_none_none(self):
        """Test None input returns (None, None)."""
        assert parse_target_arg(None) == (None, None)

    def test_empty_string_returns_none_none(self):
        """Test empty string returns (None, None)."""
        assert parse_target_arg("") == (None, None)

    def test_project_only(self):
        """Test project name without dot."""
        assert parse_target_arg("myproject") == ("myproject", None)

    def test_project_and_worktree(self):
        """Test project.worktree format."""
        assert parse_target_arg("myproject.feature-branch") == (
            "myproject",
            "feature-branch",
        )

    def test_worktree_with_dashes(self):
        """Test worktree name containing dashes."""
        assert parse_target_arg("proj.feature-avatar-upload") == (
            "proj",
            "feature-avatar-upload",
        )

    def test_worktree_can_contain_dots(self):
        """Test that worktree portion can contain dots (after first)."""
        # "project.v1.0.0" -> project="project", worktree="v1.0.0"
        assert parse_target_arg("project.v1.0.0") == ("project", "v1.0.0")

    def test_leading_dot_raises_error(self):
        """Test that leading dot raises ValueError."""
        with pytest.raises(ValueError, match="cannot start with a dot"):
            parse_target_arg(".worktree")

    def test_empty_project_after_dot_raises_error(self):
        """Test that empty worktree after dot raises error."""
        with pytest.raises(ValueError, match="worktree name cannot be empty"):
            parse_target_arg("project.")


class TestParseTargetArgShortcodes:
    """Tests for shortcode resolution in parse_target_arg."""

    def test_single_letter_resolves_to_nato_name(self):
        """Test that a single letter is resolved to full NATO name."""
        assert parse_target_arg("a") == ("alpha", None)
        assert parse_target_arg("b") == ("bravo", None)
        assert parse_target_arg("z") == ("zulu", None)

    def test_dotted_shortcode_resolves_worktree(self):
        """Test that proj.a resolves to proj.alpha."""
        assert parse_target_arg("proj.a") == ("proj", "alpha")
        assert parse_target_arg("proj.b") == ("proj", "bravo")

    def test_full_names_still_work(self):
        """Test that full NATO names still work in dotted format."""
        assert parse_target_arg("proj.alpha") == ("proj", "alpha")


class TestDetectContextFromCwd:
    """Tests for detect_context_from_cwd function."""

    def test_not_in_projects_dir(self, tmp_path):
        """Test when cwd is not in projects_dir."""
        projects_dir = tmp_path / "Projects"
        projects_dir.mkdir()
        other_dir = tmp_path / "other"
        other_dir.mkdir()

        project, worktree = detect_context_from_cwd(projects_dir, other_dir)
        assert project is None
        assert worktree is None

    def test_in_projects_dir_root(self, tmp_path):
        """Test when cwd is the projects_dir itself."""
        projects_dir = tmp_path / "Projects"
        projects_dir.mkdir()

        project, worktree = detect_context_from_cwd(projects_dir, projects_dir)
        assert project is None
        assert worktree is None

    def test_in_project_root(self, tmp_path):
        """Test when cwd is at project root level."""
        projects_dir = tmp_path / "Projects"
        project_dir = projects_dir / "myproject"
        project_dir.mkdir(parents=True)

        project, worktree = detect_context_from_cwd(projects_dir, project_dir)
        assert project == "myproject"
        assert worktree is None

    def test_in_worktree(self, tmp_path):
        """Test when cwd is in a worktree directory with new naming format."""
        projects_dir = tmp_path / "Projects"
        # Folder is now named <project>-<worktree>
        worktree_dir = projects_dir / "myproject" / "myproject-alpha"
        worktree_dir.mkdir(parents=True)

        project, worktree = detect_context_from_cwd(projects_dir, worktree_dir)
        assert project == "myproject"
        # Should extract the worktree name from folder
        assert worktree == "alpha"

    def test_in_worktree_subdir(self, tmp_path):
        """Test when cwd is in a subdirectory of worktree."""
        projects_dir = tmp_path / "Projects"
        # Folder is now named <project>-<worktree>
        subdir = projects_dir / "myproject" / "myproject-bravo" / "src" / "components"
        subdir.mkdir(parents=True)

        project, worktree = detect_context_from_cwd(projects_dir, subdir)
        assert project == "myproject"
        # Should extract the worktree name from folder
        assert worktree == "bravo"

    def test_cwd_in_main(self, tmp_path):
        """Running inside `_main` resolves to the `_main` worktree."""
        projects_dir = tmp_path / "Projects"
        main_dir = projects_dir / "myproject" / "_main"
        main_dir.mkdir(parents=True)

        project, worktree = detect_context_from_cwd(projects_dir, main_dir)

        assert project == "myproject"
        assert worktree == "_main"


class TestLoadGlobalConfig:
    """Tests for load_global_config function."""

    def test_default_when_no_file(self, tmp_path, monkeypatch):
        """Test default config when no config file exists."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        config = load_global_config()
        assert config.projects_dir == tmp_path / "Projects"

    def test_loads_from_new_location(self, tmp_path, monkeypatch):
        """Test loading from ~/.maelstrom/config.yaml."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        config_dir = tmp_path / ".maelstrom"
        config_dir.mkdir()
        config_file = config_dir / "config.yaml"
        config_file.write_text("projects_dir: /new/path")

        config = load_global_config()
        assert config.projects_dir == Path("/new/path")

    def test_the_old_home_file_is_not_read(self, tmp_path, monkeypatch):
        """``~/.maelstrom.yaml`` was the config before ``~/.maelstrom/config.yaml``."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        (tmp_path / ".maelstrom.yaml").write_text("projects_dir: /legacy/path")

        assert load_global_config().projects_dir == tmp_path / "Projects"

    def test_expands_tilde(self, tmp_path, monkeypatch):
        """Test that ~ in projects_dir is expanded."""
        # Use HOME env var which expanduser() actually uses
        monkeypatch.setenv("HOME", str(tmp_path))
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        config_dir = tmp_path / ".maelstrom"
        config_dir.mkdir()
        config_file = config_dir / "config.yaml"
        config_file.write_text("projects_dir: ~/CustomProjects")

        config = load_global_config()
        assert config.projects_dir == tmp_path / "CustomProjects"

    def test_invalid_yaml_returns_default(self, tmp_path, monkeypatch):
        """Test that invalid YAML returns default config."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        config_dir = tmp_path / ".maelstrom"
        config_dir.mkdir()
        config_file = config_dir / "config.yaml"
        config_file.write_text("invalid: yaml: content: [")

        config = load_global_config()
        assert config.projects_dir == tmp_path / "Projects"


class TestNotebookRootConfig:
    """A dev environment's notebook root may hold a ``config.yaml`` of its own.

    It overlays the global file key by key. Outside production,
    ``orchestrator_url`` is read from the notebook root alone, so a dev
    environment with no server of its own never reaches the real one.
    """

    @pytest.fixture
    def home(self, tmp_path, monkeypatch):
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        (tmp_path / ".maelstrom").mkdir()
        return tmp_path

    def write(self, directory: Path, text: str) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "config.yaml").write_text(text)

    def test_a_dev_root_overlays_the_global_file(self, home, monkeypatch):
        dev = home / ".maelstrom" / "playpen" / "kilo"
        monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(dev))
        self.write(
            home / ".maelstrom",
            "projects_dir: /global\nlinear:\n  api_key: lin_x\n"
            "orchestrator_url: https://real:3220\n",
        )
        self.write(dev, "projects_dir: /dev\norchestrator_url: http://127.0.0.1:3222\n")

        config = load_global_config()

        assert config.projects_dir == Path("/dev")
        assert config.linear_api_key == "lin_x"
        assert config.orchestrator_url == "http://127.0.0.1:3222"

    def test_a_dev_root_without_a_server_names_none(self, home, monkeypatch):
        monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(home / "dev"))
        self.write(home / ".maelstrom", "orchestrator_url: https://real:3220\n")

        assert load_global_config().orchestrator_url is None

    def test_the_production_root_reads_only_the_global_file(self, home, monkeypatch):
        monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(home / ".maelstrom" / "state"))
        self.write(home / ".maelstrom", "projects_dir: /home/me/Projects\n")
        # A file an older setup left in the notebook root is not read.
        self.write(home / ".maelstrom" / "state", "projects_dir: /old\n")

        assert load_global_config().projects_dir == Path("/home/me/Projects")

    @pytest.mark.parametrize(
        ("keys", "url"),
        [
            ("", "http://localhost:2772"),
            ("dev_host: box.ts.net\n", "http://box.ts.net:2772"),
            ("dev_host: box.ts.net\ndev_https: true\n", "https://box.ts.net:2772"),
        ],
        ids=["no-dev-host", "dev-host", "dev-https"],
    )
    def test_the_production_root_derives_its_server_from_the_dev_host(
        self, home, monkeypatch, keys, url
    ):
        """A stored ``orchestrator_url:`` is ignored, so the two cannot drift."""
        monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(home / ".maelstrom" / "state"))
        self.write(home / ".maelstrom", keys + "orchestrator_url: http://stale:1\n")

        assert load_global_config().orchestrator_url == url

    def test_no_notebook_root_names_no_server(self, home, monkeypatch):
        monkeypatch.delenv("MAEL_NOTEBOOK_ROOT", raising=False)
        self.write(
            home / ".maelstrom",
            "projects_dir: /global\norchestrator_url: https://real:3220\n",
        )

        config = load_global_config()

        assert config.projects_dir == Path("/global")
        assert config.orchestrator_url is None

    def test_a_dev_root_takes_no_name_or_hosts_from_production(self, home, monkeypatch):
        monkeypatch.setenv("MAEL_NOTEBOOK_ROOT", str(home / "dev"))
        self.write(
            home / ".maelstrom",
            "host_name: monolith\nhosts:\n  cobalt: https://cobalt.ts.net:2772\n"
            "parent: https://monolith.ts.net:2772\n",
        )

        config = load_global_config()

        assert config.host_name == ""
        assert config.hosts == {}
        assert config.parent is None


def test_hosts_keeps_only_good_names_and_urls() -> None:
    config = GlobalConfig.from_dict(
        {
            "hosts": {
                "cobalt": "https://cobalt.ts.net:2772/",
                "bad.name": "https://a",
                "bad:name": "https://b",
                "Upper": "https://c",
                "nourl": "cobalt.ts.net",
                "zinc": {"url": "https://zinc.ts.net:2772", "token": " mael_zinc\n"},
            }
        }
    )

    assert config.hosts == {
        "cobalt": RemoteHostEntry("https://cobalt.ts.net:2772"),
        "zinc": RemoteHostEntry("https://zinc.ts.net:2772", "mael_zinc"),
    }


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        pytest.param(
            "https://monolith.ts.net:2772/",
            RemoteHostEntry("https://monolith.ts.net:2772"),
            id="url",
        ),
        pytest.param(
            {"url": "https://monolith.ts.net:2772", "token": " mael_host\n"},
            RemoteHostEntry("https://monolith.ts.net:2772", "mael_host"),
            id="map",
        ),
        pytest.param("monolith.ts.net", None, id="bad-url"),
    ],
)
def test_parent_is_a_url_or_a_url_and_token(value, expected) -> None:
    assert GlobalConfig.from_dict({"parent": value}).parent == expected


@pytest.mark.parametrize(
    ("value", "expected"),
    [("cobalt", "cobalt"), ("co.balt", "")],
)
def test_host_name_must_be_a_host_name(value, expected) -> None:
    assert GlobalConfig.from_dict({"host_name": value}).host_name == expected


class TestResolveContext:
    """Tests for resolve_context function."""

    def test_explicit_project_and_worktree(self, tmp_path, monkeypatch):
        """Test fully explicit project.worktree argument."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {tmp_path}/Projects")

        ctx = resolve_context("myproject.alpha")
        assert ctx.project == "myproject"
        assert ctx.worktree == "alpha"
        assert ctx.project_path == tmp_path / "Projects" / "myproject"
        # Folder name is now <project>-<worktree>
        assert (
            ctx.worktree_path == tmp_path / "Projects" / "myproject" / "myproject-alpha"
        )

    def test_explicit_project_only(self, tmp_path, monkeypatch):
        """Test project-only argument when not in project dir."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {tmp_path}/Projects")
        (tmp_path / "Projects").mkdir()

        # Call from outside projects dir
        ctx = resolve_context("myproject", cwd=tmp_path)
        assert ctx.project == "myproject"
        assert ctx.worktree is None

    def test_worktree_from_cwd_context(self, tmp_path, monkeypatch):
        """Test arg interpreted as worktree when in project dir."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        project_dir = projects_dir / "detected-project"
        project_dir.mkdir(parents=True)

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        # When inside a project dir, single arg is worktree
        ctx = resolve_context("feature-branch", cwd=project_dir)
        assert ctx.project == "detected-project"
        assert ctx.worktree == "feature-branch"

    def test_both_from_cwd(self, tmp_path, monkeypatch):
        """Test both project and worktree detected from cwd."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        # Folder is now named <project>-<worktree>
        worktree_dir = projects_dir / "myproject" / "myproject-alpha"
        worktree_dir.mkdir(parents=True)

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        ctx = resolve_context(None, cwd=worktree_dir)
        assert ctx.project == "myproject"
        # Should extract the worktree name from folder
        assert ctx.worktree == "alpha"

    def test_require_project_fails_when_missing(self, tmp_path, monkeypatch):
        """Test that require_project=True raises error when project unknown."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        projects_dir.mkdir()
        other_dir = tmp_path / "other"
        other_dir.mkdir()

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        with pytest.raises(ValueError, match="Could not determine project"):
            resolve_context(None, require_project=True, cwd=other_dir)

    def test_require_worktree_fails_when_missing(self, tmp_path, monkeypatch):
        """Test that require_worktree=True raises error when worktree unknown."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        project_dir = projects_dir / "myproject"
        project_dir.mkdir(parents=True)

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        with pytest.raises(ValueError, match="Could not determine worktree"):
            resolve_context("myproject", require_worktree=True, cwd=tmp_path)

    def test_explicit_overrides_detected(self, tmp_path, monkeypatch):
        """Test that explicit arg overrides detected context."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        worktree_dir = projects_dir / "detected-project" / "detected-worktree"
        worktree_dir.mkdir(parents=True)

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        # Explicit project.worktree should override detected
        ctx = resolve_context("explicit.worktree", cwd=worktree_dir)
        assert ctx.project == "explicit"
        assert ctx.worktree == "worktree"

    def test_arg_is_project_prevents_reinterpretation(self, tmp_path, monkeypatch):
        """Test that arg_is_project=True keeps arg as project name."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        # Create two projects
        project_a = projects_dir / "project-a"
        project_b = projects_dir / "project-b"
        project_a.mkdir(parents=True)
        project_b.mkdir(parents=True)

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        # When inside project-a, passing "project-b" with arg_is_project=True
        # should treat it as a project name, not a worktree name
        ctx = resolve_context("project-b", cwd=project_a, arg_is_project=True)
        assert ctx.project == "project-b"
        assert ctx.worktree is None

    def test_arg_without_arg_is_project_is_reinterpreted(self, tmp_path, monkeypatch):
        """Test that without arg_is_project, arg becomes worktree when in project."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        project_a = projects_dir / "project-a"
        project_a.mkdir(parents=True)

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        # When inside project-a, passing "alpha" without arg_is_project
        # should treat it as a worktree name (existing behavior)
        ctx = resolve_context("alpha", cwd=project_a, arg_is_project=False)
        assert ctx.project == "project-a"
        assert ctx.worktree == "alpha"

    def test_shortcode_resolves_to_worktree_in_project(self, tmp_path, monkeypatch):
        """Test that shortcode 'b' resolves to worktree 'bravo' when in project dir."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        projects_dir = tmp_path / "Projects"
        project_dir = projects_dir / "myproject"
        project_dir.mkdir(parents=True)

        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {projects_dir}")

        ctx = resolve_context("b", cwd=project_dir)
        assert ctx.project == "myproject"
        assert ctx.worktree == "bravo"

    def test_dotted_shortcode_resolves(self, tmp_path, monkeypatch):
        """Test that 'proj.a' resolves to project=proj, worktree=alpha."""
        monkeypatch.setattr(Path, "home", lambda: tmp_path)
        config_file = tmp_path / ".maelstrom" / "config.yaml"
        config_file.parent.mkdir(exist_ok=True)
        config_file.write_text(f"projects_dir: {tmp_path}/Projects")

        ctx = resolve_context("myproject.a")
        assert ctx.project == "myproject"
        assert ctx.worktree == "alpha"


class TestUpdateChannel:
    """`mael self-update --channel` writes one line of config.yaml.

    The file holds comments and plaintext keys, so a YAML round-trip, which
    drops the comments, is not used.
    """

    def test_the_channel_defaults_to_stable(self):
        assert GlobalConfig.from_dict({}).update_channel == "stable"

    def test_an_unknown_channel_reads_as_stable(self):
        assert GlobalConfig.from_dict({"update_channel": "nightly"}).update_channel == (
            "stable"
        )

    def test_an_existing_line_is_replaced_and_the_rest_kept(self, tmp_path):
        path = tmp_path / "config.yaml"
        path.write_text(
            "# my projects\nprojects_dir: ~/Projects\nupdate_channel: stable\n"
            "linear:\n  api_key: lin_x  # secret\n"
        )
        path.chmod(0o600)

        set_update_channel(path, "main")

        assert path.read_text() == (
            "# my projects\nprojects_dir: ~/Projects\nupdate_channel: main\n"
            "linear:\n  api_key: lin_x  # secret\n"
        )
        assert path.stat().st_mode & 0o777 == 0o600

    def test_an_absent_line_is_appended(self, tmp_path):
        path = tmp_path / "config.yaml"
        path.write_text("projects_dir: ~/Projects")

        set_update_channel(path, "main")

        assert path.read_text() == "projects_dir: ~/Projects\nupdate_channel: main\n"

    def test_a_missing_file_is_created_private(self, tmp_path):
        path = tmp_path / "config.yaml"

        set_update_channel(path, "main")

        assert path.read_text() == "update_channel: main\n"
        assert path.stat().st_mode & 0o777 == 0o600


class TestScheduleZone:
    """``schedule_timezone``: the zone every template schedule is read in."""

    def test_the_key_parses(self):
        config = GlobalConfig.from_dict({"schedule_timezone": "Pacific/Auckland"})
        assert config.schedule_zone().key == "Pacific/Auckland"
        assert config.schedule_zone_label() == "Pacific/Auckland"

    def test_no_key_reads_the_host_zone_from_tz(self, monkeypatch):
        monkeypatch.setenv("TZ", "Europe/London")
        config = GlobalConfig.from_dict({})
        assert config.schedule_timezone is None
        assert config.schedule_zone().key == "Europe/London"
        assert config.schedule_zone_label() == "Europe/London (host local)"

    def test_an_unknown_zone_raises_and_labels_itself(self):
        config = GlobalConfig.from_dict({"schedule_timezone": "Mars/Olympus"})
        with pytest.raises(ValueError, match="unknown zone Mars/Olympus"):
            config.schedule_zone()
        assert config.schedule_zone_label() == "unknown zone Mars/Olympus"


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        pytest.param({}, 2.0, id="missing"),
        pytest.param({"agent_idle_stop_hours": 0}, 0.0, id="off"),
        pytest.param({"agent_idle_stop_hours": 12}, 12.0, id="set"),
        pytest.param({"agent_idle_stop_hours": -1}, 2.0, id="negative"),
        pytest.param({"agent_idle_stop_hours": "x"}, 2.0, id="not-a-number"),
        pytest.param({"agent_idle_stop_hours": False}, 0.0, id="false-is-off"),
        pytest.param({"agent_idle_stop_hours": True}, 2.0, id="true"),
        pytest.param({"agent_idle_stop_hours": float("inf")}, 2.0, id="infinite"),
    ],
)
def test_agent_idle_stop_hours(data, expected) -> None:
    assert GlobalConfig.from_dict(data).agent_idle_stop_hours == expected


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        pytest.param({}, False, id="missing"),
        pytest.param({"ui_perf": True}, True, id="on"),
        pytest.param({"ui_perf": "yes"}, False, id="not-a-boolean"),
    ],
)
def test_ui_perf_is_on_only_when_true(data, expected) -> None:
    assert GlobalConfig.from_dict(data).ui_perf is expected
