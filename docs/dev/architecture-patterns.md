# Architecture Patterns

Conventions for the maelstrom Python core. New features should follow these; the
existing code is being converged onto them iteratively. The **task subsystem** is
the worked reference — when in doubt, copy how it is built.

This document covers *structure* (the layering view). For the task *domain model*
— what `parent`, `follows`, and dotted ids mean — see [`tasks.md`](tasks.md). For
Python style, read the `language-style` skill's `python.md`, then maelstrom's additions in
[`docs/review/python.md`](../review/python.md).

## The three layers

Each feature is split into three files with one responsibility each:

| Layer | File | Responsibility | Reference |
|-------|------|----------------|-----------|
| **Storage** | `*_store.py`, `*_table.py` | Plain functions that take the database connection or the file path, and return domain types. No abstract base, no in-memory backend. | [ADR 0009](../adr/0009-the-database-is-not-hidden-behind-a-store.md) |
| **Model** | `*.py` | Pure domain logic. Its inputs are passed in; no I/O, no printing. Raises typed domain errors. | [`task.py`](../../lib/domain/src/mael_domain/task.py) |
| **CLI** | `*_cli.py` | Thin adapter: parse args → call one model function → render. The *only* layer that prints or converts errors to exit codes. | [`task_cli.py`](../../cli/src/mael_cli/task_cli.py) |

Dependencies point one way: CLI → model → store. The model never imports the CLI;
the store never imports the model. The storage and model layers live in
`mael_domain`, and the CLI layer in `mael_cli`. The import-linter contracts
below enforce the first half: no domain module reaches click or `mael_cli`,
even through a lazy import.

## The workspace

The repository is a uv workspace. Each workspace member is one package, and
each package follows the three layers inside it:

| Package | Member | Holds |
|---------|-----------|-------|
| `mael_common` | `lib/common/` | Leaves with no domain knowledge: `shell`, `util`, `table`, `cli_async`, `process_table`, `claude_paths` and `image`. |
| `mael_agent` | `lib/agent/` | The agent wire contract, the daemon transport and client, and the harness model. |
| `mael_domain` | `lib/domain/` | The domain: the storage and model layers for tasks, worktrees, environments, GitHub, the integrations, cmux and the state database, plus the orchestrator's wire protocol and normaliser. |
| `mael_daemon` | `agent-daemon/` | The agent daemon, which drives Claude Code agents, and its `mael-agent-daemon` CLI. |
| `mael_orchestrator` | `orchestrator-api/` | The orchestrator server with its Codex harness, and its `mael-orchestrator` CLI. |
| `mael_cli` | `cli/` | The `mael` CLI. |

`mael_agent` imports `mael_common`. `mael_domain` imports both. `mael_daemon`
imports `mael_agent` and `mael_common`. `mael_orchestrator` and `mael_cli`
import the three libraries. Nothing imports a service, `mael_daemon` or
`mael_orchestrator`: each is reached over its socket. Only
`mael_common.cli_async` in the libraries imports click. Import-linter
contracts in `pyproject.toml` enforce all of this, and `bin/lint` runs them as
`lint-imports`. Tests are outside the contracts, so a CLI test may still build
state through `mael_daemon.agent_model`.

The root `pyproject.toml` is not a member. It builds no package. It depends on
every member, so `uv sync --extra dev` installs all six editable into one
`.venv`, and it holds the one `dev` extra and the tool config for every gate.

Each member builds its own wheel, and a release bundle carries all six. See
[the ADR](../adr/0002-host-install.md). The `mael-domain`
wheel also carries `shared/`, as `mael_domain/shared`: `lib/domain/hatch_build.py`
adds it to the built wheel alone, so an editable install reads the checkout's
`shared/`.

A member's `tests/` has no `__init__.py`. Fixtures that every suite needs are
in the repo-root `conftest.py`, which imports no package. Keep each test file's
basename unique across the members, because pytest imports member tests by
basename.

A new model or store module goes in `mael_domain`. A module that only the CLI
calls stays in `mael_cli`, and one that only the orchestrator server calls
stays in `mael_orchestrator`. The domain suites'
fixtures are in `lib/domain/tests/domain_fixtures.py`, and its docstring says
how `cli/tests/` imports them too.

## The seven conventions

### 1. Three layers per feature

Storage / pure model / thin CLI, as above. The task subsystem is the worked
example:

- [`task_table.py`](../../lib/domain/src/mael_domain/task_table.py) — storage. Defines the
  `TaskTable` abstract base class
  (`load` / `list` / `save` / `delete` / `find_by_session_id` / `transact` /
  `changed_since` / `revision`), with `InMemoryTaskTable` and `SqliteTaskTable`
  backends. That storage shape is not the target: convention 5 has the rule.
- [`task.py`](../../lib/domain/src/mael_domain/task.py) — the pure model.
- [`task_cli.py`](../../cli/src/mael_cli/task_cli.py) — the thin CLI.

The service integrations follow the same split. Each of
[`integrations/`](../../lib/domain/src/mael_domain/integrations/)`linear.py`, `sentry.py`,
`slack.py` and `uptimerobot.py` holds the API client, the reusable operations
and the pure formatters. Its `*_cli.py` twin in `cli/src/mael_cli/integrations/`
holds the click group and the commands, and reaches the model as
`from mael_domain.integrations import linear`. Some commands still
build their own queries in the CLI module, for example `mael linear release`
and `mael sentry list-issues`.

### 2. No I/O or printing in model code

`subprocess` and `click.echo` live only in the CLI/adapter layer. Model functions
take their inputs as arguments and return data or
raise — they don't read the environment, shell out, or print. Because the model
only touches what it is given, its tests pass it values, or a real SQLite database in a
temporary directory. A pure decision takes values and returns values, and needs neither.

A model that must report while it runs takes a line callback instead of
printing: `warn: Callable[[str], None]` in
[`task_actions.py`](../../lib/domain/src/mael_domain/task_actions.py), `announce` in the
worktree steps. The CLI passes a stderr echo. The orchestrator passes a logger.

> Sanctioned exceptions are rare, obvious, and documented — they are not licence
> for general I/O in the model:
>
> - naming a task
>   ([`task_metadata_generator.py`](../../lib/domain/src/mael_domain/task_metadata_generator.py)),
>   which calls OpenAI through
>   [`integrations/openai.py`](../../lib/domain/src/mael_domain/integrations/openai.py).
>   Contained because every path falls back to a deterministic offline slug, and the call is
>   reached through an injectable `generator`.
>   Tests get a `SlugGenerator`, so the model stays exercisable with no network.
> - discovering a container's VM IP
>   ([`services.py`](../../lib/domain/src/mael_domain/services.py) `discover_container_ip`),
>   which polls `container inspect`. Contained because the subprocess is reached
>   through an injectable `runner`, so command synthesis and IP parsing stay pure
>   and testable with a fake runner. The `services:` schema lives in
>   [`config.py`](../../lib/domain/src/mael_domain/config.py); command/container builders and
>   the per-engine table live in `services.py`; the two-phase start (containers
>   first, VM IP injected into sibling command services' spawn env) lives in
>   [`env.py`](../../lib/domain/src/mael_domain/env.py).

### 3. One error contract

The model raises **typed domain errors** (`KeyError` for "task not found",
`ValueError` for invalid input, etc.). The **CLI layer is the only place** that
catches them and converts to `click.ClickException` / exit codes — see the
`except KeyError: raise click.ClickException(...)` pattern throughout
[`task_cli.py`](../../cli/src/mael_cli/task_cli.py).

A domain the two builtins do not describe gets a named error instead — one that
is neither "not found" nor "bad input". Give a subsystem's errors one base, so a
CLI catches the family by name rather than listing every subclass.
[`worktree_model.py`](../../lib/domain/src/mael_domain/worktree_model.py) has `WorktreeError`
over `UnclosableWorktreeError`, `WorktreeNamesExhaustedError` and
`WorktreeSetupError`.
[`integrations/errors.py`](../../lib/domain/src/mael_domain/integrations/errors.py) has
`IntegrationError` over `IntegrationHTTPError`.

A family can have one conversion point instead of a catch in every command.
`IntegrationGroup` in
[`integrations/group_cli.py`](../../cli/src/mael_cli/integrations/group_cli.py) is
the group class of every integration. It turns an `IntegrationError` into
`click.ClickException` with the same message.

`str()` on a `KeyError` quotes its argument, so a CLI rendering a domain error
takes the message from [`util.error_text`](../../lib/common/src/mael_common/util.py) rather
than from `str(exc)`.

This is the convention to converge on. Today the codebase is inconsistent and
these are the things to fix as each module is refactored:

- `env.py` and `github.py` raise bare `RuntimeError`,
- `cli.py` raises `SystemExit` / `click.UsageError` inline.

Model code should raise domain errors; only the `*_cli.py` layer should know about
Click or exit codes.

### 4. Empty `__init__.py`; import from concrete submodules

`__init__.py` carries nothing but the package docstring and `__version__`.
Import from the concrete module (`from .worktree import create_worktree`), never
re-export through the package, and **never** import another module's `_private`
helpers.

If two modules need a helper, promote it to a public function with a real name.
[`refresh_worktree_env`](../../cli/src/mael_cli/env_cli.py) is public for exactly
this reason — `cli.py` and `task_cli.py` need it. A leading underscore means "private to this
module", and reaching across for it couples the two files.

### 5. The database is not hidden behind a store

[ADR 0009](../adr/0009-the-database-is-not-hidden-behind-a-store.md) holds this convention. Persisted state is part of the application:

- A query or a write is a plain function that takes the database connection or the file path,
  and returns domain types. No class wraps it, and no in-memory backend copies it.
- A cross-row invariant is a constraint in the schema.
- A file write is atomic: write a temp file, then rename it, via
  [`util.atomic_write_json`](../../lib/common/src/mael_common/util.py).
- Tests open a real SQLite database in a temporary directory, or write under `tmp_path`.

Most stores, such as `TaskTable` and `EnvStore`, still have an abstract base and an
`InMemory*` backend. The ADR's rollout lists them. A change that passes through one converges it.

### 6. Imports at the top of the file

No function-body imports. This repeats the `language-style` skill's `python.md` because
the rule is easy to break by accident. Module-level imports keep dependencies
visible and avoid per-call import cost. New and refactored code must not
reintroduce them, whatever the surrounding module already does.

### 7. Async where the I/O is, and nowhere else

The orchestrator server and the agent daemon run on an event loop. A call that
blocks that loop stops every socket it serves, so anything doing I/O on their
paths is a coroutine.

That rule stops at the I/O. A pure function has no await point to yield at, so
`async def` on one buys nothing and costs an `await` at every call site.

**[`state_db/`](../../lib/domain/src/mael_domain/state_db/) is the exception, and the
reason is reversibility rather than I/O.** Its public surface is `async def`
and its engine is sync `sqlite3` called inline, so an `await` there yields
nothing today. The surface is async because the tables it holds may later move
to a database reached over a network, and converting a store afterwards means
converting every caller in every subsystem that reads it. One private helper,
`_call`, is the whole seam: moving its body to `aiosqlite` changes no caller,
no store and no test of a caller. Write a store async from the start when its
backend may become a network database; keep it sync otherwise.

Where the I/O actually is. Every process starts through one of the five
executors of `mael_common.shell` (`run_cmd`, `run_cmd_async`, `replace_process`,
`spawn`, `spawn_async`), or through `run_git`, which wraps `run_cmd`. Re-derive
the counts with:

```bash
grep -cE '\b(run_cmd|run_git|replace_process|spawn)\w*\(' lib/domain/src/mael_domain/<module>.py
```

| Module | Executor and `run_git` call sites |
|--------|-----------------------------------|
| [`worktree.py`](../../lib/domain/src/mael_domain/worktree.py) | 131 |
| [`github.py`](../../lib/domain/src/mael_domain/github.py) | 28 |
| [`task.py`](../../lib/domain/src/mael_domain/task.py) | 1 — the `$EDITOR` launch, a convention 2 exception |
| [`worktree_model.py`](../../lib/domain/src/mael_domain/worktree_model.py), [`github_model.py`](../../lib/domain/src/mael_domain/github_model.py), [`task_actions.py`](../../lib/domain/src/mael_domain/task_actions.py), [`task_launch.py`](../../lib/domain/src/mael_domain/task_launch.py), [`normalise.py`](../../lib/domain/src/mael_domain/normalise.py), [`world.py`](../../orchestrator-api/src/mael_orchestrator/world.py) | 0 |

The count includes the `run_cmd_async` sites, which are the already-converted
ones — it measures where the I/O is, not how much of it still blocks.

So a converted function is one that shells out, or awaits something that does.

**One loop per process.** [`cli_async.py`](../../lib/common/src/mael_common/cli_async.py)
holds `AsyncGroup`/`AsyncCommand`; a `mael` group built with it may have
coroutine commands, and the loop is opened once around the invocation. A
command converts by adding `async` and nothing else.

This is what makes a sync twin unnecessary. `asyncio.run` cannot nest, so a
codebase that opens a loop per call site needs a blocking copy of everything a
command might reach — which is what `github.py`'s `*_async` pairs and the sync
`DaemonClient` were. Do not add a `foo_async` beside a `foo`: convert `foo`,
and let its callers await it.

One twin survives: `session_discovery._sweep_blocking`, reached from the
`LiveSessionSet.sessions` property. It goes when its remaining synchronous
callers — in `task_cli`, `worktree` and `agent_server` — move to
`await sweep()`, which is part of converting `worktree.py`.

## Applying this

When adding or refactoring a feature, ask:

1. Is storage a set of plain functions over the connection or the path, with no in-memory
   backend, as convention 5 says?
2. Is the model pure — no `click`, no `subprocess`, no `print`, its inputs passed in?
3. Does the model raise typed domain errors, and is the `*_cli.py` the only place
   that turns them into `ClickException` / exit codes?
4. Are all imports public, top-of-file, and from concrete submodules?
5. Is anything that shells out a coroutine, and is everything pure left sync?

If yes to all five, it matches the task subsystem and this document.
