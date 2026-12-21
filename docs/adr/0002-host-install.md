# Host install: a release bundle, one installer, and host services

A host installs maelstrom from a **release bundle** with one installer, `install.sh`. The OS
supervisor runs the orchestrator, the agent daemon and the scheduler as **host services**. The
install is apart from every checkout, so an agent's work on the maelstrom project cannot change
what runs. [host-services.md](../dev/host-services.md) has the mechanics.

## Context

Maelstrom ran from the `_main` worktree of the maelstrom project, with the Vite dev server as its
web UI. Only the CLI wheel went to PyPI, and that install had no daemon, no orchestrator and no
UI. A second host could not install maelstrom. Nothing supervised the orchestrator or the agent
daemon, so a crash or a reboot left them down.

## Decisions

### The bundle

- A release is one tarball, `maelstrom.tar.gz`, on a GitHub Release. It holds a
  `manifest.toml`, `install.sh`, and one directory per **component**.
- The release bundle is the unit, not a Python package. A wheel is a detail of some components.
  The web UI is static files.
- The manifest names a **bundle kind** and its components. The one kind is `host`. Its
  components are `cli`, `orchestrator`, `agent-daemon`, `web`, `common`, `agent`, `domain` and
  `python-deps`. The jig is not one: the built UI does not load it.
- A component's version is the hash of its SHA bucket in `pipeline.toml`. It moves only when a
  commit changes that component's files. The release tag, such as `v0.3.0`, names the bundle,
  not the components.
- A bundle carries every component, not only the ones that moved. That is simpler, and the
  tarball is a few MB. The installer skips the components it already has.

### The install layout

- `~/.maelstrom/install/components/<name>/<version>/` holds each component.
  `releases/<tag>/manifest.toml` names the versions of one release. A `current` symlink selects
  the release. A switch is one atomic rename, and a rollback is one more.
- Each release has its own venv, `releases/<tag>/venv`, built with uv from the bundled wheels
  and the pinned requirements.
- The orchestrator serves the `web` component beside its API, on one origin. Dev worktrees keep
  the Vite dev server.
- The maelstrom project is an ordinary project.

### Releases and updates

- GitHub Releases is the only channel. Maelstrom is not on PyPI.
- CI makes the release: `release.yml` builds and publishes the bundle and `install.sh` on a `v*`
  tag. `bin/publish` retitles the CHANGELOG and pushes the tag.
- `mael self update` has two channels and one install path. `stable` runs the `install.sh` of the
  latest GitHub Release. `main` runs the `install.sh` of `_main`, which builds a bundle with
  `bin/build-bundle`, the script CI uses.
- `mael self update --detach` runs the update as an **Update job** of the OS supervisor. The job
  outlives the restart of the host services, so an agent session can update its own host.

### `install.sh`

- `bin/install.sh` is a POSIX shell script. It needs `curl` and `tar`, and installs uv when uv
  is missing. uv fetches Python 3.13 for the venv, so the host needs no Python of its own.
- `curl -LsSf https://github.com/sminnee/maelstrom/releases/latest/download/install.sh | sh`
  installs or upgrades a host. `bin/install-main.sh` clones `_main` with git alone, then runs
  its `install.sh --source`.
- `--tag` installs one release, `--bundle` a local tarball, and `--source DIR` a bundle built from
  a git checkout, tagged `main-<sha12>`.
- It reads `manifest.toml` with `awk`, because the format is ours and fixed. `Manifest` and
  `installed_web_root` stay in Python, in `mael_domain/release_bundle/layout.py`, because the
  build, `mael self status` and the orchestrator use them.
- It asks for `projects_dir:` when the key is unset, and writes it. Setup also asks when the key
  is unset and a tty can answer.
- After the switch, it runs `mael self check-host --quiet`, then the new release's
  `mael self setup --changed <components>`. So setup is always the code of the release it sets
  up. With `--source`, `check-host --quiet` runs from the checkout before the build.

### `mael self setup`

- Setup applies every step on every run, and each step is safe to repeat. A changed config key
  takes effect on the next update with no other command.
- The migration comes before any restart. The orchestrator refuses an unmigrated `state.db`, and
  under `KeepAlive` that refusal is a crash loop.

### `mael self check-host`

- **It checks the host tools and the sign-ins to `gh`, `claude`, `codex` and Tailscale**, and
  offers each one that is missing. Before, the user did this by hand, from a guide for macOS only.
- **It is its own command, not a step of setup.** Setup runs on every update, and an update must
  not prompt. `install.sh` runs it with `--quiet`, which prints only the unmet items and does not
  ask again about an optional item the user declined.
- **The installer ignores its exit code**, because the host services start without `gh` or
  `codex`.
- **It runs before setup.** Setup binds the orchestrator from `dev_host:` and `dev_https:`, and
  the check sets those keys.
- **It asks before each change.** For a missing tool, it prints the `brew` or `apt-get` command,
  and runs it after a yes. Without a tty, it asks nothing and only reports.
- **A release install needs no Node and no pnpm.** The bundle carries the built web UI, and Claude
  Code has a native installer. Codex installs through npm, so a yes to Codex installs Node first.
- **The tools are in `shared/host-checks.yaml`, in the format of a project's `host_checks:`.** The
  file ships in each release, because a release host has no maelstrom project to read. Node and
  pnpm are in maelstrom's own `.maelstrom.yaml`, because only work on its source needs them. A
  project may not set `required`, so a project cannot fail the check.
- **Node on Ubuntu comes from the NodeSource 22 repository.** apt's own `nodejs` is v18. nvm sets
  PATH in `.bashrc`, which a systemd unit and a non-interactive shell do not read.
- `mael project check` holds the project checks. The checks of `~/.maelstrom` are in
  `check-host`.

### Host services

- The orchestrator and the agent daemon are launchd agents with `KeepAlive` on macOS, and systemd
  user units with `Restart=always` and linger on Linux. The `/bin/sh` shim stays for interactive
  `mael`.
- The scheduler is a unit of the same supervisor: an hourly launchd agent, or a systemd timer with
  `Persistent=true`, so a run missed while the host is down fires later. It is always on.
- A changed `orchestrator` or `web` component restarts the orchestrator. A changed
  `agent-daemon` restarts the daemon. A SHA bucket holds its `depends`, so a library change moves
  those components too.
- Linux has no cmux. Without cmux, a session runs in the agent daemon with no attach pane.

### Production state and config

- The production notebook root is `~/.maelstrom/state`, and the production daemon root is
  `~/.maelstrom/state/daemon`. The notebook root holds only the notebook.
- The production config is `~/.maelstrom/config.yaml`, so the user edits one file. It holds
  `projects_dir:`, `service_path:`, `dev_host:` and `dev_https:`, with the other host keys.
- The production orchestrator URL is derived from `dev_host:` and `dev_https:`, not stored. One
  pair of keys drives both the clients and the unit, so the two cannot drift.
- A playpen notebook root reads `orchestrator_url:` only from its own `config.yaml`, so a dev
  environment never reaches the real server.
- `mael self export` and `mael self import` move the production state to another host as one
  **State archive**.

### The `mael self` command surface

- `mael self` holds every host command: `setup`, `update`, `status`, `restart`, `uninstall`,
  `check-host`, `export` and `import`.
- `cli/src/mael_cli/self/` is fenced by import-linter: it imports only the libraries, and only
  `mael_cli.cli` imports it. A later change can then make it a binary of its own.

## Consequences

- One line takes a fresh macOS or Ubuntu Server 24.04 host to running host services. A crash or a
  reboot no longer leaves the orchestrator or the daemon down.
- A component whose version did not move is not copied again, and an update reports which
  components changed.
- `shared/` is in the `mael-domain` wheel, because the orchestrator reads it as well as the CLI.
  A skill edit moves the orchestrator's version too.
- The CLI wheel does not copy the libraries into itself. Nothing installs it alone.
- Old releases and component versions stay on disk as rollback targets. Nothing prunes them.
- An update without `--detach` from an agent session of the production daemon stops that agent
  when the daemon restarts.
- A host-service orchestrator does not renew the dev certificate. Only `mael env start` does.
- cmux is not on the `check-host` checklist. It is macOS only.

## Not yet built

- A `satellite` bundle kind, with the same format and installer.

## Earlier decisions

- **`install.py` became `install.sh`.** The Python installer needed a Python on the host before
  any venv existed.
- **`mael self-update` became `mael self update`**, when all host commands moved under
  `mael self`. `mael install`, `mael schedule`, `mael admin` and `mael self-env` went with no
  stubs.
- **`orchestrator_url:` was stored in `~/.maelstrom/state/config.yaml`, then in
  `~/.maelstrom/config.yaml`.** Setup wrote it once, and it drifted from `dev_host:`. Setup now
  deletes a stored key.
- **`check-host --dev` checked Node and pnpm for a source install**, and the tools were a list in
  Python. maelstrom's own `host_checks:` replaced the flag.
- **`check-host` ran on a first install only.** A first install that failed after the switch made
  the rerun an update, and the check never ran.
- **The production notebook root was `~/.maelstrom`**, mixed with logs and ports. The daemon root
  was named after `_main`, which no longer runs it.
- **`mael doctor` became `mael project check` plus `check-host`.**
- **A planned `mael migrate` became `mael self export` and `mael self import`.**

`git log -p -- docs/adr/<file>` of the deleted `0001-maelstrom-installs-as-a-release-bundle.md`,
`0002-one-installer-and-host-services.md` and `0003-check-host-provisions-a-fresh-host.md` has
the old text.
