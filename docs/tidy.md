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
- `orchestrator-api/src/mael_orchestrator/auth.py` `VAULT`, `UNLOCKING`, `ON_UNLOCK`, `_grant_secrets` and `_grant` — the passkey sign-in module holds the Secret store's unlock lock, its unlock callback and the Secret grant route, so auth depends on secrets (`codebase-design`: locality). Simpler: `secret_routes.py` owns the vault keys and registers `/api/auth/passkeys/{id}/grant`, and `_verify` and `_revoke` call a Secret store hook that `add_secret_routes` installs. (seen 2026-12-23)

## Operations and console

- Rollout of [ADR 0009](adr/0009-the-database-is-not-hidden-behind-a-store.md) — `operation_store.py` open.

## UI shell

- `orchestrator-ui/src/selectors/graph.ts` `isLive` — a predicate on an agent's state sits in the largest selector module, and some modules, such as `tabs.ts`, `usage.ts` and `AboutBox.tsx`, import `graph.ts` only for it (`codebase-design`: locality). Simpler: put it beside the `Agent` type in `protocol/`. (seen 2026-12-22)
- `orchestrator-ui/src/push/subscribe.ts` `fromBase64Url` — a hand-written base64url decoder, where `@simplewebauthn/browser` exports `base64URLStringToBuffer` (`codebase-design`: reinvention). Simpler: import the library helper, as `api/secrets.ts` does. (seen 2026-12-23)
