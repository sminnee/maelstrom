# Tidy list

Architectural debt, one section for each subsystem in [`docs/README.md`](README.md). The format
is in `domain-modeling`'s TIDY-FORMAT.md. A change that passes through an entry fixes it and
deletes it. `/tidy` re-checks the list and proposes units of work.

## Task tracker

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `task_table.py` open.
- `cli/src/mael_cli/task_cli.py` `add_task`, `_run_task` and `_mutate_index`, and `orchestrator-api/src/mael_orchestrator/sources.py` `NotebookTaskSource.create`, `launch`, `promote` and `_stamped` — the CLI and the REST server each code task create, launch, index restamping and promotion (`codebase-design`: reinvention). Simpler: one implementation of each, which `mael task` reaches over the orchestrator API, as [`cli-over-api.md`](dev/cli-over-api.md) plans. (seen 2026-12-22)

## Task documents

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `task_attachments.py` open.

## Projects and worktrees

- `lib/domain/src/mael_domain/ports.py` `save_port_allocations` — writes `port_allocations.json` with `json.dump` in place, so a crash mid-write truncates it (ADR 0009: a file write is atomic). Simpler: write through `util.atomic_write_json`, as a plain function that takes the path. (seen 2026-12-22)
- `lib/domain/src/mael_domain/worktree.py` — nine sync/async twins (`run_git`, `get_worktree_dirty_files`, `get_commits_ahead`, `get_local_only_commits`, `get_pushed_commit_count`, `_has_origin_main`, `_commits_ahead_batch`, `closed_worktrees`, `list_worktrees`) (`codebase-design`: reinvention; architecture-patterns convention 7). Simpler: one async form of each, as `github.py` has; then `session_discovery._sweep_blocking` and the blocking `LiveSessionSet.sessions` go. (seen 2026-12-22)
- `lib/domain/src/mael_domain/list_all.py` `build_list_all_data` — a blind 60 s re-scan reads cheap local git state and slow, rarely changing state together (`codebase-design` BIASES.md: easy over simple, decompose by what changes). Simpler: a fast half polled often, and a slow half (`repo_url`, `stack_tip`, `bases`, the closed set) held as a cached table in the state database. (seen 2026-12-22)

## Dev environments

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `env_store.py` open.
- `lib/domain/src/mael_domain/env.py` `_unsubscribe_shared` — one subscriber set covers all shared services of a project, so they start and stop together (`codebase-design`: data first). Simpler: subscribers for each shared service, so each stops when its own last user goes. (seen 2026-12-22)

## Secrets

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `secret_store.py` open.

## Comms

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `comm_store.py` open.

## Pull requests and landing

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `landing_store.py`, `pr_ledger_store.py` and `merge_request_store.py` open.

## Agents

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `agent_store.py`, `agent_spec_store.py` and `orchestrator_data.py` open.
- `orchestrator-api/src/mael_orchestrator/server.py` — the server infers an agent's exit from its id being absent from `mael agent list`, so a stopped agent must stay hidden from the default list (`codebase-design` FUNCTIONAL-CORE.md: state as a union). Simpler: the host reports an explicit terminal state, and `stopped` needs no special case. (seen 2026-12-22)

## Desk

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `desk_store.py` open.
- `orchestrator-api/src/mael_orchestrator/server.py` `_set_desk` — each desk change rebuilds the whole `DeskTable` and saves it whole, so one added entry rewrites every row (`codebase-design`: SQL may be the decision). Simpler: write only the rows that moved. (seen 2026-12-22)

## Wiki

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `wiki.py` open.

## Orchestrator server

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `auth/store.py` and `push/store.py` open.
- `orchestrator-api/src/mael_orchestrator/server.py` `_pr_watches` — sync and env tells go into a set named for PR watches, and each caller repeats the `create_task`, `add`, `add_done_callback(discard)` triple; `_task_tells` is a second set for the same job (`codebase-design`: one name per concept, reinvention). Simpler: one `_background` set, and one helper that spawns and registers a tell. (seen 2026-12-23)
- `orchestrator-api/src/mael_orchestrator/server.py` `_not_stored_reason`, `_worktree_plan`, and `remote_hosts.py` — `str(exc) or type(exc).__name__` is written inline three times (`codebase-design`: reinvention). Simpler: one `exc_words(exc)` helper. (seen 2026-12-23)

## Operations and console

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `operation_store.py` open.
- `orchestrator-api/src/mael_orchestrator/server.py` `_worktree_plan` — an `elif kind == …` ladder whose branches each define closures (`sync_run`, `shelve_refresh`, `unlocking_run`, `tell_env`) over the shared locals (`codebase-design`: one function per responsibility). Simpler: one plan builder for each Operation kind, such as `_env_plan(command, row)`, and `_worktree_plan` only looks up and dispatches. (seen 2026-12-23)
- `lib/domain/src/mael_domain/external_event.py` and `orchestrator-api/src/mael_orchestrator/validate.py` `ENV_ACTIONS` — the env action (`start`, `stop`, `restart`) and the event types are module string constants, and `_ENV_DONE[action]` raises `KeyError` on any other value (`language-style`: a closed set of labels is a `StrEnum`). Simpler: an `EnvAction` StrEnum that validation, the server and `env_event` share. (seen 2026-12-23)

## UI shell

- `orchestrator-ui/src/selectors/graph.ts` `isLive` — a predicate on an agent's state sits in the largest selector module, and some modules, such as `tabs.ts`, `usage.ts` and `AboutBox.tsx`, import `graph.ts` only for it (`codebase-design`: locality). Simpler: put it beside the `Agent` type in `protocol/`. (seen 2026-12-22)
