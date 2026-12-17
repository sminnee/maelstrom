# CLAUDE.md

@.claude/CLAUDE.local.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running Commands

Before a PR, run the pre-PR gate: `tangier gate run lint test web jig site --fail-fast`. On exit 3, see
"Local passes" in `docs/dev/ci.md`.

Use `uv run` to execute commands in the project's virtual environment:

```bash
uv run pytest -m 'not e2e'         # The test gate: skip e2e tests (recommended for dev)
uv run pytest                      # Run all tests, e2e included
uv run pytest lib/domain/tests/test_ports.py  # Run a single test file
uv run pytest -k "test_name"       # Run tests matching a pattern
uv run pytest --cov=mael_cli --cov=mael_domain  # Run with coverage
uv run mael --help                 # Run the CLI
uv run mael-agent-daemon status     # Which agent daemon answers, and whose code it runs
bin/lint                           # fast lint check: ruff lint, ruff format check, pyright, import contracts, vulture
bin/knip-check                     # dead code in orchestrator-ui/
```

## Developer Documentation

`docs/README.md` is the map: the subdomains, their subsystems, and the code, the glossary and
the feature files of each.

See `docs/dev/` for architecture and design docs:

- `docs/dev/architecture-patterns.md` — canonical layered-architecture conventions for the
  Python core (storage / model / CLI layers), using the task subsystem as the worked reference.
- `docs/dev/data-architecture.md` — the five data patterns (canonical, cached, pass-through,
  pushed, progressive), the state database, and how to choose between them.
- `docs/dev/tasks.md` — the task domain model: `parent` vs `follows`, dotted ids, session discovery.
- `docs/dev/worktree-steps.md` — the steps a worktree mutation is made of: the shared step
  vocabulary, the two ordering rules, the repo and worktree scopes, and why the git algorithms
  stay whole.
- `docs/dev/scheduled-tasks.md` — how the scheduler fires template tasks, on launchd and systemd.
- `docs/dev/host-services.md` — `install.sh` and `mael self setup`: the setup steps, the launchd
  and systemd units, the restart mapping, why the migration comes first, and the `self` fence.
- `docs/dev/ci.md` — the CI gates in `pipeline.toml`: how CI reuses a local pass, and the
  service buckets that give each service its version.
- `docs/dev/build-queue.md` — `merge: local`: the Merge request and its Queue builds, the build
  worktrees, the steer review, the gate weights, and the fast-forward merge.
- `docs/dev/testing.md` — which suite owns which contract, what an outer layer and e2e keep,
  where test support lives, and how fakes get their replies.
- `docs/dev/dead-code.md` — the vulture and knip gates: why each runs twice, and where a false
  positive goes.
- `docs/dev/cmux.md` — how the `cmux/` package drives cmux: the three layers, the worktree
  terminal link, and closing a workspace.
- `docs/dev/agent-daemon.md` — driving agents over a stream-json pipe: the flags, the event
  vocabulary, the reply shapes, and teleport.
- `docs/dev/orchestrator-ui.md` — the `orchestrator-ui/` canvas app: its four layers, how it reads
  the world, hears changes and follows transcripts, and how to run it.
- `docs/dev/orchestrator-server.md` — the server behind that app: its layers, how it keeps the
  world fresh, launch, and the routes it serves the UI.
- `docs/dev/code-navigation.md` — the Changes tab as a review trail: one card model for diffs
  and pins, the rev's new side as the one source, windowed rows, and the language-server chain.
- `docs/dev/live-feedback.md` — how a project writes a Live feedback client: the URL that names
  it, the `exposeParams` and `setParams` frames, and the needs-an-agent rule.
- `docs/dev/remote-hosts.md` — delegating a launch to a second orchestrator: the per-launch
  parent, `TaskHomes`, the id prefix, the merge and the forward, and the CLI's two targets.
- `docs/dev/cli-over-api.md` — moving `mael` commands onto the orchestrator API: the
  Orchestrator client, the command classes, the API gaps, and the migration order.
- `docs/design/brand-guide.md` — the look of the orchestrator UI: principles, colour, type, the
  mark, and the rules for each element. Its live reference is `orchestrator-ui/brand/index.html`.
- `docs/design/site.md` — the public site's brief: the reader, the message, the look and the build.
- `docs/design/product.md` — the product brief: the users, the purpose, the principles.
- `docs/adr/` — architecture decision records: each choice, the options rejected, and why.
  `0001-task-documents.md` covers Task documents. `0006-feature-files-hold-the-contracts.md`
  covers feature files, and lists the subsystems that have them.

## User Documentation

User-facing documentation lives in `docs/guide/` and `docs/reference/`. Read it before you
change behaviour a user can see, and update it in the same change:

- `docs/guide/concepts.md` — what maelstrom is and how the components fit together.
- `docs/guide/multi-agent-workflow.md` — the core loop, end to end.
- `docs/reference/cli.md` — every command and flag.
- `docs/reference/configuration.md` — every config key.
- `docs/reference/environment.md` — every environment variable.

## Architecture

Maelstrom is an orchestration layer for multi-agent development. It uses git worktrees to
isolate code, Claude Code as its agent, and an orchestrator UI to show every agent. It has its own
Task tracker and its own dev environment manager. Worktrees use NATO phonetic alphabet
names (alpha, bravo, charlie, …) in a bare-like repository structure.

The CLI is built with **Click**. `cli/src/mael_cli/cli.py` is the entry point; each subsystem
adds its own command group (`task_cli.py`, `env_cli.py`, `git_cli.py`, `github_cli.py`,
`session_cli.py`, the `self/` package (`mael self`), and the `integrations/` package).
The command groups are thin. The model and store modules they call are in the
`mael_domain` package, in `lib/domain/`, which the orchestrator server also imports.

For the module-by-module picture, read `docs/dev/architecture-patterns.md` — it documents the
storage / model / CLI layering the modules follow, rather than restating a file list that
goes stale.

### Key Concepts

- **Projects** live in `~/Projects/<name>/` (configurable via `~/.maelstrom/config.yaml`).
- **Worktrees** are subdirectories named alpha, bravo, etc. (not branch names), plus `_main`,
  which holds the main branch and is the one worktree that never closes.
- **PORT_BASE** is a 3-digit number (300-999) the allocator picks per NATO worktree; each
  service port = `PORT_BASE * 10 + index`. `_main` uses `main_port_base:` — see
  `docs/reference/configuration.md`.
- **Never hardcode a port, and never start a service by hand.** Add it to `services:` in
  `.maelstrom.yaml` with a name in its `ports:` list, and run it with `mael env start <name>`.
  Several worktrees serve at once, so a port you picked yourself collides with the next one. A
  worktree whose `.env` predates a service has no port for it: `mael env reset` adds it.
- When creating worktrees, an existing `.env` from the project root is merged with generated
  port vars, with `$VAR` substitution.
